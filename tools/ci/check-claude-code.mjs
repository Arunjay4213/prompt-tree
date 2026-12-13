// CI check of everything that starts a program or writes into the person's folders, with a fake
// `claude` (tools/ci/fake-claude.cjs, installed the way the real installers do) instead of Claude Code:
// - the Claude Code provider turns on and a plain answer streams in the browser,
// - the prompt arrives intact on standard input (quotes, line breaks, %VAR%, &, |, ^, non-ASCII) and
//   the system prompt file is read,
// - a project conversation runs in its folder (a path with a space and shell characters), and
//   continue and fork pass the right flags,
// - the hand-off file and .gitignore are written there, and the command the app shows works when
//   pasted into this system's shell (PowerShell on Windows, bash and zsh elsewhere),
// - with no claude, or a logged-out one, the model picker says why.
// Run after `pnpm build`: node tools/ci/check-claude-code.mjs

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { chromium } from "playwright";
import { check, finish, must, post, ROOT, sleep, sse, start, stop, waitFor, WINDOWS, installFakeClaude } from "./lib.mjs";

const PORT = Number(process.env.PT_PORT ?? 8815);
const work = realpathSync.native(mkdtempSync(join(tmpdir(), "pt ci claude ")));
const bin = join(work, "bin");
const logDir = join(work, "log");
const projects = join(work, "claude projects");
// Characters that a shell treats specially, in a folder name every system allows.
const project = join(work, "it's my project & $HOME %PATH% ü");
mkdirSync(project, { recursive: true });
installFakeClaude(bin);

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const same = (a, b) => (WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b);
const realDir = (path) => realpathSync.native(path);

// The runs the fake recorded since the last call, oldest first.
let seen = new Set();
function newRuns() {
  const names = readdirSync(logDir, { withFileTypes: false }).filter((n) => !seen.has(n)).sort();
  for (const n of names) seen.add(n);
  return names.map((n) => JSON.parse(readFileSync(join(logDir, n), "utf8")));
}

// No provider keys, so the command uses the fake Claude Code alone.
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(OPENAI_API_KEY|ANTHROPIC_API_KEY|COMPATIBLE_BASE_URL|OPENCODE_URL|DEMO_MODE|PROMPT_TREE_CLAUDE_CODE)$/.test(k)));
const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === "path") ?? "PATH";
const env = { ...baseEnv, [pathKey]: `${bin}${delimiter}${process.env[pathKey]}`, FAKE_CLAUDE_LOG: logDir, FAKE_CLAUDE_PROJECTS: projects };

async function startApp(extraEnv) {
  const run = start(process.execPath, [join(ROOT, "bin", "prompt-tree.mjs"), "--no-open", "--port", String(PORT)], { env: extraEnv });
  const [, url] = await waitFor(run, /is running at (http:\/\/127\.0\.0\.1:\d+)/);
  return { run, url };
}
async function stopApp(run) {
  stop(run, "SIGINT", true);
  await Promise.race([run.exit, sleep(10000)]);
}

// ---------- the provider turns on ----------
let { run, url } = await startApp(env);
let health = await (await fetch(`${url}/api/health`)).json();
must(health.mode === "live", "live mode with the fake Claude Code", run.output);
check(JSON.stringify(health.models.map((m) => m.id)) === JSON.stringify(["claude-code:opus", "claude-code:sonnet", "claude-code:haiku", "claude-code:fake-1"]), "the models come from Claude Code's initialize answer", JSON.stringify(health.models));
check(health.claudeCode === undefined, "no Claude Code note while it works");
check(health.agents["claude-code"].kind === "ready", "Claude Code is ready for project conversations");
newRuns();

// ---------- a plain answer streams in the browser ----------
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(url);
await page.keyboard.press("Alt+n");
await page.getByLabel("First question").fill("Hello from CI, ü & 100%");
await page.keyboard.press("Enter");
const shown = await page.locator("[data-answer-turn]", { hasText: "You said: Hello from CI, ü & 100%" }).waitFor({ timeout: 20000 }).then(() => true, () => false);
check(shown, "a plain answer streams in the browser");
await sleep(500);
const browserRun = newRuns().find((r) => r.kind === "answer");
check(browserRun?.stdin === "Hello from CI, ü & 100%", "the browser's question arrives on standard input", JSON.stringify(browserRun?.stdin));

