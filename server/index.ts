// prompt-tree server: a stateless streaming proxy to the model providers plus a JSON file store.
// The HTTP contract is in shared/api.ts.

// First, so .env is in process.env before the model registry reads it.
import "./env";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { streamSSE } from "hono/streaming";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { homedir } from "node:os";
import { join } from "node:path";
import { CONVERSATION_ID_PATTERN } from "../shared/api";
import type { AgentAnswerRequest, AgentStreamEvent, CompleteRequest, Health, SaveConflict, StreamEvent } from "../shared/api";
import { AGENT_TARGET, CLAUDE_TARGET, agentAnswer, renameSession, startWorkSession } from "./agent";
import { treeEvents } from "./events";
import { endExploration, listExplorations, sendDecision } from "./explorations";
import type { Changed } from "./explorations";
import { OPENCODE_TARGET, projectFolder, sendToOpencode, writeHandoffFile } from "./handoff";
import { MCP_PATH, mountMcp, refuseNonLocal } from "./mcp";
import { DIST_DIR, HAS_BUILT_APP, notePage, PAGE_SOURCE, PORT } from "./page";
import { ACTIVE_PROVIDERS, completeAnswer, DEFAULT_MODEL, MODE, MODELS, routeModel } from "./model";
import { LAUNCH } from "./paths";
import { SAMPLE } from "./demo/sample";
import { claudeCodeNote } from "./providers/claudecode";
import { deleteConversation, listConversations, readConversation, saveConversation, seedDemoSample } from "./store";
import type { BaseVersion } from "./store";


const app = new Hono();

function badRequest(c: Context, error: string) {
  return c.json({ error }, 400);
}

const health: Health = {
  mode: MODE,
  models: MODELS,
  defaultModel: DEFAULT_MODEL,
  handoff: { opencode: OPENCODE_TARGET },
  mcp: { url: `http://127.0.0.1:${PORT}${MCP_PATH}` },
  agents: { opencode: AGENT_TARGET, "claude-code": CLAUDE_TARGET },
  folderExample: join(homedir(), "my-project"),
};
const claudeNote = claudeCodeNote();
if (claudeNote !== undefined) health.claudeCode = claudeNote;
if (SAMPLE !== null) health.demo = { suggestedPrompt: SAMPLE.conversation.threads[0]!.turns[0]!.prompt };

// Every API route answers only this machine (see refuseNonLocal): a page of another site can neither
// read conversations nor start a model call, not even with a request the browser sends without asking.
app.use("/api/*", async (c, next) => {
  if (refuseNonLocal(c.req.raw)) {
    return c.json({ error: "prompt-tree answers only pages and programs on this machine: the Host or Origin of this request is not localhost." }, 403);
  }
  await next();
});

app.get("/api/health", (c) => c.json<Health>(health));

app.get("/api/conversations", async (c) => c.json(await listConversations()));

app.get("/api/conversations/:id", async (c) => {
  const id = c.req.param("id");
  if (!CONVERSATION_ID_PATTERN.test(id)) return badRequest(c, "Invalid conversation id.");
  const text = await readConversation(id);
  if (text === null) return c.json({ error: "Conversation not found." }, 404);
  return c.body(text, 200, { "Content-Type": "application/json; charset=utf-8" });
});

