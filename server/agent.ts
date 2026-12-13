// Project conversations: a coding agent (opencode or Claude Code) answers each turn in the project
// folder with read-only tools, and each branch is a session of the agent (see "Project conversations"
// at the end of shared/api.ts). Both agents follow one rule for where an answer goes (placeAnswer):
// a new session, the previous turn's session continued, or a fork of it at the previous turn.
// opencode, built from tested calls against opencode 2.5.1:
// - POST /api/session with `location.directory` and per-session `permissions` (an allow-list: deny
//   everything, then allow read, glob and grep; .env files denied). Never opencode's `plan` agent as the
//   guard: a shell command ran under it.
// - POST /api/session/:id/fork {before: <user message id>} copies the history before that message (no
//   model call, no tool run again). Message ids inside a fork are new.
// - POST /api/session/:id/prompt returns the new user message, whose id is the message id from then on.
// - Events on GET /api/event: the tool name is only on session.tool.input.started, the input on
//   session.tool.called, joined by `id`.
// Claude Code, built from tested `claude -p` runs (Claude Code 2.1.326):
// - every run gets --tools "Read,Grep,Glob" --permission-mode dontAsk --strict-mcp-config, because the
//   limits are not stored on the session: a resume without them has every tool.
// - --resume <id> continues a session; --resume <id> --fork-session --resume-session-at <uuid> copies
//   it up to that message into a new session. Message uuids are kept in a fork.
// - the transcript is ~/.claude/projects/<folder>/<id>.jsonl; its last `cost-state` line holds the
//   session's running cost, which a resumed or forked run's total_cost_usd includes.
// Sessions are never deleted here: they are the branches' state, and the person sees them in their agent.

import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentAnswerRequest, AgentSessionOrigin, AgentStreamEvent, AgentToolLine, ProjectAgent, ProjectAgentTarget, Usage, WorkSessionResult } from "../shared/api";
import { commandInFolder, OPENCODE_TARGET, projectFolder, shellQuote } from "./handoff";
import { MODE, MODELS } from "./model";
import { CLAUDE_CODE, failureMessage, runUsage, startClaude, textDelta, type ClaudeMessage, type ClaudeRun } from "./providers/claudecode";
import { addStepUsage, call, OPENCODE_URL, readEvents, transcriptPrompt, type OpencodeEvent } from "./providers/opencode";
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

const CLAUDE_MODELS = MODELS.filter((model) => model.provider === "claude-code").map((model) => model.id);

export const CLAUDE_TARGET: ProjectAgentTarget =
  MODE === "demo"
    ? { kind: "demo" }
    : CLAUDE_CODE.kind !== "ready"
      ? { kind: "not_configured", reason: CLAUDE_CODE.reason }
      : { kind: "ready", models: CLAUDE_MODELS };

// The agent that answers with a model: Claude Code for its models, opencode for every other.
function agentOf(model: string): ProjectAgent {
  return model.startsWith("claude-code:") ? "claude-code" : "opencode";
}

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

// Where a stored turn stands in its session: "tip" when nothing came after it (the session can be
// continued as it is), "inside" when more came after it (the session must be forked: opencode forks
// before the next user message `forkAt`; Claude Code forks at the turn's own message `forkAt`), or
// "missing" when the session or the message is gone. `cost` is Claude Code's running cost of the
// session so far (null for opencode, which reports cost per answer).
type After = { kind: "tip"; cost: number | null } | { kind: "inside"; forkAt: string; cost: number | null } | { kind: "missing" };

async function pointAfter(sessionId: string, userMessageId: string, signal: AbortSignal): Promise<After> {
  const ids = await userMessages(sessionId, signal);
  const at = ids === null ? -1 : ids.indexOf(userMessageId);
  if (ids === null || at < 0) return { kind: "missing" };
  const next = ids[at + 1];
  return next === undefined ? { kind: "tip", cost: null } : { kind: "inside", forkAt: next, cost: null };
}

