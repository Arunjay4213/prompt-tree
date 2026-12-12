// The import worker: reads chat export files and builds conversations off the page's thread, so a file
// of hundreds of megabytes never freezes the page. The files are read here, in the browser; nothing is
// uploaded. Only the conversations the person picks are sent to the local server, one at a time.
//
// Messages in:  { kind: "read", files: File[] }, then { kind: "build", ids: string[], importedAt: number }
// Messages out: ImportWorkerReply (see below)

import type { Conversation } from "../shared/api";
import { readExport, summarize, toConversations, type ChatSummary, type SourceChat } from "./importChats";

export type ImportWorkerRequest = { kind: "read"; files: File[] } | { kind: "build"; ids: string[]; importedAt: number };

// reading: one file is being read (index of total), so the dialog can say which.
// listed:  every file is read; the chats, and the files that could not be used with the reason.
// built:   a batch of conversations for the picked chats; `done` on the last batch.
export type ImportWorkerReply =
  | { kind: "reading"; name: string; index: number; total: number }
  | { kind: "listed"; chats: ChatSummary[]; empty: number; problems: { name: string; reason: string }[] }
  | { kind: "built"; conversations: Conversation[]; done: boolean };

const BATCH = 20;

// The chats of the files read last, by the conversation id they import under.
let chats = new Map<string, SourceChat>();

function reply(message: ImportWorkerReply) {
  postMessage(message);
}

async function read(files: File[]) {
  chats = new Map();
  const summaries: ChatSummary[] = [];
  const problems: { name: string; reason: string }[] = [];
  let empty = 0;
  for (const [index, file] of files.entries()) {
    reply({ kind: "reading", name: file.name, index, total: files.length });
    let data: unknown;
    try {
      data = JSON.parse(await file.text());
    } catch {
      problems.push({ name: file.name, reason: file.name.endsWith(".zip") ? "Unzip the export first, then pick conversations.json from it." : "This is not a JSON file." });
      continue;
    }
    const result = readExport(data);
    if (result.kind === "unknown") {
      problems.push({ name: file.name, reason: result.reason });
      continue;
    }
    for (const chat of result.chats) {
      const summary = summarize(chat);
      if (summary.messages === 0) {
        empty++;
        continue;
      }
      if (chats.has(summary.id)) continue;
      chats.set(summary.id, chat);
      summaries.push(summary);
    }
  }
  // Chats with branches first, because they are what a plain chat app hides; newest first within each.
  summaries.sort((a, b) => Number(b.forks > 0) - Number(a.forks > 0) || (b.time ?? 0) - (a.time ?? 0));
  reply({ kind: "listed", chats: summaries, empty, problems });
}

function build(ids: string[], importedAt: number) {
  let batch: Conversation[] = [];
  for (const id of ids) {
    const chat = chats.get(id);
    if (chat !== undefined) batch.push(...toConversations(chat, importedAt));
    if (batch.length >= BATCH) {
      reply({ kind: "built", conversations: batch, done: false });
      batch = [];
    }
  }
  reply({ kind: "built", conversations: batch, done: true });
}

onmessage = (event: MessageEvent<ImportWorkerRequest>) => {
  const request = event.data;
  if (request.kind === "read") void read(request.files);
  else build(request.ids, request.importedAt);
};
