// Claude Code provider: answers come from the person's own installed `claude` command, logged in with
// their own Claude plan or key. prompt-tree never sees the login: it runs the unmodified `claude`
// program (`claude -p --output-format stream-json`) and reads what it prints. Checked against
// Claude Code 2.1.326 and https://code.claude.com/docs/en/headless and /cli-reference.
//
// Why the CLI and not the Agent SDK: the SDK starts its own bundled copy of the same program, which
// would add a large dependency to a package that ships none, and the person's own `claude` is the one
// they logged in to. Everything needed is in the CLI: session ids, --resume, --fork-session,
// --resume-session-at (fork at an earlier message; in the SDK as `resumeSessionAt`), --tools.
//
// Active when `claude auth status` says logged in at startup. No setting is needed.
// Models: the list Claude Code itself offers (the `initialize` control request, which makes no model
// call), otherwise the aliases the CLI always accepts.
//
// Each plain completion is stateless: one `claude -p` process per answer, with no tools at all
// (`--tools ""`), no MCP servers (`--strict-mcp-config`), no settings files (so no hooks and no
// permission rules from them: `--setting-sources ""`), no skills or commands, no CLAUDE.md and no
// auto memory (environment variables), prompt-tree's own plain system prompt in place of Claude Code's,
// in an empty folder outside any project, and nothing saved (`--no-session-persistence`).
// Not using `--bare`: bare mode ignores the person's claude.ai login and needs an API key.

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { ClaudeCodeNote, Usage } from "../../shared/api";
import { findClaude, spawnClaude, type ClaudeCommand } from "./claudecommand";
import type { AnswerEnd, OnText, Provider, ProviderRequest } from "./common";
import { transcriptPrompt } from "./opencode";

// How to start claude, found once at startup (see claudecommand.ts).
let CLAUDE: ClaudeCommand = { kind: "missing", reason: "Claude Code was not looked for." };

// Plain answers run here: an empty folder outside the home folder and any repository.
const PLAIN_DIR = join(tmpdir(), "prompt-tree-claude-code");

const PLAIN_SYSTEM =
  "You are a helpful, knowledgeable assistant in a chat app. Answer the user's message directly and clearly, in Markdown when it helps. You have no tools and no access to files, a shell or the web, so do not offer to use them.";

// The limits of a plain answer, also used to read the model list.
const PLAIN_LIMITS = ["--tools", "", "--strict-mcp-config", "--setting-sources", "", "--disable-slash-commands", "--permission-mode", "dontAsk", "--no-session-persistence"];

// Whether the person's Claude Code can answer, found once at startup.
// ready:     logged in; `billed` is true when the login is an API key (then the cost Claude Code
//            reports is what the person pays), false for a Claude plan (the reported cost is only
//            an estimate at API prices, so prompt-tree shows none). `projectsDir` is where Claude
//            Code keeps session transcripts.
// not_checked: not looked for (demo mode started from the repo never looks).
// off:       turned off with PROMPT_TREE_CLAUDE_CODE=off.
// not_found: no `claude` command on the PATH.
// logged_out / failed: the command is there but cannot answer; `reason` says what to do.
export type ClaudeCodeStatus =
  | { kind: "ready"; billed: boolean; projectsDir: string; models: string[] }
  | { kind: "not_checked"; reason: string }
  | { kind: "off"; reason: string }
  | { kind: "not_found"; reason: string }
  | { kind: "logged_out"; reason: string }
  | { kind: "failed"; reason: string };

// The aliases every Claude Code accepts for --model (cli-reference), used when the list cannot be read.
const ALIASES = ["opus", "sonnet", "haiku"];

// The default model when Claude Code is the first provider (the owner's choice): the opus alias. It is
// offered first, so every fallback that takes the first model agrees with it (a fresh browser, the start
// box, Combine, the table, ask_in_branch, a project agent, a working session). Always offered, because
// the CLI always accepts the alias.
export const CLAUDE_DEFAULT = "opus";

