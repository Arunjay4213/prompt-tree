// The agent brings you in: the explorations coding agents opened (see "The agent brings you in" in
// CLAUDE.md), as the server reports them, and the "Send back to agent" flow.
// The server owns each exploration's record; this tab only shows it and sends the person's actions.

import { create } from "zustand";
import type { Conversation, Exploration } from "../shared/api";
import { flushSavesOnHide, onTreeEvent, reloadList, showToast, useStore } from "./store";
import * as tree from "./tree";

// The "Send back to agent" dialog of one exploration.
// closed:    no dialog.
// composing: the dialog is open; the person writes a note and picks cards to include.
// sending:   the decision is on its way to the server.
// failed:    the server refused or did not answer; `reason` says why.
export type SendBackFlow =
  | { kind: "closed" }
  | { kind: "composing"; explorationId: string; note: string; pickedIds: string[] }
  | { kind: "sending"; explorationId: string; note: string; pickedIds: string[] }
  | { kind: "failed"; explorationId: string; note: string; pickedIds: string[]; reason: string };

// Ending an exploration from the page: idle, or the request for this exploration is on its way.
export type EndFlow = { kind: "idle" } | { kind: "ending"; explorationId: string };

type State = { byId: Record<string, Exploration>; sendBack: SendBackFlow; end: EndFlow };

export const useExplorations = create<State>(() => ({ byId: {}, sendBack: { kind: "closed" }, end: { kind: "idle" } }));
const get = useExplorations.getState;
const set = useExplorations.setState;

// A reply to this tab's own request can arrive after an event that is newer (a waiting call took the
// decision meanwhile), so only a newer view replaces the one shown. A restarted server counts from 1
// again, so a much smaller number is taken as newer too.
function adopt(e: Exploration) {
  const shown = get().byId[e.id];
  if (shown && e.seq <= shown.seq && shown.seq - e.seq < 1_000_000) return;
  set((s) => ({ byId: { ...s.byId, [e.id]: e } }));
}

// ---------- what the page shows ----------

// What the bar says about the agent and the last decision sent, from the server's facts.
// ended:      ended by the person or the agent.
// delivering: a decision is sent and an agent is waiting; the waiting call is taking it.
// kept:       a decision is sent and no agent is waiting; the next waiting call gets it.
// seen:       the last decision was taken by a waiting call (and no newer one is pending).
// waiting:    an agent is waiting and nothing is sent yet.
// not_started, left: nothing is pending and no agent is waiting.
export type ExplorationView =
  | { kind: "ended"; by: "person" | "agent"; at: number; note: string }
  | { kind: "delivering"; sentAt: number }
  | { kind: "kept"; sentAt: number }
  | { kind: "seen"; sentAt: number; seenAt: number; waitingAgain: boolean }
  | { kind: "waiting"; since: number }
  | { kind: "not_started" }
  | { kind: "left"; at: number };

export function explorationView(e: Exploration): ExplorationView {
  if (e.status.kind === "ended") return { kind: "ended", by: e.status.by, at: e.status.at, note: e.status.note };
  const pending = e.sends.findLast((s) => s.status.kind === "sent");
  if (pending) return e.presence.kind === "waiting" ? { kind: "delivering", sentAt: pending.sentAt } : { kind: "kept", sentAt: pending.sentAt };
  const last = e.sends.at(-1);
  if (last && last.status.kind === "seen") return { kind: "seen", sentAt: last.sentAt, seenAt: last.status.at, waitingAgain: e.presence.kind === "waiting" && e.presence.since > last.status.at };
  if (e.presence.kind === "waiting") return { kind: "waiting", since: e.presence.since };
  return e.presence;
}

// "Send back to agent" is offered on an open exploration with nothing pending, when an agent is
// waiting on it or when nothing has been answered yet.
export function canSendBack(e: Exploration): boolean {
  const v = explorationView(e);
  switch (v.kind) {
    case "waiting":
      return true;
    case "not_started":
    case "left":
      return !e.sends.some((s) => s.status.kind === "seen");
    case "seen":
      return v.waitingAgain;
    case "ended":
    case "delivering":
    case "kept":
      return false;
  }
}

// For the sidebar: an agent is waiting on one of the conversation's explorations right now, or one
// is still unanswered.
export type ConversationAsk = "waiting" | "unanswered" | "none";