app.put(
  "/api/conversations/:id",
  bodyLimit({ maxSize: 20 * 1024 * 1024, onError: (c) => c.json({ error: "Conversation is larger than 20 MB." }, 413) }),
  async (c) => {
    const id = c.req.param("id");
    if (!CONVERSATION_ID_PATTERN.test(id)) return badRequest(c, "Invalid conversation id.");
    const header = c.req.header("X-Base-Version");
    if (header === undefined || (header !== "new" && !/^\d+$/.test(header))) {
      return badRequest(c, 'X-Base-Version must be "new" or the decimal updatedAt the save is based on.');
    }
    const base: BaseVersion = header === "new" ? { kind: "new" } : { kind: "version", updatedAt: header };
    const body: unknown = await c.req.json().catch(() => undefined);
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return badRequest(c, "Body must be a JSON object.");
    }
    const { id: bodyId, title, updatedAt } = body as Record<string, unknown>;
    if (bodyId !== id) return badRequest(c, "Body id does not match the URL id.");
    if (typeof title !== "string") return badRequest(c, "title must be a string.");
    if (typeof updatedAt !== "number") return badRequest(c, "updatedAt must be a number.");
    const outcome = await saveConversation(id, base, body);
    switch (outcome.kind) {
      case "written":
        return c.body(null, 204);
      case "conflict": {
        const error = outcome.currentUpdatedAt === null
          ? "This conversation was deleted in another tab or window."
          : "This conversation was changed in another tab or window.";
        return c.json<SaveConflict>({ error, currentUpdatedAt: outcome.currentUpdatedAt }, 409);
      }
    }
  },
);

app.delete("/api/conversations/:id", async (c) => {
  const id = c.req.param("id");
  if (!CONVERSATION_ID_PATTERN.test(id)) return badRequest(c, "Invalid conversation id.");
  await deleteConversation(id);
  return c.body(null, 204);
});

// Returns a readable problem with the request, or null when it is a valid CompleteRequest.
function completeRequestProblem(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return "Body must be a JSON object.";
  const { model, system, messages } = body as Record<string, unknown>;
  if (typeof model !== "string") return "model must be a model id string (see GET /api/health).";
  if (system !== undefined && typeof system !== "string") return "system must be a string.";
  if (!Array.isArray(messages) || messages.length === 0) return "messages must be a non-empty array.";
  for (const message of messages as unknown[]) {
    const { role, content } = (message ?? {}) as Record<string, unknown>;
    if (role !== "user" && role !== "assistant") return 'Each message role must be "user" or "assistant".';
    if (typeof content !== "string") return "Each message content must be a string.";
  }
  if ((messages.at(-1) as { role: string }).role !== "user") return "The last message must be from the user.";
  return null;
}

app.post("/api/complete", async (c) => {
  const body: unknown = await c.req.json().catch(() => undefined);
  const problem = completeRequestProblem(body);
  if (problem !== null) return badRequest(c, problem);
  const request = body as CompleteRequest;
  const route = routeModel(request.model);
  if (route.kind === "unknown_model") return badRequest(c, `Unknown model "${request.model}". Available models are listed in GET /api/health.`);
  // Aborted by the node server when the browser closes the connection.
  const signal = c.req.raw.signal;

  return streamSSE(c, async (stream) => {
    const send = (event: StreamEvent) => stream.writeSSE({ data: JSON.stringify(event) });
    const end = await completeAnswer(route, { system: request.system, messages: request.messages }, (text) => send({ type: "text", text }), signal);
    if (end.type !== "disconnected") await send(end);
  });
});

// ---------- Send to a coding agent ----------

const handoffLimit = bodyLimit({ maxSize: 10 * 1024 * 1024, onError: (c) => c.json({ error: "The document is larger than 10 MB." }, 413) });

// The fields both handoff routes share, or a readable problem.
async function handoffBody(c: Context): Promise<{ kind: "ok"; body: Record<string, unknown> } | { kind: "bad"; error: string }> {
  const body: unknown = await c.req.json().catch(() => undefined);
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { kind: "bad", error: "Body must be a JSON object." };
  const { directory, text } = body as Record<string, unknown>;
  if (typeof directory !== "string") return { kind: "bad", error: "directory must be a string." };
  if (typeof text !== "string" || text.trim() === "") return { kind: "bad", error: "text must be a non-empty string." };
  return { kind: "ok", body: body as Record<string, unknown> };
}