async function forkOpencode(sessionId: string, after: After, title: string, signal: AbortSignal): Promise<string> {
  const body = after.kind === "inside" ? { before: after.forkAt } : {};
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

// The first message of a new session that gets the path as text first (no session to continue, or it is gone).
function firstText(request: AgentAnswerRequest): string {
  return request.transcript.length === 0 && !request.context
    ? request.prompt
    : transcriptPrompt({ system: request.context, messages: [...request.transcript, { role: "user", content: request.prompt }] });
}

// ---------- one rule for both agents ----------
//
// What an agent offers to place an answer. `pointAfter` says where a stored turn stands in its session,
// the other three start the answer and return what the agent needs to follow it.
type Backend<S> = {
  pointAfter: (sessionId: string, messageId: string, signal: AbortSignal) => Promise<After>;
  startNew: (request: AgentAnswerRequest, origin: "new" | "from_transcript" | "rebuilt", signal: AbortSignal) => Promise<S>;
  continueSession: (sessionId: string, after: After, request: AgentAnswerRequest, signal: AbortSignal) => Promise<S>;
  forkSession: (sessionId: string, after: Extract<After, { kind: "inside" }>, request: AgentAnswerRequest, signal: AbortSignal) => Promise<S>;
};

// Finds or makes the session for this answer and starts it: no previous session gives a new one; the
// previous turn at its session's tip continues it; otherwise the session is forked at that turn
// (a branch from an earlier turn, a second branch from the same turn, a retry). A session the agent no
// longer has gives a new session from the path's text. A previous turn of the other agent counts as none.
async function placeAnswer<S>(backend: Backend<S>, agent: ProjectAgent, request: AgentAnswerRequest, signal: AbortSignal): Promise<{ started: S; origin: AgentSessionOrigin }> {
  const previous = request.previous !== null && (request.previous.agent ?? "opencode") === agent ? request.previous : null;
  if (previous === null) {
    const origin = request.transcript.length === 0 ? "new" : "from_transcript";
    return { started: await backend.startNew(request, origin, signal), origin };
  }
  const placed = await withLock(previous.sessionId, async () => {
    const after = await backend.pointAfter(previous.sessionId, previous.userMessageId, signal);
    if (after.kind === "missing") return null;
    if (after.kind === "tip") return { started: await backend.continueSession(previous.sessionId, after, request, signal), origin: "continued" as const };
    return { started: await backend.forkSession(previous.sessionId, after, request, signal), origin: "forked" as const };
  });
  return placed ?? { started: await backend.startNew(request, "rebuilt", signal), origin: "rebuilt" };
}

// ---------- opencode sessions ----------

type OpencodeStarted = { sessionId: string; userMessageId: string };

const OPENCODE: Backend<OpencodeStarted> = {
  pointAfter: (sessionId, messageId, signal) => pointAfter(sessionId, messageId, signal),
  startNew: async (request, _origin, signal) => {
    const sessionId = await createSession(request.directory, request.model, request.title, signal);
    return { sessionId, userMessageId: await prompt(sessionId, firstText(request), signal) };
  },
  continueSession: async (sessionId, _after, request, signal) => ({ sessionId, userMessageId: await prompt(sessionId, messageText(request), signal) }),
  forkSession: async (sessionId, after, request, signal) => {
    const forked = await forkOpencode(sessionId, after, request.title, signal);
    return { sessionId: forked, userMessageId: await prompt(forked, messageText(request), signal) };
  },
};

// ---------- tool lines ----------

// A path as the person knows it: relative to the project folder when it is inside it.
function shownPath(path: string, directory: string): string {
  if (path === directory) return ".";
  return path.startsWith(`${directory}/`) ? path.slice(directory.length + 1) : path;
}

function toolText(name: string, input: Record<string, unknown>, directory: string): string {
  const raw = [input.path, input.filePath, input.file_path].find((v): v is string => typeof v === "string");
  const path = raw === undefined ? null : shownPath(raw, directory);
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
  if (agentOf(request.model) === "claude-code") return claudeAnswer(request, send, signal);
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
      const { started, origin } = await placeAnswer(OPENCODE, "opencode", { ...request, directory }, signal);
      sessionId = started.sessionId;
      await send({ type: "session", ...started, origin });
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
  // Claude Code sessions have no title prompt-tree can change (`claude -p` has no rename without a run).
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sessionId)) return { kind: "done" };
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
export async function startWorkSession(typedFolder: string, sessionId: string, userMessageId: string, title: string, text: string, agent: ProjectAgent, model: string | null): Promise<WorkOutcome> {
  if (agent === "claude-code") return startClaudeWorkSession(typedFolder, sessionId, userMessageId, title, text, model);
  if (AGENT_TARGET.kind !== "ready") return { kind: "refused", status: 400, error: AGENT_TARGET.kind === "demo" ? "Demo mode does not connect to opencode, so it cannot start a working session." : `opencode is not configured. ${AGENT_TARGET.reason}` };
  const folder = await projectFolder(typedFolder);
  if (folder.kind === "refused") return { kind: "refused", status: 400, error: folder.reason };
  const signal = AbortSignal.timeout(20000);
  try {
    const forked = await withLock(sessionId, async () => {
      const after = await pointAfter(sessionId, userMessageId, signal);
      if (after.kind === "missing") return null;
      const id = await forkOpencode(sessionId, after, title, signal);
      await call(`/api/session/${id}`, { method: "PATCH", signal, body: { permissions: [] } });
      return id;
    });
    if (forked === null) return { kind: "refused", status: 400, error: "The agent's session for that card no longer exists in opencode, so there is nothing to continue from." };
    await prompt(forked, `${WORK_PREFACE}\n\n${text}`, signal);
    return {
      kind: "done",
      result: { sessionId: forked, title, directory: folder.path, command: `opencode --server ${shellQuote(AGENT_TARGET.url ?? OPENCODE_URL)} --session ${shellQuote(forked)} ${shellQuote(folder.path)}`, agent: "opencode" },
    };
  } catch (err) {
    return { kind: "refused", status: 502, error: (err as Error).message };
  }
}

