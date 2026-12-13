#!/usr/bin/env node
// The `prompt-tree` command: what `npx prompt-tree-app` runs. It is bundled into bin/prompt-tree.mjs by
// tools/build-package.mjs, together with the server, so the published package has no dependencies.
//
// It starts the server with nothing to configure:
// - provider keys already in the environment are used (the same variables as in .env.example),
// - a running Ollama on this machine is found and its models are listed,
// - a logged-in Claude Code (the `claude` command) answers with the person's own Claude plan,
// - with none of these, it starts in demo mode and says how to add a key,
// - conversations are kept in a per-user folder (server/paths.ts), not in the package,
// - it picks a free port when the default one is taken, prints the address, opens the browser,
//   and stops on Ctrl+C.
// Flags are read the same way in every shell, so nothing here depends on bash or cmd syntax.

import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { findClaude, spawnClaude } from "./providers/claudecommand";
import { ollamaModels } from "./providers/ollama";

const DEFAULT_PORT = 8787;
// When the default port is taken, the next ones are tried, then any free port.
const PORT_TRIES = 20;

const HELP = `Usage: npx prompt-tree-app [options]

Starts prompt-tree on this machine and opens it in your browser.

Options:
  --port <number>  Use this port (default ${DEFAULT_PORT}, or the next free one)
  --no-open        Do not open the browser
  --demo           Demo mode: recorded answers, no key, nothing spent
  --help           Show this help
  --version        Show the version

Models come from keys already in the environment (OPENAI_API_KEY, ANTHROPIC_API_KEY,
COMPATIBLE_BASE_URL with COMPATIBLE_MODELS, OPENCODE_URL), from a running Ollama, and from
Claude Code when the claude command is installed and logged in (it uses your Claude plan).
With none of them, prompt-tree starts in demo mode.`;

// What the command line asked for.
type Options = { port: number | null; open: boolean; demo: boolean };

type Parsed = { kind: "run"; options: Options } | { kind: "help" } | { kind: "version" } | { kind: "bad"; error: string };

function parseArgs(args: string[]): Parsed {
  const options: Options = { port: null, open: true, demo: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") return { kind: "help" };
    if (arg === "--version" || arg === "-v") return { kind: "version" };
    if (arg === "--no-open") options.open = false;
    else if (arg === "--demo") options.demo = true;
    else if (arg === "--port" || arg.startsWith("--port=")) {
      const value = arg === "--port" ? args[++i] : arg.slice("--port=".length);
      const port = Number(value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) return { kind: "bad", error: `--port needs a port number, got "${value ?? ""}".` };
      options.port = port;
    } else return { kind: "bad", error: `Unknown option "${arg}". Run with --help to see the options.` };
  }
  return { kind: "run", options };
}

function version(): string {
  const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
  return version;
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen(port, "127.0.0.1", () => probe.close(() => resolve(true)));
  });
}

// The asked port must be free. Otherwise the default, the next ones, then any port the system gives.
async function choosePort(asked: number | null): Promise<number | null> {
  if (asked !== null) return (await portIsFree(asked)) ? asked : null;
  const start = Number(process.env.PORT) || DEFAULT_PORT;
  for (let port = start; port < start + PORT_TRIES; port++) if (await portIsFree(port)) return port;
  return 0;
}

// The provider settings that turn a provider on (see server/providers/*.ts and .env.example).
const PROVIDER_VARIABLES = ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "COMPATIBLE_BASE_URL", "OPENCODE_URL"];

// Why the server runs in demo mode, or that it does not.
// asked:              --demo or DEMO_MODE=1.
// nothing_configured: no provider variable is set, Ollama is not running and Claude Code is not logged in.
// live:               at least one provider may be used.
type DemoChoice = "asked" | "nothing_configured" | "live";

async function chooseDemo(asked: boolean): Promise<DemoChoice> {
  if (asked || process.env.DEMO_MODE === "1") return "asked";
  if (PROVIDER_VARIABLES.some((name) => process.env[name])) return "live";
  if ((await ollamaModels()).length > 0) return "live";
  const claude = await claudeLoggedIn();
  if (claude === "logged_in") return "live";
  if (claude !== "missing") console.log(`  Claude Code was found but cannot answer: ${claude}`);
  return "nothing_configured";
}