app.post("/api/handoff/file", handoffLimit, async (c) => {
  const parsed = await handoffBody(c);
  if (parsed.kind === "bad") return badRequest(c, parsed.error);
  const { directory, text, addToGitignore } = parsed.body as { directory: string; text: string; addToGitignore: unknown };
  if (typeof addToGitignore !== "boolean") return badRequest(c, "addToGitignore must be true or false.");
  const outcome = await writeHandoffFile(directory, text, addToGitignore);
  return outcome.kind === "done" ? c.json(outcome.result) : c.json({ error: outcome.error }, outcome.status);
});

app.post("/api/handoff/opencode", handoffLimit, async (c) => {
  const parsed = await handoffBody(c);
  if (parsed.kind === "bad") return badRequest(c, parsed.error);
  const { directory, text, mode, title } = parsed.body as { directory: string; text: string; mode: unknown; title: unknown };
  if (mode !== "context" && mode !== "start") return badRequest(c, 'mode must be "context" or "start".');
  if (typeof title !== "string") return badRequest(c, "title must be a string.");
  const outcome = await sendToOpencode(directory, text, mode, title);
  return outcome.kind === "done" ? c.json(outcome.result) : c.json({ error: outcome.error }, outcome.status);
});

// ---------- Project conversations ----------

app.post("/api/project/check", async (c) => {
  const body = (await c.req.json().catch(() => undefined)) as { directory?: unknown } | undefined;
  if (typeof body?.directory !== "string") return badRequest(c, "directory must be a string.");
  const folder = await projectFolder(body.directory);
  return folder.kind === "ok" ? c.json({ directory: folder.path }) : badRequest(c, folder.reason);
});

// Returns a readable problem with the request, or null when it is a valid AgentAnswerRequest.
function agentRequestProblem(body: unknown): string | null {
  if (typeof body !== "object" || body === null) return "Body must be a JSON object.";
  const { directory, model, title, prompt, context, previous, transcript } = body as Record<string, unknown>;
  if (typeof directory !== "string" || typeof model !== "string" || typeof title !== "string") return "directory, model and title must be strings.";
  if (typeof prompt !== "string" || prompt.trim() === "") return "prompt must be a non-empty string.";
  if (context !== undefined && typeof context !== "string") return "context must be a string.";
  if (previous !== null) {
    const { sessionId, userMessageId } = (previous ?? {}) as Record<string, unknown>;
    if (typeof sessionId !== "string" || typeof userMessageId !== "string") return "previous must be null or { sessionId, userMessageId }.";
  }
  if (!Array.isArray(transcript)) return "transcript must be an array.";
  for (const message of transcript as unknown[]) {
    const { role, content } = (message ?? {}) as Record<string, unknown>;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string") return "Each transcript message needs a role and a content string.";
  }
  return null;
}

app.post("/api/agent/answer", async (c) => {
  const body: unknown = await c.req.json().catch(() => undefined);
  const problem = agentRequestProblem(body);
  if (problem !== null) return badRequest(c, problem);
  const signal = c.req.raw.signal;
  return streamSSE(c, async (stream) => {
    await agentAnswer(body as AgentAnswerRequest, (event: AgentStreamEvent) => stream.writeSSE({ data: JSON.stringify(event) }), signal);
  });
});

app.post("/api/agent/work", handoffLimit, async (c) => {
  const parsed = await handoffBody(c);
  if (parsed.kind === "bad") return badRequest(c, parsed.error);
  const { directory, text, sessionId, userMessageId, title, agent, model } = parsed.body as { directory: string; text: string; sessionId: unknown; userMessageId: unknown; title: unknown; agent?: unknown; model?: unknown };
  if (typeof sessionId !== "string" || typeof userMessageId !== "string" || typeof title !== "string") return badRequest(c, "sessionId, userMessageId and title must be strings.");
  const outcome = await startWorkSession(directory, sessionId, userMessageId, title, text, agent === "claude-code" ? "claude-code" : "opencode", typeof model === "string" ? model : null);
  return outcome.kind === "done" ? c.json(outcome.result) : c.json({ error: outcome.error }, outcome.status);
});

