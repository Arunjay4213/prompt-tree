// The agent brings you in: explorations a coding agent opens when a decision belongs to the person
// (MCP tools in server/mcpExplorations.ts, HTTP routes in server/index.ts).
//
// The conversation (the question card and the option cards) is written once, at the start, through
// the store's save lock and version tracking, exactly like ask_in_branch. Everything after that is
// the exploration's own record, kept in its own file next to the conversations, never inside the
// conversation, because the tab owns the conversation:
// - status: open, or ended (by whom, when, with an optional note)
// - the decisions the person sent, each sent or seen (a waiting call took it)
// - when the last wait_for_decision call ended (presence after a restart reads "left")
// Who is waiting right now is kept in memory only: it is the open wait_for_decision call itself.
//
// Only a deliberate send or end by a person (or an end by the agent) wakes a waiting call. Nothing the
// app notices by itself does.

import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { WAIT_GRACE_MS } from "../shared/api";
import type { AgentPresence, AskedBy, Conversation, DecisionSend, Exploration, ExplorationStatus } from "../shared/api";
import * as tree from "../src/tree";
import { publishTreeEvent } from "./events";
import { MODE } from "./model";
import { DATA_ROOT } from "./paths";
import { saveConversation, updateConversation, withLock } from "./store";

const DIR = join(DATA_ROOT, MODE === "demo" ? "demo-explorations" : "explorations");
const ID_PATTERN = /^[a-f0-9]{8}$/;

// Why the last wait_for_decision call ended.
// decision:   it took the person's decision.
// time_limit: it reached its time limit; its result told the agent to call again.
// closed:     its connection closed before anything happened (the agent was stopped or cancelled).
// ended:      the exploration was ended.
// replaced:   another wait_for_decision call on the same exploration took over.
type WaitEnd = "decision" | "time_limit" | "closed" | "ended" | "replaced";
type LastWait = { kind: "never" } | { kind: "ended"; since: number; at: number; why: WaitEnd };

// A sent decision as stored: a seen one remembers which take delivered it, so an undone take puts
// back exactly its own decisions.
type StoredSendStatus = { kind: "sent" } | { kind: "seen"; at: number; take: number };
type StoredSend = { id: string; sentAt: number; text: string; status: StoredSendStatus };

type Stored = {
  id: string;
  conversationId: string;
  cardId: string;
  question: string;
  client: string | null;
  createdAt: number;
  status: ExplorationStatus;
  lastWait: LastWait;
  takes: number; // how many takes there were, so each take has its own number
  sends: StoredSend[];
};

// ---------- files ----------

function filePath(id: string): string {
  return join(DIR, `${id}.json`);
}

