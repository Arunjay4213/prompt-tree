// JSON file store for conversations: <folder>/<id>.json under the data folder (server/paths.ts: the repo's
// data folder, or the per-user folder when started with the prompt-tree command), where the folder is
// demo in demo mode and conversations in every other mode, so demo and test
// conversations never mix with real ones. The folder is chosen once at startup from the mode.
// The server stores each conversation exactly as the web app sent it. The one exception is
// updateConversation at the end: a coding agent's side question adds a branch.

import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Conversation, ConversationSummary } from "../shared/api";
import { PROJECT_SAMPLE } from "./demo/agent";
import { SAMPLE } from "./demo/sample";
import { MODE } from "./model";
import { DATA_ROOT } from "./paths";

export { PROJECT_ROOT } from "./paths";
export const CONVERSATIONS_DIR = join(DATA_ROOT, MODE === "demo" ? "demo" : "conversations");

// Callers must validate `id` with CONVERSATION_ID_PATTERN first.
function conversationPath(id: string): string {
  return join(CONVERSATIONS_DIR, `${id}.json`);
}

// The summary of each file as last read, by file name, with the file's change time and size when it
// was read. An imported history can be thousands of files, so the list reads only files that changed.
const summaryCache = new Map<string, { mtimeMs: number; size: number; summary: ConversationSummary }>();

async function readSummary(name: string): Promise<ConversationSummary> {
  const path = join(CONVERSATIONS_DIR, name);
  const { mtimeMs, size } = await stat(path);
  const cached = summaryCache.get(name);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.summary;
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  const { id, title, updatedAt, imported } = parsed as Record<string, unknown>;
  if (typeof id !== "string" || typeof title !== "string" || typeof updatedAt !== "number") {
    throw new Error("missing id, title or updatedAt");
  }
  const source = (imported as { source?: unknown } | undefined)?.source;
  const summary: ConversationSummary = { id, title, updatedAt };
  if (source === "chatgpt" || source === "claude" || source === "openwebui") summary.imported = source;
  summaryCache.set(name, { mtimeMs, size, summary });
  return summary;
}

export async function listConversations(): Promise<ConversationSummary[]> {
  await mkdir(CONVERSATIONS_DIR, { recursive: true });
  const names = (await readdir(CONVERSATIONS_DIR)).filter((name) => name.endsWith(".json"));
  const summaries: ConversationSummary[] = [];
  for (const name of names) {
    try {
      summaries.push(await readSummary(name));
    } catch (err) {
      console.warn(`Skipping unreadable conversation file ${name}: ${(err as Error).message}`);
    }
  }
  return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
}

// In demo mode, an empty folder gets the recorded sample conversation, so a first visit shows the
// real product. A visitor who deletes it gets it back only when the folder is empty at a later start.
export async function seedDemoSample(): Promise<void> {
  if (MODE !== "demo" || SAMPLE === null) return;
  await mkdir(CONVERSATIONS_DIR, { recursive: true });
  if ((await readdir(CONVERSATIONS_DIR)).some((name) => name.endsWith(".json"))) return;
  const now = Date.now();
  await writeConversation(SAMPLE.conversation.id, { ...SAMPLE.conversation, createdAt: now, updatedAt: now });
  // The recorded project conversation, a little older so the main sample stays first in the list.
  if (PROJECT_SAMPLE !== null) await writeConversation(PROJECT_SAMPLE.id, { ...PROJECT_SAMPLE, createdAt: now - 1000, updatedAt: now - 1000 });
}

// Returns the raw JSON text, or null when there is no such conversation.
export async function readConversation(id: string): Promise<string | null> {
  try {
    return await readFile(conversationPath(id), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

// Atomic write: a temp file in the same folder, then rename over the target. Also used for explorations.
// On Windows a rename over a file fails with EPERM, EACCES or EBUSY while another program has the file
// open for a moment (a read of the same file by this server, a virus scanner, a search indexer), so it
// is tried again for up to about two seconds. Elsewhere the first try works.
const BUSY = new Set(["EPERM", "EACCES", "EBUSY"]);

export async function writeFileAtomic(target: string, text: string): Promise<void> {
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, text, "utf8");
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(temp, target);
      return;
    } catch (err) {
      if (attempt < 20 && BUSY.has((err as NodeJS.ErrnoException).code ?? "")) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 10));
        continue;
      }
      await rm(temp, { force: true });
      throw err;
    }
  }
}

