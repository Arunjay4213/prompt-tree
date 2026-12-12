// Reading chat history exports from other apps and turning each chat into a prompt-tree conversation.
// Pure functions, no React and no fetch. Runs inside the import worker (src/importWorker.ts), so a
// large file never blocks the page.
//
// The formats, as documented by public parsers of real exports (convoviz, chatgpt-exporter, the
// Open WebUI source). Every field is treated as optional, because these formats change without notice.
// - ChatGPT `conversations.json` (or `conversations-000.json`, ... in large exports): an array of
//   conversations, each with a `mapping` of nodes { id, parent, children?, message }. Every edit and
//   every regenerated answer is kept as a sibling node, so the export holds the whole tree.
//   `current_node` is the leaf the person last looked at. Newer exports drop `children`, so the tree is
//   rebuilt from `parent`.
// - Claude `conversations.json`: an array of { uuid, name, created_at, chat_messages[] }. Exports from
//   2026 on have `parent_message_uuid` on every message (the zero uuid at the top), so they hold edits
//   and retries too; older exports have only the shown line, chained here by time. No model names.
// - Open WebUI chat export: an array of { id, title, chat: { history: { messages: { <id>: { parentId,
//   childrenIds, role, content, model, timestamp } }, currentId } } }. It keeps branches as well.

import type { Conversation, ImportSource, Thread, Turn } from "../shared/api";

export const SOURCE_LABEL: Record<ImportSource, string> = { chatgpt: "ChatGPT", claude: "Claude", openwebui: "Open WebUI" };

// One message of a chat, in one shape for every format.
// hidden: not shown in the original app (system prompts, memory, reasoning, browsing plumbing);
// left out of the tree, and its children hang from its nearest shown ancestor instead.
type Message = {
  id: string;
  parent: string | null;
  role: "user" | "assistant";
  text: string;
  model: string | null;
  time: number | null; // ms
  hidden: boolean;
};

// One chat read from the file, before it becomes a conversation.
export type SourceChat = {
  source: ImportSource;
  sourceId: string;
  title: string;
  createdAt: number | null; // ms
  updatedAt: number | null; // ms
  messages: Message[];
  activeLeaf: string | null; // the message the person last looked at, when the format records it
};

// What the import list shows for one chat.
export type ChatSummary = {
  id: string; // the conversation id it is imported under (stable, so a second import finds it)
  source: ImportSource;
  title: string;
  time: number | null; // ms, last change or start
  messages: number;
  forks: number; // extra versions made by editing a message or regenerating an answer
};

// The result of reading one file.
export type ReadResult = { kind: "read"; source: ImportSource; chats: SourceChat[] } | { kind: "unknown"; reason: string };

// ---------- small helpers ----------

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

// Seconds (ChatGPT, Open WebUI), milliseconds, or an ISO date string (Claude), as ms.
function toMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value < 1e11 ? Math.round(value * 1000) : Math.round(value);
  if (typeof value === "string" && value !== "") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function fence(text: string, language = ""): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const marks = "`".repeat(longest + 1);
  return `${marks}${language}\n${text.replace(/\n+$/, "")}\n${marks}`;
}

function joinParts(parts: string[]): string {
  return parts.map((p) => p.trim()).filter((p) => p !== "").join("\n\n");
}

// A conversation id from the source app's id: `<source>-<id>` when the id is already plain, otherwise
// a hash of it. The same chat always gets the same id, which is how a second import is recognised.
function conversationId(source: ImportSource, sourceId: string): string {
  const plain = sourceId.toLowerCase();
  if (/^[a-z0-9-]{1,48}$/.test(plain)) return `${source}-${plain}`.padEnd(8, "0");
  let hash = 0xcbf29ce484222325n;
  for (const char of sourceId) hash = BigInt.asUintN(64, (hash ^ BigInt(char.codePointAt(0)!)) * 0x100000001b3n);
  return `${source}-${hash.toString(16).padStart(16, "0")}`;
}

// ---------- ChatGPT ----------

