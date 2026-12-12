// All tree logic as pure functions over Conversation.
// No React and no fetch in this file.

import type { BranchKind, ChatMessage, Clip, ComparisonTable, ContextPin, Conversation, FinalOutput, SiblingSet, Thread, TitleSource, Turn, Usage } from "../shared/api";
import { plainPreview } from "./text";

// Canvas geometry, shared by the layout and the card components.
export const CARD_WIDTH = 380;
export const COLUMN_GAP = 72;
export const ROW_GAP = 24;
export const HEADER_HEIGHT = 40;

export const UNTITLED_THREAD = "New branch";
export const UNTITLED_CONVERSATION = "New conversation";

// The answer of an allowed action, or the reason it is not allowed (shown in a tooltip).
export type Allowed = { ok: true } | { ok: false; reason: string };

// ---------- small helpers ----------

export function newId(): string {
  return crypto.randomUUID();
}

const TITLE_MAX = 60;

// A title of at most TITLE_MAX characters: a longer text is cut at the last space before the limit
// and ends in "...". Only a text without any space there is cut inside a word.
function cutTitle(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= TITLE_MAX) return line;
  const room = line.slice(0, TITLE_MAX - 3);
  const space = room.lastIndexOf(" ");
  return `${(space > 0 ? room.slice(0, space) : room).trimEnd()}...`;
}

// The title cut from a prompt: its first line that is not a quote (the user's own words after a
// quoted selection), or else the quoted text without quote marks, list marks or other markdown.
function titleFromPrompt(prompt: string): string {
  const own = prompt.split("\n").find((line) => line.trim() !== "" && !/^\s*>/.test(line));
  if (own !== undefined) return cutTitle(plainPreview(own) || own);
  return cutTitle(plainPreview(prompt.replace(/^\s*>\s?/gm, "")));
}

