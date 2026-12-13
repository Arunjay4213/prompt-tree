// Finding and starting the person's `claude` program, the same way on every system, never through a
// shell. Used by the Claude Code provider and by the `prompt-tree` command's start check.
//
// - Linux and macOS: the first executable `claude` on the PATH.
// - Windows: the first `claude` + PATHEXT extension on the PATH. The native installer gives
//   `claude.exe`, started directly. An npm install gives `claude.cmd`, a small batch file that starts
//   Node with the package's script (or a bundled .exe). A .cmd file can only run through cmd.exe, whose
//   quoting of arguments is unsafe, so it is never run: the target it names after `%dp0%` is read from
//   the file and started directly instead (`node <script>` with the Node that runs prompt-tree, or the .exe).
// Arguments are always an array, so no argument is ever parsed by a shell. Prompts and system prompts go
// through standard input or a file, never the command line (Windows limits it to about 32,000
// characters, and cmd.exe to about 8,000).

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, extname, join } from "node:path";

// found:    how to start claude: `command` with `prefix` in front of the arguments.
// missing:  no claude on the PATH.
// unusable: a claude was found that prompt-tree cannot start safely; `reason` says what to do.
export type ClaudeCommand =
  | { kind: "found"; command: string; prefix: string[]; path: string }
  | { kind: "missing"; reason: string }
  | { kind: "unusable"; reason: string };

const WINDOWS = process.platform === "win32";

function isFile(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    if (!WINDOWS) accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function onPath(name: string): string | null {
  const dirs = (process.env.PATH ?? process.env.Path ?? "").split(delimiter).filter((d) => d !== "");
  const exts = WINDOWS ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => e !== "") : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir.replace(/^"(.*)"$/, "$1"), name + ext.toLowerCase());
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

// The program an npm batch shim starts, relative to the shim's folder: the last `%dp0%\...` (or
// `%~dp0\...`) path in it that ends in a script or an .exe. Null when there is none.
export function shimTarget(text: string): string | null {
  const found = [...text.matchAll(/%~?dp0%?\\([^"%*\r\n]+?\.(?:js|cjs|mjs|exe))/gi)].map((m) => m[1]!);
  return found.at(-1) ?? null;
}

export function findClaude(): ClaudeCommand {
  const path = onPath("claude");
  if (path === null) return { kind: "missing", reason: "The claude command was not found on the PATH. Install Claude Code and log in to answer with your Claude plan." };
  const ext = extname(path).toLowerCase();
  if (!WINDOWS || ext === ".exe" || ext === ".com") return { kind: "found", command: path, prefix: [], path };
  if (ext !== ".cmd" && ext !== ".bat") return { kind: "unusable", reason: `Found ${path}, which prompt-tree cannot start. Install Claude Code with the native installer.` };
  let target: string | null = null;
  try {
    target = shimTarget(readFileSync(path, "utf8"));
  } catch {
    target = null;
  }
  const full = target === null ? null : join(dirname(path), target.replace(/\\/g, "/"));
  if (full === null || !isFile(full)) {
    return { kind: "unusable", reason: `Found ${path}, but not the program it starts, and a .cmd file is never run through a shell. Reinstall Claude Code, or use its native installer.` };
  }
  return extname(full).toLowerCase() === ".exe"
    ? { kind: "found", command: full, prefix: [], path }
    : { kind: "found", command: process.execPath, prefix: [full], path };
}

// Starts claude with the arguments as an array. Throws when there is no claude to start.
export function spawnClaude(claude: ClaudeCommand, args: string[], cwd: string, env: NodeJS.ProcessEnv): ChildProcessWithoutNullStreams {
  if (claude.kind !== "found") throw new Error(claude.reason);
  return spawn(claude.command, [...claude.prefix, ...args], { cwd, env, stdio: "pipe", windowsHide: true, shell: false });
}