async function writeConversation(id: string, conversation: unknown): Promise<void> {
  await mkdir(CONVERSATIONS_DIR, { recursive: true });
  await writeFileAtomic(conversationPath(id), JSON.stringify(conversation));
}

// Saves and deletes for one id run one after another, so a version check and its write
// never interleave with another save or delete of the same conversation.
// Each entry is the tail of that id's chain. It never rejects, and it is removed when the chain is idle.
const locks = new Map<string, Promise<void>>();

export async function withLock<T>(id: string, work: () => Promise<T>): Promise<T> {
  const run = (locks.get(id) ?? Promise.resolve()).then(work);
  const tail = run.then(() => undefined, () => undefined);
  locks.set(id, tail);
  try {
    return await run;
  } finally {
    if (locks.get(id) === tail) locks.delete(id);
  }
}

// The value of the X-Base-Version header: `new`, or the decimal updatedAt the save is based on.
export type BaseVersion = { kind: "new" } | { kind: "version"; updatedAt: string };

export type SaveOutcome = { kind: "written" } | { kind: "conflict"; currentUpdatedAt: number | null };

// The stored updatedAt, or null when there is no file.
// A file that cannot be read as a conversation counts as missing, so a `new` save can replace it.
async function storedUpdatedAt(id: string): Promise<number | null> {
  const text = await readConversation(id);
  if (text === null) return null;
  try {
    const { updatedAt } = JSON.parse(text) as Record<string, unknown>;
    if (typeof updatedAt === "number") return updatedAt;
  } catch {
    // fall through to the warning below
  }
  console.warn(`Conversation file ${id}.json is unreadable; treating it as missing.`);
  return null;
}

export function saveConversation(id: string, base: BaseVersion, conversation: unknown): Promise<SaveOutcome> {
  return withLock(id, async () => {
    const current = await storedUpdatedAt(id);
    const matches = current === null ? base.kind === "new" : base.kind === "version" && base.updatedAt === String(current);
    if (!matches) return { kind: "conflict", currentUpdatedAt: current };
    await writeConversation(id, conversation);
    return { kind: "written" };
  });
}

export function deleteConversation(id: string): Promise<void> {
  return withLock(id, () => rm(conversationPath(id), { force: true }));
}

// The one change the server makes to a conversation itself: a coding agent's side question
// (ask_in_branch in server/mcp.ts) adds a branch. `change` gets the stored conversation and the
// `updatedAt` the changed one will be saved with, and returns the changed conversation (with that
// `updatedAt`) or a reason to refuse. It runs under the same lock as saves, so a save never lands
// between the read and the write; a tab whose save was based on the older version gets a 409.
export type UpdateOutcome<T> = { kind: "written"; conversation: Conversation; result: T } | { kind: "missing" } | { kind: "refused"; reason: string };
export type Change<T> = { kind: "changed"; conversation: Conversation; result: T } | { kind: "refused"; reason: string };

export function updateConversation<T>(id: string, change: (stored: Conversation, savedAt: number) => Change<T>): Promise<UpdateOutcome<T>> {
  return withLock(id, async () => {
    const text = await readConversation(id);
    if (text === null) return { kind: "missing" };
    const stored = JSON.parse(text) as Conversation;
    // Always newer than the stored version, even when a tab's clock ran ahead of this one.
    const savedAt = Math.max(Date.now(), stored.updatedAt + 1);
    const changed = change(stored, savedAt);
    if (changed.kind === "refused") return changed;
    await writeConversation(id, changed.conversation);
    return { kind: "written", conversation: changed.conversation, result: changed.result };
  });
}
