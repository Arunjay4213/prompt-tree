// Project conversations: a coding agent (opencode) answers each turn in the project folder with
// read-only tools, and each branch is a session of the agent (see "Project conversations" at the end of
// shared/api.ts). Built from tested calls against opencode 2.5.1:
// - POST /api/session with `location.directory` and per-session `permissions` (an allow-list: deny
//   everything, then allow read, glob and grep; .env files denied). Never opencode's `plan` agent as the
//   guard: a shell command ran under it.
// - POST /api/session/:id/fork {before: <user message id>} copies the history before that message (no
//   model call, no tool run again). Message ids inside a fork are new.
// - POST /api/session/:id/prompt returns the new user message, whose id is the message id from then on.
// - Events on GET /api/event: the tool name is only on session.tool.input.started, the input on
//   session.tool.called, joined by `id`.
// Sessions are never deleted here: they are the branches' state, and the person sees them in opencode.

import type { AgentAnswerRequest, AgentSessionOrigin, AgentStreamEvent, AgentToolLine, ProjectAgentTarget, Usage, WorkSessionResult } from "../shared/api";
import { OPENCODE_TARGET, projectFolder, shellQuote } from "./handoff";
import { MODE, MODELS } from "./model";
import { addStepUsage, call, readEvents, transcriptPrompt, type OpencodeEvent } from "./providers/opencode";
import { demoAgentAnswer } from "./demo/agent";

// The read-only rules of every planning session. The last matching rule wins.
// Outside the project folder: opencode's build agent allows its own temp folder (/tmp/opencode, its
// prompt calls it "approved for external access"), but these session rules come after the agent's,
// so the first rule already refuses it. The last rule says so explicitly and stays last, so no
// allow added above it can open another folder. A glob or grep pattern that names an outside path
// ("/tmp/x/*", "../x/*") passes the check, because only the search folder is checked, but it can
// find nothing: opencode applies the pattern to files under the search folder, the project folder.
export const READ_ONLY_RULES = [
  { action: "*", resource: "*", effect: "deny" },
  { action: "read", resource: "*", effect: "allow" },
  { action: "glob", resource: "*", effect: "allow" },
  { action: "grep", resource: "*", effect: "allow" },
  { action: "read", resource: "*.env", effect: "deny" },
  { action: "read", resource: "*.env.*", effect: "deny" },
  { action: "external_directory", resource: "*", effect: "deny" },
];

const OPENCODE_MODELS = MODELS.filter((model) => model.provider === "opencode").map((model) => model.id);

export const AGENT_TARGET: ProjectAgentTarget =
  MODE === "demo"
    ? { kind: "demo" }
    : OPENCODE_TARGET.kind === "not_configured"
      ? { kind: "not_configured", reason: OPENCODE_TARGET.reason }
      : OPENCODE_MODELS.length === 0
        ? { kind: "not_configured", reason: `opencode at ${OPENCODE_TARGET.url} offered no model at startup. Check OPENCODE_MODELS and restart prompt-tree.` }
        : { kind: "ready", url: OPENCODE_TARGET.url, models: OPENCODE_MODELS };

// ---------- one lock per session ----------
//
// Deciding whether to continue a session or fork it, and posting the prompt, happen under the
// session's lock. So when two branches answer from the same turn at once, the first one posts its
// message into the session and the second one sees that message and forks before it.
const locks = new Map<string, Promise<unknown>>();

async function withLock<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
  const before = locks.get(sessionId) ?? Promise.resolve();
  const run = before.then(work, work);
  const settled = run.catch(() => undefined);
  locks.set(sessionId, settled);
  void settled.then(() => {
    if (locks.get(sessionId) === settled) locks.delete(sessionId);
  });
  return run;
}

// ---------- sessions ----------

type Created = { data: { id: string } };

async function createSession(directory: string, model: string, title: string, signal: AbortSignal): Promise<string> {
  const name = model.slice(model.indexOf(":") + 1);
  const slash = name.indexOf("/");
  const created = (await (await call("/api/session", {
    method: "POST",
    signal,
    body: {
      title,
      agent: "build",
      model: { providerID: name.slice(0, slash), id: name.slice(slash + 1) },
      location: { directory },
      permissions: READ_ONLY_RULES,
    },
  })).json()) as Created;
  return created.data.id;
}

// The session's user message ids, oldest first, or null when opencode does not know the session.
// opencode pages at most 200 messages; later pages follow the cursor.
const PAGE = 200;