// ---------- the prompt arrives intact ----------
const tricky = `He said "hi" & 'bye' | more ^caret %PATH% %USERPROFILE% $HOME \`tick\` !bang\nsecond line\r\nthird \\back\\slash ü 日本語 🙂 <tag> > out.txt`;
const system = `Goal with "quotes", %VAR%, & | ^ and ü\nsecond line`;
let events = await sse(await post(url, "/api/complete", { model: "claude-code:sonnet", system, messages: [{ role: "user", content: tricky }] }));
let text = events.filter((e) => e.type === "text").map((e) => e.text).join("");
let recorded = newRuns().find((r) => r.kind === "answer");
check(events.at(-1)?.type === "done", "the answer ends with done", JSON.stringify(events.at(-1)));
check(recorded?.stdin === tricky, "quotes, line breaks, %VAR%, &, |, ^ and non-ASCII arrive intact on standard input", JSON.stringify(recorded?.stdin));
check(text.includes(`sha256=${sha(tricky)}`), "the streamed answer echoes the same bytes");
check(typeof recorded?.system === "string" && recorded.system.endsWith(`\n\n${system}`) && recorded.system.startsWith("You are a helpful"), "the system prompt file holds prompt-tree's prompt and the request's system text", JSON.stringify(recorded?.system));
check(recorded?.args.includes("sonnet") && recorded?.args[recorded.args.indexOf("--tools") + 1] === "", "the model and the empty --tools argument arrive", JSON.stringify(recorded?.args));
const long = Number(process.env.PT_LONG_PROMPT ?? 0);
if (long > 0) {
  const big = Array.from({ length: long }, (_, i) => "aé\"%&|^\n "[i % 9]).join("");
  events = await sse(await post(url, "/api/complete", { model: "claude-code:opus", messages: [{ role: "user", content: big }] }));
  recorded = newRuns().find((r) => r.kind === "answer");
  check(recorded?.stdin === big, `a ${long}-character prompt arrives intact`, `${recorded?.stdin?.length} characters arrived`);
}

// ---------- a project conversation: its folder, continue, fork ----------
async function agentAnswer(prompt, previous) {
  const events = await sse(await post(url, "/api/agent/answer", { directory: project, model: "claude-code:opus", title: "CI", prompt, previous, transcript: [] }));
  const session = events.findLast((e) => e.type === "session");
  return { events, session, run: newRuns().find((r) => r.kind === "answer") };
}
const first = await agentAnswer("first question", null);
check(first.events.at(-1)?.type === "done" && first.session, "a project answer runs and reports its session", JSON.stringify(first.events.slice(-2)));
check(first.run && same(realDir(first.run.cwd), realDir(project)), "the project run's working folder is the project folder", `${first.run?.cwd} vs ${project}`);
check(first.run && !first.run.args.includes("--resume"), "the first answer starts a new session", JSON.stringify(first.run?.args));
const second = await agentAnswer("second question", { sessionId: first.session.sessionId, userMessageId: first.session.userMessageId, agent: "claude-code" });
const a2 = second.run?.args ?? [];
check(second.session?.origin === "continued" && a2[a2.indexOf("--resume") + 1] === first.session.sessionId && !a2.includes("--fork-session"), "continue passes --resume <session>", JSON.stringify(a2));
const fork = await agentAnswer("other branch", { sessionId: first.session.sessionId, userMessageId: first.session.userMessageId, agent: "claude-code" });
const a3 = fork.run?.args ?? [];
check(fork.session?.origin === "forked" && a3[a3.indexOf("--resume") + 1] === first.session.sessionId && a3.includes("--fork-session") && a3[a3.indexOf("--resume-session-at") + 1] === first.session.userMessageId, "fork passes --resume, --fork-session and --resume-session-at", JSON.stringify(a3));