// The model's reply to a title request, cut down to a title: its first non-empty line without a
// "Title:" label, markdown marks, surrounding quotes or trailing punctuation, cut like any title.
// "" when nothing usable is left.
export function titleFromModel(reply: string): string {
  const line = reply.split("\n").find((l) => l.trim() !== "") ?? "";
  const cleaned = plainPreview(line)
    .replace(/^\s*title\s*:\s*/i, "")
    .replace(/^[\s"'`“”‘’«»]+/, "")
    .replace(/[\s"'`“”‘’«».,;:!?…]+$/, "");
  return cutTitle(cleaned);
}

export function threadTitle(thread: Thread): string {
  return thread.title.trim() || UNTITLED_THREAD;
}

export function conversationTitle(conv: { title: string }): string {
  return conv.title.trim() || UNTITLED_CONVERSATION;
}

export function findThread(conv: Conversation, threadId: string): Thread | undefined {
  return conv.threads.find((t) => t.id === threadId);
}

export function findTurn(conv: Conversation, turnId: string): { thread: Thread; turn: Turn; index: number } | undefined {
  for (const thread of conv.threads) {
    const index = thread.turns.findIndex((t) => t.id === turnId);
    const turn = thread.turns[index];
    if (turn) return { thread, turn, index };
  }
  return undefined;
}

export function rootThread(conv: Conversation): Thread {
  const root = conv.threads[0];
  if (!root) throw new Error("Conversation has no root thread");
  return root;
}

// A conversation is blank while its root thread has no turns: the start box is shown.
export function isBlank(conv: Conversation): boolean {
  return rootThread(conv).turns.length === 0;
}

function replaceThread(conv: Conversation, thread: Thread): Conversation {
  return { ...conv, threads: conv.threads.map((t) => (t.id === thread.id ? thread : t)) };
}

// The branches of a thread in drawn order: by the index of the turn they leave from, then by creation time.
export function childThreads(conv: Conversation, threadId: string): Thread[] {
  const parent = findThread(conv, threadId);
  if (!parent) return [];
  const turnIndex = (turnId: string) => parent.turns.findIndex((t) => t.id === turnId);
  return conv.threads
    .filter((t) => t.parent?.threadId === threadId)
    .sort((a, b) => turnIndex(a.parent!.turnId) - turnIndex(b.parent!.turnId) || a.createdAt - b.createdAt);
}

export function childrenOfTurn(conv: Conversation, turnId: string): Thread[] {
  return conv.threads.filter((t) => t.parent?.turnId === turnId).sort((a, b) => a.createdAt - b.createdAt);
}

// Ids of a thread and every thread below it.
export function subtreeIds(conv: Conversation, threadId: string): Set<string> {
  const ids = new Set<string>([threadId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of conv.threads) {
      if (t.parent && ids.has(t.parent.threadId) && !ids.has(t.id)) {
        ids.add(t.id);
        grew = true;
      }
    }
  }
  return ids;
}

// Root first, then each ancestor down to (and including) the given thread.
export function ancestorPath(conv: Conversation, threadId: string): Thread[] {
  const path: Thread[] = [];
  let current = findThread(conv, threadId);
  while (current) {
    path.unshift(current);
    current = current.parent ? findThread(conv, current.parent.threadId) : undefined;
  }
  return path;
}

// Path numbers: the root is "ROOT", its branches "1", "2" in drawn order, their branches "1.1", "1.2".
export function pathNumbers(conv: Conversation): Record<string, string> {
  const numbers: Record<string, string> = {};
  const visit = (thread: Thread, number: string) => {
    numbers[thread.id] = number;
    childThreads(conv, thread.id).forEach((child, i) => {
      visit(child, thread.parent === null ? `${i + 1}` : `${number}.${i + 1}`);
    });
  };
  visit(rootThread(conv), "ROOT");
  return numbers;
}

export function isInFlight(turn: Turn): boolean {
  return turn.status === "waiting" || turn.status === "streaming";
}

export function threadInFlight(thread: Thread): boolean {
  return thread.turns.some(isInFlight);
}

// A conversation is live while any turn or the combined output is being written.
export function conversationInFlight(conv: Conversation): boolean {
  return conv.threads.some(threadInFlight) || conv.output.status === "waiting" || conv.output.status === "streaming";
}

export function turnCount(conv: Conversation): number {
  return conv.threads.reduce((n, t) => n + t.turns.length, 0);
}

// complete and truncated answers, and stopped answers that have text, can be branched from and are
// sent as context.
export function canBranchFrom(turn: Turn): boolean {
  return turn.status === "complete" || turn.status === "truncated" || (turn.status === "stopped" && turn.answer.trim() !== "");
}

// ---------- create ----------

export function emptyOutput(): FinalOutput {
  return { status: "empty", text: "", instruction: "", error: null, model: null };
}

// `model` is the id of the model that will answer (null when no model is available).
function createTurn(prompt: string, model: string | null, now: number): Turn {
  return { id: newId(), prompt, answer: "", status: "waiting", error: null, model, createdAt: now };
}

function createThread(parent: Thread["parent"], title: string, titleSource: TitleSource, turns: Turn[], now: number): Thread {
  return { id: newId(), parent, title, titleSource, cardView: "open", branchesView: "shown", turns, createdAt: now };
}

// A new conversation has a root thread with no turns. Its first prompt will title it.
export function createConversation(now: number): Conversation {
  return {
    id: newId(),
    title: "",
    titleSource: "prompt",
    createdAt: now,
    updatedAt: now,
    threads: [createThread(null, "", "prompt", [], now)],
    clips: [],
    output: emptyOutput(),
  };
}

// "Send": append a new turn to the thread.
// The first prompt of an empty root thread re-titles the thread and the conversation.
// The first prompt of an untitled branch titles the branch.
export function appendTurn(
  conv: Conversation,
  threadId: string,
  prompt: string,
  model: string | null,
  now: number,
): { conv: Conversation; turnId: string } {
  const thread = findThread(conv, threadId);
  if (!thread) throw new Error("Thread not found");
  const turn = createTurn(prompt, model, now);
  const emptyRoot = thread.parent === null && thread.turns.length === 0;
  const untitled = thread.turns.length === 0 && thread.title.trim() === "";
  const retitle = emptyRoot || untitled;
  const titled: Thread = retitle ? { ...thread, title: titleFromPrompt(prompt), titleSource: "prompt" } : thread;
  const next = replaceThread(conv, { ...titled, turns: [...thread.turns, turn] });
  return { conv: emptyRoot ? { ...next, title: titleFromPrompt(prompt), titleSource: "prompt" } : next, turnId: turn.id };
}

// "Branch": an empty branch card right after the given turn. A given title (an option's) counts as
// the user's, so it is never replaced automatically.
export function createBranch(
  conv: Conversation,
  threadId: string,
  turnId: string,
  now: number,
  title = "",
): { conv: Conversation; threadId: string } {
  const thread = createThread({ threadId, turnId }, title, title === "" ? "prompt" : "user", [], now);
  return { conv: { ...conv, threads: [...conv.threads, thread] }, threadId: thread.id };
}

// "Another branch from the same message": an empty sibling of a branch, from the same turn.
export function createSiblingBranch(conv: Conversation, threadId: string, now: number): { conv: Conversation; threadId: string } | undefined {
  const parent = findThread(conv, threadId)?.parent;
  return parent ? createBranch(conv, parent.threadId, parent.turnId, now) : undefined;
}

// The one way of fanning out ("Ask each", and a message sent to several models): one branch per
// item from the given turn, each titled with its item's title (a user title) and holding its first
// turn, answered by the item's model. `branchKind` "after" continues after the turn; "same-message"
// answers the turn's message again (a first question sent to several models).
// Returns the new thread and turn ids in order.
export function createOptionBranches(
  conv: Conversation,
  threadId: string,
  turnId: string,
  options: { title: string; prompt: string; model: string | null }[],
  branchKind: BranchKind,
  now: number,
): { conv: Conversation; threadIds: string[]; turnIds: string[] } {
  const threads = options.map((o, i) => {
    const thread = createThread({ threadId, turnId }, o.title, "user", [createTurn(o.prompt, o.model, now + i)], now + i);
    return branchKind === "after" ? thread : { ...thread, branchKind };
  });
  return { conv: { ...conv, threads: [...conv.threads, ...threads] }, threadIds: threads.map((t) => t.id), turnIds: threads.map((t) => t.turns[0]!.id) };
}

// The branch of a turn made for an option: a child thread of that turn whose title is the option title.
export function optionBranch(conv: Conversation, turnId: string, title: string): Thread | undefined {
  return childrenOfTurn(conv, turnId).find((t) => t.title.trim() === title.trim());
}

// "New branch": a new branch after the last turn of the thread, holding the new prompt.
export function branchOffWithPrompt(
  conv: Conversation,
  threadId: string,
  prompt: string,
  model: string | null,
  now: number,
): { conv: Conversation; threadId: string; turnId: string } {
  const thread = findThread(conv, threadId);
  const last = thread?.turns.at(-1);
  if (!thread || !last) throw new Error("Nothing to branch from");
  const turn = createTurn(prompt, model, now);
  const branch = createThread({ threadId, turnId: last.id }, titleFromPrompt(prompt), "prompt", [turn], now);
  return { conv: { ...conv, threads: [...conv.threads, branch] }, threadId: branch.id, turnId: turn.id };
}

// The conversation's title and its root thread's title are one title: these set both, with one source.
function setRootTitle(conv: Conversation, title: string, titleSource: TitleSource): Conversation {
  const root = rootThread(conv);
  if (conv.title === title && conv.titleSource === titleSource && root.title === title && root.titleSource === titleSource) return conv;
  return { ...replaceThread(conv, { ...root, title, titleSource }), title, titleSource };
}

// A rename by the user: the title then counts as typed by the user and is never replaced
// automatically. Renaming the root thread renames the conversation too. An empty title changes nothing.
export function renameThread(conv: Conversation, threadId: string, title: string): Conversation {
  const thread = findThread(conv, threadId);
  const trimmed = title.trim();
  if (!thread || trimmed === "") return conv;
  if (thread.parent === null) return setRootTitle(conv, trimmed, "user");
  if (thread.title === trimmed && thread.titleSource === "user") return conv;
  return replaceThread(conv, { ...thread, title: trimmed, titleSource: "user" });
}

// A rename by the user (the top bar). It renames the root thread too. An empty title changes nothing.
export function renameConversation(conv: Conversation, title: string): Conversation {
  const trimmed = title.trim();
  return trimmed === "" ? conv : setRootTitle(conv, trimmed, "user");
}

// ---------- model titles ----------

// The first turn of a thread just finished. It is worth a model title when it finished as complete
// or truncated and the thread's title is still the one cut from the prompt. Returns the thread and the turn.
export function threadToTitle(conv: Conversation, turnId: string): { thread: Thread; turn: Turn } | undefined {
  const found = findTurn(conv, turnId);
  if (!found || found.index !== 0 || found.thread.titleSource !== "prompt") return undefined;
  return found.turn.status === "complete" || found.turn.status === "truncated" ? found : undefined;
}

// prompt -> model. Applied only while the thread exists and its title is still the prompt title:
// the user may have renamed it, or it may have been merged or deleted, while the title was written.
// For the root thread, the conversation takes the same title.
// An empty title changes nothing.
export function applyModelTitle(conv: Conversation, threadId: string, title: string): Conversation {
  const thread = findThread(conv, threadId);
  if (!thread || thread.titleSource !== "prompt" || title === "") return conv;
  if (thread.parent === null) return setRootTitle(conv, title, "model");
  return replaceThread(conv, { ...thread, title, titleSource: "model" });
}

// The setters return the same conversation when nothing changes, so no save is made for it.
export function setCardView(conv: Conversation, threadId: string, cardView: Thread["cardView"]): Conversation {
  const thread = findThread(conv, threadId);
  return thread && thread.cardView !== cardView ? replaceThread(conv, { ...thread, cardView }) : conv;
}

export function setAllCardViews(conv: Conversation, cardView: Thread["cardView"]): Conversation {
  if (conv.threads.every((t) => t.cardView === cardView)) return conv;
  return { ...conv, threads: conv.threads.map((t) => (t.cardView === cardView ? t : { ...t, cardView })) };
}

export function setBranchesView(conv: Conversation, threadId: string, branchesView: Thread["branchesView"]): Conversation {
  const thread = findThread(conv, threadId);
  return thread && thread.branchesView !== branchesView ? replaceThread(conv, { ...thread, branchesView }) : conv;
}

// Makes a thread's card visible: every ancestor that hides its branches shows them again.
// Returns the same conversation when nothing above the thread is hidden.
export function showBranchesAbove(conv: Conversation, threadId: string): Conversation {
  let next = conv;
  for (const ancestor of ancestorPath(conv, threadId).slice(0, -1)) {
    if (ancestor.branchesView === "hidden") next = setBranchesView(next, ancestor.id, "shown");
  }
  return next;
}

// ---------- model context ----------

// The turns a thread inherits from its ancestors: for each ancestor, its turns up to and
// including the turn the child branched from. A path that starts from a summary inherits nothing
// above the card that starts from it (see contextPath).
export function inheritedTurns(conv: Conversation, threadId: string): { thread: Thread; turn: Turn }[] {
  const path = contextPath(conv, threadId);
  const result: { thread: Thread; turn: Turn }[] = [];
  for (let i = 0; i < path.length - 1; i++) {
    const ancestor = path[i]!;
    const child = path[i + 1]!;
    // A same-message branch answers its parent turn again, so that turn is not part of its context.
    const at = ancestor.turns.findIndex((t) => t.id === child.parent?.turnId);
    const cut = at < 0 ? 0 : at + (child.branchKind === "same-message" ? 0 : 1);
    for (const turn of ancestor.turns.slice(0, cut)) result.push({ thread: ancestor, turn });
  }
  return result;
}

// The inherited turns that are really sent as context (the rest have no answer to send).
export function inheritedContext(conv: Conversation, threadId: string): { thread: Thread; turn: Turn }[] {
  return inheritedTurns(conv, threadId).filter((x) => canBranchFrom(x.turn));
}

// What the Thread tab of a thread shows: one generation per thread on its path, root first, each
// with the turns of it that the thread sees (the inherited context), and the thread's own turns last.
export function generations(conv: Conversation, threadId: string): { thread: Thread; turns: Turn[] }[] {
  const path = ancestorPath(conv, threadId);
  const earlier = inheritedContext(conv, threadId);
  return path.map((thread, i) => ({
    thread,
    turns: i === path.length - 1 ? thread.turns : earlier.filter((x) => x.thread.id === thread.id).map((x) => x.turn),
  }));
}

// What is sent to the model for the given turn: its context (contextPlan, the same list the context
// view shows), then its own prompt.
export function buildRequest(conv: Conversation, turnId: string): ModelRequest {
  const found = findTurn(conv, turnId);
  if (!found) throw new Error("Turn not found");
  const plan = contextPlan(conv, found.thread.id, found.index);
  return { system: plan.system, messages: [...plan.messages, { role: "user", content: found.turn.prompt }] };
}

// ---------- context control ----------

// A request to the model without the model: what /api/complete gets besides `model`.
export type ModelRequest = { system?: string; messages: ChatMessage[] };

// Past this many tokens of context, answer quality is known to drop: on the NoLiMa long-context
// benchmark (Modarressi et al., 2025) most tested models scored under half their short-context
// score at 32K tokens. A card whose context passes it shows a note that offers a clean branch.
export const LONG_CONTEXT_TOKENS = 32_000;

// The cards whose turns a thread's context can draw on: its ancestor path, cut so that it begins at
// the deepest card that starts from a summary (that card's summary replaces everything above it).
export function contextPath(conv: Conversation, threadId: string): Thread[] {
  const path = ancestorPath(conv, threadId);
  const start = path.findLastIndex((t) => t.start?.kind === "summary");
  return start > 0 ? path.slice(start) : path;
}

// How a turn on the path takes part in the context.
// sent:      it goes to the model.
// left_out:  the person left it out of this card's context.
// no_answer: it has no answer to send (failed, still being written, or stopped before any text).
export type TurnInContext = "sent" | "left_out" | "no_answer";

// A pin's state. sent: it goes to the model. missing: its answer was deleted or has no text.
export type PinInContext = "sent" | "missing";

// One entry of a card's context, in the order it is sent. `tokens` is a rough count of the text
// that is really sent for it.
export type ContextItem =
  | { kind: "goal"; text: string; tokens: number }
  | { kind: "summary"; threadId: string; summarised: { threadId: string; turnId: string } | null; text: string; tokens: number }
  | { kind: "pin"; pin: ContextPin; from: string; text: string; state: PinInContext; tokens: number }
  | { kind: "turn"; thread: Thread; turn: Turn; index: number; state: TurnInContext; tokens: number };

// A card's context: every item, and the request parts built from exactly those items (the next
// prompt is added by the caller). `tokens` is the rough size of everything that is sent.
export type ContextPlan = { items: ContextItem[]; system: string | undefined; messages: ChatMessage[]; tokens: number };

// "branch 1.2 (Title)" or "ROOT (Title)": where a card sits, for the model and for labels.
function cardName(conv: Conversation, threadId: string, numbers: Record<string, string>): string {
  const thread = findThread(conv, threadId);
  if (!thread) return "a deleted card";
  const number = numbers[threadId] ?? "?";
  return `${thread.parent === null ? "ROOT" : `branch ${number}`} (${threadTitle(thread)})`;
}

function goalPart(goal: string): string {
  return `The person's goal for this whole conversation. Keep it in mind in every answer:\n\n${goal}`;
}

function summaryPart(text: string): string {
  return `This branch starts from a summary of an earlier conversation instead of the full conversation:\n\n${text}`;
}

const PINS_INTRO =
  "The person pinned the items below from other branches of this same conversation. " +
  "This branch did not see those branches; use the items as reference material.";

function pinPart(from: string, kind: ContextPin["kind"], question: string, text: string): string {
  const what = kind === "answer" ? "answer" : "excerpt of an answer";
  return `<pinned from="${from.replace(/"/g, "'")}" kind="${what}">\nQuestion it answered: ${question.trim()}\n\n${text.trim()}\n</pinned>`;
}

// The context of a thread for its turn at `ownTurns` (the thread's turns before it are included;
// pass thread.turns.length for the next message). This is the one function that decides what is
// sent: buildRequest uses it for every turn, and the context view shows its items.
export function contextPlan(conv: Conversation, threadId: string, ownTurns: number): ContextPlan {
  const thread = findThread(conv, threadId);
  if (!thread) return { items: [], system: undefined, messages: [], tokens: 0 };
  const numbers = pathNumbers(conv);
  const items: ContextItem[] = [];
  const parts: string[] = [];

  const goal = (conv.goal ?? "").trim();
  if (goal !== "") {
    const part = goalPart(goal);
    parts.push(part);
    items.push({ kind: "goal", text: goal, tokens: roughTokens(part) });
  }

  const first = contextPath(conv, threadId)[0];
  if (first?.start?.kind === "summary") {
    const part = summaryPart(first.start.text.trim());
    parts.push(part);
    items.push({ kind: "summary", threadId: first.id, summarised: first.parent, text: first.start.text, tokens: roughTokens(part) });
  }

  const pinParts: string[] = [];
  for (const pin of thread.pins ?? []) {
    const source = findTurn(conv, pin.turnId);
    const from = source ? `${cardName(conv, source.thread.id, numbers)}, message ${source.index + 1}` : "a deleted card";
    const text = pin.kind === "excerpt" ? pin.text : source && canBranchFrom(source.turn) ? source.turn.answer : "";
    if (text.trim() === "") {
      items.push({ kind: "pin", pin, from, text: "", state: "missing", tokens: 0 });
      continue;
    }
    const part = pinPart(from, pin.kind, source?.turn.prompt ?? "(not known)", text);
    pinParts.push(part);
    items.push({ kind: "pin", pin, from, text, state: "sent", tokens: roughTokens(part) });
  }
  if (pinParts.length > 0) parts.push([PINS_INTRO, ...pinParts].join("\n\n"));

  const excluded = new Set(thread.excluded ?? []);
  const onPath = [
    ...inheritedTurns(conv, threadId).map((x) => ({ thread: x.thread, turn: x.turn })),
    ...thread.turns.slice(0, ownTurns).map((turn) => ({ thread, turn })),
  ];
  const messages: ChatMessage[] = [];
  for (const { thread: owner, turn } of onPath) {
    const index = owner.turns.findIndex((t) => t.id === turn.id);
    const state: TurnInContext = !canBranchFrom(turn) ? "no_answer" : excluded.has(turn.id) ? "left_out" : "sent";
    if (state === "sent") {
      messages.push({ role: "user", content: turn.prompt });
      messages.push({ role: "assistant", content: turn.answer });
    }
    items.push({ kind: "turn", thread: owner, turn, index, state, tokens: roughTokens(turn.prompt) + roughTokens(turn.answer) });
  }

  const system = parts.length > 0 ? parts.join("\n\n---\n\n") : undefined;
  const tokens = (system ? roughTokens(system) : 0) + messages.reduce((n, m) => n + roughTokens(m.content), 0);
  return { items, system, messages, tokens };
}

// The rough size of what the next message from this card sends, before the new prompt.
export function contextTokens(conv: Conversation, threadId: string): number {
  const thread = findThread(conv, threadId);
  return thread ? contextPlan(conv, threadId, thread.turns.length).tokens : 0;
}

// How a card's context differs from its plain path, for the quiet marks on the card.
export type ContextMarks = { leftOut: number; pinned: number; summary: boolean };

export function contextMarks(conv: Conversation, threadId: string): ContextMarks {
  const thread = findThread(conv, threadId);
  if (!thread) return { leftOut: 0, pinned: 0, summary: false };
  const plan = contextPlan(conv, threadId, thread.turns.length);
  return {
    leftOut: plan.items.filter((i) => i.kind === "turn" && i.state === "left_out").length,
    pinned: (thread.pins ?? []).length,
    summary: thread.start?.kind === "summary",
  };
}

// Leave a turn on the card's path out of its context (leftOut true), or bring it back.
export function setTurnLeftOut(conv: Conversation, threadId: string, turnId: string, leftOut: boolean): Conversation {
  const thread = findThread(conv, threadId);
  if (!thread) return conv;
  const excluded = thread.excluded ?? [];
  if (excluded.includes(turnId) === leftOut) return conv;
  return replaceThread(conv, { ...thread, excluded: leftOut ? [...excluded, turnId] : excluded.filter((id) => id !== turnId) });
}

// What "Use in branch" pins: a whole answer, or an excerpt the person selected in it.
export type PinSource = { kind: "answer"; threadId: string; turnId: string } | { kind: "excerpt"; threadId: string; turnId: string; text: string };

export function pinAllowed(conv: Conversation, targetId: string, source: PinSource): Allowed {
  const target = findThread(conv, targetId);
  if (!target) return { ok: false, reason: "Card not found" };
  const inContext = target.turns.some((t) => t.id === source.turnId) || inheritedTurns(conv, targetId).some((x) => x.turn.id === source.turnId);
  if (inContext) return { ok: false, reason: "Already on this card's path" };
  const same = (target.pins ?? []).some((p) => p.turnId === source.turnId && p.kind === source.kind && (p.kind === "answer" || (source.kind === "excerpt" && p.text === source.text)));
  if (same) return { ok: false, reason: "Already pinned to this card" };
  return { ok: true };
}

// Every card in tree order, with whether the source can be pinned to it.
export function pinTargets(conv: Conversation, source: PinSource): { thread: Thread; number: string; allowed: Allowed }[] {
  const numbers = pathNumbers(conv);
  return treeOrder(conv).map((thread) => ({ thread, number: numbers[thread.id] ?? "", allowed: pinAllowed(conv, thread.id, source) }));
}

// "Use in branch": the source goes into the target card's context. The tree does not change.
export function addPin(conv: Conversation, targetId: string, source: PinSource): Conversation {
  const target = findThread(conv, targetId);
  if (!target || !pinAllowed(conv, targetId, source).ok) return conv;
  return replaceThread(conv, { ...target, pins: [...(target.pins ?? []), { id: newId(), ...source }] });
}

export function removePin(conv: Conversation, threadId: string, pinId: string): Conversation {
  const thread = findThread(conv, threadId);
  if (!thread || !(thread.pins ?? []).some((p) => p.id === pinId)) return conv;
  return replaceThread(conv, { ...thread, pins: (thread.pins ?? []).filter((p) => p.id !== pinId) });
}

export function setGoal(conv: Conversation, goal: string): Conversation {
  const next = goal.trim();
  return (conv.goal ?? "") === next ? conv : { ...conv, goal: next };
}

// The summary request: the instruction, and the card's whole context as one plain transcript.
// demo.ts recognises the request by the start of SUMMARY_SYSTEM; keep the two in step.
export const SUMMARY_SYSTEM = [
  "You summarise a conversation so that a new branch can continue from the summary instead of the full history.",
  "Write three short sections in markdown, with these headings: What was asked, What was established, What is still open.",
  "Use short bullet points. Keep exact names, numbers, code identifiers, decisions and constraints.",
  "Do not add anything that is not in the conversation. Answer with the summary only.",
].join(" ");

export function summaryRequest(conv: Conversation, threadId: string): ModelRequest {
  const thread = findThread(conv, threadId);
  const plan = thread ? contextPlan(conv, threadId, thread.turns.length) : { items: [] };
  const blocks: string[] = [];
  let n = 0;
  for (const item of plan.items) {
    if (item.kind === "goal") blocks.push(`## Goal\n\n${item.text.trim()}`);
    if (item.kind === "summary") blocks.push(`## Summary of the conversation before this\n\n${item.text.trim()}`);
    if (item.kind === "pin" && item.state === "sent") blocks.push(`## Pinned from ${item.from}\n\n${item.text.trim()}`);
    if (item.kind === "turn" && item.state === "sent") {
      n += 1;
      blocks.push(`## Question ${n}\n\n${item.turn.prompt.trim()}\n\n## Answer ${n}\n\n${item.turn.answer.trim()}`);
    }
  }
  return { system: SUMMARY_SYSTEM, messages: [{ role: "user", content: `The conversation to summarise:\n\n${blocks.join("\n\n")}` }] };
}

export function summaryAllowed(conv: Conversation, threadId: string): Allowed {
  const thread = findThread(conv, threadId);
  if (!thread) return { ok: false, reason: "Card not found" };
  if (threadInFlight(thread)) return { ok: false, reason: "Wait for the answer to finish" };
  const last = thread.turns.at(-1);
  if (!last || !canBranchFrom(last)) return { ok: false, reason: "The last message of this card has no answer yet" };
  const sent = contextPlan(conv, threadId, thread.turns.length).items.filter((i) => i.kind === "turn" && i.state === "sent").length;
  if (sent < 2) return { ok: false, reason: "There is only one message to summarise" };
  return { ok: true };
}

// "Clean branch from a summary": an empty branch after the card's last turn whose context starts
// with the (edited) summary instead of the path. It is kept even while empty (see discardEmptyBranches).
export function createSummaryBranch(conv: Conversation, threadId: string, text: string, now: number): { conv: Conversation; threadId: string } | undefined {
  const source = findThread(conv, threadId);
  const last = source?.turns.at(-1);
  if (!source || !last || !canBranchFrom(last) || text.trim() === "") return undefined;
  const thread: Thread = {
    ...createThread({ threadId, turnId: last.id }, cutTitle(`Summary of ${threadTitle(source)}`), "prompt", [], now),
    start: { kind: "summary", text: text.trim() },
  };
  return { conv: { ...conv, threads: [...conv.threads, thread] }, threadId: thread.id };
}

// ---------- turn status transitions ----------

// Returns the same conversation when `change` returns the same turn.
function updateTurn(conv: Conversation, turnId: string, change: (turn: Turn) => Turn): Conversation {
  const found = findTurn(conv, turnId);
  if (!found) return conv;
  const changed = change(found.turn);
  if (changed === found.turn) return conv;
  const turns = found.thread.turns.map((t) => (t.id === turnId ? changed : t));
  return replaceThread(conv, { ...found.thread, turns });
}

// waiting -> streaming, on the first text
export function appendAnswerText(conv: Conversation, turnId: string, text: string): Conversation {
  return updateTurn(conv, turnId, (t) => (isInFlight(t) ? { ...t, status: "streaming", answer: t.answer + text } : t));
}

// waiting | streaming -> complete
export function completeTurn(conv: Conversation, turnId: string): Conversation {
  return updateTurn(conv, turnId, (t) => (isInFlight(t) ? { ...t, status: "complete" } : t));
}

// waiting | streaming -> truncated (the model hit its output length limit; the text is kept)
export function truncateTurn(conv: Conversation, turnId: string): Conversation {
  return updateTurn(conv, turnId, (t) => (isInFlight(t) ? { ...t, status: "truncated" } : t));
}

// waiting | streaming -> stopped (the partial answer is kept)
export function stopTurn(conv: Conversation, turnId: string): Conversation {
  return updateTurn(conv, turnId, (t) => (isInFlight(t) ? { ...t, status: "stopped" } : t));
}

// waiting | streaming -> failed (the answer is cleared, the reason is kept)
export function failTurn(conv: Conversation, turnId: string, reason: string): Conversation {
  return updateTurn(conv, turnId, (t) => (isInFlight(t) ? { ...t, status: "failed", answer: "", error: reason } : t));
}

// waiting | streaming -> stopped (if it has text) or failed "Interrupted"
export function interruptTurn(conv: Conversation, turnId: string): Conversation {
  return updateTurn(conv, turnId, (t) => {
    if (!isInFlight(t)) return t;
    return t.answer.trim() !== "" ? { ...t, status: "stopped" } : { ...t, status: "failed", answer: "", error: "Interrupted" };
  });
}

// Retry and remove apply to a failed or stopped last turn that no branch leaves from.
function lastTurnActionAllowed(conv: Conversation, turnId: string, verb: string): Allowed {
  const found = findTurn(conv, turnId);
  if (!found) return { ok: false, reason: "Turn not found" };
  if (found.turn.status !== "failed" && found.turn.status !== "stopped") {
    return { ok: false, reason: `Only a failed or stopped message can be ${verb}` };
  }
  if (found.index !== found.thread.turns.length - 1) return { ok: false, reason: `Only the last message of a card can be ${verb}` };
  if (childrenOfTurn(conv, turnId).length > 0) return { ok: false, reason: `A message that has branches cannot be ${verb}` };
  return { ok: true };
}

export function retryAllowed(conv: Conversation, turnId: string): Allowed {
  return lastTurnActionAllowed(conv, turnId, "retried");
}

export function removeAllowed(conv: Conversation, turnId: string): Allowed {
  return lastTurnActionAllowed(conv, turnId, "removed");
}

// waiting -> waiting, answered by `model`: a turn created before the server's model list arrived
// gets its model once the list is there.
export function setWaitingTurnModel(conv: Conversation, turnId: string, model: string | null): Conversation {
  return updateTurn(conv, turnId, (t) => (t.status === "waiting" ? { ...t, model } : t));
}

// failed | stopped -> waiting (the same prompt runs again, answered by `model`). The turn's excerpt
// clips are removed: their text came from the old answer. A whole-answer clip stays and follows the new answer.
export function retryTurn(conv: Conversation, turnId: string, model: string | null): Conversation {
  if (!retryAllowed(conv, turnId).ok) return conv;
  const next = updateTurn(conv, turnId, (t) => ({ ...t, status: "waiting", answer: "", error: null, model }));
  return { ...next, clips: next.clips.filter((c) => !(c.kind === "excerpt" && c.turnId === turnId)) };
}

export function excerptClips(conv: Conversation, turnId: string): Clip[] {
  return conv.clips.filter((c) => c.kind === "excerpt" && c.turnId === turnId);
}

export function removeTurn(conv: Conversation, turnId: string): Conversation {
  const found = findTurn(conv, turnId);
  if (!found || !removeAllowed(conv, turnId).ok) return conv;
  const thread = { ...found.thread, turns: found.thread.turns.filter((t) => t.id !== turnId) };
  return { ...replaceThread(conv, thread), clips: conv.clips.filter((c) => c.turnId !== turnId) };
}

// ---------- output status transitions ----------

export function outputInFlight(output: FinalOutput): boolean {
  return output.status === "waiting" || output.status === "streaming";
}

// any -> waiting (a new combine run, written by `model`)
export function startOutput(conv: Conversation, model: string | null): Conversation {
  return { ...conv, output: { ...conv.output, status: "waiting", text: "", error: null, model } };
}

// waiting -> streaming, on the first text
export function appendOutputText(conv: Conversation, text: string): Conversation {
  const o = conv.output;
  if (!outputInFlight(o)) return conv;
  return { ...conv, output: { ...o, status: "streaming", text: o.text + text } };
}

function finishOutput(conv: Conversation, status: "complete" | "truncated" | "stopped"): Conversation {
  if (!outputInFlight(conv.output)) return conv;
  return { ...conv, output: { ...conv.output, status } };
}

export function completeOutput(conv: Conversation): Conversation {
  return finishOutput(conv, "complete");
}

export function truncateOutput(conv: Conversation): Conversation {
  return finishOutput(conv, "truncated");
}

export function stopOutput(conv: Conversation): Conversation {
  return finishOutput(conv, "stopped");
}

export function failOutput(conv: Conversation, reason: string): Conversation {
  const o = conv.output;
  if (!outputInFlight(o)) return conv;
  return { ...conv, output: { ...o, status: "failed", text: "", error: reason } };
}

export function interruptOutput(conv: Conversation): Conversation {
  const o = conv.output;
  if (!outputInFlight(o)) return conv;
  return o.text.trim() !== "" ? finishOutput(conv, "stopped") : failOutput(conv, "Interrupted");
}

export function setOutputInstruction(conv: Conversation, instruction: string): Conversation {
  return conv.output.instruction === instruction ? conv : { ...conv, output: { ...conv.output, instruction } };
}

// ---------- recovery on load ----------

// Conversations saved before title sources existed have none. Their titles count as typed by the
// user, so an old conversation is never retitled automatically.
function addMissingTitleSources(conv: Conversation): Conversation {
  const missing = (x: { titleSource?: TitleSource }) => x.titleSource === undefined;
  if (!missing(conv) && !conv.threads.some(missing)) return conv;
  return {
    ...conv,
    titleSource: missing(conv) ? "user" : conv.titleSource,
    threads: conv.threads.map((t) => (missing(t) ? { ...t, titleSource: "user" } : t)),
  };
}

// Turns and outputs saved before models were recorded have no `model`: it is filled in as null
// (the interface then shows ASSISTANT).
function addMissingModels(conv: Conversation): Conversation {
  const missing = (x: { model?: string | null }) => x.model === undefined;
  if (!missing(conv.output) && !conv.threads.some((t) => t.turns.some(missing))) return conv;
  return {
    ...conv,
    output: missing(conv.output) ? { ...conv.output, model: null } : conv.output,
    threads: conv.threads.map((t) => (t.turns.some(missing) ? { ...t, turns: t.turns.map((u) => (missing(u) ? { ...u, model: null } : u)) } : t)),
  };
}

// No turn may stay waiting or streaming after a reload. Missing title sources and models are
// filled in. Empty branches stay: the store drops the ones without a draft (discardEmptyBranches).
// Returns the same object when nothing needed recovering.
export function recoverConversation(conv: Conversation): Conversation {
  let next = addMissingModels(addMissingTitleSources(conv));
  if (next.threads.length === 0) {
    next = { ...next, threads: [createThread(null, next.title, next.titleSource, [], next.createdAt)] };
  }
  for (const thread of next.threads) {
    for (const turn of thread.turns) {
      if (isInFlight(turn)) next = interruptTurn(next, turn.id);
    }
  }
  return interruptOutput(next);
}

// Drops the empty branches (made by "Branch" and never used) except those in `keep` (they hold a
// draft) and those that start from a summary (the person wrote or approved that summary).
export function discardEmptyBranches(conv: Conversation, keep: Set<string>): Conversation {
  let next = conv;
  for (const thread of conv.threads) {
    if (thread.parent !== null && thread.turns.length === 0 && !keep.has(thread.id) && thread.start?.kind !== "summary") next = deleteThread(next, thread.id);
  }
  return next;
}

// ---------- split and merge ----------

// Move turns (and everything that points at them) from one thread to another.
function repointMovedTurns(conv: Conversation, movedTurnIds: Set<string>, toThreadId: string): Conversation {
  return {
    ...conv,
    threads: conv.threads.map((t) =>
      t.parent && movedTurnIds.has(t.parent.turnId) ? { ...t, parent: { threadId: toThreadId, turnId: t.parent.turnId } } : t,
    ),
    clips: conv.clips.map((c) => (movedTurnIds.has(c.turnId) ? { ...c, threadId: toThreadId } : c)),
  };
}

export function splitAllowed(conv: Conversation, threadId: string, turnId: string): Allowed {
  const thread = findThread(conv, threadId);
  const index = thread?.turns.findIndex((t) => t.id === turnId) ?? -1;
  if (!thread || index < 0) return { ok: false, reason: "Turn not found" };
  if (index === 0) return { ok: false, reason: "The first message of a card is where the card starts" };
  const previous = thread.turns[index - 1]!;
  if (!canBranchFrom(previous)) return { ok: false, reason: "The message before this one has no answer to branch from" };
  return { ok: true };
}

// "Move to a new branch": this turn and the later turns of the card move into a new branch card
// that branches from the turn before it. Every turn keeps exactly the same model context.
export function splitOff(conv: Conversation, threadId: string, turnId: string, now: number): { conv: Conversation; threadId: string } {
  if (!splitAllowed(conv, threadId, turnId).ok) return { conv, threadId };
  const thread = findThread(conv, threadId)!;
  const index = thread.turns.findIndex((t) => t.id === turnId);
  const kept = thread.turns.slice(0, index);
  const moved = thread.turns.slice(index);
  // The moved turns keep the card's context settings, so their context stays the same.
  const branch = { ...createThread({ threadId, turnId: kept.at(-1)!.id }, titleFromPrompt(moved[0]!.prompt), "prompt", moved, now), excluded: thread.excluded, pins: thread.pins };
  let next = replaceThread(conv, { ...thread, turns: kept });
  next = { ...next, threads: [...next.threads, branch] };
  next = repointMovedTurns(next, new Set(moved.map((t) => t.id)), branch.id);
  return { conv: next, threadId: branch.id };
}

export function mergeAllowed(conv: Conversation, threadId: string): Allowed {
  const thread = findThread(conv, threadId);
  if (!thread) return { ok: false, reason: "Thread not found" };
  if (!thread.parent) return { ok: false, reason: "The root card has no parent to merge into" };
  const parent = findThread(conv, thread.parent.threadId);
  if (!parent) return { ok: false, reason: "Parent card not found" };
  if (parent.turns.at(-1)?.id !== thread.parent.turnId) {
    return { ok: false, reason: "Only a branch from the last message of its parent can merge into it" };
  }
  if (thread.turns.length === 0) return { ok: false, reason: "This card has no messages yet" };
  if (thread.branchKind === "same-message") return { ok: false, reason: "This card answers the same message as its parent with another model" };
  if (threadInFlight(parent)) return { ok: false, reason: "The parent card has an answer in progress" };
  if (thread.start?.kind === "summary") return { ok: false, reason: "This card starts from a summary, so its messages saw a different context" };
  if ((thread.excluded ?? []).length > 0 || (thread.pins ?? []).length > 0) {
    return { ok: false, reason: "This card has left-out or pinned context, so merging would change what its messages saw" };
  }
  return { ok: true };
}

// "Merge into parent": append the card's turns to its parent card. Every turn keeps the same context.
export function mergeIntoParent(conv: Conversation, threadId: string): { conv: Conversation; threadId: string } {
  if (!mergeAllowed(conv, threadId).ok) return { conv, threadId };
  const thread = findThread(conv, threadId)!;
  const parent = findThread(conv, thread.parent!.threadId)!;
  let next = replaceThread(conv, { ...parent, turns: [...parent.turns, ...thread.turns] });
  next = { ...next, threads: next.threads.filter((t) => t.id !== thread.id) };
  next = repointMovedTurns(next, new Set(thread.turns.map((t) => t.id)), parent.id);
  return { conv: next, threadId: parent.id };
}

// ---------- delete ----------

// Deletes the thread, its whole subtree, and the clips that point into it. The root cannot be deleted.
export function deleteThread(conv: Conversation, threadId: string): Conversation {
  const thread = findThread(conv, threadId);
  if (!thread || thread.parent === null) return conv;
  const ids = subtreeIds(conv, threadId);
  return {
    ...conv,
    threads: conv.threads.filter((t) => !ids.has(t.id)),
    clips: conv.clips.filter((c) => !ids.has(c.threadId)),
  };
}

// ---------- clips ----------

export function answerClip(conv: Conversation, turnId: string): Clip | undefined {
  return conv.clips.find((c) => c.kind === "answer" && c.turnId === turnId);
}

export function toggleAnswerClip(conv: Conversation, threadId: string, turnId: string): Conversation {
  const existing = answerClip(conv, turnId);
  if (existing) return { ...conv, clips: conv.clips.filter((c) => c.id !== existing.id) };
  return { ...conv, clips: [...conv.clips, { id: newId(), kind: "answer", threadId, turnId }] };
}

// An excerpt identical to one already taken from the same turn is not added twice.
export function addExcerptClip(conv: Conversation, threadId: string, turnId: string, text: string): Conversation {
  if (excerptClips(conv, turnId).some((c) => c.kind === "excerpt" && c.text === text)) return conv;
  return { ...conv, clips: [...conv.clips, { id: newId(), kind: "excerpt", threadId, turnId, text }] };
}

export function removeClip(conv: Conversation, clipId: string): Conversation {
  return conv.clips.some((c) => c.id === clipId) ? { ...conv, clips: conv.clips.filter((c) => c.id !== clipId) } : conv;
}

// Moves a clip to a new position in the list (drag to reorder, or Move up and down by one).
export function moveClipTo(conv: Conversation, clipId: string, toIndex: number): Conversation {
  const from = conv.clips.findIndex((c) => c.id === clipId);
  if (from < 0 || toIndex < 0 || toIndex >= conv.clips.length || toIndex === from) return conv;
  const clips = [...conv.clips];
  const [clip] = clips.splice(from, 1);
  clips.splice(toIndex, 0, clip!);
  return { ...conv, clips };
}

export function clipText(conv: Conversation, clip: Clip): string {
  if (clip.kind === "excerpt") return clip.text;
  return findTurn(conv, clip.turnId)?.turn.answer ?? "";
}

export function clipsAsMarkdown(conv: Conversation): string {
  return conv.clips
    .map((clip) => {
      const thread = findThread(conv, clip.threadId);
      return `## ${thread ? threadTitle(thread) : "Clip"}\n\n${clipText(conv, clip).trim()}`;
    })
    .join("\n\n");
}

// ---------- visible threads and layout ----------

// Threads that are drawn: everything except the threads under a card whose branches are hidden.
export function visibleThreads(conv: Conversation): Thread[] {
  const result: Thread[] = [];
  const visit = (thread: Thread) => {
    result.push(thread);
    if (thread.branchesView === "hidden") return;
    for (const child of childThreads(conv, thread.id)) visit(child);
  };
  visit(rootThread(conv));
  return result;
}

// How many threads are hidden below a card whose branches are hidden.
export function hiddenBranchCount(conv: Conversation, threadId: string): number {
  return subtreeIds(conv, threadId).size - 1;
}

// The measured size of one card: its height, and for each turn the y offset of its port
// (where a branch edge leaves) from the top of the card.
export type CardSize = { height: number; ports: Record<string, number> };

// Left to right tree. Each branch card's header is centered on the port of the turn it leaves from,
// unless that would overlap the subtree of the sibling above it; then it sits ROW_GAP below that subtree.
// A card whose size is not measured yet uses `fallbackHeight` and a port at the header center.
export function layoutTree(
  conv: Conversation,
  sizes: Record<string, CardSize>,
  fallbackHeight: number,
): Record<string, { x: number; y: number }> {
  const positions: Record<string, { x: number; y: number }> = {};
  // Places the thread and its visible subtree, and returns the bottom of that subtree.
  const place = (thread: Thread, depth: number, top: number): number => {
    positions[thread.id] = { x: depth * (CARD_WIDTH + COLUMN_GAP), y: top };
    const size = sizes[thread.id];
    let bottom = top + (size?.height ?? fallbackHeight);
    if (thread.branchesView === "hidden") return bottom;
    let previousBottom = -Infinity;
    for (const child of childThreads(conv, thread.id)) {
      const port = size?.ports[child.parent!.turnId] ?? HEADER_HEIGHT / 2;
      const desiredTop = Math.max(top, top + port - HEADER_HEIGHT / 2);
      const childTop = Math.max(desiredTop, previousBottom + ROW_GAP);
      previousBottom = place(child, depth + 1, childTop);
    }
    bottom = Math.max(bottom, previousBottom);
    return bottom;
  };
  place(rootThread(conv), 0, 0);
  return positions;
}

// ---------- send to a coding agent ----------

// What the person picked to send: cards (thread ids), whether the output goes along, and an
// optional instruction for the agent.
export type HandoffPick = { threadIds: string[]; includeOutput: boolean; instruction: string };

// ready:   the markdown document, and how many cards and turns it holds.
// refused: nothing to send, with the reason.
export type HandoffDocument = { kind: "ready"; text: string; cards: number; turns: number } | { kind: "refused"; reason: string };

// The output that "include the output" adds: the combined document when it has text, otherwise
// the collected clips, otherwise nothing.
export type HandoffOutput = { kind: "combined"; text: string } | { kind: "clips"; count: number; text: string } | { kind: "none" };

export function handoffOutput(conv: Conversation): HandoffOutput {
  const output = conv.output;
  if (!outputInFlight(output) && output.status !== "failed" && output.text.trim() !== "") return { kind: "combined", text: output.text.trim() };
  if (conv.clips.length > 0) {
    // One heading level lower, so the clips sit under the output's own heading.
    const text = conv.clips
      .map((clip) => {
        const thread = findThread(conv, clip.threadId);
        return `### ${thread ? threadTitle(thread) : "Clip"}\n\n${clipText(conv, clip).trim()}`;
      })
      .join("\n\n");
    return { kind: "clips", count: conv.clips.length, text };
  }
  return { kind: "none" };
}

// Threads in tree order: a thread, then each of its branches (in drawn order) with everything below it.
function treeOrder(conv: Conversation): Thread[] {
  const order: Thread[] = [];
  const visit = (thread: Thread) => {
    order.push(thread);
    for (const child of childThreads(conv, thread.id)) visit(child);
  };
  visit(rootThread(conv));
  return order;
}

// Where a card sits, for its heading: "ROOT", or "Branch 1.2" with the message it leaves from.
function placeLine(conv: Conversation, thread: Thread, numbers: Record<string, string>): { heading: string; from: string | null } {
  const number = numbers[thread.id] ?? "?";
  if (thread.parent === null) return { heading: `ROOT: ${threadTitle(thread)}`, from: null };
  const parent = findThread(conv, thread.parent.threadId);
  const at = parent ? parent.turns.findIndex((t) => t.id === thread.parent!.turnId) + 1 : 0;
  const parentName = parent ? (parent.parent === null ? "ROOT" : `branch ${numbers[parent.id] ?? "?"}`) : "an earlier card";
  if (thread.branchKind === "same-message") {
    return { heading: `Branch ${number}: ${threadTitle(thread)}`, from: `Answers message ${at} of ${parentName} again, with another model; it did not see that answer.` };
  }
  return { heading: `Branch ${number}: ${threadTitle(thread)}`, from: `Branches from ${parentName}, after message ${at}.` };
}

// The document handed to a coding agent. For every picked card: the questions and answers on its
// path from the first question down, then its own. A turn shared by several picked cards is written
// once. Cards come in tree order (the order of the path numbers), each under a heading that says
// where it sits in the tree, so the order does not depend on the order of picking. Only turns with
// an answer are written (the same rule as the model context). The output, when included, comes first.
export function handoffDocument(conv: Conversation, pick: HandoffPick): HandoffDocument {
  const picked = pick.threadIds.map((id) => findThread(conv, id)).filter((t): t is Thread => t !== undefined);
  const output = pick.includeOutput ? handoffOutput(conv) : ({ kind: "none" } as const);
  if (picked.length === 0 && output.kind === "none") return { kind: "refused", reason: "Select at least one card." };

  const included = new Set<string>();
  for (const thread of picked) {
    for (const { turn } of inheritedTurns(conv, thread.id)) included.add(turn.id);
    for (const turn of thread.turns) included.add(turn.id);
  }
  const numbers = pathNumbers(conv);
  const sections: string[] = [];
  let turns = 0;
  for (const thread of treeOrder(conv)) {
    const written = thread.turns.map((turn, index) => ({ turn, index })).filter(({ turn }) => included.has(turn.id) && canBranchFrom(turn));
    if (written.length === 0) continue;
    turns += written.length;
    const place = placeLine(conv, thread, numbers);
    const number = numbers[thread.id] ?? "?";
    const parts = [`## ${place.heading}`];
    if (place.from) parts.push(place.from);
    for (const { turn, index } of written) {
      parts.push(`### ${number} message ${index + 1}\n\n**Question**\n\n${turn.prompt.trim()}\n\n**Answer**\n\n${turn.answer.trim()}`);
    }
    sections.push(parts.join("\n\n"));
  }
  if (sections.length === 0 && output.kind === "none") return { kind: "refused", reason: "The selected cards have no answers yet." };

  const blocks: string[] = [];
  const instruction = pick.instruction.trim();
  if (instruction !== "") blocks.push(instruction);
  blocks.push(
    `# Context from prompt-tree: ${conversationTitle(conv)}\n\n` +
      "This was worked out in prompt-tree, a chat where a conversation grows as a tree of branches. " +
      "Each section below is one card of that tree, with its questions and answers in order. " +
      "A branch only saw the messages on its own path back to ROOT.",
  );
  if (output.kind === "combined") blocks.push(`## Final output\n\nThe combined document written from the parts collected in the tree.\n\n${output.text}`);
  if (output.kind === "clips") blocks.push(`## Collected output\n\nThe parts collected from the tree, in order.\n\n${output.text}`);
  blocks.push(...sections);
  return { kind: "ready", text: `${blocks.join("\n\n")}\n`, cards: picked.length, turns };
}

// A rough token count for a text: about four characters per token for English prose and code.
export function roughTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

// The card and every card below it, in tree order.
export function branchCards(conv: Conversation, threadId: string): string[] {
  const ids = subtreeIds(conv, threadId);
  return treeOrder(conv).filter((t) => ids.has(t.id)).map((t) => t.id);
}

// ---------- many models and comparing ----------

// One answer in a set of siblings: the card and its turn that answers (a branch's first turn, or for
// the "answers" set also the parent turn itself).
export type SiblingAnswer = { thread: Thread; turn: Turn };

// The siblings of a turn that can be compared, in drawn order, each with an answer that has text.
// answers:  the turn itself, then its same-message branches.
// branches: the branches that continue after it.
// Compare and the comparison table need at least two.
export function comparableSiblings(conv: Conversation, turnId: string, set: SiblingSet): SiblingAnswer[] {
  const children = childrenOfTurn(conv, turnId).filter((t) => (t.branchKind === "same-message") === (set === "answers"));
  const own = set === "answers" ? findTurn(conv, turnId) : undefined;
  const all = [...(own ? [{ thread: own.thread, turn: own.turn }] : []), ...children.flatMap((t) => (t.turns[0] ? [{ thread: t, turn: t.turns[0] }] : []))];
  return all.filter((x) => canBranchFrom(x.turn));
}

// The set a branch and its siblings are compared in, when there are at least two.
export function compareSetOf(conv: Conversation, threadId: string): { turnId: string; set: SiblingSet } | null {
  const thread = findThread(conv, threadId);
  if (!thread?.parent) return null;
  const set: SiblingSet = thread.branchKind === "same-message" ? "answers" : "branches";
  return comparableSiblings(conv, thread.parent.turnId, set).length >= 2 ? { turnId: thread.parent.turnId, set } : null;
}

// waiting | streaming -> the same status, with the tokens the provider reported for the answer.
export function recordUsage(conv: Conversation, turnId: string, usage: Usage | undefined): Conversation {
  return usage ? updateTurn(conv, turnId, (t) => ({ ...t, usage })) : conv;
}

// What a card's answers used, added up over the answers that have a usage report.
// counted: answers with a report; answers: answers that finished. costUsd only when every counted
// answer reported a cost.
export type CardUsage = { inputTokens: number; outputTokens: number; costUsd: number | null; counted: number; answers: number };

export function cardUsage(thread: Thread): CardUsage {
  let inputTokens = 0;
  let outputTokens = 0;
  let cost: number | null = 0;
  let counted = 0;
  let answers = 0;
  for (const turn of thread.turns) {
    if (isInFlight(turn) || turn.status === "failed") continue;
    answers++;
    if (!turn.usage) continue;
    counted++;
    inputTokens += turn.usage.inputTokens;
    outputTokens += turn.usage.outputTokens;
    cost = cost === null || turn.usage.costUsd === null ? null : cost + turn.usage.costUsd;
  }
  return { inputTokens, outputTokens, costUsd: counted > 0 ? cost : null, counted, answers };
}

// The comparison table of the branches that leave from a turn, if one was made. Rows whose branch
// was deleted since are left out.
export function comparisonTable(conv: Conversation, turnId: string, set: SiblingSet): ComparisonTable | undefined {
  const table = (conv.tables ?? []).find((t) => t.turnId === turnId && (t.set ?? "branches") === set);
  if (!table) return undefined;
  return { ...table, rows: table.rows.filter((r) => findThread(conv, r.threadId) !== undefined) };
}

// A new table for a turn and set replaces the old one.
export function setComparisonTable(conv: Conversation, table: ComparisonTable): Conversation {
  const same = (t: ComparisonTable) => t.turnId === table.turnId && (t.set ?? "branches") === (table.set ?? "branches");
  return { ...conv, tables: [...(conv.tables ?? []).filter((t) => !same(t)), table] };
}

// The table as markdown, for the output: each row starts with its branch's path number and title,
// so every cell can be traced to the card it came from.
export function tableMarkdown(conv: Conversation, table: ComparisonTable): string {
  const numbers = pathNumbers(conv);
  const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
  const head = `| Option | ${table.criteria.map(cell).join(" | ")} |`;
  const rule = `|${" --- |".repeat(table.criteria.length + 1)}`;
  const rows = table.rows.map((r) => {
    const thread = findThread(conv, r.threadId);
    const name = thread ? `${numbers[thread.id] ?? "?"} ${threadTitle(thread)}` : "?";
    return `| ${cell(name)} | ${table.criteria.map((_, i) => cell(r.cells[i] ?? "")).join(" | ")} |`;
  });
  return [head, rule, ...rows].join("\n");
}