app.post("/api/agent/rename", async (c) => {
  const body = (await c.req.json().catch(() => undefined)) as { sessionId?: unknown; title?: unknown } | undefined;
  if (typeof body?.sessionId !== "string" || typeof body.title !== "string" || body.title.trim() === "") return badRequest(c, "sessionId and title must be non-empty strings.");
  const outcome = await renameSession(body.sessionId, body.title);
  return outcome.kind === "done" ? c.json({ ok: true }) : c.json({ error: outcome.error }, outcome.status);
});

// ---------- Coding agents ask the tree (MCP) ----------

app.get("/api/events", (c) => {
  notePage(c.req.query("page"));
  return treeEvents(c);
});
mountMcp(app);

// ---------- The agent brings you in (explorations) ----------

function explorationReply(c: Context, changed: Changed) {
  switch (changed.kind) {
    case "changed":
      return c.json(changed.exploration);
    case "missing":
      return c.json({ error: "This exploration no longer exists." }, 404);
    case "refused":
      return c.json({ error: changed.reason }, 409);
  }
}

app.get("/api/explorations", async (c) => c.json(await listExplorations()));

app.post("/api/explorations/:id/send", bodyLimit({ maxSize: 2 * 1024 * 1024, onError: (c) => c.json({ error: "The decision is larger than 2 MB." }, 413) }), async (c) => {
  const body: unknown = await c.req.json().catch(() => undefined);
  const text = (body as { text?: unknown } | undefined)?.text;
  if (typeof text !== "string" || text.trim() === "") return badRequest(c, "text must be a non-empty string.");
  return explorationReply(c, await sendDecision(c.req.param("id"), text));
});

app.post("/api/explorations/:id/end", async (c) => explorationReply(c, await endExploration(c.req.param("id"), "person", "")));

// Serve the built web app when it exists, so `pnpm build && pnpm start` runs everything from here.
if (HAS_BUILT_APP) {
  app.use("*", serveStatic({ root: DIST_DIR }));
  app.get("*", async (c, next) => {
    if (c.req.path.startsWith("/api") || c.req.path === MCP_PATH) return next();
    return serveStatic({ root: DIST_DIR, path: "index.html" })(c, next);
  });
}

app.notFound((c) => c.json({ error: "Not found." }, 404));

await seedDemoSample();

function addressLine(url: string): string {
  switch (PAGE_SOURCE) {
    case "built":
      return `prompt-tree is running. Open ${url}`;
    case "vite":
      return `prompt-tree API: ${url} (open the page at the Local address Vite prints)`;
    case "none":
      return `prompt-tree API: ${url}. There is no built page yet: run pnpm build first, or use pnpm dev.`;
  }
}

function modeLine(): string {
  switch (MODE) {
    case "demo":
      return "Demo mode: recorded and sample answers, no key needed.";
    case "live":
      return `Models: ${ACTIVE_PROVIDERS.map((p) => `${p.label} (${p.modelNames.length} ${p.modelNames.length === 1 ? "model" : "models"})`).join(", ")}.`;
    case "no_key":
      return "No model provider is set up. Add an API key to .env (see .env.example) and restart, or run pnpm dev:demo to try recorded answers.";
  }
}

// Resolves with the address once the server listens. The prompt-tree command (cli.ts) prints its own
// start lines from it; a start from the repo prints the lines below.
export const listening = new Promise<{ url: string }>((resolve) => {
  serve({ fetch: app.fetch, hostname: "127.0.0.1", port: PORT }, (info) => {
    const url = `http://127.0.0.1:${info.port}`;
    if (LAUNCH === "repo") {
      console.log(addressLine(url));
      console.log(modeLine());
      console.log(`MCP for coding agents: ${url}${MCP_PATH}`);
    }
    resolve({ url });
  });
});