async function userMessages(sessionId: string, signal: AbortSignal): Promise<string[] | null> {
  try {
    const ids: string[] = [];
    let query = `type=user&order=asc&limit=${PAGE}`;
    for (;;) {
      const listed = (await (await call(`/api/session/${sessionId}/message?${query}`, { signal })).json()) as { data: { id: string }[]; cursor?: { next?: string } };
      ids.push(...listed.data.map((message) => message.id));
      if (listed.data.length < PAGE || !listed.cursor?.next) return ids;
      query = `type=user&limit=${PAGE}&cursor=${encodeURIComponent(listed.cursor.next)}`;
    }
  } catch (err) {
    if (err instanceof Error && /HTTP 404/.test(err.message)) return null;
    throw err;
  }
}

// The point after a user message in a session: "tip" when nothing came after it (the session can be
// prompted as it is), "before" a later user message (the session must be forked before it), or
// "missing" when the session or the message is gone.
type After = { kind: "tip" } | { kind: "before"; messageId: string } | { kind: "missing" };

async function pointAfter(sessionId: string, userMessageId: string, signal: AbortSignal): Promise<After> {
  const ids = await userMessages(sessionId, signal);
  const at = ids === null ? -1 : ids.indexOf(userMessageId);
  if (ids === null || at < 0) return { kind: "missing" };
  const next = ids[at + 1];
  return next === undefined ? { kind: "tip" } : { kind: "before", messageId: next };
}

async function forkSession(sessionId: string, after: After, title: string, signal: AbortSignal): Promise<string> {
  const body = after.kind === "before" ? { before: after.messageId } : {};
  const forked = (await (await call(`/api/session/${sessionId}/fork`, { method: "POST", signal, body })).json()) as Created;
  // Forks all get the parent's title with "(fork #1)", so each one is renamed.
  await call(`/api/session/${forked.data.id}`, { method: "PATCH", signal, body: { title } });
  return forked.data.id;
}

async function prompt(sessionId: string, text: string, signal: AbortSignal): Promise<string> {
  const posted = (await (await call(`/api/session/${sessionId}/prompt`, { method: "POST", signal, body: { text } })).json()) as { data: { id: string } };
  return posted.data.id;
}

// The new message with the card's goal, summary start and pins in front of it, clearly marked.
function messageText(request: AgentAnswerRequest): string {
  if (!request.context) return request.prompt;
  return `<prompt-tree-context>\nThe person attached this to the message below in prompt-tree (their goal, a summary the branch starts from, or items pinned from other branches). Use it; do not mention this wrapper.\n\n${request.context}\n</prompt-tree-context>\n\n${request.prompt}`;
}

// A new session that gets the path as text first (no session to continue, or it is gone).
async function sessionFromText(request: AgentAnswerRequest, origin: AgentSessionOrigin, signal: AbortSignal) {
  const sessionId = await createSession(request.directory, request.model, request.title, signal);
  const text = request.transcript.length === 0 && !request.context
    ? request.prompt
    : transcriptPrompt({ system: request.context, messages: [...request.transcript, { role: "user", content: request.prompt }] });
  return { sessionId, userMessageId: await prompt(sessionId, text, signal), origin };
}

// Finds or makes the session for this answer and posts the new message into it.
async function startAnswer(request: AgentAnswerRequest, signal: AbortSignal): Promise<{ sessionId: string; userMessageId: string; origin: AgentSessionOrigin }> {
  const previous = request.previous;
  if (previous === null) return sessionFromText(request, request.transcript.length === 0 ? "new" : "from_transcript", signal);
  const placed = await withLock(previous.sessionId, async () => {
    const after = await pointAfter(previous.sessionId, previous.userMessageId, signal);
    if (after.kind === "missing") return null;
    if (after.kind === "tip") {
      return { sessionId: previous.sessionId, userMessageId: await prompt(previous.sessionId, messageText(request), signal), origin: "continued" as const };
    }
    const sessionId = await forkSession(previous.sessionId, after, request.title, signal);
    return { sessionId, userMessageId: await prompt(sessionId, messageText(request), signal), origin: "forked" as const };
  });
  return placed ?? sessionFromText(request, "rebuilt", signal);
}

// ---------- tool lines ----------

// A path as the person knows it: relative to the project folder when it is inside it.
function shownPath(path: string, directory: string): string {
  if (path === directory) return ".";
  return path.startsWith(`${directory}/`) ? path.slice(directory.length + 1) : path;
}

