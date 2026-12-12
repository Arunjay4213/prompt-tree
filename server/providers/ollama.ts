// Ollama provider: a running Ollama on this machine is found by itself, with nothing to configure.
// At startup the server asks Ollama's default address (or OLLAMA_HOST, Ollama's own setting) for its
// installed models. When Ollama answers, every installed model is offered; when it does not answer
// within a moment, the provider is off. Answers stream from Ollama's own chat API (/api/chat).
// Skipped when COMPATIBLE_BASE_URL already points at the same Ollama, so its models are not listed twice.

import { type AnswerEnd, type OnText, type Provider, type ProviderRequest } from "./common";

// OLLAMA_HOST may be "host:port", "http://host:port" or "0.0.0.0" (the address Ollama listens on,
// which is not one to connect to).
function baseUrl(): string {
  const fallback = "http://127.0.0.1:11434";
  const host = (process.env.OLLAMA_HOST ?? "").trim();
  if (host === "") return fallback;
  try {
    const url = new URL(/^https?:\/\//.test(host) ? host : `http://${host}`);
    if (url.hostname === "0.0.0.0") url.hostname = "127.0.0.1";
    if (url.port === "" && url.protocol === "http:") url.port = "11434";
    return url.origin;
  } catch {
    return fallback;
  }
}

const BASE_URL = baseUrl();

// The model names Ollama reports (for example "llama3.2:latest"), or none when it is not running.
// Asked once; server/cli.ts asks first to decide on demo mode, and the registry reuses the answer.
let installed: Promise<string[]> | undefined;

export function ollamaModels(): Promise<string[]> {
  installed ??= askOllama();
  return installed;
}

async function askOllama(): Promise<string[]> {
  const compatible = (process.env.COMPATIBLE_BASE_URL ?? "").replace("localhost", "127.0.0.1");
  if (compatible.startsWith(BASE_URL)) return [];
  try {
    const response = await fetch(`${BASE_URL}/api/tags`, { signal: AbortSignal.timeout(700) });
    if (!response.ok) return [];
    const { models } = (await response.json()) as { models?: { name?: unknown }[] };
    return (models ?? []).map((m) => m.name).filter((name): name is string => typeof name === "string");
  } catch {
    return [];
  }
}

// The parts of one streamed /api/chat line this provider reads.
type ChatLine = { message?: { content?: string }; done?: boolean; done_reason?: string; error?: string };

async function complete(modelName: string, request: ProviderRequest, onText: OnText, signal: AbortSignal): Promise<AnswerEnd> {
  const system = request.system === undefined ? [] : [{ role: "system", content: request.system }];
  let response: Response;
  try {
    response = await fetch(`${BASE_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: modelName, messages: [...system, ...request.messages], stream: true }),
      signal,
    });
  } catch {
    if (signal.aborted) return { type: "disconnected" };
    return { type: "error", message: `Could not reach Ollama at ${BASE_URL}. Check that it is running and retry.` };
  }
  if (!response.ok || response.body === null) {
    const detail = await response.text().catch(() => "");
    const reason = (() => {
      try {
        return (JSON.parse(detail) as ChatLine).error ?? detail;
      } catch {
        return detail;
      }
    })();
    return { type: "error", message: `Ollama returned an error (${response.status}): ${reason || "no reason given"}` };
  }
  // Ollama streams one JSON object per line.
  const decoder = new TextDecoder();
  let pending = "";
  try {
    for await (const chunk of response.body) {
      pending += decoder.decode(chunk, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline).trim();
        pending = pending.slice(newline + 1);
        if (line === "") continue;
        const event = JSON.parse(line) as ChatLine;
        if (event.error) return { type: "error", message: `Ollama reported an error: ${event.error}` };
        if (event.message?.content) await onText(event.message.content);
        if (event.done) return { type: "done", outcome: event.done_reason === "length" ? "cut_off" : "complete" };
      }
    }
  } catch (err) {
    if (signal.aborted) return { type: "disconnected" };
    console.error("Unexpected error during an Ollama call:", err);
    return { type: "error", message: "The Ollama answer stopped unexpectedly. See the server log." };
  }
  if (signal.aborted) return { type: "disconnected" };
  return { type: "error", message: "The Ollama stream ended early, without a final line." };
}

export async function loadOllama(): Promise<Provider> {
  return { id: "ollama", label: "Ollama", modelNames: await ollamaModels(), complete };
}
