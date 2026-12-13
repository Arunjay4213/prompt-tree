// All tree logic as pure functions over Conversation.
// No React and no fetch in this file.

import type { AgentSessionOrigin, AgentToolLine, AgentTurn, AskedBy, BranchDecision, BranchKind, ChatMessage, Checklist, ChecklistPoint, Clip, ComparisonTable, ContextPin, Conversation, DecisionRecordUse, FinalOutput, ProjectAgent, ProjectLink, SiblingSet, SourceRef, Thread, TitleSource, Turn, Usage } from "../shared/api";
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

  // In a project conversation the agent's session holds the path, so a turn cannot be left out of it.
  const excluded = new Set(conv.project ? [] : (thread.excluded ?? []));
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

// What the person picked to send: cards (thread ids), whether the output goes along, an optional
// instruction (the task) and optional constraints (one per line) for the agent.
// cardTurns: "path" sends each picked card's turns on its path from the first question plus its own
// (the default: an answer often depends on the turns above it); "own" sends only the picked cards'
// own turns, for a shorter document.
export type HandoffCardTurns = "path" | "own";
export type HandoffPick = { threadIds: string[]; includeOutput: boolean; instruction: string; constraints: string; cardTurns: HandoffCardTurns };

// ready:   the markdown document, and how many cards and turns it holds.
// refused: nothing to send, with the reason.
export type HandoffDocument = { kind: "ready"; text: string; cards: number; turns: number } | { kind: "refused"; reason: string };

// The output that "include the output" adds: the combined document when it has text (each part
// tagged with the branches it came from), otherwise the collected clips (each tagged with its
// branch), otherwise nothing.
export type HandoffOutput = { kind: "combined"; text: string } | { kind: "clips"; count: number; text: string } | { kind: "none" };

export function handoffOutput(conv: Conversation): HandoffOutput {
  const output = conv.output;
  if (!outputInFlight(output) && output.status !== "failed" && output.text.trim() !== "") return { kind: "combined", text: taggedDocument(conv) };
  if (conv.clips.length > 0) {
    const numbers = pathNumbers(conv);
    const text = conv.clips
      .map((clip) => {
        const thread = findThread(conv, clip.threadId);
        const name = thread ? `branch ${numbers[thread.id] ?? "?"} (${threadTitle(thread)})` : "a deleted branch";
        return `### ${clip.kind === "excerpt" ? "Excerpt" : "Answer"} from ${name}\n\n${shiftHeadings(clipText(conv, clip).trim(), 3)}`;
      })
      .join("\n\n");
    return { kind: "clips", count: conv.clips.length, text };
  }
  return { kind: "none" };
}

// Threads in tree order: a thread, then each of its branches (in drawn order) with everything below it.
export function treeOrder(conv: Conversation): Thread[] {
  const order: Thread[] = [];
  const visit = (thread: Thread) => {
    order.push(thread);
    for (const child of childThreads(conv, thread.id)) visit(child);
  };
  visit(rootThread(conv));
  return order;
}

// Where a card sits: "ROOT" or "1.2", and for a branch the line that says what it leaves from.
export function placeLine(conv: Conversation, thread: Thread, numbers: Record<string, string>): { number: string; from: string | null } {
  const number = numbers[thread.id] ?? "?";
  if (thread.parent === null) return { number, from: null };
  const parent = findThread(conv, thread.parent.threadId);
  const at = parent ? parent.turns.findIndex((t) => t.id === thread.parent!.turnId) + 1 : 0;
  const parentName = parent ? (parent.parent === null ? "ROOT" : `branch ${numbers[parent.id] ?? "?"}`) : "an earlier card";
  if (thread.branchKind === "same-message") {
    return { number, from: `Answers message ${at} of ${parentName} again, with another model; it did not see that answer.` };
  }
  return { number, from: `Branches from ${parentName}, after message ${at}.` };
}

// A same-message branch's first turn asks the turn it leaves from again (another model). Where both
// turns are written, the question is written once: the copy shows only its answer.
export function repeatsParentQuestion(conv: Conversation, thread: Thread, turn: Turn): Turn | null {
  if (thread.branchKind !== "same-message" || !thread.parent || thread.turns[0]?.id !== turn.id) return null;
  const parent = findTurn(conv, thread.parent.turnId)?.turn;
  return parent && parent.prompt.trim() === turn.prompt.trim() ? parent : null;
}

