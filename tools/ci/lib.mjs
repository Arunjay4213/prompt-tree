// Small helpers shared by the CI checks in tools/ci (see .github/workflows/ci.yml). Plain Node, so they
// run the same on Linux, macOS and Windows.

import { spawn, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const WINDOWS = process.platform === "win32";
export const ROOT = fileURLToPath(new URL("../..", import.meta.url));

let failures = 0;
export function check(condition, what, detail = "") {
  console.log(`${condition ? "PASS" : "FAIL"} ${what}${!condition && detail ? `\n     ${detail}` : ""}`);
  if (!condition) failures++;
  return condition;
}
export function finish() {
  console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}
export function must(condition, what, detail = "") {
  if (!check(condition, what, detail)) finish();
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The per-user data folder the prompt-tree command must use on this system (server/paths.ts), written
// out again here from the system's own rules, so a mistake there is caught.
export function expectedDataRoot() {
  if (WINDOWS) return join(process.env.APPDATA, "prompt-tree");
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support", "prompt-tree");
  return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "prompt-tree");
}

// Starts a command and collects its output. `shell` is only for npm's own commands (npx, npm), which
// are .cmd files on Windows; prompt-tree itself never needs a shell.
export function start(command, args, { cwd = ROOT, env = process.env, shell = false, detached = !WINDOWS } = {}) {
  const child = spawn(command, args, { cwd, env, shell, detached, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const run = { child, output: "", exited: null };
  child.stdout.on("data", (d) => (run.output += d));
  child.stderr.on("data", (d) => (run.output += d));
  run.exit = new Promise((resolve) => child.on("exit", (code, signal) => resolve((run.exited = { code, signal }))));
  return run;
}

// Waits until the output matches, or fails with the output so far.
export async function waitFor(run, pattern, ms = 60000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const found = run.output.match(pattern);
    if (found) return found;
    if (run.exited) break;
  }
  console.log(run.output);
  must(false, `output shows ${pattern}`, run.exited ? `the process ended: ${JSON.stringify(run.exited)}` : "timed out");
}

// Whether something still listens on the port.
export function portOpen(port) {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
  });
}

// Whether any process of the run is still alive. Linux, macOS: the process group it was started in
// (like a terminal's foreground group). Windows: any process whose command line holds `marker` (a
// folder only this run uses), because a parent's death leaves its children running there.
export function anyAlive(run, marker) {
  if (!WINDOWS) {
    try {
      process.kill(-run.child.pid, 0);
      return true;
    } catch {
      return false;
    }
  }
  const query = `@(Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${marker.replace(/'/g, "''")}*' }).Count`;
  const out = spawnSync("powershell", ["-NoProfile", "-Command", query], { encoding: "utf8" });
  return Number(out.stdout.trim()) > 0;
}

// Ctrl+C as a terminal sends it: SIGINT to the whole foreground group (Linux, macOS). Windows has no
// signals to send from outside a console: taskkill ends the whole tree, the way closing the window does.
export function stop(run, signal = "SIGINT", group = true) {
  if (WINDOWS) spawnSync("taskkill", ["/PID", String(run.child.pid), "/T", "/F"], { stdio: "ignore" });
  else process.kill(group ? -run.child.pid : run.child.pid, signal);
}

// Reads a Server-Sent Events response into its events.
export async function sse(response) {
  const text = await response.text();
  return text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
}

export async function post(base, path, body) {
  return fetch(`${base}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

// Puts the fake claude (tools/ci/fake-claude.cjs) into `dir` the way the real installers do.
// Linux, macOS: an executable `claude` shell script.
// Windows: what `npm install -g @anthropic-ai/claude-code` writes: claude.cmd (the batch shim that
// prompt-tree reads but never runs), claude.ps1 (what PowerShell runs) and an extensionless `claude`
// shell script for Git Bash (which prompt-tree must ignore), next to node_modules/@anthropic-ai/claude-code/cli.js.
export function installFakeClaude(dir) {
  const fake = join(ROOT, "tools", "ci", "fake-claude.cjs");
  mkdirSync(dir, { recursive: true });
  if (!WINDOWS) {
    const script = join(dir, "claude");
    writeFileSync(script, `#!/bin/sh\nexec "${process.execPath}" "${fake}" "$@"\n`);
    chmodSync(script, 0o755);
    return;
  }
  const cli = join(dir, "node_modules", "@anthropic-ai", "claude-code", "cli.js");
  mkdirSync(dirname(cli), { recursive: true });
  copyFileSync(fake, cli);
  const target = "node_modules\\@anthropic-ai\\claude-code\\cli.js";
  writeFileSync(join(dir, "claude.cmd"), [
    "@ECHO off", "GOTO start", ":find_dp0", "SET dp0=%~dp0", "EXIT /b", ":start", "SETLOCAL", "CALL :find_dp0", "",
    'IF EXIST "%dp0%\\node.exe" (', '  SET "_prog=%dp0%\\node.exe"', ") ELSE (", '  SET "_prog=node"', "  SET PATHEXT=%PATHEXT:;.JS;=;%", ")", "",
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*`, "",
  ].join("\r\n"));
  const ps = target.replace(/\\/g, "/");
  writeFileSync(join(dir, "claude.ps1"), [
    "#!/usr/bin/env pwsh", "$basedir=Split-Path $MyInvocation.MyCommand.Definition -Parent", "", '$exe=""',
    'if ($PSVersionTable.PSVersion -lt "6.0" -or $IsWindows) {', '  $exe=".exe"', "}", "$ret=0",
    'if (Test-Path "$basedir/node$exe") {', `  & "$basedir/node$exe"  "$basedir/${ps}" $args`, "  $ret=$LASTEXITCODE", "} else {",
    `  & "node$exe"  "$basedir/${ps}" $args`, "  $ret=$LASTEXITCODE", "}", "exit $ret", "",
  ].join("\n"));
  writeFileSync(join(dir, "claude"), `#!/bin/sh\nbasedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")\nexec node  "$basedir/${ps}" "$@"\n`);
}