function defaultFirst(models: string[]): string[] {
  return [CLAUDE_DEFAULT, ...models.filter((m) => m !== CLAUDE_DEFAULT)];
}

// Runs a short `claude` command and returns its output. Rejects when it cannot start or times out.
function runShort(args: string[], input: string | null, until: ((stdout: string) => boolean) | null, timeoutMs: number): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawnClaude(CLAUDE, args, PLAIN_DIR, plainEnv());
    } catch (err) {
      reject(err);
      return;
    }
    let stdout = "";
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout });
    };
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      if (!settled) {
        settled = true;
        reject(new Error(`claude did not answer within ${timeoutMs / 1000} seconds`));
      }
    }, timeoutMs);
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (until?.(stdout)) {
        child.kill("SIGTERM");
        finish(0);
      }
    });
    child.stderr.resume();
    child.on("close", finish);
    if (input !== null) child.stdin.write(input);
    if (until === null) child.stdin.end();
  });
}

// The models Claude Code offers this login, from the `initialize` control request (no model call).
async function listModels(): Promise<string[]> {
  try {
    const request = `${JSON.stringify({ type: "control_request", request_id: "models", request: { subtype: "initialize" } })}\n`;
    const found = await runShort(
      ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", ...PLAIN_LIMITS],
      request,
      (out) => out.includes('"control_response"'),
      20000,
    );
    for (const line of found.stdout.split("\n")) {
      if (!line.includes('"control_response"')) continue;
      const parsed = JSON.parse(line) as { response?: { response?: { models?: { value?: string; displayName?: string }[] } } };
      const listed = (parsed.response?.response?.models ?? []).map((m) => m.value).filter((v): v is string => typeof v === "string" && v !== "default");
      if (listed.length > 0) return defaultFirst(listed);
      break;
    }
  } catch (err) {
    console.warn(`Could not read Claude Code's model list (${(err as Error).message}); offering ${ALIASES.join(", ")}.`);
  }
  return ALIASES;
}

async function findStatus(): Promise<ClaudeCodeStatus> {
  if (process.env.PROMPT_TREE_CLAUDE_CODE === "off") return { kind: "off", reason: "Claude Code is turned off with PROMPT_TREE_CLAUDE_CODE=off." };
  mkdirSync(PLAIN_DIR, { recursive: true });
  CLAUDE = findClaude();
  if (CLAUDE.kind === "missing") return { kind: "not_found", reason: "Claude Code was not found. Install it and run claude once to log in, then restart prompt-tree." };
  if (CLAUDE.kind === "unusable") return { kind: "failed", reason: CLAUDE.reason };
  let status: { code: number | null; stdout: string };
  try {
    status = await runShort(["auth", "status"], null, null, 15000);
  } catch (err) {
    return { kind: "failed", reason: `${CLAUDE.path} could not be started (${(err as Error).message}).` };
  }
  let auth: { loggedIn?: boolean; authMethod?: string; projectsDirectory?: string; configDirectory?: string } = {};
  try {
    auth = JSON.parse(status.stdout) as typeof auth;
  } catch {
    return { kind: "failed", reason: "claude auth status did not print JSON. Update Claude Code (claude update)." };
  }
  if (status.code !== 0 || !auth.loggedIn) return { kind: "logged_out", reason: "Claude Code is not logged in. Run claude in a terminal and log in, then restart prompt-tree." };
  const projectsDir = auth.projectsDirectory ?? join(auth.configDirectory ?? join(homedir(), ".claude"), "projects");
  const billed = auth.authMethod === "api_key" || auth.authMethod === "api_key_helper";
  return { kind: "ready", billed, projectsDir, models: await listModels() };
}

// Found once, by the prompt-tree command's start check or by loadClaudeCode before the server starts,
// whichever asks first; a start from the repo in demo mode never looks.
export let CLAUDE_CODE: ClaudeCodeStatus = { kind: "not_checked", reason: "Demo mode does not use Claude Code." };
let checking: Promise<ClaudeCodeStatus> | null = null;