// Whether `claude auth status` says logged in (exit code 0): "logged_in", "missing", or the reason it
// cannot answer. It reads no secret and makes no model call. claude is found as the provider finds it.
function claudeLoggedIn(): Promise<string> {
  if (process.env.PROMPT_TREE_CLAUDE_CODE === "off") return Promise.resolve("missing");
  const claude = findClaude();
  if (claude.kind === "missing") return Promise.resolve("missing");
  if (claude.kind === "unusable") return Promise.resolve(claude.reason);
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnClaude(claude, ["auth", "status"], process.cwd(), process.env);
    } catch (err) {
      resolve((err as Error).message);
      return;
    }
    child.stdout.resume();
    child.stderr.resume();
    child.stdin.end();
    const timer = setTimeout(() => child.kill("SIGTERM"), 15000);
    child.on("error", (err) => resolve(`${claude.path} could not be started (${err.message}).`));
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? "logged_in" : "it is not logged in. Run claude in a terminal and log in.");
    });
  });
}

// WSL runs Linux, but the browser is on the Windows side.
function isWsl(): boolean {
  if (process.platform !== "linux") return false;
  try {
    return /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  } catch {
    return false;
  }
}

// Opens the address in the default browser. Returns false when this machine has no way to do it
// (a Linux server without a desktop), so the caller can say "open it yourself" instead.
function openBrowser(url: string): boolean {
  const command: [string, string[], string | undefined] | null =
    process.platform === "win32" ? ["cmd.exe", ["/c", "start", "", url], undefined]
    : process.platform === "darwin" ? ["open", [url], undefined]
    // cmd.exe complains about a Linux working folder, so it runs from the Windows drive.
    : isWsl() ? ["cmd.exe", ["/c", "start", "", url], existsSync("/mnt/c") ? "/mnt/c" : undefined]
    : process.env.DISPLAY || process.env.WAYLAND_DISPLAY ? ["xdg-open", [url], undefined]
    : null;
  if (command === null) return false;
  const [file, args, cwd] = command;
  const child = spawn(file, args, { cwd, detached: true, stdio: "ignore", windowsHide: true });
  child.on("error", () => console.log(`Could not open a browser. Open ${url} yourself.`));
  child.unref();
  return true;
}

// The one line that turns on real models, in the syntax of the shell the person is most likely using.
function keyLine(): string {
  return process.platform === "win32"
    ? '  PowerShell:  $env:OPENAI_API_KEY="sk-..."; npx prompt-tree-app\n  cmd:         set "OPENAI_API_KEY=sk-..." && npx prompt-tree-app'
    : "  OPENAI_API_KEY=sk-... npx prompt-tree-app";
}

async function main(): Promise<void> {
  const parsed = parseArgs(process.argv.slice(2));
  switch (parsed.kind) {
    case "help":
      console.log(HELP);
      return;
    case "version":
      console.log(version());
      return;
    case "bad":
      console.error(parsed.error);
      process.exitCode = 1;
      return;
    case "run":
      break;
  }
  const { options } = parsed;
  const [port, demo] = await Promise.all([choosePort(options.port), chooseDemo(options.demo)]);
  if (port === null) {
    console.error(`Port ${options.port} is in use. Pick another with --port, or leave it out to use a free one.`);
    process.exitCode = 1;
    return;
  }

  // The server reads its settings when its modules load: the port from PORT, demo mode from --demo,
  // and the data folder from --package. So they are set before it is imported.
  process.env.PORT = String(port);
  process.argv.push("--package");
  if (demo !== "live") process.argv.push("--demo");

  const { listening } = await import("./index");
  const { MODE, ACTIVE_PROVIDERS } = await import("./model");
  const { CONVERSATIONS_DIR } = await import("./store");
  const { url } = await listening;

  const opened = options.open && openBrowser(url);
  console.log("");
  console.log(`  prompt-tree ${version()} is running at ${url}${opened ? " (opening it in your browser)" : ""}`);
  console.log("");
  switch (MODE) {
    case "live":
      console.log(`  Models: ${ACTIVE_PROVIDERS.map((p) => `${p.label} (${p.modelNames.length})`).join(", ")}`);
      if (ACTIVE_PROVIDERS.length === 1 && ACTIVE_PROVIDERS[0]!.id === "claude-code") {
        console.log("  No API key or Ollama was found, so answers come from your logged-in Claude Code and use your Claude plan.");
      }
      break;
    case "demo":
      console.log(demo === "nothing_configured"
        ? "  Demo mode: no API key, no running Ollama and no logged-in Claude Code were found, so answers are recorded samples and nothing is spent."
        : "  Demo mode: answers are recorded samples and nothing is spent.");
      console.log("  To use real models, stop with Ctrl+C and start again with a key:");
      console.log(keyLine());
      break;
    case "no_key":
      console.log("  No model could be reached: check the provider settings in the environment (see --help).");
      break;
  }
  console.log(`  Conversations are saved in ${CONVERSATIONS_DIR}`);
  console.log(`  Coding agents connect over MCP at ${url}/mcp (see the README).`);
  console.log("  Press Ctrl+C to stop.");
  console.log("");

  const stop = () => {
    console.log("\n  prompt-tree stopped.");
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

await main();