function toolText(name: string, input: Record<string, unknown>, directory: string): string {
  const path = typeof input.path === "string" ? shownPath(input.path, directory) : typeof input.filePath === "string" ? shownPath(input.filePath, directory) : null;
  const pattern = typeof input.pattern === "string" ? input.pattern : null;
  const where = path !== null && path !== "." ? ` in ${path}` : "";
  switch (name) {
    case "read":
      return path === "." ? "listed the project folder" : `read ${path ?? "a file"}`;
    case "grep":
      return `searched for ${pattern ?? "text"}${where}`;
    case "glob":
      return `listed ${pattern ?? "files"}${where}`;
    default:
      return path !== null ? `${name} ${path}` : name;
  }
}

function failureText(error: { type?: string; message?: string } | undefined): string {
  if (error?.type === "permission.rejected") {
    const what = error.message?.replace(/^Permission denied: /, "") ?? "not allowed";
    return `refused: ${what === "external_directory" ? "outside the project folder" : what}`;
  }
  return `failed: ${error?.message ?? "no reason given"}`;
}

type ToolEventData = {
  sessionID?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  error?: { type?: string; message?: string };
  delta?: string;
  finish?: string;
  reason?: string;
};

// ---------- answering ----------

const EVENT_TYPES = [
  "session.text.started",
  "session.text.delta",
  "session.tool.input.started",
  "session.tool.called",
  "session.tool.success",
  "session.tool.failed",
  "session.step.ended",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
];

// Answers one turn. Sends the session event first, then tool lines and text as they come, and
// ends with exactly one "done" or "error" event (unless the browser went away).
export async function agentAnswer(request: AgentAnswerRequest, send: (event: AgentStreamEvent) => Promise<void>, signal: AbortSignal): Promise<void> {
  if (AGENT_TARGET.kind === "demo") return demoAgentAnswer(request, send, signal);
  if (AGENT_TARGET.kind === "not_configured") return send({ type: "error", message: `No coding agent is set up for project conversations. ${AGENT_TARGET.reason}` });
  if (!AGENT_TARGET.models.includes(request.model)) return send({ type: "error", message: `The model ${request.model} is not one of opencode's models here.` });
  const folder = await projectFolder(request.directory);
  if (folder.kind === "refused") return send({ type: "error", message: folder.reason });
  const directory = folder.path;
  let sessionId: string | null = null;
  try {
    const stream = await call(`/api/event?${EVENT_TYPES.map((t) => `types=${t}`).join("&")}`, { signal });
    const events = readEvents(stream.body as ReadableStream<Uint8Array>);
    if ((await events.next()).value?.type !== "server.connected") throw new Error("The opencode event stream did not start.");
    try {
      const started = await startAnswer({ ...request, directory }, signal);
      sessionId = started.sessionId;
      await send({ type: "session", ...started });
      const end = await followAnswer(events, started.sessionId, directory, send);
      if (!signal.aborted) await send(end);
    } finally {
      void events.return(undefined);
    }
  } catch (err) {
    if (signal.aborted) return;
    if (err instanceof SyntaxError) return send({ type: "error", message: "opencode sent an event that could not be read." });
    await send({ type: "error", message: err instanceof Error ? err.message : "Unexpected error while talking to opencode." });
  } finally {
    // Stopped by the person: stop the agent too. The session is kept.
    if (signal.aborted && sessionId !== null) {
      await call(`/api/session/${sessionId}/interrupt`, { method: "POST", signal: AbortSignal.timeout(5000) }).catch(() => undefined);
    }
  }
}

