// Send to a coding agent: write the document into the person's project folder (for Claude Code or any
// other agent), or start an opencode session with it. The web app builds the document; this file only
// checks the folder and puts the text where it was asked to go. The text can hold anything the person
// typed into the tree, so it goes only to their own disk and their own opencode server.

import { constants } from "node:fs";
import { appendFile, lstat, mkdir, open, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import type { FileHandoffResult, OpencodeHandoffMode, OpencodeHandoffResult, OpencodeTarget } from "../shared/api";
import { MODE } from "./model";
import { OPENCODE_URL, startAgentSession } from "./providers/opencode";
import { claudeHandoffPrompt, currentSystem, inFolder, quoteArg, shellOf } from "./shell";

// The shell of the commands shown to the person: PowerShell on Windows, bash or zsh elsewhere.
export const SHELL = shellOf(currentSystem(false));

const FOLDER = ".prompt-tree";

// Above this many bytes the document is not passed on the command line: one argument is limited to
// 128 KiB on Linux, so the command asks Claude Code to read the file instead (see claudeHandoffPrompt).
const ARGUMENT_LIMIT = 100_000;

export const OPENCODE_TARGET: OpencodeTarget =
  MODE === "demo"
    ? { kind: "not_configured", reason: "Demo mode does not connect to opencode. Run pnpm dev with OPENCODE_URL in .env to use it." }
    : OPENCODE_URL === ""
      ? { kind: "not_configured", reason: "Run opencode serve, then set OPENCODE_URL (and OPENCODE_PASSWORD) in .env and restart prompt-tree." }
      : { kind: "ready", url: OPENCODE_URL, password: Boolean(process.env.OPENCODE_PASSWORD) };

// A folder the person typed: ok with its real absolute path, or a readable reason.
type Folder = { kind: "ok"; path: string } | { kind: "refused"; reason: string };

export async function projectFolder(typed: string): Promise<Folder> {
  const trimmed = typed.trim();
  if (trimmed === "") return { kind: "refused", reason: "Type the project folder first." };
  // `~/` (and `~\` on Windows, where both separators work) is the home folder.
  const expanded = trimmed === "~" ? homedir() : /^~[/\\]/.test(trimmed) && (trimmed[1] === "/" || process.platform === "win32") ? join(homedir(), trimmed.slice(2)) : trimmed;
  if (!isAbsolute(expanded)) return { kind: "refused", reason: `Type the full path of the folder, for example ${join(homedir(), "my-project")}.` };
  const info = await stat(expanded).catch(() => null);
  if (info === null) return { kind: "refused", reason: `The folder ${expanded} does not exist.` };
  if (!info.isDirectory()) return { kind: "refused", reason: `${expanded} is a file, not a folder.` };
  return { kind: "ok", path: await realpath(expanded) };
}

// One argument of a command shown to the person, quoted for their shell.
export function shellQuote(value: string): string {
  return quoteArg(SHELL, value);
}

// A command that runs `command` in `folder`, in the person's shell.
export function commandInFolder(folder: string, command: string): string {
  return inFolder(SHELL, folder, command);
}

function stamp(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}${two(date.getMonth() + 1)}${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`;
}

// Creates `.prompt-tree/context-<date-time>.md` in the folder. Never overwrites: an existing name gets
// a number. `.prompt-tree` must be a real folder inside the project, not a link to somewhere else.
async function writeNewFile(folder: string, text: string): Promise<string> {
  const dir = join(folder, FOLDER);
  const existing = await lstat(dir).catch(() => null);
  if (existing === null) await mkdir(dir);
  else if (!existing.isDirectory()) throw new Error(`${dir} exists and is not a folder, so nothing was written.`);
  const base = `context-${stamp(new Date())}`;
  for (let n = 1; n <= 20; n++) {
    const name = `${base}${n === 1 ? "" : `-${n}`}.md`;
    try {
      const handle = await open(join(dir, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
      try {
        await handle.writeFile(text, "utf8");
      } finally {
        await handle.close();
      }
      return `${FOLDER}/${name}`;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
  throw new Error("Could not find a free file name in .prompt-tree.");
}

const IGNORE_LINE = /^\/?\.prompt-tree\/?\s*$/m;

// Whether the project's .gitignore ignores .prompt-tree/, adding the line first when asked.
async function gitignore(folder: string, add: boolean): Promise<FileHandoffResult["gitignore"]> {
  const file = join(folder, ".gitignore");
  const current = await readFile(file, "utf8").catch(() => null);
  if (current !== null && IGNORE_LINE.test(current)) return "present";
  if (!add) return "missing";
  const prefix = current === null || current === "" || current.endsWith("\n") ? "" : "\n";
  await appendFile(file, `${prefix}.prompt-tree/\n`, "utf8");
  return "added";
}

export type HandoffOutcome<T> = { kind: "done"; result: T } | { kind: "refused"; status: 400 | 502; error: string };

export async function writeHandoffFile(typedFolder: string, text: string, addToGitignore: boolean): Promise<HandoffOutcome<FileHandoffResult>> {
  const folder = await projectFolder(typedFolder);
  if (folder.kind === "refused") return { kind: "refused", status: 400, error: folder.reason };
  let relativePath: string;
  try {
    relativePath = await writeNewFile(folder.path, text);
  } catch (err) {
    return { kind: "refused", status: 400, error: `Could not write the file: ${(err as Error).message}` };
  }
  const ignored = await gitignore(folder.path, addToGitignore).catch(() => "missing" as const);
  const prompt = claudeHandoffPrompt(SHELL, relativePath, Buffer.byteLength(text, "utf8"), ARGUMENT_LIMIT);
  return {
    kind: "done",
    result: {
      path: join(folder.path, relativePath),
      relativePath,
      directory: folder.path,
      command: commandInFolder(folder.path, `claude ${prompt}`),
      gitignore: ignored,
    },
  };
}

export async function sendToOpencode(typedFolder: string, text: string, mode: OpencodeHandoffMode, title: string): Promise<HandoffOutcome<OpencodeHandoffResult>> {
  if (OPENCODE_TARGET.kind === "not_configured") return { kind: "refused", status: 400, error: `opencode is not configured. ${OPENCODE_TARGET.reason}` };
  const folder = await projectFolder(typedFolder);
  if (folder.kind === "refused") return { kind: "refused", status: 400, error: folder.reason };
  try {
    const session = await startAgentSession(folder.path, title, text, mode);
    return {
      kind: "done",
      result: {
        sessionId: session.id,
        title: session.title,
        directory: session.directory,
        mode,
        command: `opencode --server ${shellQuote(OPENCODE_TARGET.url)} --session ${shellQuote(session.id)} ${shellQuote(session.directory)}`,
      },
    };
  } catch (err) {
    return { kind: "refused", status: 502, error: (err as Error).message };
  }
}