export function checkClaudeCode(): Promise<ClaudeCodeStatus> {
  checking ??= findStatus().then((status) => (CLAUDE_CODE = status));
  return checking;
}

// What the model picker says when Claude Code was looked for and cannot answer (see Health.claudeCode).
export function claudeCodeNote(): ClaudeCodeNote | undefined {
  switch (CLAUDE_CODE.kind) {
    case "not_found":
    case "logged_out":
    case "failed":
      return { kind: CLAUDE_CODE.kind, reason: CLAUDE_CODE.reason };
    case "ready":
    case "not_checked":
    case "off":
      return undefined;
  }
}

// ---------- running one answer ----------

function plainEnv(): NodeJS.ProcessEnv {
  return { ...process.env, CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1", CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" };
}

// The parts of Claude Code's stream-json messages that are read here.
export type ClaudeMessage = {
  type: string;
  subtype?: string;
  session_id?: string;
  uuid?: string;
  parent_tool_use_id?: string | null;
  event?: { type?: string; content_block?: { type?: string }; delta?: { type?: string; text?: string } };
  message?: { content?: ({ type: string; id?: string; name?: string; input?: Record<string, unknown>; tool_use_id?: string; is_error?: boolean; content?: unknown } | undefined)[] | string };
  is_error?: boolean;
  result?: string;
  errors?: string[];
  stop_reason?: string | null;
  total_cost_usd?: number;
  usage?: { input_tokens?: number; output_tokens?: number; cache_creation_input_tokens?: number; cache_read_input_tokens?: number };
  rate_limit_info?: { status?: string; resetsAt?: number; rateLimitType?: string };
};

export type ClaudeRun = {
  // Resolves with the result message, or an error text when the process ended without one.
  done: Promise<{ kind: "result"; result: ClaudeMessage; limited: ClaudeMessage["rate_limit_info"] | null } | { kind: "failed"; reason: string }>;
  stop: () => void;
};

// Starts `claude` with the prompt on its standard input and hands every printed message to `onMessage`
// in order. Stopping sends SIGINT first (Claude Code then ends the turn cleanly), then SIGTERM.
export function startClaude(args: string[], cwd: string, prompt: string, env: NodeJS.ProcessEnv, onMessage: (message: ClaudeMessage) => Promise<void>): ClaudeRun {
  const child = spawnClaude(CLAUDE, ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", ...args], cwd, env);
  let stderr = "";
  let limited: ClaudeMessage["rate_limit_info"] | null = null;
  let result: ClaudeMessage | null = null;
  let chain = Promise.resolve();
  let buffer = "";
  child.stderr.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString("utf8")).slice(-2000);
  });
  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    let end = buffer.indexOf("\n");
    while (end >= 0) {
      const line = buffer.slice(0, end).trim();
      buffer = buffer.slice(end + 1);
      end = buffer.indexOf("\n");
      if (line === "") continue;
      let message: ClaudeMessage;
      try {
        message = JSON.parse(line) as ClaudeMessage;
      } catch {
        continue;
      }
      if (message.type === "result") result = message;
      if (message.type === "rate_limit_event" && message.rate_limit_info?.status === "rejected") limited = message.rate_limit_info;
      chain = chain.then(() => onMessage(message)).catch(() => undefined);
    }
  });
  const done = new Promise<Awaited<ClaudeRun["done"]>>((resolve) => {
    child.on("error", (err) => resolve({ kind: "failed", reason: `claude could not start: ${err.message}` }));
    child.on("close", (code) => {
      void chain.then(() => {
        if (result !== null) resolve({ kind: "result", result, limited });
        else resolve({ kind: "failed", reason: `Claude Code stopped without an answer (exit code ${code ?? "none"})${stderr.trim() ? `: ${stderr.trim().split("\n").slice(-3).join(" ")}` : "."}` });
      });
    });
  });
  child.stdin.on("error", () => undefined);
  child.stdin.end(prompt);
  let stopping = false;
  return {
    done,
    stop: () => {
      if (stopping || child.exitCode !== null) return;
      stopping = true;
      child.kill("SIGINT");
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGTERM");
      }, 3000).unref();
    },
  };
}