async function read(id: string): Promise<Stored | null> {
  if (!ID_PATTERN.test(id)) return null;
  try {
    return JSON.parse(await readFile(filePath(id), "utf8")) as Stored;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function write(stored: Stored): Promise<void> {
  await mkdir(DIR, { recursive: true });
  const target = filePath(stored.id);
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, JSON.stringify(stored), "utf8");
  try {
    await rename(temp, target);
  } catch (err) {
    await rm(temp, { force: true });
    throw err;
  }
}

// Changes to one exploration run one after another, under the store's lock (its own key).
function locked<T>(id: string, work: () => Promise<T>): Promise<T> {
  return withLock(`exploration:${id}`, work);
}

// ---------- who is waiting (in memory) ----------

// A wake-up for the open call: news (a send, an undone take, an end) or another call took over.
type Wake = "news" | "replaced" | "time_limit" | "closed";
type Waiter = { since: number; wake: (why: Wake) => void };
const waiters = new Map<string, Waiter>();
const graceTimers = new Map<string, ReturnType<typeof setTimeout>>();

function presenceOf(stored: Stored, now: number): AgentPresence {
  const waiter = waiters.get(stored.id);
  if (waiter) return { kind: "waiting", since: waiter.since };
  const last = stored.lastWait;
  if (last.kind === "never") return { kind: "not_started" };
  if (last.why === "time_limit" && stored.status.kind === "open" && now - last.at < WAIT_GRACE_MS) return { kind: "waiting", since: last.since };
  return { kind: "left", at: last.at };
}

let viewSeq = 0;

function view(stored: Stored): Exploration {
  const sends: DecisionSend[] = stored.sends.map((s) => ({
    id: s.id,
    sentAt: s.sentAt,
    text: s.text,
    status: s.status.kind === "seen" ? { kind: "seen", at: s.status.at } : { kind: "sent" },
  }));
  const { id, conversationId, cardId, question, client, createdAt, status } = stored;
  return { id, conversationId, cardId, question, client, createdAt, status, presence: presenceOf(stored, Date.now()), sends, seq: ++viewSeq };
}

function publish(stored: Stored): void {
  publishTreeEvent({ type: "exploration", exploration: view(stored) });
}

async function publishById(id: string): Promise<void> {
  const stored = await read(id);
  if (stored) publish(stored);
}

// ---------- reading ----------

export async function getExploration(id: string): Promise<Exploration | null> {
  const stored = await read(id.trim().toLowerCase());
  return stored ? view(stored) : null;
}

export async function listExplorations(): Promise<Exploration[]> {
  await mkdir(DIR, { recursive: true });
  const all: Exploration[] = [];
  for (const name of (await readdir(DIR)).filter((n) => n.endsWith(".json"))) {
    try {
      const stored = await read(name.slice(0, -5));
      if (stored) all.push(view(stored));
    } catch (err) {
      console.warn(`Skipping unreadable exploration file ${name}: ${(err as Error).message}`);
    }
  }
  return all.sort((a, b) => b.createdAt - a.createdAt);
}

// Waiting for the person: open, and nothing of theirs was delivered since the agent last waited.
// That is an exploration nobody answered yet, or one an agent is waiting on right now.
export function needsDecision(e: Exploration): boolean {
  if (e.status.kind !== "open") return false;
  return e.presence.kind === "waiting" || !e.sends.some((s) => s.status.kind === "seen");
}

// ---------- opening (the one write to the conversation) ----------

export type OpenWhere = { kind: "new_conversation" } | { kind: "under_card"; conversationId: string; threadId: string; turnId: string };
export type Opened = { kind: "opened"; exploration: Exploration; conversation: Conversation } | { kind: "refused"; reason: string };

export async function openExploration(draft: tree.ExplorationDraft, client: string | null, where: OpenWhere): Promise<Opened> {
  const id = randomUUID().replace(/-/g, "").slice(0, 8);
  const now = Date.now();
  let conversation: Conversation;
  let cardId: string;
  if (where.kind === "new_conversation") {
    const askedBy: AskedBy = { kind: "agent", client, basedOn: now, savedAt: now, exploration: id };
    const made = tree.addExplorationCards(tree.createConversation(now), null, draft, askedBy, now);
    conversation = made.conv;
    cardId = made.cardId;
    const saved = await saveConversation(conversation.id, { kind: "new" }, conversation);
    if (saved.kind !== "written") return { kind: "refused", reason: "Could not create the conversation. Try again." };
  } else {
    const written = await updateConversation<string>(where.conversationId, (stored, savedAt) => {
      const at = tree.findTurn(stored, where.turnId);
      if (!at || at.thread.id !== where.threadId) return { kind: "refused", reason: "The card or message was removed. Nothing was saved." };
      const askedBy: AskedBy = { kind: "agent", client, basedOn: stored.updatedAt, savedAt, exploration: id };
      const made = tree.addExplorationCards(stored, { threadId: where.threadId, turnId: where.turnId }, draft, askedBy, savedAt);
      return { kind: "changed", conversation: { ...made.conv, updatedAt: savedAt }, result: made.cardId };
    });
    if (written.kind === "missing") return { kind: "refused", reason: "The conversation was deleted. Nothing was saved." };
    if (written.kind === "refused") return written;
    conversation = written.conversation;
    cardId = written.result;
    const card = tree.findThread(conversation, cardId)!;
    publishTreeEvent({ type: "agent_branch", conversationId: conversation.id, updatedAt: conversation.updatedAt, threadId: cardId, title: tree.threadTitle(card), client });
  }
  const stored: Stored = {
    id,
    conversationId: conversation.id,
    cardId,
    question: draft.question.trim(),
    client,
    createdAt: now,
    status: { kind: "open" },
    lastWait: { kind: "never" },
    takes: 0,
    sends: [],
  };
  await locked(id, () => write(stored));
  publish(stored);
  return { kind: "opened", exploration: view(stored), conversation };
}

// ---------- the person sends, either side ends ----------

export type Changed = { kind: "changed"; exploration: Exploration } | { kind: "missing" } | { kind: "refused"; reason: string };

// open -> open with one more decision in `sent`. Wakes the waiting call, if there is one.
export async function sendDecision(id: string, text: string): Promise<Changed> {
  const result = await locked(id, async (): Promise<Changed> => {
    const stored = await read(id);
    if (!stored) return { kind: "missing" };
    if (stored.status.kind === "ended") return { kind: "refused", reason: "This exploration has ended, so nothing more can be sent." };
    stored.sends.push({ id: randomUUID(), sentAt: Date.now(), text, status: { kind: "sent" } });
    await write(stored);
    publish(stored);
    return { kind: "changed", exploration: view(stored) };
  });
  if (result.kind === "changed") waiters.get(id)?.wake("news");
  return result;
}

// open -> ended. Ending twice keeps the first end.
export async function endExploration(id: string, by: "person" | "agent", note: string): Promise<Changed> {
  const result = await locked(id, async (): Promise<Changed> => {
    const stored = await read(id);
    if (!stored) return { kind: "missing" };
    if (stored.status.kind === "open") {
      stored.status = { kind: "ended", by, at: Date.now(), note: note.trim() };
      await write(stored);
      publish(stored);
    }
    return { kind: "changed", exploration: view(stored) };
  });
  if (result.kind === "changed") waiters.get(id)?.wake("news");
  return result;
}

// ---------- waiting, taking, and undoing a take ----------

// decision: the waiting call took these decisions (take number `take`); they are stored as seen,
//           and the tabs are told only once the answer was written (confirmTake) or undone (undoTake).
// ended:    the exploration ended; `sends` are decisions sent before the end and taken with it.
// time_limit, replaced, closed: see WaitEnd. missing: no such exploration.
export type WaitOutcome =
  | { kind: "decision"; exploration: Exploration; sends: StoredSend[]; take: number }
  | { kind: "ended"; exploration: Exploration; sends: StoredSend[]; take: number }
  | { kind: "time_limit"; exploration: Exploration }
  | { kind: "replaced" }
  | { kind: "closed" }
  | { kind: "missing" };

type Check = { kind: "nothing" } | Extract<WaitOutcome, { kind: "decision" } | { kind: "ended" } | { kind: "missing" }>;

// Under the lock: takes every decision still `sent` (marking it seen with a new take number), and
// says whether the exploration ended.
function takePending(id: string): Promise<Check> {
  return locked(id, async (): Promise<Check> => {
    const stored = await read(id);
    if (!stored) return { kind: "missing" };
    const pending = stored.sends.filter((s) => s.status.kind === "sent");
    if (pending.length === 0 && stored.status.kind === "open") return { kind: "nothing" };
    let take = 0;
    if (pending.length > 0) {
      stored.takes += 1;
      take = stored.takes;
      const at = Date.now();
      for (const s of pending) s.status = { kind: "seen", at, take };
      await write(stored);
    }
    const exploration = view(stored);
    return stored.status.kind === "ended" ? { kind: "ended", exploration, sends: pending, take } : { kind: "decision", exploration, sends: pending, take };
  });
}

// `tookDecisions`: the call took decisions, so the tabs hear about it from confirmTake or undoTake,
// once it is known whether the answer reached the agent.
async function recordWaitEnd(id: string, since: number, why: WaitEnd, tookDecisions: boolean): Promise<void> {
  await locked(id, async () => {
    const stored = await read(id);
    if (!stored) return;
    stored.lastWait = { kind: "ended", since, at: Date.now(), why };
    await write(stored);
  });
  // A call that ended at its time limit still counts as waiting for WAIT_GRACE_MS (the agent was told
  // to call again at once); the tabs hear the change when that runs out without a new call.
  clearTimeout(graceTimers.get(id));
  if (why === "time_limit") graceTimers.set(id, setTimeout(() => void publishById(id), WAIT_GRACE_MS + 50));
  if (!waiters.has(id) && !tookDecisions) await publishById(id);
}

// One blocking wait. Returns at once when a decision is already waiting or the exploration ended;
// otherwise when the person sends or someone ends it, at `limitMs`, when `signal` aborts (the
// connection closed), or when another call on the same exploration takes over.
export async function waitForDecision(id: string, limitMs: number, signal: AbortSignal): Promise<WaitOutcome> {
  if (!ID_PATTERN.test(id) || (await read(id)) === null) return { kind: "missing" };
  if (signal.aborted) return { kind: "closed" };
  const since = Date.now();
  let resolveWake: (why: Wake) => void = () => {};
  let next = new Promise<Wake>((resolve) => (resolveWake = resolve));
  const waiter: Waiter = { since, wake: (why) => resolveWake(why) };
  waiters.get(id)?.wake("replaced");
  waiters.set(id, waiter);
  clearTimeout(graceTimers.get(id));
  await publishById(id);
  const timer = setTimeout(() => waiter.wake("time_limit"), limitMs);
  const onAbort = () => waiter.wake("closed");
  signal.addEventListener("abort", onAbort);
  let end: WaitEnd = "closed";
  let took = false;
  try {
    for (;;) {
      const check = await takePending(id);
      if (check.kind === "decision" || check.kind === "ended") {
        end = check.kind;
        took = check.sends.length > 0;
        return check;
      }
      if (check.kind === "missing") return check;
      const why = await next;
      next = new Promise<Wake>((resolve) => (resolveWake = resolve));
      if (why === "news") continue;
      end = why;
      if (why === "time_limit") {
        const stored = await read(id);
        return stored ? { kind: "time_limit", exploration: view(stored) } : { kind: "missing" };
      }
      return { kind: why };
    }
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    if (waiters.get(id) === waiter) waiters.delete(id);
    await recordWaitEnd(id, since, end, took);
  }
}

// The answer with the taken decisions was written: now the tabs show them as seen.
export async function confirmTake(id: string): Promise<void> {
  await publishById(id);
}

// The connection closed before the answer was written: the take's decisions go back to `sent`, to
// be delivered to the next waiting call, and nothing is shown as seen.
export async function undoTake(id: string, take: number): Promise<void> {
  await locked(id, async () => {
    const stored = await read(id);
    if (!stored) return;
    for (const s of stored.sends) if (s.status.kind === "seen" && s.status.take === take) s.status = { kind: "sent" };
    await write(stored);
    publish(stored);
  });
  waiters.get(id)?.wake("news");
}
