// A stand-in for the `claude` program (Claude Code), for the CI checks only. It makes no model call.
// It checks its arguments strictly and fails loudly on anything it does not expect, so a quoting or
// flag bug in prompt-tree cannot pass silently. Every run is logged as one JSON file in
// FAKE_CLAUDE_LOG (arguments, working folder, standard input, the system prompt file's text).
//
// - `claude auth status`: logged in (or logged out when FAKE_CLAUDE_STATE=logged_out).
// - `claude -p --input-format stream-json ...`: answers the `initialize` control request with a model list.
// - `claude -p ...`: reads the prompt from standard input and prints stream-json events whose answer
//   echoes what it received (a sha256 of standard input and its length, and the text itself when short).
//   Project runs keep a transcript under FAKE_CLAUDE_PROJECTS the way Claude Code does, so continue and
//   fork can be followed.
// - `claude <anything else>` (an interactive start, as in the commands prompt-tree shows): logged only.
//
// CommonJS on purpose: npm's claude.cmd shim starts `node <package>/cli.js`, which Node reads as CommonJS.

const { createHash, randomUUID } = require("node:crypto");
const { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const args = process.argv.slice(2);
const LOG = process.env.FAKE_CLAUDE_LOG;
const PROJECTS = process.env.FAKE_CLAUDE_PROJECTS;
const MODELS = ["opus", "sonnet", "haiku", "fake-1"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function fail(message) {
  process.stderr.write(`fake claude: ${message}\nargs: ${JSON.stringify(args)}\n`);
  log({ failed: message });
  process.exit(3);
}

function log(extra) {
  if (!LOG) return;
  mkdirSync(LOG, { recursive: true });
  const entry = { time: Date.now(), args, cwd: process.cwd(), env: { mds: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS ?? null, memory: process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY ?? null }, ...extra };
  writeFileSync(join(LOG, `${Date.now()}-${process.pid}-${Math.random().toString(36).slice(2)}.json`), JSON.stringify(entry));
}

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const print = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

if (args.length === 2 && args[0] === "auth" && args[1] === "status") {
  const loggedIn = process.env.FAKE_CLAUDE_STATE !== "logged_out";
  log({ kind: "auth" });
  print({ loggedIn, authMethod: loggedIn ? "claude.ai" : "none", projectsDirectory: PROJECTS });
  process.exit(loggedIn ? 0 : 1);
}

if (args[0] !== "-p") {
  // An interactive start: only recorded, so a check can see exactly what the shell passed.
  log({ kind: "interactive" });
  process.stdout.write("fake claude: interactive start recorded\n");
  process.exit(0);
}

// ---------- -p: parse every argument strictly ----------

const VALUED = new Set(["--output-format", "--input-format", "--model", "--system-prompt-file", "--tools", "--setting-sources", "--permission-mode", "--resume", "--resume-session-at"]);
const FLAGS = new Set(["--verbose", "--include-partial-messages", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--fork-session"]);
const opt = {};
for (let i = 1; i < args.length; i++) {
  const a = args[i];
  if (VALUED.has(a)) {
    if (i + 1 >= args.length) fail(`${a} has no value`);
    if (a in opt) fail(`${a} given twice`);
    opt[a] = args[++i];
  } else if (FLAGS.has(a)) {
    if (a in opt) fail(`${a} given twice`);
    opt[a] = true;
  } else fail(`unexpected argument ${JSON.stringify(a)}`);
}
const need = (cond, message) => cond || fail(message);
need(opt["--output-format"] === "stream-json", "--output-format must be stream-json");
need(opt["--verbose"] === true, "--verbose is required with stream-json");
need(opt["--strict-mcp-config"] === true, "--strict-mcp-config missing");
need(opt["--disable-slash-commands"] === true, "--disable-slash-commands missing");
need(opt["--setting-sources"] === "", `--setting-sources must be an empty argument, got ${JSON.stringify(opt["--setting-sources"])}`);
need(opt["--permission-mode"] === "dontAsk", "--permission-mode must be dontAsk");
const plain = opt["--tools"] === "";
const project = opt["--tools"] === "Read,Grep,Glob";
need(plain || project, `--tools must be an empty argument or Read,Grep,Glob, got ${JSON.stringify(opt["--tools"])}`);
need(process.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === "1", "CLAUDE_CODE_DISABLE_AUTO_MEMORY=1 missing");
if (plain) {
  need(opt["--no-session-persistence"] === true, "a plain run must have --no-session-persistence");
  need(process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS === "1", "a plain run must have CLAUDE_CODE_DISABLE_CLAUDE_MDS=1");
  need(!("--resume" in opt), "a plain run must not resume");
} else {
  need(!("--no-session-persistence" in opt) && !("--system-prompt-file" in opt), "a project run keeps its session and Claude Code's system prompt");
}

let stdin = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  stdin += chunk;
  if (opt["--input-format"] === "stream-json") answerControl();
});
process.stdin.on("end", () => {
  if (opt["--input-format"] === "stream-json") process.exit(0);
  answer();
});

// The model list: the initialize control request, answered once its line has arrived.
let controlled = false;
function answerControl() {
  if (controlled || !stdin.includes("\n")) return;
  controlled = true;
  const request = JSON.parse(stdin.split("\n")[0]);
  need(request.type === "control_request" && request.request?.subtype === "initialize", "expected the initialize control request");
  need(plain && !("--model" in opt), "the model list is read with the plain limits and no model");
  log({ kind: "models" });
  print({ type: "control_response", response: { subtype: "success", request_id: request.request_id, response: { models: [{ value: "default" }, ...MODELS.map((value) => ({ value, displayName: value }))] } } });
}

function transcriptFile(session) {
  return join(PROJECTS, process.cwd().replace(/[^a-zA-Z0-9]/g, "-"), `${session}.jsonl`);
}

function answer() {
  need(opt["--input-format"] === undefined, "an answer reads plain text from standard input");
  need(opt["--include-partial-messages"] === true, "--include-partial-messages missing");
  need(MODELS.includes(opt["--model"]), `unknown --model ${JSON.stringify(opt["--model"])}`);
  need(stdin.length > 0, "nothing arrived on standard input");
  let system = null;
  if (plain) {
    const file = opt["--system-prompt-file"];
    need(typeof file === "string" && existsSync(file), `--system-prompt-file ${JSON.stringify(file)} does not exist`);
    system = readFileSync(file, "utf8");
  }
  if (opt["--fork-session"]) need(UUID.test(opt["--resume"] ?? "") && UUID.test(opt["--resume-session-at"] ?? ""), "--fork-session needs --resume <uuid> and --resume-session-at <uuid>");
  else need(!("--resume-session-at" in opt), "--resume-session-at without --fork-session");
  if ("--resume" in opt) need(UUID.test(opt["--resume"]), "--resume needs a session uuid");

  // The session: continued, forked (a new id with the parent's lines up to the fork point) or new.
  const parent = opt["--resume"];
  const session = parent && !opt["--fork-session"] ? parent : randomUUID();
  const userId = randomUUID();
  const assistantId = randomUUID();
  if (project) {
    const file = transcriptFile(session);
    mkdirSync(join(file, ".."), { recursive: true });
    if (parent) {
      need(existsSync(transcriptFile(parent)), `no transcript for --resume ${parent} in ${transcriptFile(parent)}`);
    }
    if (opt["--fork-session"]) {
      const lines = readFileSync(transcriptFile(parent), "utf8").split("\n").filter(Boolean);
      const at = lines.findIndex((line) => JSON.parse(line).uuid === opt["--resume-session-at"]);
      need(at >= 0, "--resume-session-at is not a message of that session");
      writeFileSync(file, `${lines.slice(0, at + 1).join("\n")}\n`);
    }
    appendFileSync(file, `${JSON.stringify({ type: "user", uuid: userId, sessionId: session })}\n${JSON.stringify({ type: "assistant", uuid: assistantId, sessionId: session })}\n`);
  }
  log({ kind: "answer", stdin, system, session });

  const text = [`FAKE ANSWER sha256=${sha(stdin)} chars=${stdin.length}`, system === null ? "" : ` system=${sha(system)}`, stdin.length <= 2000 ? `\n\nYou said: ${stdin}` : ""].join("");
  print({ type: "system", subtype: "init", session_id: session });
  print({ type: "stream_event", session_id: session, parent_tool_use_id: null, event: { type: "content_block_start", content_block: { type: "text" } } });
  const pieces = text.match(/[\s\S]{1,40}/g) ?? [];
  for (const piece of pieces) print({ type: "stream_event", session_id: session, parent_tool_use_id: null, event: { type: "content_block_delta", delta: { type: "text_delta", text: piece } } });
  print({ type: "assistant", session_id: session, uuid: assistantId, parent_tool_use_id: null, message: { content: [{ type: "text", text }] } });
  print({ type: "result", subtype: "success", is_error: false, result: text, session_id: session, stop_reason: "end_turn", total_cost_usd: 0.01, usage: { input_tokens: stdin.length, output_tokens: text.length } });
}