// The document handed to a coding agent, short and in the order an agent reads best:
// 1. a short header with the first question;
// 2. the excerpts, each tagged with its branch: the output (when included), then the own messages
//    turns of every picked card: by default the turns on its path from the first question and its
//    own, each shared turn written once; with cardTurns "own" only its own (cards in tree order,
//    only turns with an answer);
// 3. the constraints the person typed;
// 4. the decisions with their reasons, the rejected options with theirs (so the agent does not
//    bring them back), and the open questions marked "ask the user, do not guess", when the tree
//    has branch states;
// 5. the task (the instruction) last.
export function handoffDocument(conv: Conversation, pick: HandoffPick): HandoffDocument {
  const picked = pick.threadIds.map((id) => findThread(conv, id)).filter((t): t is Thread => t !== undefined);
  const output = pick.includeOutput ? handoffOutput(conv) : ({ kind: "none" } as const);
  const record = decisionRecordSections(conv, "##");
  const decided = record.decided !== "" || record.rejected !== "" || record.open !== "";
  if (picked.length === 0 && output.kind === "none" && !decided) return { kind: "refused", reason: "Select at least one card." };

  const numbers = pathNumbers(conv);
  const included = new Set<string>();
  for (const thread of picked) {
    if (pick.cardTurns === "path") for (const { turn } of inheritedTurns(conv, thread.id)) included.add(turn.id);
    for (const turn of thread.turns) included.add(turn.id);
  }
  const cards: string[] = [];
  let turns = 0;
  for (const thread of treeOrder(conv)) {
    // Turns the person left out of a card's context are still written: the hand-off is the record.
    const written = thread.turns.map((turn, index) => ({ turn, index })).filter(({ turn }) => included.has(turn.id) && canBranchFrom(turn));
    // A card that starts from a summary brings its summary: it replaced the path above in that card's context.
    const summary = thread.start?.kind === "summary" && (written.length > 0 || pick.threadIds.includes(thread.id)) ? thread.start.text.trim() : "";
    if (written.length === 0 && summary === "") continue;
    turns += written.length;
    const place = placeLine(conv, thread, numbers);
    const name = thread.parent === null ? `ROOT (${threadTitle(thread)})` : `branch ${place.number} (${threadTitle(thread)})`;
    const parts = [`### From ${name}`];
    if (place.from) parts.push(place.from);
    if (summary !== "") {
      parts.push(
        `This branch started from a summary of the conversation above it (from ROOT down to the message it branches from). The summary replaced those messages in its context:\n\n${summary.replace(/^/gm, "> ")}`,
      );
    }
    for (const { turn, index } of written) {
      const asked = repeatsParentQuestion(conv, thread, turn);
      if (asked && included.has(asked.id) && canBranchFrom(asked)) {
        parts.push(`**Answer ${index + 1}** (to the same question, written above)\n\n${shiftHeadings(turn.answer.trim(), 3)}`);
        continue;
      }
      parts.push(`**Question ${index + 1}**\n\n${turn.prompt.trim()}\n\n**Answer ${index + 1}**\n\n${shiftHeadings(turn.answer.trim(), 3)}`);
    }
    cards.push(parts.join("\n\n"));
  }
  if (cards.length === 0 && output.kind === "none" && !decided) return { kind: "refused", reason: "The selected cards have no answers yet." };

  // The first question is quoted in the header unless the excerpts already hold it (ROOT's first turn).
  const firstTurn = rootThread(conv).turns[0];
  // A same-message card that asks the first question again also holds it.
  const restated = [...included].some((id) => {
    const at = findTurn(conv, id);
    return at !== undefined && canBranchFrom(at.turn) && repeatsParentQuestion(conv, at.thread, at.turn)?.id === firstTurn?.id;
  });
  const first = firstTurn && !included.has(firstTurn.id) && !restated ? firstTurn.prompt.trim() : "";
  const blocks: string[] = [
    `# Context from prompt-tree: ${conversationTitle(conv)}\n\n` +
      "This was worked out in prompt-tree, a chat that grows as a tree of branches; each branch saw only its own path back to ROOT. " +
      "Below are the parts the user picked, each tagged with the branch it came from, then what was decided. The task is at the end." +
      (first !== "" ? `\n\nThe conversation started from this question:\n\n${first.replace(/^/gm, "> ")}` : ""),
  ];
  const excerpts: string[] = [];
  if (output.kind === "combined") excerpts.push(`### The combined document\n\n${shiftHeadings(output.text, 3)}`);
  if (output.kind === "clips") excerpts.push(output.text);
  excerpts.push(...cards);
  if (excerpts.length > 0) blocks.push(`## Excerpts\n\n${excerpts.join("\n\n")}`);
  const constraints = pick.constraints
    .split("\n")
    .map((line) => line.replace(/^\s*[-*]\s*/, "").trim())
    .filter((line) => line !== "");
  if (constraints.length > 0) blocks.push(`## Constraints\n\n${constraints.map((c) => `- ${c}`).join("\n")}`);
  for (const section of [record.decided, record.rejected, record.open]) if (section !== "") blocks.push(section);
  const instruction = pick.instruction.trim();
  blocks.push(`## Task\n\n${instruction !== "" ? instruction : "No task was given. Read the context above, then ask the user what to do."}`);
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

// ---------- side questions asked by a coding agent (MCP) ----------

// The turn a side question on a card branches from: message `message` (1 for the first) when given,
// else the card's last turn that can be branched from. Undefined when there is no such turn.
export function sideQuestionTurn(thread: Thread, message: number | null): Turn | undefined {
  if (message !== null) {
    const turn = thread.turns[message - 1];
    return turn && canBranchFrom(turn) ? turn : undefined;
  }
  return thread.turns.findLast(canBranchFrom);
}

// A new branch after `turnId` whose one turn asks `question`, still waiting for its answer, and the
// request the model gets for it, built by buildRequest like any turn. The branch takes over the card's
// own context choices (its left-out turns on the shared path, and its pins), so the request is exactly
// what the app sends when the question is asked on that card after that message: the goal, a summary
// start above it, the pins, and the path without the left-out turns.
export function sideQuestionBranch(
  conv: Conversation,
  threadId: string,
  turnId: string,
  question: string,
  model: string | null,
  now: number,
): { conv: Conversation; threadId: string; turnId: string; request: ModelRequest } {
  const card = findThread(conv, threadId);
  const branch = createBranch(conv, threadId, turnId, now);
  const onPath = new Set(inheritedTurns(branch.conv, branch.threadId).map((x) => x.turn.id));
  const excluded = (card?.excluded ?? []).filter((id) => onPath.has(id));
  const pins = card?.pins ?? [];
  const threads = branch.conv.threads.map((t) =>
    t.id === branch.threadId ? { ...t, ...(excluded.length > 0 ? { excluded } : {}), ...(pins.length > 0 ? { pins } : {}) } : t,
  );
  const asked = appendTurn({ ...branch.conv, threads }, branch.threadId, question, model, now);
  return { conv: asked.conv, threadId: branch.threadId, turnId: asked.turnId, request: buildRequest(asked.conv, asked.turnId) };
}

// The branch from sideQuestionBranch with its answer, marked as asked by a coding agent.
export function answerSideQuestion(
  conv: Conversation,
  threadId: string,
  turnId: string,
  answer: string,
  outcome: "complete" | "cut_off",
  askedBy: AskedBy,
): Conversation {
  const answered = appendAnswerText(conv, turnId, answer);
  const ended = outcome === "complete" ? completeTurn(answered, turnId) : truncateTurn(answered, turnId);
  return { ...ended, threads: ended.threads.map((t) => (t.id === threadId ? { ...t, askedBy } : t)) };
}

// The branches a coding agent added to the stored conversation since the version a tab is based on,
// oldest first, when every version in between was such an addition. Each addition records the version
// it was added to (basedOn) and the version it made (savedAt), so the chain is followed back from the
// stored version. null when some version in between came from somewhere else (another tab).
// One version can add several cards at once (an exploration: its question card and the option cards
// below it); they share basedOn and come in stored order, parents first.
export function agentBranchesSince(stored: Conversation, base: number): Thread[] | null {
  const added: Thread[] = [];
  let version = stored.updatedAt;
  while (version !== base) {
    const threads = stored.threads.filter((t) => t.askedBy?.savedAt === version);
    const basedOn = threads[0]?.askedBy?.basedOn;
    if (basedOn === undefined || basedOn >= version || threads.some((t) => t.askedBy?.basedOn !== basedOn)) return null;
    added.unshift(...threads);
    version = basedOn;
  }
  return added;
}

// The tab's own copy with the agent's branches added. A branch whose message is gone from this copy
// (its card was deleted here) is left out, like any branch below a deleted card.
export function withAgentBranches(conv: Conversation, branches: Thread[]): Conversation {
  let next = conv;
  for (const branch of branches) {
    if (findThread(next, branch.id) || !branch.parent || !findTurn(next, branch.parent.turnId)) continue;
    next = { ...next, threads: [...next.threads, branch] };
  }
  return next;
}

// ---------- decide and deliver: branch states, sources, checklist, decision record ----------

// A branch's state. Threads saved before states existed have none: they are open.
export function decisionOf(thread: Thread): BranchDecision {
  return thread.decision ?? { kind: "open" };
}

// States belong to branches with an answer: the root is where everything starts, not an option.
export function decisionAllowed(conv: Conversation, threadId: string): Allowed {
  const thread = findThread(conv, threadId);
  if (!thread) return { ok: false, reason: "Card not found" };
  if (thread.parent === null) return { ok: false, reason: "The first card is where the options start, so it has no state" };
  if (thread.turns.length === 0) return { ok: false, reason: "This branch has no messages yet" };
  return { ok: true };
}

function setDecision(conv: Conversation, threadId: string, decision: BranchDecision): Conversation {
  const thread = findThread(conv, threadId);
  if (!thread || !decisionAllowed(conv, threadId).ok) return conv;
  const current = decisionOf(thread);
  if (current.kind === decision.kind && (current.kind === "open" || (decision.kind !== "open" && current.reason === decision.reason))) return conv;
  return replaceThread(conv, decision.kind === "open" ? omitDecision(thread) : { ...thread, decision });
}

function omitDecision(thread: Thread): Thread {
  const { decision: _dropped, ...rest } = thread;
  return rest;
}

const REASON_MAX = 200;

// A reason is one line: line breaks become spaces, and it is cut at REASON_MAX characters.
export function cleanReason(reason: string): string {
  return reason.replace(/\s+/g, " ").trim().slice(0, REASON_MAX);
}

// open | rejected | chosen -> chosen. A reason already typed is kept unless a new one is given.
export function chooseBranch(conv: Conversation, threadId: string, reason?: string): Conversation {
  const thread = findThread(conv, threadId);
  const current = thread ? decisionOf(thread) : undefined;
  const kept = reason ?? (current && current.kind !== "open" ? current.reason : "");
  return setDecision(conv, threadId, { kind: "chosen", reason: cleanReason(kept) });
}

// open | chosen | rejected -> rejected. A reason already typed is kept unless a new one is given.
export function rejectBranch(conv: Conversation, threadId: string, reason?: string): Conversation {
  const thread = findThread(conv, threadId);
  const current = thread ? decisionOf(thread) : undefined;
  const kept = reason ?? (current && current.kind !== "open" ? current.reason : "");
  return setDecision(conv, threadId, { kind: "rejected", reason: cleanReason(kept) });
}

// chosen | rejected -> open. The reason goes with the state.
export function reopenBranch(conv: Conversation, threadId: string): Conversation {
  return setDecision(conv, threadId, { kind: "open" });
}

// chosen -> chosen, rejected -> rejected, with a new reason. An open branch has no reason to set.
export function setDecisionReason(conv: Conversation, threadId: string, reason: string): Conversation {
  const thread = findThread(conv, threadId);
  const current = thread ? decisionOf(thread) : undefined;
  if (!current || current.kind === "open") return conv;
  return setDecision(conv, threadId, { kind: current.kind, reason: cleanReason(reason) });
}

export function hasDecisions(conv: Conversation): boolean {
  return conv.threads.some((t) => decisionOf(t).kind !== "open");
}

// One line of the decision record: a branch, where it sits, and why.
// `asked` is the last question asked in the branch (for open questions).
export type RecordItem = { threadId: string; number: string; title: string; reason: string; asked: string };

// decided: chosen branches. rejected: rejected branches. open: branches still open that are an
// open question: not on the way to a chosen branch (those are just the path to it), not inside a
// rejected branch (ruled out with it), and with at least one answer.
export type DecisionRecord = { decided: RecordItem[]; rejected: RecordItem[]; open: RecordItem[] };

export function decisionRecord(conv: Conversation): DecisionRecord {
  const numbers = pathNumbers(conv);
  const order = treeOrder(conv);
  const onWayToChosen = new Set<string>();
  const insideRejected = new Set<string>();
  for (const thread of order) {
    const d = decisionOf(thread);
    if (d.kind === "chosen") for (const t of ancestorPath(conv, thread.id).slice(0, -1)) onWayToChosen.add(t.id);
    if (d.kind === "rejected") for (const id of subtreeIds(conv, thread.id)) if (id !== thread.id) insideRejected.add(id);
  }
  const item = (thread: Thread): RecordItem => {
    const d = decisionOf(thread);
    const last = [...thread.turns].reverse().find(canBranchFrom) ?? thread.turns.at(-1);
    return {
      threadId: thread.id,
      number: numbers[thread.id] ?? "?",
      title: threadTitle(thread),
      reason: d.kind === "open" ? "" : d.reason,
      asked: last ? plainPreview(last.prompt).replace(/\s+/g, " ").slice(0, 160) : "",
    };
  };
  const record: DecisionRecord = { decided: [], rejected: [], open: [] };
  for (const thread of order) {
    if (thread.parent === null) continue;
    const d = decisionOf(thread);
    if (d.kind === "chosen") record.decided.push(item(thread));
    else if (d.kind === "rejected") record.rejected.push(item(thread));
    else if (!onWayToChosen.has(thread.id) && !insideRejected.has(thread.id) && thread.turns.some(canBranchFrom)) record.open.push(item(thread));
  }
  return record;
}

function recordLine(i: RecordItem, fallback: string): string {
  const name = `Branch ${i.number}, ${i.title}`;
  return `- **${name}.** ${i.reason !== "" ? i.reason : fallback}`;
}

// The decision record as markdown, under headings of the given level ("##" makes "## Decided" and so
// on). "" when nothing was decided or rejected yet.
export function decisionRecordSections(conv: Conversation, level: string): { decided: string; rejected: string; open: string } {
  if (!hasDecisions(conv)) return { decided: "", rejected: "", open: "" };
  const r = decisionRecord(conv);
  return {
    decided: r.decided.length > 0 ? `${level} Decided\n\n${r.decided.map((i) => recordLine(i, "No reason given.")).join("\n")}` : "",
    rejected:
      r.rejected.length > 0
        ? `${level} Rejected options (do not bring these back)\n\n${r.rejected.map((i) => recordLine(i, "No reason given.")).join("\n")}`
        : "",
    open:
      r.open.length > 0
        ? `${level} Open questions (ask the user, do not guess)\n\n${r.open.map((i) => recordLine(i, i.asked !== "" ? `Not decided yet. Last asked: "${i.asked}"` : "Not decided yet.")).join("\n")}`
        : "",
  };
}

export function decisionRecordMarkdown(conv: Conversation): string {
  const s = decisionRecordSections(conv, "###");
  const body = [s.decided, s.rejected, s.open].filter((x) => x !== "");
  return body.length === 0 ? "" : `## Decision record\n\n${body.join("\n\n")}`;
}

export function decisionRecordUse(conv: Conversation): DecisionRecordUse {
  return conv.output.decisionRecord ?? "left_out";
}

// left_out <-> included.
export function setDecisionRecordUse(conv: Conversation, use: DecisionRecordUse): Conversation {
  return decisionRecordUse(conv) === use ? conv : { ...conv, output: { ...conv.output, decisionRecord: use } };
}

// The decision record that goes with the output: "" when left out or when nothing is decided.
export function includedDecisionRecord(conv: Conversation): string {
  return decisionRecordUse(conv) === "included" ? decisionRecordMarkdown(conv) : "";
}

// A fingerprint of a branch's turns. It changes when a turn is added, removed, edited, retried or
// finishes, so a document written from the branch can tell that the branch changed since.
export function branchVersion(thread: Thread): string {
  const text = thread.turns.map((t) => `${t.id}\u0000${t.status}\u0000${t.prompt}\u0000${t.answer}`).join("\u0001");
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${thread.turns.length}-${hash.toString(16).padStart(8, "0")}`;
}

// One numbered item sent to the model for Combine (or for the split into points): a collected
// clip, or a ticked point. `branch` names the branch or branches it came from.
export type Piece = { n: number; kind: "whole answer" | "excerpt" | "point"; branch: string; text: string; threadIds: string[] };

export function clipPieces(conv: Conversation): Piece[] {
  return conv.clips.map((clip, i) => {
    const thread = findThread(conv, clip.threadId);
    return {
      n: i + 1,
      kind: clip.kind === "answer" ? "whole answer" : "excerpt",
      branch: thread ? threadTitle(thread) : "Unknown branch",
      text: clipText(conv, clip).trim(),
      threadIds: [clip.threadId],
    };
  });
}

// The ticked points of the checklist as pieces, numbered from 1 in the order shown (by topic).
export function pointPieces(conv: Conversation, checklist: Checklist): Piece[] {
  const ticked = checklistTopics(checklist).flatMap((g) => g.points.filter((p) => p.ticked));
  return ticked.map((point, i) => {
    const threadIds = [...new Set(point.pieces.flatMap((n) => checklist.refs.find((r) => r.n === n)?.threadIds ?? []))];
    const titles = threadIds.map((id) => findThread(conv, id)).filter((t): t is Thread => t !== undefined).map(threadTitle);
    return { n: i + 1, kind: "point", branch: titles.join(" and ") || "Unknown branch", text: `**${point.topic}:** ${point.text}`, threadIds };
  });
}

export function piecesBody(pieces: Piece[]): string {
  return pieces.map((p) => `### Piece ${p.n} (${p.kind}, from the branch "${p.branch}")\n\n${p.text}`).join("\n\n");
}

export function pieceRefs(pieces: Piece[]): SourceRef[] {
  return pieces.map((p) => ({ n: p.n, threadIds: p.threadIds }));
}

// any -> waiting, like startOutput, and records what the document is written from: the numbered
// items and the version of every branch they came from.
export function startOutputFrom(conv: Conversation, model: string | null, refs: SourceRef[]): Conversation {
  const ids = [...new Set(refs.flatMap((r) => r.threadIds))];
  const versions = ids.map((id) => findThread(conv, id)).filter((t): t is Thread => t !== undefined).map((t) => ({ threadId: t.id, version: branchVersion(t) }));
  const started = startOutput(conv, model);
  return { ...started, output: { ...started.output, sources: { refs, versions } } };
}

// The marker the model ends each part of the document with: <!-- sources: 1, 3 -->.
const SOURCE_MARKER = /<!--\s*sources?\s*:?\s*([^>]*?)\s*-->/gi;

// One part of the combined document and the numbers of the items it says it used ([] when it has none).
export type DocumentPart = { text: string; refs: number[] };

// The document split at its source markers. A marker that is still arriving (while the document
// streams) is left out, so it never flashes as text.
export function documentParts(text: string): DocumentPart[] {
  const source = text.replace(/<!--(?![\s\S]*-->)[\s\S]*$/, "");
  const parts: DocumentPart[] = [];
  let last = 0;
  for (const m of source.matchAll(SOURCE_MARKER)) {
    const body = source.slice(last, m.index).trim();
    const refs = [...(m[1] ?? "").matchAll(/\d+/g)].map((x) => Number(x[0]));
    if (body !== "") parts.push({ text: body, refs });
    else if (parts.length > 0) parts[parts.length - 1] = { ...parts.at(-1)!, refs: [...new Set([...parts.at(-1)!.refs, ...refs])] };
    last = m.index + m[0].length;
  }
  const rest = source.slice(last).trim();
  if (rest !== "") parts.push({ text: rest, refs: [] });
  return parts;
}

// The document without its source markers (for copying, downloading and printing).
export function cleanDocument(text: string): string {
  return documentParts(text).map((p) => p.text).join("\n\n");
}

// The branches a part came from, in tree order, that still exist.
export function partThreads(conv: Conversation, part: DocumentPart): Thread[] {
  const refs = conv.output.sources?.refs ?? [];
  const ids = new Set(part.refs.flatMap((n) => refs.find((r) => r.n === n)?.threadIds ?? []));
  return treeOrder(conv).filter((t) => ids.has(t.id));
}

// The source branches that changed (or were deleted) after the document was written.
export function changedSources(conv: Conversation): Set<string> {
  const changed = new Set<string>();
  for (const { threadId, version } of conv.output.sources?.versions ?? []) {
    const thread = findThread(conv, threadId);
    if (!thread || branchVersion(thread) !== version) changed.add(threadId);
  }
  return changed;
}

// Whether a part may be out of date: one of the branches it came from changed after writing.
export function partChanged(conv: Conversation, part: DocumentPart, changed: Set<string>): boolean {
  const refs = conv.output.sources?.refs ?? [];
  return part.refs.some((n) => (refs.find((r) => r.n === n)?.threadIds ?? []).some((id) => changed.has(id)));
}

// Markdown headings moved `by` levels down (at most to level 6), outside code blocks, so a text
// nests under the heading it is written below.
export function shiftHeadings(text: string, by: number): string {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      const f = /^\s{0,3}(```|~~~)/.exec(line);
      if (f) fence = fence === null ? f[1]! : fence === f[1] ? null : fence;
      if (fence !== null || f) return line;
      return line.replace(/^(#{1,6})(?=\s)/, (h) => "#".repeat(Math.min(6, h.length + by)));
    })
    .join("\n");
}

// The document with each part followed by the branches it came from, for a coding agent.
export function taggedDocument(conv: Conversation): string {
  const numbers = pathNumbers(conv);
  return documentParts(conv.output.text)
    .map((part) => {
      const from = partThreads(conv, part).map((t) => `branch ${numbers[t.id] ?? "?"} (${threadTitle(t)})`);
      return from.length > 0 ? `${part.text}\n\n_From ${from.join(", ")}._` : part.text;
    })
    .join("\n\n");
}

// ---------- checklist combine ----------

export function checklistOf(conv: Conversation): Checklist | null {
  return conv.checklist ?? null;
}

// none | any -> a new checklist of points split from the current clips.
export function setChecklist(conv: Conversation, refs: SourceRef[], points: Omit<ChecklistPoint, "id" | "ticked">[], model: string | null): Conversation {
  const checklist: Checklist = { clipIds: conv.clips.map((c) => c.id), refs, points: points.map((p) => ({ ...p, id: newId(), ticked: true })), model };
  return { ...conv, checklist };
}

// A point is ticked or unticked.
export function togglePoint(conv: Conversation, pointId: string): Conversation {
  const c = checklistOf(conv);
  if (!c || !c.points.some((p) => p.id === pointId)) return conv;
  return { ...conv, checklist: { ...c, points: c.points.map((p) => (p.id === pointId ? { ...p, ticked: !p.ticked } : p)) } };
}

// Every point of one topic (or of all topics, topic null) ticked or unticked.
export function tickPoints(conv: Conversation, topic: string | null, ticked: boolean): Conversation {
  const c = checklistOf(conv);
  if (!c) return conv;
  return { ...conv, checklist: { ...c, points: c.points.map((p) => (topic === null || p.topic === topic ? { ...p, ticked } : p)) } };
}

// any checklist -> none.
export function discardChecklist(conv: Conversation): Conversation {
  return conv.checklist ? { ...conv, checklist: null } : conv;
}

// The points grouped by topic, topics in the order they first appear.
export function checklistTopics(checklist: Checklist): { topic: string; points: ChecklistPoint[] }[] {
  const groups: { topic: string; points: ChecklistPoint[] }[] = [];
  for (const point of checklist.points) {
    const group = groups.find((g) => g.topic === point.topic);
    if (group) group.points.push(point);
    else groups.push({ topic: point.topic, points: [point] });
  }
  return groups;
}

// The collection changed after the split (a clip added, removed or moved): the points may not match it.
export function checklistOutdated(conv: Conversation, checklist: Checklist): boolean {
  return checklist.clipIds.join(",") !== conv.clips.map((c) => c.id).join(",");
}

// ---------- project conversations ----------
//
// A conversation tied to a project folder is answered by a coding agent whose sessions hold the
// context: each turn records the session and the user message it was answered with (Turn.agent).
// The next turn of a path continues the session of the previous answered turn, or forks it before the
// session's next message when something came after that turn there (shared/api.ts, AgentSessionOrigin).

// none -> tied, or tied -> none (null). The folder is the real path the server checked.
export function setProject(conv: Conversation, project: ProjectLink | null): Conversation {
  if (project === null) {
    const { project: _gone, ...rest } = conv;
    return rest;
  }
  return { ...conv, project };
}

// The folder can be changed only while no turn was answered by the agent in it: the sessions of
// the answered turns belong to their folder.
export function projectChangeAllowed(conv: Conversation): Allowed {
  const answered = conv.threads.some((t) => t.turns.some((turn) => turn.agent?.sessionId));
  return answered ? { ok: false, reason: "The agent already answered in this folder, and its sessions belong to it. Start a new conversation for another folder." } : { ok: true };
}

// The title of a card's agent session, as it shows in the person's opencode session list.
export function agentSessionTitle(conv: Conversation, threadId: string): string {
  const number = pathNumbers(conv)[threadId];
  const place = findThread(conv, threadId)?.parent === null ? "ROOT" : `branch ${number ?? "?"}`;
  return `${conversationTitle(conv)} - ${place}`;
}

// What the server needs to answer a turn with the agent. `previous` is the session of the last
// answered turn on the path (null when it has none: the first turn, a card that starts from a summary,
// or turns answered before the conversation was tied). `context` is the goal, the summary start and
// the pins, sent with the message. `transcript` is the path as text, used only when a new session
// has to start from it.
export type AgentRequestParts = {
  prompt: string;
  context: string | undefined;
  previous: { sessionId: string; userMessageId: string; agent: ProjectAgent } | null;
  transcript: ChatMessage[];
};

export function agentRequestParts(conv: Conversation, turnId: string): AgentRequestParts {
  const found = findTurn(conv, turnId);
  if (!found) throw new Error("Turn not found");
  const plan = contextPlan(conv, found.thread.id, found.index);
  const sent = plan.items.filter((i): i is Extract<ContextItem, { kind: "turn" }> => i.kind === "turn" && i.state === "sent");
  const last = sent.at(-1)?.turn.agent;
  const previous = last?.sessionId && last.userMessageId ? { sessionId: last.sessionId, userMessageId: last.userMessageId, agent: last.agent ?? "opencode" } : null;
  return { prompt: found.turn.prompt, context: plan.system, previous, transcript: plan.messages };
}

// waiting -> waiting with a fresh agent record (also on a retry: the old attempt's record goes).
// `agent` is the agent of the turn's model.
export function startAgentTurn(conv: Conversation, turnId: string, agent: ProjectAgent): Conversation {
  const record: AgentTurn = { agent, access: "read_only", sessionId: null, userMessageId: null, origin: null, tools: [] };
  return updateTurn(conv, turnId, (t) => (isInFlight(t) ? { ...t, agent: record } : t));
}

function updateAgent(conv: Conversation, turnId: string, change: (agent: AgentTurn) => AgentTurn): Conversation {
  return updateTurn(conv, turnId, (t) => (t.agent ? { ...t, agent: change(t.agent) } : t));
}

export function setAgentSession(conv: Conversation, turnId: string, sessionId: string, userMessageId: string, origin: AgentSessionOrigin): Conversation {
  return updateAgent(conv, turnId, (a) => ({ ...a, sessionId, userMessageId, origin }));
}

// A tool line is added, or replaced by the newer state of the same call.
export function setAgentTool(conv: Conversation, turnId: string, line: AgentToolLine): Conversation {
  return updateAgent(conv, turnId, (a) => ({
    ...a,
    tools: a.tools.some((l) => l.id === line.id) ? a.tools.map((l) => (l.id === line.id ? line : l)) : [...a.tools, line],
  }));
}


// The session that carries a card's name after a move: the one of its last answered turn.
export function cardAgentSession(conv: Conversation, threadId: string): string | null {
  const turn = findThread(conv, threadId)?.turns.findLast((t) => t.agent?.sessionId);
  return turn?.agent?.sessionId ?? null;
}

// The turn a working session starts from: the card's last answered turn that has an agent session.
export function workSessionSource(conv: Conversation, threadId: string): { turn: Turn; sessionId: string; userMessageId: string; agent: ProjectAgent } | null {
  const thread = findThread(conv, threadId);
  const turn = thread?.turns.findLast((t) => canBranchFrom(t) && t.agent?.sessionId && t.agent.userMessageId);
  if (!turn?.agent?.sessionId || !turn.agent.userMessageId) return null;
  return { turn, sessionId: turn.agent.sessionId, userMessageId: turn.agent.userMessageId, agent: turn.agent.agent ?? "opencode" };
}

// The cards a working session can start from, the chosen branches first, then tree order.
export function workSessionCards(conv: Conversation): Thread[] {
  const cards = treeOrder(conv).filter((t) => workSessionSource(conv, t.id) !== null);
  return [...cards.filter((t) => decisionOf(t).kind === "chosen"), ...cards.filter((t) => decisionOf(t).kind !== "chosen")];
}

// ---------- the agent brings you in (explorations, see "The agent brings you in" in CLAUDE.md) ----------

// What a coding agent gives open_exploration: the question, the short context the person needs to
// decide, and the options it sees, each with its case.
export type ExplorationOption = { title: string; case: string };
export type ExplorationDraft = { question: string; context: string; options: ExplorationOption[] };

// The question card's one turn: the question with its context, and the agent's list of options (a
// numbered list of bold names, so the app offers its options as it does for any answer). No model
// writes any of it; the turns carry the agent's name as their model (`agent:<name>`).
function explorationTurns(draft: ExplorationDraft, model: string, now: number): { question: Turn; options: Turn[] } {
  const prompt = draft.context.trim() === "" ? draft.question.trim() : `${draft.question.trim()}\n\n${draft.context.trim()}`;
  const answer =
    draft.options.length === 0
      ? "I did not list options. Ask follow-ups or start branches here, mark what you choose or rule out, and send it back to me."
      : `The options I see, each in its own card with my case for it:\n\n${draft.options.map((o, i) => `${i + 1}. **${o.title.trim()}**`).join("\n")}\n\nAsk a follow-up in any option, mark each one chosen or rejected with a reason, then send your decision back to me.`;
  const turn = (p: string, a: string, at: number): Turn => ({ ...createTurn(p, model, at), answer: a, status: "complete" });
  return {
    question: turn(prompt, answer, now),
    options: draft.options.map((o, i) => turn(`Option ${i + 1}: ${o.title.trim()}`, o.case.trim(), now + i + 1)),
  };
}

// Adds the question card (as a branch after `parentTurn`, or as the root of an empty conversation)
// and one branch card per option after its turn, every card marked as written by the agent.
// Returns the question card's id.
export function addExplorationCards(
  conv: Conversation,
  parent: { threadId: string; turnId: string } | null,
  draft: ExplorationDraft,
  askedBy: AskedBy,
  now: number,
): { conv: Conversation; cardId: string } {
  const model = `agent:${askedBy.client ?? "coding-agent"}`;
  const turns = explorationTurns(draft, model, now);
  const title = cutTitle(plainPreview(draft.question)) || UNTITLED_THREAD;
  const card: Thread = { ...createThread(parent, title, "user", [turns.question], now), askedBy };
  const options = draft.options.map((o, i) => ({
    ...createThread({ threadId: card.id, turnId: turns.question.id }, o.title.trim(), "user", [turns.options[i]!], now + i + 1),
    askedBy,
  }));
  const threads = parent === null ? [card, ...conv.threads.slice(1)] : [...conv.threads, card];
  const titled = parent === null ? { title, titleSource: "user" as const } : {};
  return { conv: { ...conv, ...titled, threads: [...threads, ...options] }, cardId: card.id };
}

// The decision record of one exploration: the record of the conversation, keeping only the cards
// below the question card.
export function explorationRecord(conv: Conversation, cardId: string): DecisionRecord {
  const below = subtreeIds(conv, cardId);
  below.delete(cardId);
  const r = decisionRecord(conv);
  const keep = (items: RecordItem[]) => items.filter((i) => below.has(i.threadId));
  return { decided: keep(r.decided), rejected: keep(r.rejected), open: keep(r.open) };
}

// Exactly what "Send back to agent" sends: the decision record of the exploration, the person's note,
// and the own turns of the cards they picked. Built in the tab, so the preview is what is sent.
export function explorationSendText(conv: Conversation, cardId: string, note: string, pickedIds: string[]): string {
  const r = explorationRecord(conv, cardId);
  const parts: string[] = [];
  if (r.decided.length > 0) parts.push(`### Chosen\n\n${r.decided.map((i) => recordLine(i, "No reason given.")).join("\n")}`);
  if (r.rejected.length > 0) parts.push(`### Rejected (do not bring these back)\n\n${r.rejected.map((i) => recordLine(i, "No reason given.")).join("\n")}`);
  if (r.open.length > 0) {
    // An option nobody asked about yet holds only the agent's own case: no question to quote.
    const untouched = (i: RecordItem) => {
      const thread = findThread(conv, i.threadId);
      return thread !== undefined && thread.turns.length === 1 && thread.askedBy?.exploration !== undefined;
    };
    const lines = r.open.map((i) => recordLine(i, i.asked !== "" && !untouched(i) ? `Not decided. Last asked: "${i.asked}"` : "Not decided."));
    parts.push(`### Still open (ask the person, do not guess)\n\n${lines.join("\n")}`);
  }
  if (r.decided.length === 0 && r.rejected.length === 0) parts.unshift("No option is marked chosen or rejected.");
  if (note.trim() !== "") parts.push(`### Note from the person\n\n${note.trim()}`);
  const numbers = pathNumbers(conv);
  const picked = branchCards(conv, cardId).filter((id) => pickedIds.includes(id));
  for (const id of picked) {
    const thread = findThread(conv, id)!;
    const turns = thread.turns.filter((t) => t.answer.trim() !== "");
    const body = turns.map((t) => `**Question**\n\n${t.prompt.trim()}\n\n**Answer**\n\n${t.answer.trim()}`).join("\n\n");
    parts.push(`### Card ${numbers[id] ?? "?"}, ${threadTitle(thread)} (picked by the person)\n\n${body || "No answered messages."}`);
  }
  return parts.join("\n\n");
}