// Image parts point at files in the export as "sediment://file_..." or "file-service://file-...";
// the message's attachments give their names.
function chatgptPart(part: unknown, names: Map<string, string>, role: string): string {
  if (typeof part === "string") return part;
  const p = obj(part);
  if (p === null) return "";
  switch (p.content_type) {
    case "image_asset_pointer": {
      const pointer = str(p.asset_pointer) ?? "";
      const fileId = pointer.replace(/^[a-z-]+:\/\//, "");
      const name = names.get(fileId);
      const prompt = str(obj(obj(p.metadata)?.dalle)?.prompt);
      if (prompt) return `[Generated image: ${prompt}]`;
      return role === "user" ? `[Image${name ? `: ${name}` : ""}]` : "[Image]";
    }
    case "audio_transcription":
      return str(p.text) ?? "";
    case "audio_asset_pointer":
    case "real_time_user_audio_video_asset_pointer":
      return "[Audio]";
    case "text":
      return str(p.text) ?? "";
    default:
      return str(p.text) ?? "[Attachment]";
  }
}

const CHATGPT_HIDDEN_TYPES = new Set([
  "thoughts",
  "reasoning_recap",
  "user_editable_context",
  "model_editable_context",
  "tether_browsing_display",
  "tether_browsing_code",
  "sonic_webpage",
  "system_error",
]);

function chatgptMessage(nodeId: string, node: Obj): Message {
  const message = obj(node.message);
  const parent = str(node.parent);
  const author = obj(message?.author);
  const roleName = str(author?.role) ?? "";
  const content = obj(message?.content);
  const type = str(content?.content_type) ?? "text";
  const metadata = obj(message?.metadata);
  const time = toMs(message?.create_time);
  const model = str(metadata?.model_slug) ?? str(metadata?.default_model_slug);
  const base = { id: nodeId, parent, role: roleName === "user" ? "user" : "assistant", model: roleName === "user" ? null : model, time } as const;
  const visuallyHidden = metadata?.is_visually_hidden_from_conversation === true;
  if (message === null || roleName === "system" || visuallyHidden || CHATGPT_HIDDEN_TYPES.has(type)) return { ...base, text: "", hidden: true };
  // Tool messages: code output is shown, as ChatGPT shows it; browsing and search results are not.
  if (roleName === "tool" && type !== "execution_output" && type !== "multimodal_text") return { ...base, text: "", hidden: true };

  const attachments = Array.isArray(metadata?.attachments) ? metadata.attachments.map(obj).filter((a) => a !== null) : [];
  const names = new Map(attachments.map((a) => [str(a.id) ?? "", str(a.name) ?? ""]));
  const pieces: string[] = [];
  switch (type) {
    case "text":
    case "multimodal_text": {
      const parts = Array.isArray(content?.parts) ? content.parts : [];
      pieces.push(parts.map((part) => chatgptPart(part, names, roleName)).join(type === "text" ? "" : "\n\n"));
      break;
    }
    case "code":
      pieces.push(fence(str(content?.text) ?? "", str(content?.language) === "unknown" ? "" : (str(content?.language) ?? "")));
      break;
    case "execution_output":
      pieces.push(`Output:\n\n${fence(str(content?.text) ?? "")}`);
      break;
    case "tether_quote": {
      const quote = (str(content?.text) ?? "").replace(/^/gm, "> ");
      const title = str(content?.title);
      pieces.push(title ? `${quote}\n>\n> ${title}` : quote);
      break;
    }
    default:
      pieces.push(str(content?.text) ?? str(content?.result) ?? (typeof content?.content === "string" ? content.content : ""));
  }
  // Files that are not shown as an image part (documents, spreadsheets) get a line of their own.
  const shownImages = new Set(
    (Array.isArray(content?.parts) ? content.parts : [])
      .map((part) => str(obj(part)?.asset_pointer)?.replace(/^[a-z-]+:\/\//, ""))
      .filter((id): id is string => id !== undefined && id !== null),
  );
  for (const a of attachments) {
    if (!shownImages.has(str(a.id) ?? "")) pieces.push(`[Attached file: ${str(a.name) || "unnamed"}]`);
  }
  const text = joinParts(pieces);
  return { ...base, text, hidden: text === "" };
}

function readChatgpt(items: unknown[]): SourceChat[] {
  const chats: SourceChat[] = [];
  for (const item of items) {
    const c = obj(item);
    const mapping = obj(c?.mapping);
    if (c === null || mapping === null) continue;
    const messages = Object.entries(mapping).map(([id, node]) => chatgptMessage(str(obj(node)?.id) ?? id, obj(node) ?? {}));
    chats.push({
      source: "chatgpt",
      sourceId: str(c.conversation_id) ?? str(c.id) ?? str(c.title) ?? "untitled",
      title: str(c.title) ?? "",
      createdAt: toMs(c.create_time),
      updatedAt: toMs(c.update_time),
      messages,
      activeLeaf: str(c.current_node),
    });
  }
  return chats;
}

// ---------- Claude ----------

const CLAUDE_ROOT = "00000000-0000-4000-8000-000000000000";

function claudeBlock(block: unknown): string {
  const b = obj(block);
  switch (b?.type) {
    case "text":
      return str(b.text) ?? "";
    case "voice_note":
      return str(b.text) ?? "";
    case "tool_use":
      return `[Used a tool: ${str(b.name) || "unnamed"}]`;
    case "image":
      return "[Image]";
    case "document":
      return "[Document]";
    default:
      // thinking, tool_result, injected_prompt_block, redacted_thinking, token_budget
      return "";
  }
}

function readClaude(items: unknown[]): SourceChat[] {
  const chats: SourceChat[] = [];
  for (const item of items) {
    const c = obj(item);
    const list = Array.isArray(c?.chat_messages) ? c.chat_messages : null;
    if (c === null || list === null) continue;
    const raw = list.map(obj).filter((m) => m !== null);
    // Older exports have no parent links: the messages are one line, in time order.
    const ordered = [...raw].sort((a, b) => (toMs(a.created_at) ?? 0) - (toMs(b.created_at) ?? 0));
    const ids = new Set(raw.map((m) => str(m.uuid)));
    const messages: Message[] = ordered.map((m, i) => {
      const id = str(m.uuid) ?? `message-${i}`;
      const linked = str(m.parent_message_uuid);
      const previous = i > 0 ? (str(ordered[i - 1]!.uuid) ?? `message-${i - 1}`) : null;
      // A parent that is not in the chat hangs the message from the one before it.
      const parent = linked === CLAUDE_ROOT ? null : linked !== null && ids.has(linked) ? linked : previous;
      const blocks = Array.isArray(m.content) ? m.content.map(claudeBlock) : [];
      const body = joinParts(blocks) || (str(m.text) ?? "");
      const files = [
        ...(Array.isArray(m.attachments) ? m.attachments : []).map((a) => `[Attached file: ${str(obj(a)?.file_name) || "pasted text"}]`),
        ...(Array.isArray(m.files) ? m.files : Array.isArray(m.files_v2) ? m.files_v2 : []).map((f) => `[File: ${str(obj(f)?.file_name) || "unnamed"}]`),
      ];
      const text = joinParts([body, ...files]);
      return { id, parent, role: m.sender === "human" ? "user" : "assistant", text, model: null, time: toMs(m.created_at), hidden: text === "" };
    });
    chats.push({
      source: "claude",
      sourceId: str(c.uuid) ?? str(c.name) ?? "untitled",
      title: str(c.name) ?? "",
      createdAt: toMs(c.created_at),
      updatedAt: toMs(c.updated_at),
      messages,
      activeLeaf: null,
    });
  }
  return chats;
}

// ---------- Open WebUI ----------

function openWebuiFiles(files: unknown): string[] {
  if (!Array.isArray(files)) return [];
  return files.map((f) => {
    const file = obj(f);
    const name = str(file?.name) ?? str(obj(file?.file)?.filename) ?? "";
    return file?.type === "image" ? `[Image${name ? `: ${name}` : ""}]` : `[Attached file: ${name || "unnamed"}]`;
  });
}

function readOpenWebui(items: unknown[]): SourceChat[] {
  const chats: SourceChat[] = [];
  for (const item of items) {
    const c = obj(item);
    const chat = obj(c?.chat);
    if (c === null || chat === null) continue;
    const history = obj(chat.history);
    const map = obj(history?.messages);
    let raw: Obj[];
    let activeLeaf: string | null = null;
    if (map !== null) {
      raw = Object.entries(map).map(([id, m]) => ({ id, ...(obj(m) ?? {}) }));
      activeLeaf = str(history?.currentId);
    } else {
      // Older chats keep only the shown line.
      raw = (Array.isArray(chat.messages) ? chat.messages : []).map(obj).filter((m) => m !== null);
      raw = raw.map((m, i) => ({ ...m, parentId: i > 0 ? (str(raw[i - 1]!.id) ?? `message-${i - 1}`) : null, id: str(m.id) ?? `message-${i}` }));
    }
    const messages: Message[] = raw.map((m) => {
      const text = joinParts([typeof m.content === "string" ? m.content : "", ...openWebuiFiles(m.files)]);
      return {
        id: str(m.id) ?? "",
        parent: str(m.parentId),
        role: m.role === "user" ? "user" : "assistant",
        text,
        model: m.role === "assistant" ? (str(m.model) ?? null) : null,
        time: toMs(m.timestamp),
        hidden: m.role === "system" || text === "",
      };
    });
    const id = str(c.id) ?? str(chat.id) ?? "untitled";
    chats.push({
      source: "openwebui",
      sourceId: id,
      title: str(c.title) ?? str(chat.title) ?? "",
      createdAt: toMs(c.created_at) ?? toMs(chat.timestamp),
      updatedAt: toMs(c.updated_at),
      messages,
      activeLeaf,
    });
  }
  return chats;
}

// ---------- reading a file ----------

// Which app an export comes from, by the fields its chats have.
export function readExport(data: unknown): ReadResult {
  const wrapped = obj(data);
  const items: unknown[] = Array.isArray(data)
    ? data
    : Array.isArray(wrapped?.conversations)
      ? (wrapped.conversations as unknown[])
      : wrapped !== null
        ? [wrapped]
        : [];
  const first = items.map(obj).find((item) => item !== null);
  if (first === undefined) return { kind: "unknown", reason: "The file holds no chats." };
  if (obj(first.mapping) !== null) return { kind: "read", source: "chatgpt", chats: readChatgpt(items) };
  if (Array.isArray(first.chat_messages)) return { kind: "read", source: "claude", chats: readClaude(items) };
  if (obj(first.chat) !== null) return { kind: "read", source: "openwebui", chats: readOpenWebui(items) };
  return {
    kind: "unknown",
    reason: "This is not a ChatGPT, Claude or Open WebUI chat export. Pick conversations.json from the unzipped export.",
  };
}

// ---------- the shown tree ----------

// The shown messages, each hung from its nearest shown ancestor, with children in time order.
type ShownTree = { byId: Map<string, Message>; children: Map<string | null, Message[]>; activePath: Set<string> };

function shownTree(chat: SourceChat): ShownTree {
  const all = new Map(chat.messages.map((m) => [m.id, m]));
  const shownParent = new Map<string, string | null>();
  // Iterative, with a guard against parent loops in a broken file.
  const resolve = (start: Message): string | null => {
    const trail: string[] = [];
    let parentId = start.parent;
    let answer: string | null = null;
    const seen = new Set<string>([start.id]);
    while (parentId !== null) {
      if (shownParent.has(parentId)) {
        answer = shownParent.get(parentId)!;
        const node = all.get(parentId);
        if (node && !node.hidden) answer = parentId;
        break;
      }
      const node = all.get(parentId);
      if (node === undefined || seen.has(parentId)) break;
      seen.add(parentId);
      if (!node.hidden) {
        answer = parentId;
        break;
      }
      trail.push(parentId);
      parentId = node.parent;
    }
    for (const id of trail) shownParent.set(id, answer);
    return answer;
  };
  const byId = new Map<string, Message>();
  const children = new Map<string | null, Message[]>();
  for (const m of chat.messages) {
    if (m.hidden) continue;
    byId.set(m.id, m);
    const parent = resolve(m);
    shownParent.set(m.id, parent);
    const list = children.get(parent) ?? [];
    list.push(m);
    children.set(parent, list);
  }
  for (const list of children.values()) list.sort((a, b) => (a.time ?? 0) - (b.time ?? 0));

  // The line the person last looked at: from the recorded leaf, or the newest leaf, up to the top.
  let leaf = chat.activeLeaf !== null ? all.get(chat.activeLeaf) : undefined;
  if (leaf === undefined) {
    for (const m of byId.values()) if (!children.has(m.id) && (leaf === undefined || (m.time ?? 0) >= (leaf.time ?? 0))) leaf = m;
  }
  const activePath = new Set<string>();
  for (let id: string | null = leaf?.id ?? null; id !== null && !activePath.has(id); id = all.get(id)?.parent ?? null) activePath.add(id);
  return { byId, children, activePath };
}

export function summarize(chat: SourceChat): ChatSummary {
  const shown = shownTree(chat);
  let forks = 0;
  for (const list of shown.children.values()) forks += Math.max(0, list.length - 1);
  return {
    id: conversationId(chat.source, chat.sourceId),
    source: chat.source,
    title: chatTitle(chat, shown),
    time: chat.updatedAt ?? chat.createdAt,
    messages: shown.byId.size,
    forks,
  };
}

function chatTitle(chat: SourceChat, shown: ShownTree): string {
  const title = chat.title.trim();
  if (title !== "") return title;
  const first = (shown.children.get(null) ?? [])[0];
  const line = first?.text.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";
  return line === "" ? "Untitled chat" : line.length > 60 ? `${line.slice(0, 57).trimEnd()}...` : line;
}

// ---------- building the conversation ----------

// One possible next turn: a prompt and one line of answer messages after it.
// prompt is null when the chat starts with an answer (a custom GPT's greeting).
// end is the last message of the turn; the next turns hang from it.
type Step = { prompt: Message | null; answer: Message[]; end: Message };

const TITLE_MAX = 60;

function cut(text: string): string {
  const line = text.replace(/[#>*_`[\]]/g, "").replace(/\s+/g, " ").trim();
  if (line.length <= TITLE_MAX) return line;
  const room = line.slice(0, TITLE_MAX - 3);
  const space = room.lastIndexOf(" ");
  return `${(space > 0 ? room.slice(0, space) : room).trimEnd()}...`;
}

// Every line of answer messages that starts at one of `starts`, one per regenerated version.
// A message that has both answer and prompt children ends a line too, so nothing is left out.
function linesFrom(tree: ShownTree, starts: Message[]): Message[][] {
  const lines: Message[][] = [];
  const stack: Message[][] = starts.map((m) => [m]);
  while (stack.length > 0) {
    const line = stack.pop()!;
    const children = tree.children.get(line.at(-1)!.id) ?? [];
    const next = children.filter((m) => m.role === "assistant");
    if (next.length === 0 || children.some((m) => m.role === "user")) lines.push(line);
    for (const m of next) stack.push([...line, m]);
  }
  return lines;
}

// The possible next turns after a message (or at the top, for null), the one on the line the person
// last looked at first, the other versions after it in time order.
function stepsAfter(tree: ShownTree, parentId: string | null): Step[] {
  const steps: Step[] = [];
  for (const m of tree.children.get(parentId) ?? []) {
    if (m.role === "assistant") {
      // Only at the top: an answer with no prompt before it (a custom GPT's greeting).
      for (const line of linesFrom(tree, [m])) steps.push({ prompt: null, answer: line, end: line.at(-1)! });
      continue;
    }
    const children = tree.children.get(m.id) ?? [];
    const lines = linesFrom(tree, children.filter((c) => c.role === "assistant"));
    if (lines.length === 0 || children.some((c) => c.role === "user")) steps.push({ prompt: m, answer: [], end: m });
    for (const line of lines) steps.push({ prompt: m, answer: line, end: line.at(-1)! });
  }
  const onPath = (s: Step) => tree.activePath.has(s.end.id);
  const time = (s: Step) => s.prompt?.time ?? s.answer[0]?.time ?? 0;
  return steps.sort((a, b) => Number(onPath(b)) - Number(onPath(a)) || time(a) - time(b) || (a.answer[0]?.time ?? 0) - (b.answer[0]?.time ?? 0));
}

function turnFrom(step: Step, source: ImportSource, fallbackTime: number): Turn {
  const answer = step.answer.map((m) => m.text).join("\n\n");
  const model = step.answer.map((m) => m.model).filter((m) => m !== null).at(-1) ?? null;
  const prompt = step.prompt?.text ?? "(The chat started with this answer.)";
  const unanswered = step.answer.length === 0;
  return {
    id: crypto.randomUUID(),
    prompt,
    answer,
    status: unanswered ? "failed" : "complete",
    error: unanswered ? "This message has no answer in the imported file." : null,
    createdAt: step.prompt?.time ?? step.answer[0]?.time ?? fallbackTime,
    // Shown as the model name; a model the server does not offer is never sent (the current choice is used).
    model: model === null ? null : `${source}:${model}`,
  };
}

// How a branch card is titled: an edited message by its new text, a regenerated answer by its prompt.
function branchTitle(step: Step, mainStep: Step | undefined): string {
  const prompt = step.prompt?.text ?? "";
  if (mainStep !== undefined && mainStep.prompt?.id === step.prompt?.id) return cut(`Other answer: ${prompt}`);
  return cut(prompt) || "Other version";
}

// One chat as one or more conversations. The first one holds the line the person last looked at;
// every other version of a later message is a branch card in it. A conversation cannot have two first
// cards, so other versions of the very first message become conversations of their own
// ("..., version 2"), each with its own branches.
export function toConversations(chat: SourceChat, importedAt: number): Conversation[] {
  const tree = shownTree(chat);
  const baseId = conversationId(chat.source, chat.sourceId);
  const title = chatTitle(chat, tree);
  const created = chat.createdAt ?? chat.updatedAt ?? importedAt;
  const updated = chat.updatedAt ?? created;

  return stepsAfter(tree, null).map((first, version) => {
    const threads: Thread[] = [];
    const newThread = (parent: Thread["parent"], threadTitle: string, at: number): Thread => {
      const thread: Thread = { id: crypto.randomUUID(), parent, title: threadTitle, titleSource: "user", cardView: "open", branchesView: "shown", turns: [], createdAt: at };
      threads.push(thread);
      return thread;
    };
    const root = newThread(null, version === 0 ? title : `${title}, version ${version + 1}`, created);
    // Each pending entry is a thread and the steps that may continue it. Iterative, so a chat with
    // thousands of messages or deep forks never overflows the stack.
    const pending: { thread: Thread; steps: Step[] }[] = [{ thread: root, steps: [first] }];
    while (pending.length > 0) {
      const { thread, steps: firstChoice } = pending.pop()!;
      let steps = firstChoice;
      while (steps.length > 0) {
        const [main, ...others] = steps;
        const last = thread.turns.at(-1);
        if (last !== undefined) {
          for (const other of others) {
            const at = other.prompt?.time ?? other.answer[0]?.time ?? created;
            pending.push({ thread: newThread({ threadId: thread.id, turnId: last.id }, branchTitle(other, main), at), steps: [other] });
          }
        }
        thread.turns.push(turnFrom(main!, chat.source, created));
        steps = stepsAfter(tree, main!.end.id);
      }
    }
    return {
      id: version === 0 ? baseId : `${baseId}-v${version + 1}`,
      title: version === 0 ? title : `${title}, version ${version + 1}`,
      titleSource: "user",
      createdAt: created,
      updatedAt: updated,
      threads,
      clips: [],
      output: { status: "empty", text: "", instruction: "", error: null, model: null },
      imported: { source: chat.source, sourceId: chat.sourceId, importedAt },
    };
  });
}