// Tokens of one run (Claude Code's `usage` is per run, not cumulative). Input counts uncached input
// plus cache writes and reads. `costUsd` is passed in, because the reported cost is cumulative.
export function runUsage(result: ClaudeMessage, costUsd: number | null): Usage | undefined {
  const u = result.usage;
  if (!u) return undefined;
  return { inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0), outputTokens: u.output_tokens ?? 0, costUsd };
}

// The message to show when a run failed: Claude Code's own words (a usage limit, a login problem).
export function failureMessage(result: ClaudeMessage, limited: ClaudeMessage["rate_limit_info"] | null): string {
  const said = [result.result, ...(result.errors ?? [])].filter((t): t is string => typeof t === "string" && t.trim() !== "").join(" ");
  const resets = limited?.resetsAt ? ` It resets at ${new Date(limited.resetsAt * 1000).toLocaleString()}.` : "";
  if (limited) return `Your Claude plan's usage limit was reached${said ? `: ${said}` : "."}${resets}`;
  return `Claude Code could not answer: ${said || result.subtype || "no reason given"}`;
}

// A text delta of the main conversation, or null.
export function textDelta(message: ClaudeMessage): string | null {
  if (message.type !== "stream_event" || message.parent_tool_use_id) return null;
  return message.event?.type === "content_block_delta" && message.event.delta?.type === "text_delta" ? (message.event.delta.text ?? "") : null;
}

async function complete(modelName: string, request: ProviderRequest, onText: OnText, signal: AbortSignal): Promise<AnswerEnd> {
  if (signal.aborted) return { type: "disconnected" };
  const system = request.system === undefined ? PLAIN_SYSTEM : `${PLAIN_SYSTEM}\n\n${request.system}`;
  // The system prompt can hold pins and a summary of any length, so it goes in a file, never on the
  // command line; the messages go through standard input. The file is removed when the run ends.
  const dir = mkdtempSync(join(tmpdir(), "prompt-tree-claude-system-"));
  const file = join(dir, "system.md");
  writeFileSync(file, system);
  const run = startClaude(["--model", modelName, "--system-prompt-file", file, ...PLAIN_LIMITS], PLAIN_DIR, transcriptPrompt({ messages: request.messages }), plainEnv(), async (message) => {
    const text = textDelta(message);
    if (text) await onText(text);
  });
  const onAbort = () => run.stop();
  signal.addEventListener("abort", onAbort);
  try {
    const end = await run.done;
    if (signal.aborted) return { type: "disconnected" };
    if (end.kind === "failed") return { type: "error", message: end.reason };
    const result = end.result;
    if (result.is_error || result.subtype !== "success") return { type: "error", message: failureMessage(result, end.limited) };
    const billed = CLAUDE_CODE.kind === "ready" && CLAUDE_CODE.billed;
    // A stateless run starts at zero, so its reported total is this answer's cost.
    const usage = runUsage(result, billed && typeof result.total_cost_usd === "number" ? result.total_cost_usd : null);
    return { type: "done", outcome: result.stop_reason === "max_tokens" ? "cut_off" : "complete", usage };
  } finally {
    signal.removeEventListener("abort", onAbort);
    void run.done.finally(() => rmSync(dir, { recursive: true, force: true }));
  }
}

export async function loadClaudeCode(): Promise<Provider> {
  await checkClaudeCode();
  if (CLAUDE_CODE.kind === "logged_out" || CLAUDE_CODE.kind === "failed") console.warn(`Claude Code is off: ${CLAUDE_CODE.reason}`);
  return {
    id: "claude-code",
    label: "Claude Code",
    defaultModel: CLAUDE_DEFAULT,
    modelNames: CLAUDE_CODE.kind === "ready" ? CLAUDE_CODE.models : [],
    complete,
  };
}