// ---------- Claude Code ----------

// The limits of every project run. Passed on every run, resumes and forks included, because Claude
// Code does not store them on the session. No settings files are read (so no hooks from the project's
// or the person's settings run), no MCP servers, no skills or commands; CLAUDE.md files still load,
// because they only add text. dontAsk denies whatever would need approval, such as a read outside the
// project folder.
const CLAUDE_PROJECT_LIMITS = ["--tools", "Read,Grep,Glob", "--permission-mode", "dontAsk", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands"];

function claudeEnv(): NodeJS.ProcessEnv {
  return { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
}

// Sessions with a continued run still going. Such a session's tip is moving, so another answer from
// the same turn forks it instead of continuing it.
const runningOn = new Set<string>();

// Claude Code keeps each session as `<projects dir>/<folder with every other character as ->/<id>.jsonl`.
// Long folder names are shortened differently, so other project folders are searched when the
// expected one does not hold the file.
async function transcriptLines(sessionId: string, directory: string): Promise<string[] | null> {
  if (CLAUDE_CODE.kind !== "ready" || !/^[0-9a-f-]{36}$/.test(sessionId)) return null;
  const root = CLAUDE_CODE.projectsDir;
  const name = `${sessionId}.jsonl`;
  const expected = join(root, directory.replace(/[^a-zA-Z0-9]/g, "-"), name);
  const text = await readFile(expected, "utf8").catch(async () => {
    for (const dir of await readdir(root).catch(() => [] as string[])) {
      const found = await readFile(join(root, dir, name), "utf8").catch(() => null);
      if (found !== null) return found;
    }
    return null;
  });
  return text === null ? null : text.split("\n");
}

// Where a stored turn (the uuid of its last assistant message) stands in its Claude Code session.
async function claudePointAfter(sessionId: string, uuid: string, directory: string): Promise<After> {
  const lines = await transcriptLines(sessionId, directory);
  if (lines === null) return { kind: "missing" };
  let found = false;
  let last: string | null = null;
  let cost: number | null = null;
  for (const line of lines) {
    if (line.trim() === "") continue;
    let entry: { type?: string; uuid?: string; isSidechain?: boolean; totalCostUSD?: number };
    try {
      entry = JSON.parse(line) as typeof entry;
    } catch {
      continue;
    }
    if ((entry.type === "user" || entry.type === "assistant") && !entry.isSidechain && entry.uuid) {
      last = entry.uuid;
      if (entry.uuid === uuid) found = true;
    }
    if (entry.type === "cost-state" && typeof entry.totalCostUSD === "number") cost = entry.totalCostUSD;
  }
  if (!found) return { kind: "missing" };
  return last === uuid && !runningOn.has(sessionId) ? { kind: "tip", cost } : { kind: "inside", forkAt: uuid, cost };
}

// One Claude Code run of a project answer, and what is learnt from its messages as they arrive.
type ClaudeStarted = { run: ClaudeRun; costBefore: number; continued: string | null };

// Follows one run: session events (the session id and the uuid of the latest assistant message, so a
// stopped answer still knows where it ends), tool lines from tool_use blocks, and text.
function claudeFollower(directory: string, send: (event: AgentStreamEvent) => Promise<void>) {
  const lines = new Map<string, AgentToolLine>();
  let wroteText = false;
  const follower = {
    origin: "new" as AgentSessionOrigin,
    onMessage: async (message: ClaudeMessage) => {
      if (message.parent_tool_use_id) return;
      const text = textDelta(message);
      if (text !== null) {
        if (text) wroteText = true;
        await send({ type: "text", text });
        return;
      }
      if (message.type === "stream_event" && message.event?.type === "content_block_start" && message.event.content_block?.type === "text" && wroteText) {
        await send({ type: "text", text: "\n\n" });
        return;
      }
      const content = Array.isArray(message.message?.content) ? message.message.content : [];
      if (message.type === "assistant" && message.session_id && message.uuid) {
        for (const block of content) {
          if (block?.type !== "tool_use" || !block.id) continue;
          const line: AgentToolLine = { id: block.id, text: toolText((block.name ?? "tool").toLowerCase(), block.input ?? {}, directory), status: "running" };
          lines.set(block.id, line);
          await send({ type: "tool", line });
        }
        await send({ type: "session", sessionId: message.session_id, userMessageId: message.uuid, origin: follower.origin });
      }
      if (message.type === "user") {
        for (const block of content) {
          const line = block?.type === "tool_result" && block.tool_use_id ? lines.get(block.tool_use_id) : undefined;
          if (!line || !block) continue;
          const said = (typeof block.content === "string" ? block.content : "").split(/(?<=\.)\s/)[0]!.slice(0, 140);
          const why = /permission|denied|not allowed/i.test(said) ? "refused" : "failed";
          const done: AgentToolLine = block.is_error ? { ...line, status: "failed", text: `${line.text} (${why}: ${said || "no reason given"})` } : { ...line, status: "done" };
          lines.set(line.id, done);
          await send({ type: "tool", line: done });
        }
      }
    },
  };
  return follower;
}

function claudeBackend(model: string, directory: string, follower: ReturnType<typeof claudeFollower>): Backend<ClaudeStarted> {
  const run = (extra: string[], request: AgentAnswerRequest, text: string, origin: AgentSessionOrigin) => {
    follower.origin = origin;
    return startClaude(["--model", model, ...CLAUDE_PROJECT_LIMITS, ...extra], request.directory, text, claudeEnv(), follower.onMessage);
  };
  return {
    pointAfter: (sessionId, uuid) => claudePointAfter(sessionId, uuid, directory),
    startNew: async (request, origin) => ({ run: run([], request, firstText(request), origin), costBefore: 0, continued: null }),
    continueSession: async (sessionId, after, request) => {
      // Marked under the session's lock, so a second answer from the same turn forks instead.
      runningOn.add(sessionId);
      return { run: run(["--resume", sessionId], request, messageText(request), "continued"), costBefore: after.kind === "missing" ? 0 : (after.cost ?? 0), continued: sessionId };
    },
    forkSession: async (sessionId, after, request) => ({
      run: run(["--resume", sessionId, "--fork-session", "--resume-session-at", after.forkAt], request, messageText(request), "forked"),
      costBefore: after.cost ?? 0,
      continued: null,
    }),
  };
}

async function claudeAnswer(request: AgentAnswerRequest, send: (event: AgentStreamEvent) => Promise<void>, signal: AbortSignal): Promise<void> {
  if (CLAUDE_TARGET.kind !== "ready") return send({ type: "error", message: `Claude Code cannot answer here. ${CLAUDE_TARGET.kind === "not_configured" ? CLAUDE_TARGET.reason : ""}` });
  if (!CLAUDE_TARGET.models.includes(request.model)) return send({ type: "error", message: `The model ${request.model} is not one of Claude Code's models here.` });
  const folder = await projectFolder(request.directory);
  if (folder.kind === "refused") return send({ type: "error", message: folder.reason });
  const directory = folder.path;
  const follower = claudeFollower(directory, send);
  let started: ClaudeStarted | null = null;
  const onAbort = () => started?.run.stop();
  signal.addEventListener("abort", onAbort);
  try {
    const placed = await placeAnswer(claudeBackend(request.model.slice("claude-code:".length), directory, follower), "claude-code", { ...request, directory }, signal);
    started = placed.started;
    if (signal.aborted) started.run.stop();
    const end = await started.run.done;
    if (signal.aborted) return;
    if (end.kind === "failed") return send({ type: "error", message: end.reason });
    const result = end.result;
    if (result.is_error || result.subtype !== "success") return send({ type: "error", message: failureMessage(result, end.limited) });
    // Claude Code reports the session's running cost, the parent's included, so this answer's cost is
    // the difference. With a Claude plan it is only an estimate at API prices, so none is shown.
    const total = typeof result.total_cost_usd === "number" ? result.total_cost_usd - started.costBefore : null;
    const cost = CLAUDE_CODE.kind === "ready" && CLAUDE_CODE.billed && total !== null && total >= 0 ? total : null;
    await send({ type: "done", outcome: result.stop_reason === "max_tokens" ? "cut_off" : "complete", usage: runUsage(result, cost) });
  } catch (err) {
    if (!signal.aborted) await send({ type: "error", message: err instanceof Error ? err.message : "Unexpected error while running Claude Code." });
  } finally {
    signal.removeEventListener("abort", onAbort);
    if (started?.continued) {
      const id = started.continued;
      void started.run.done.then(() => runningOn.delete(id));
    }
  }
}

// The fork gets the document as one message with the read-only limits still on (prompt-tree never runs
// Claude Code with write tools); the person then resumes the fork in a terminal, where their own
// Claude Code settings and permission prompts apply.
export const CLAUDE_WORK_PREFACE =
  "This conversation now becomes a working session. The person will resume it in their terminal, where you will have your normal tools and can edit and create files and run commands in this project, with their approval. Read the plan below and reply with a short list of the first steps you will take. Do not start yet, and do not say you cannot edit files.";

// `model`: the model of the card's turn when Claude Code still offers it, otherwise its first model.
async function startClaudeWorkSession(typedFolder: string, sessionId: string, uuid: string, title: string, text: string, preferred: string | null): Promise<WorkOutcome> {
  if (CLAUDE_TARGET.kind !== "ready") return { kind: "refused", status: 400, error: CLAUDE_TARGET.kind === "demo" ? "Demo mode does not run Claude Code, so it cannot start a working session." : `Claude Code is not set up. ${CLAUDE_TARGET.reason}` };
  const folder = await projectFolder(typedFolder);
  if (folder.kind === "refused") return { kind: "refused", status: 400, error: folder.reason };
  const model = (preferred !== null && CLAUDE_TARGET.models.includes(preferred) ? preferred : CLAUDE_TARGET.models[0]!).slice("claude-code:".length);
  try {
    const run = await withLock(sessionId, async () => {
      const after = await claudePointAfter(sessionId, uuid, folder.path);
      if (after.kind === "missing") return null;
      return startClaude(["--model", model, ...CLAUDE_PROJECT_LIMITS, "--resume", sessionId, "--fork-session", "--resume-session-at", uuid], folder.path, `${CLAUDE_WORK_PREFACE}\n\n${text}`, claudeEnv(), async () => undefined);
    });
    if (run === null) return { kind: "refused", status: 400, error: "Claude Code no longer has the session for that card, so there is nothing to continue from." };
    const timer = setTimeout(() => run.stop(), 120000);
    const end = await run.done.finally(() => clearTimeout(timer));
    if (end.kind === "failed") return { kind: "refused", status: 502, error: end.reason };
    if (end.result.is_error || !end.result.session_id) return { kind: "refused", status: 502, error: failureMessage(end.result, end.limited) };
    const forked = end.result.session_id;
    return { kind: "done", result: { sessionId: forked, title, directory: folder.path, command: commandInFolder(folder.path, `claude --resume ${shellQuote(forked)}`), agent: "claude-code" } };
  } catch (err) {
    return { kind: "refused", status: 502, error: (err as Error).message };
  }
}