// ---------- the hand-off file, .gitignore, and the command in this system's shell ----------
writeFileSync(join(project, ".gitignore"), "node_modules\r\ndist"); // Windows line endings, no final line break
const typed = WINDOWS ? `${project.replace(/\\/g, "/")}/` : `${project}/`; // a Windows path typed with forward slashes
const handoffText = `# Context\n\nShe said "go" & 'stop' | ^ %PATH% ü\nnext line`;
const handoff = await (await post(url, "/api/handoff/file", { directory: typed, text: handoffText, addToGitignore: true })).json();
check(typeof handoff.path === "string" && same(handoff.directory, realDir(project)), "the hand-off folder is the project folder", JSON.stringify(handoff));
check(readFileSync(handoff.path, "utf8") === handoffText, "the hand-off file holds the document");
check(readFileSync(join(project, ".gitignore"), "utf8") === "node_modules\r\ndist\n.prompt-tree/\n" && handoff.gitignore === "added", ".gitignore gets .prompt-tree/ on a line of its own");
const handoff2 = await (await post(url, "/api/handoff/file", { directory: project, text: handoffText, addToGitignore: true })).json();
check(handoff2.gitignore === "present" && handoff2.relativePath !== handoff.relativePath, "a second hand-off finds the line and never overwrites the first file", JSON.stringify(handoff2));
const expectedCommand = WINDOWS
  ? `cd -LiteralPath '${project.replace(/'/g, "''")}'; if ($?) { claude 'Read ${handoff.relativePath.replace(/\//g, "\\")} and follow the instruction at its top.' }`
  : `cd '${project.replace(/'/g, "'\\''")}' && claude "$(cat ${handoff.relativePath})"`;
check(handoff.command === expectedCommand, "the command is in this system's shell form", `${handoff.command}\n     expected ${expectedCommand}`);

// Pastes a command into a real shell, with the fake claude on the PATH, and returns what claude got.
function pasted(shell, args, command) {
  const done = spawnSync(shell, [...args, command], { cwd: work, env, encoding: "utf8" });
  const runs = newRuns().filter((r) => r.kind === "interactive");
  return { status: done.status, output: `${done.stdout}${done.stderr}`, run: runs.at(-1) };
}
const shells = WINDOWS ? [["powershell", ["-NoProfile", "-Command"]], ["pwsh", ["-NoProfile", "-Command"]]] : [["bash", ["-c"]], ...(process.platform === "darwin" ? [["zsh", ["-c"]]] : [])];
const wantArg = WINDOWS ? `Read ${handoff.relativePath.replace(/\//g, "\\")} and follow the instruction at its top.` : handoffText;
for (const [shell, args] of shells) {
  const got = pasted(shell, args, handoff.command);
  check(got.status === 0 && got.run && same(realDir(got.run.cwd), realDir(project)) && got.run.args.length === 1 && got.run.args[0] === wantArg, `${shell}: the hand-off command runs claude in the folder with the right message`, `${got.output}\n     ${JSON.stringify(got.run)}`);
}

// The working session command: fork the card's session, then resume it in the person's shell.
const work1 = await (await post(url, "/api/agent/work", { directory: project, sessionId: first.session.sessionId, userMessageId: first.session.userMessageId, title: "CI", text: "the plan", agent: "claude-code", model: "claude-code:opus" })).json();
newRuns();
check(typeof work1.command === "string", "a working session starts", JSON.stringify(work1));
for (const [shell, args] of shells) {
  const got = pasted(shell, args, work1.command ?? "");
  check(got.status === 0 && got.run && same(realDir(got.run.cwd), realDir(project)) && JSON.stringify(got.run.args) === JSON.stringify(["--resume", work1.sessionId]), `${shell}: the working session command resumes the fork in the folder`, `${work1.command}\n     ${got.output}\n     ${JSON.stringify(got.run)}`);
}
await stopApp(run);

// ---------- no claude, or a logged-out one: the picker says why ----------
// The PATH without any folder that holds a claude (a developer machine may have the real one).
const noClaudePath = process.env[pathKey].split(delimiter).filter((dir) => !["claude", "claude.cmd", "claude.exe"].some((name) => existsSync(join(dir, name)))).join(delimiter);
({ run, url } = await startApp({ ...baseEnv, [pathKey]: noClaudePath }));
health = await (await fetch(`${url}/api/health`)).json();
check(health.mode === "demo" && health.claudeCode?.kind === "not_found", "without claude: demo mode, and the health says Claude Code was not found", JSON.stringify(health.claudeCode));
await page.goto(url);
await page.getByTestId("model-picker").first().click();
const note = await page.getByTestId("claude-code-unavailable").innerText().catch(() => "");
check(/not found/i.test(note) && /log in/i.test(note), "the model picker says Claude Code was not found and what to do", note);
await stopApp(run);

({ run, url } = await startApp({ ...env, FAKE_CLAUDE_STATE: "logged_out" }));
health = await (await fetch(`${url}/api/health`)).json();
check(health.claudeCode?.kind === "logged_out" && /log in/i.test(health.claudeCode.reason), "a logged-out claude: the note says to log in", JSON.stringify(health.claudeCode));
await stopApp(run);

await browser.close();
rmSync(work, { recursive: true, force: true });
finish();