export function selectConversationAsk(conversationId: string): (s: State) => ConversationAsk {
  return (s) => {
    let ask: ConversationAsk = "none";
    for (const e of Object.values(s.byId)) {
      if (e.conversationId !== conversationId || e.status.kind !== "open") continue;
      if (e.presence.kind === "waiting" && canSendBack(e)) return "waiting";
      if (canSendBack(e)) ask = "unanswered";
    }
    return ask;
  };
}

// The exploration the bar shows for the open conversation: the one whose cards hold the selected
// card, else the newest open one, else the newest.
export function explorationFor(byId: Record<string, Exploration>, conv: Conversation, selectedId: string | null): Exploration | null {
  const mine = Object.values(byId)
    .filter((e) => e.conversationId === conv.id && tree.findThread(conv, e.cardId))
    .sort((a, b) => b.createdAt - a.createdAt);
  if (mine.length === 0) return null;
  const holding = selectedId === null ? undefined : mine.find((e) => tree.subtreeIds(conv, e.cardId).has(selectedId));
  return holding ?? mine.find((e) => e.status.kind === "open") ?? mine[0]!;
}

// ---------- loading and live updates ----------

// Loads the explorations once and follows every change the server sends on GET /api/events (the
// store's one stream).
// An exploration in a conversation this tab does not list yet (the agent just created it) reloads
// the list. Called once, when the app starts.
export async function watchExplorations() {
  try {
    const res = await fetch("/api/explorations");
    if (res.ok) for (const e of (await res.json()) as Exploration[]) adopt(e);
  } catch {
    // The events below bring them in once the server answers.
  }
  onTreeEvent((event) => {
    if (event.type !== "exploration") return;
    const isNew = get().byId[event.exploration.id] === undefined;
    adopt(event.exploration);
    if (isNew && !useStore.getState().list.some((c) => c.id === event.exploration.conversationId)) {
      void reloadList();
      showToast(`${event.exploration.client ?? "A coding agent"} asks for your decision`);
    }
  });
}

// ---------- Send back to agent ----------

export function selectSendBack(s: State): SendBackFlow {
  return s.sendBack;
}

// closed -> composing.
export function openSendBack(explorationId: string) {
  set({ sendBack: { kind: "composing", explorationId, note: "", pickedIds: [] } });
}

// any -> closed. A send already on its way still arrives.
export function closeSendBack() {
  set({ sendBack: { kind: "closed" } });
}

export function setSendBackNote(note: string) {
  const f = get().sendBack;
  if (f.kind === "composing" || f.kind === "failed") set({ sendBack: { ...f, kind: "composing", note } });
}

export function togglePickedForSend(threadId: string) {
  const f = get().sendBack;
  if (f.kind !== "composing" && f.kind !== "failed") return;
  const pickedIds = f.pickedIds.includes(threadId) ? f.pickedIds.filter((id) => id !== threadId) : [...f.pickedIds, threadId];
  set({ sendBack: { ...f, kind: "composing", pickedIds } });
}

// composing | failed -> sending -> closed (the server holds the decision) | failed.
// `text` is the preview the person saw (tree.explorationSendText). Pending saves of the tree go out
// too, so the agent's read_branch sees what the person saw.
export async function sendBack(text: string) {
  const f = get().sendBack;
  if (f.kind !== "composing" && f.kind !== "failed") return;
  const { explorationId, note, pickedIds } = f;
  set({ sendBack: { kind: "sending", explorationId, note, pickedIds } });
  flushSavesOnHide();
  try {
    const res = await fetch(`/api/explorations/${encodeURIComponent(explorationId)}/send`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const body = (await res.json().catch(() => ({}))) as Exploration & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
    adopt(body);
    if (get().sendBack.kind === "sending") set({ sendBack: { kind: "closed" } });
    showToast(body.presence.kind === "waiting" ? "Sent to the waiting agent" : "Sent. It is kept for the agent's next wait");
  } catch (err) {
    const now = get().sendBack;
    if (now.kind === "sending" && now.explorationId === explorationId) set({ sendBack: { kind: "failed", explorationId, note, pickedIds, reason: (err as Error).message } });
  }
}

// open -> ended by the person. A waiting call returns at once with an ended result.
// EndFlow: idle -> ending -> idle.
export async function endByPerson(explorationId: string) {
  set({ end: { kind: "ending", explorationId } });
  try {
    const res = await fetch(`/api/explorations/${encodeURIComponent(explorationId)}/end`, { method: "POST" });
    const body = (await res.json().catch(() => ({}))) as Exploration & { error?: string };
    if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
    adopt(body);
  } catch (err) {
    showToast(`Could not end it: ${(err as Error).message}`);
  } finally {
    set({ end: { kind: "idle" } });
  }
}
