// The commands prompt-tree shows the person (to paste into a terminal) and the one command it runs
// itself (opening the browser), each in the form of the system it runs on.
// Every per-system choice of this kind is in this file, one named function each, so the rest of the
// server builds commands the same way on every system. The other per-system choices are the data
// folder (paths.ts) and how the claude program is found (providers/claudecommand.ts).
// Pure functions, with no imports that start anything, so tools/ci/check-commands.ts can check them.

import { posix, win32 } from "node:path";

// The system prompt-tree runs on. WSL is Linux, but its browser is on the Windows side.
export type System = "windows" | "macos" | "linux" | "wsl";

// The shell a person on that system pastes a command into.
// posix:      bash or zsh (Linux, macOS, WSL).
// powershell: Windows PowerShell 5.1 and PowerShell 7, the default terminal shell on Windows.
export type CommandShell = "posix" | "powershell";

export function currentSystem(isWsl: boolean): System {
  if (process.platform === "win32") return "windows";
  if (process.platform === "darwin") return "macos";
  return isWsl ? "wsl" : "linux";
}

export function shellOf(system: System): CommandShell {
  return system === "windows" ? "powershell" : "posix";
}

// One argument, quoted for the shell only when it has to be.
// posix: single quotes, a single quote inside written as '\''.
// powershell: single quotes (nothing inside is expanded), a single quote inside doubled. PowerShell
// also ends a single-quoted string at the typographic single quotes, so those are doubled too.
export function quoteArg(shell: CommandShell, value: string): string {
  switch (shell) {
    case "posix":
      return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
    case "powershell":
      return /^[\w.:\\/-]+$/.test(value) && !value.startsWith("-") ? value : `'${value.replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")}'`;
  }
}

// A command run in a folder. PowerShell 5.1 has no `&&`, so the command runs only when `cd` worked ($?).
export function inFolder(shell: CommandShell, folder: string, command: string): string {
  switch (shell) {
    case "posix":
      return `cd ${quoteArg(shell, folder)} && ${command}`;
    case "powershell":
      return `cd -LiteralPath ${quoteArg(shell, folder)}; if ($?) { ${command} }`;
  }
}

// How Claude Code gets a hand-off file that was written into the project (`relativePath` uses `/`).
// posix: the file's text as the first message, `"$(cat <file>)"`, while it fits in one argument
//        (128 KiB on Linux, so up to `argumentLimit` bytes); above that, a message that asks Claude
//        Code to read the file.
// powershell: always the message that asks to read the file. Windows PowerShell 5.1 drops the double
//        quotes inside an argument it passes to a program, and an npm install of Claude Code is a
//        .cmd file, which cuts an argument at its first line break, so the text itself cannot be passed.
export function claudeHandoffPrompt(shell: CommandShell, relativePath: string, bytes: number, argumentLimit: number): string {
  if (shell === "posix" && bytes <= argumentLimit) return `"$(cat ${quoteArg(shell, relativePath)})"`;
  const path = shell === "powershell" ? relativePath.replace(/\//g, "\\") : relativePath;
  return quoteArg(shell, `Read ${path} and follow the instruction at its top.`);
}

// The line that turns on a real model with an API key, for the start message of the prompt-tree command.
export function keyLines(shell: CommandShell): string[] {
  switch (shell) {
    case "posix":
      return ["OPENAI_API_KEY=sk-... npx prompt-tree-app"];
    case "powershell":
      return ['PowerShell:  $env:OPENAI_API_KEY="sk-..."; npx prompt-tree-app', 'cmd:         set "OPENAI_API_KEY=sk-..." && npx prompt-tree-app'];
  }
}

// The program that opens an address in the default browser, with its arguments as an array (never a
// shell command line), or null when this machine has no way to do it (a Linux server without a desktop).
// Only an http address on this machine is opened, so nothing else can ever reach the program.
// windows: rundll32's URL handler by its full path in the Windows folder (`windowsDir`, %SystemRoot%);
//          unlike `cmd /c start`, it parses nothing in the address.
// wsl:     the same Windows program through WSL's interop (`windowsDir` is /mnt/c/Windows, null when
//          it is not mounted), run from the Windows drive, because it refuses a Linux working folder.
// macos: open. linux: xdg-open, only when there is a desktop (`display`).
export type BrowserCommand = { file: string; args: string[]; cwd?: string };

export function browserCommand(url: string, system: System, display: boolean, windowsDir: string | null): BrowserCommand | null {
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return null;
  }
  if (address.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(address.hostname)) return null;
  const href = address.href;
  switch (system) {
    case "windows":
      return { file: win32.join(windowsDir ?? "C:\\Windows", "System32", "rundll32.exe"), args: ["url.dll,FileProtocolHandler", href] };
    case "wsl":
      return windowsDir === null ? null : { file: posix.join(windowsDir, "System32", "rundll32.exe"), args: ["url.dll,FileProtocolHandler", href], cwd: posix.dirname(windowsDir) };
    case "macos":
      return { file: "open", args: [href] };
    case "linux":
      return display ? { file: "xdg-open", args: [href] } : null;
  }
}