async function followAnswer(
  events: AsyncGenerator<OpencodeEvent>,
  sessionId: string,
  directory: string,
  send: (event: AgentStreamEvent) => Promise<void>,
): Promise<Extract<AgentStreamEvent, { type: "done" | "error" }>> {
  const names = new Map<string, string>();
  const lines = new Map<string, AgentToolLine>();
  let usage: Usage | undefined;
  let cutOff = false;
  // Text blocks of separate model steps (before and after a tool call) are separate paragraphs.
  let wroteText = false;
  for await (const event of events) {
    const data = event.data as ToolEventData | undefined;
    if (data?.sessionID !== sessionId) continue;
    switch (event.type) {
      case "session.text.started":
        if (wroteText) await send({ type: "text", text: "\n\n" });
        break;
      case "session.text.delta":
        if (data.delta) wroteText = true;
        await send({ type: "text", text: data.delta ?? "" });
        break;
      case "session.tool.input.started":
        if (data.id) names.set(data.id, data.name ?? "tool");
        break;
      case "session.tool.called": {
        if (!data.id) break;
        const line: AgentToolLine = { id: data.id, text: toolText(names.get(data.id) ?? "tool", data.input ?? {}, directory), status: "running" };
        lines.set(data.id, line);
        await send({ type: "tool", line });
        break;
      }
      case "session.tool.success":
      case "session.tool.failed": {
        const line = data.id ? lines.get(data.id) : undefined;
        if (!line) break;
        const done: AgentToolLine = event.type === "session.tool.success"
          ? { ...line, status: "done" }
          : { ...line, status: "failed", text: `${line.text} (${failureText(data.error)})` };
        lines.set(line.id, done);
        await send({ type: "tool", line: done });
        break;
      }
      case "session.step.ended":
        usage = addStepUsage(usage, event.data as NonNullable<OpencodeEvent["data"]>);
        if (data.finish === "length") cutOff = true;
        break;
      case "session.execution.succeeded":
        return { type: "done", outcome: cutOff ? "cut_off" : "complete", usage };
      case "session.execution.failed":
        return { type: "error", message: `opencode could not answer: ${data.error?.message ?? "no reason given"}` };
      case "session.execution.interrupted":
        return { type: "error", message: `opencode stopped the answer (${data.reason ?? "no reason given"}).` };
    }
  }
  return { type: "error", message: "The connection to opencode was lost before the answer finished." };
}

// ---------- plan to work ----------

// The earlier answers of the session say its tools are read-only, and a model follows its own earlier
// words, so the plan starts with this line.
export const WORK_PREFACE =
  "This is now a working session. The read-only limits of the planning conversation above are lifted: you can now edit and create files and run commands in this project with your normal tools. Carry out the plan below.";

export type WorkOutcome = { kind: "done"; result: WorkSessionResult } | { kind: "refused"; status: 400 | 502; error: string };

// Moving a card (split off, merge into its parent) changes its place, so the session of its last
// answered turn gets the card's new title. One PATCH; in demo mode there is no session to rename.
export async function renameSession(sessionId: string, title: string): Promise<{ kind: "done" } | { kind: "refused"; status: 400 | 502; error: string }> {
  if (AGENT_TARGET.kind === "demo") return { kind: "done" };
  if (AGENT_TARGET.kind !== "ready") return { kind: "refused", status: 400, error: `opencode is not configured. ${AGENT_TARGET.reason}` };
  try {
    await call(`/api/session/${encodeURIComponent(sessionId)}`, { method: "PATCH", signal: AbortSignal.timeout(10000), body: { title } });
    return { kind: "done" };
  } catch (err) {
    return { kind: "refused", status: 502, error: `opencode did not rename the session: ${err instanceof Error ? err.message : String(err)}` };
  }
}

// Forks the planning session at the given turn, lifts the read-only rules on the fork only, and sends
// it the plan. The agent starts working at once; the person follows it in opencode.
export async function startWorkSession(typedFolder: string, sessionId: string, userMessageId: string, title: string, text: string): Promise<WorkOutcome> {
  if (AGENT_TARGET.kind !== "ready") return { kind: "refused", status: 400, error: AGENT_TARGET.kind === "demo" ? "Demo mode does not connect to opencode, so it cannot start a working session." : `opencode is not configured. ${AGENT_TARGET.reason}` };
  const folder = await projectFolder(typedFolder);
  if (folder.kind === "refused") return { kind: "refused", status: 400, error: folder.reason };
  const signal = AbortSignal.timeout(20000);
  try {
    const forked = await withLock(sessionId, async () => {
      const after = await pointAfter(sessionId, userMessageId, signal);
      if (after.kind === "missing") return null;
      const id = await forkSession(sessionId, after, title, signal);
      await call(`/api/session/${id}`, { method: "PATCH", signal, body: { permissions: [] } });
      return id;
    });
    if (forked === null) return { kind: "refused", status: 400, error: "The agent's session for that card no longer exists in opencode, so there is nothing to continue from." };
    await prompt(forked, `${WORK_PREFACE}\n\n${text}`, signal);
    return {
      kind: "done",
      result: { sessionId: forked, title, directory: folder.path, command: `opencode --server ${AGENT_TARGET.url} --session ${forked} ${shellQuote(folder.path)}` },
    };
  } catch (err) {
    return { kind: "refused", status: 502, error: (err as Error).message };
  }
}
