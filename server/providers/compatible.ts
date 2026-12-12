// Compatible provider: any OpenAI-compatible Chat Completions endpoint (OpenRouter, Ollama,
// LM Studio, Groq, ...), through the openai SDK with a custom base URL.
// Active when COMPATIBLE_BASE_URL and COMPATIBLE_MODELS are both set. COMPATIBLE_API_KEY is optional,
// COMPATIBLE_NAME is the label shown in the interface.

import OpenAI, { APIConnectionError, APIError, AuthenticationError, RateLimitError } from "openai";
import type { Usage } from "../../shared/api";
import { nameList, type AnswerEnd, type OnText, type Provider, type ProviderRequest, type TerminalEvent } from "./common";

const BASE_URL = process.env.COMPATIBLE_BASE_URL ?? "";
const LABEL = process.env.COMPATIBLE_NAME || "Compatible";

let client: OpenAI | undefined;

async function complete(modelName: string, request: ProviderRequest, onText: OnText, signal: AbortSignal): Promise<AnswerEnd> {
  // Local servers need no key, but the SDK requires a value, so a dummy value is sent.
  client ??= new OpenAI({ baseURL: BASE_URL, apiKey: process.env.COMPATIBLE_API_KEY || "no-key" });
  const system = request.system === undefined ? [] : [{ role: "system" as const, content: request.system }];
  try {
    // include_usage asks for one more chunk after the finish reason, with no choices and the token
    // usage. Endpoints that do not support it send no such chunk, and the answer has no usage.
    const stream = await client.chat.completions.create(
      { model: modelName, messages: [...system, ...request.messages], stream: true, stream_options: { include_usage: true } },
      { signal },
    );
    let end: TerminalEvent | null = null;
    let usage: Usage | undefined;
    for await (const chunk of stream) {
      if (chunk.usage) usage = { inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens, costUsd: null };
      const choice = chunk.choices[0];
      if (choice === undefined || end !== null) continue;
      if (choice.delta.content) await onText(choice.delta.content);
      switch (choice.finish_reason) {
        case null:
        case undefined:
          break;
        case "stop":
          end = { type: "done", outcome: "complete" };
          break;
        case "length":
          end = { type: "done", outcome: "cut_off" };
          break;
        case "content_filter":
          return { type: "error", message: `${LABEL} stopped the answer with its content filter.` };
        default:
          return { type: "error", message: `The answer stopped early (reason: ${choice.finish_reason}).` };
      }
    }
    if (end !== null) return end.type === "done" ? { ...end, usage } : end;
    if (signal.aborted) return { type: "disconnected" };
    return { type: "error", message: `The ${LABEL} stream ended early, without a finish reason.` };
  } catch (err) {
    if (signal.aborted) return { type: "disconnected" };
    if (err instanceof AuthenticationError) {
      return { type: "error", message: `${LABEL} rejected the API key. Check COMPATIBLE_API_KEY in the .env file and restart the server.` };
    }
    if (err instanceof RateLimitError) {
      return { type: "error", message: `${LABEL} rate limit or quota reached. Wait a moment and retry.` };
    }
    if (err instanceof APIConnectionError) {
      return { type: "error", message: `Could not reach ${LABEL} at ${BASE_URL}. Check that it is running and retry.` };
    }
    if (err instanceof APIError) {
      return { type: "error", message: `${LABEL} returned an error: ${err.message}` };
    }
    console.error(`Unexpected error during a ${LABEL} call:`, err);
    return { type: "error", message: "Unexpected server error during the model call. See the server log." };
  }
}

export const compatible: Provider = {
  id: "compatible",
  label: LABEL,
  modelNames: BASE_URL ? nameList(process.env.COMPATIBLE_MODELS ?? "") : [],
  complete,
};
