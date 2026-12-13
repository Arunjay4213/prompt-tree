// One zustand store: the loaded conversations (a cache keyed by id), which one is open, the
// conversation list, selection, UI preferences, server health, and named actions that call the
// pure functions in tree.ts. Streaming and saving live here and work per conversation, so a
// conversation keeps streaming and saving while another one is open.

import { create } from "zustand";
import type { AgentStreamEvent, BranchKind, ChatMessage, Conversation, ConversationSummary, DecisionRecordUse, FileHandoffResult, Health, ModelInfo, OpencodeHandoffResult, ProjectAgent, SiblingSet, SourceRef, StreamEvent, Thread, TreeEvent, Usage, WorkSessionResult } from "../shared/api";
import * as api from "./api";
import * as compare from "./compare";
import { CHECKLIST_SYSTEM, checklistMessage, parseChecklist } from "./deliver";
import { answerOptions, copyText, fallbackPrompts, parseRewrite, REWRITE_SYSTEM, rewriteMessage } from "./text";
import * as tree from "./tree";

export type HealthState = { kind: "loading" } | { kind: "ready"; health: Health } | { kind: "unreachable" };
export type ListState = { kind: "loading" } | { kind: "ready" } | { kind: "failed"; reason: string };
// Opening a conversation that is not in the cache yet.
export type OpenState = { kind: "idle" } | { kind: "loading"; id: string } | { kind: "failed"; id: string; reason: string };
// saved:    everything is on the server.
// saving:   changes wait for a save, or one is running.
// failed:   the last save failed; it is retried every few seconds.
// conflict: the server holds a newer version (another tab or window saved it), or it was deleted
//           there (currentUpdatedAt null). Automatic saving stops until the user decides.
export type SaveState =
  | { kind: "saved" }
  | { kind: "saving" }
  | { kind: "failed" }
  | { kind: "conflict"; currentUpdatedAt: number | null };
const SAVED: SaveState = { kind: "saved" };
const SAVING: SaveState = { kind: "saving" };
const FAILED: SaveState = { kind: "failed" };
export type PanelTab = "thread" | "output";
// none:    the server offers no model (health not loaded yet, no provider set up, or unreachable).
// chosen:  the model the next message, retry fallback and Combine use.
// several: two or more models ticked; the next message goes to each of them, one new branch per
//          model. ids[0] is the one that retry fallback, titles, Combine and Ask each use.
export type ModelChoice = { kind: "none" } | { kind: "chosen"; id: string } | { kind: "several"; ids: string[] };
// "Ask each" on a thread while its rewrite request runs: where the branches will go, and for which options.
export type SplitState = { kind: "splitting"; conversationId: string; turnId: string; options: string[] };
// The first-use tip: dismissed for good, or waiting under the first answer of the first conversation
// this browser started (conversationId null until that conversation exists).
export type FirstUseTip = { kind: "dismissed" } | { kind: "pending"; conversationId: string | null };
export type SidebarView = "shown" | "collapsed";
// The window's layout. wide: sidebar, canvas and panel side by side. compact (a phone or a narrow
// tablet): the canvas and the panel take turns on the whole screen, and the sidebar slides over them.
export type Layout = "wide" | "compact";
// In the compact layout, which of the two fills the screen: the canvas ("tree") or the panel.
export type CompactView = "tree" | "panel";
// A request for the canvas to move its view. The tick makes a repeated request a new one.
// reveal: pan only if the card is off screen. center: center the card. fit: fit the whole visible tree.
export type ViewRequest =
  | { kind: "reveal"; threadId: string; tick: number }
  | { kind: "center"; threadId: string; tick: number }
  | { kind: "fit"; tick: number };
// Send to a coding agent. Where the picked cards go:
// opencode-context: a new opencode session that holds the document without starting the agent.
// opencode-start:   a new opencode session whose agent starts working on the document at once.
// claude-file:      a file in the project folder, with the command that starts Claude Code on it.
// opencode-work: "Start working session" in a project conversation (forks a planning session, lifts its
// read-only rules, and sends it the document).
export type HandoffTarget = "opencode-context" | "opencode-start" | "claude-file" | "opencode-work";
export type HandoffResult =
  | { kind: "opencode"; result: OpencodeHandoffResult }
  | { kind: "file"; result: FileHandoffResult }
  | { kind: "work"; result: WorkSessionResult };
// The send flow, one conversation at a time. Each step is a named function below.
// idle:      no select mode.
// selecting: the canvas shows a checkbox on every card and the bar with the count.
// composing: the dialog is open: instruction, preview and the targets.
// sending:   a request to the server runs for `target`.
// sent:      it worked; the dialog shows where the document went and how to open it.
// failed:    it did not; the dialog shows the reason and the person can go back and try again.
export type HandoffState =
  | { kind: "idle" }
  | { kind: "selecting"; conversationId: string; pick: tree.HandoffPick }
  | { kind: "composing"; conversationId: string; pick: tree.HandoffPick }
  | { kind: "sending"; conversationId: string; pick: tree.HandoffPick; target: HandoffTarget }
  | { kind: "sent"; conversationId: string; pick: tree.HandoffPick; sent: HandoffResult }
  | { kind: "failed"; conversationId: string; pick: tree.HandoffPick; target: HandoffTarget; reason: string };
const HANDOFF_IDLE: HandoffState = { kind: "idle" };
// Checklist combine: the request that splits the collected material into points.
// idle:      no split runs (the points, if any, are in the conversation).
// splitting: the request runs for this conversation.
// failed:    it did not work; the reason is shown with the Split button to try again.
export type ChecklistRun = { kind: "idle" } | { kind: "splitting"; conversationId: string } | { kind: "failed"; conversationId: string; reason: string };
const CHECKLIST_IDLE: ChecklistRun = { kind: "idle" };
// "hidden" keeps the last text so the toast can fade out with it.
export type ToastState = { kind: "hidden"; text: string } | { kind: "shown"; text: string };
// The context view of one card (a dialog), with the "clean branch from a summary" flow inside it.
// Each step is a named function in the "context control" section.
// closed:          no dialog.
// context:         what the next message from the card sends, item by item.
// summary_confirm: what the summary request will send, before it runs.
// summary_writing: the summary request runs; `text` grows as it arrives.
// summary_editing: the summary is written; the person edits it, then starts the branch.
// summary_failed:  the summary request failed, with the reason.
export type ContextPanel =
  | { kind: "closed" }
  | { kind: "context"; conversationId: string; threadId: string }
  | { kind: "summary_confirm"; conversationId: string; threadId: string }
  | { kind: "summary_writing"; conversationId: string; threadId: string; text: string }
  | { kind: "summary_editing"; conversationId: string; threadId: string; text: string }
  | { kind: "summary_failed"; conversationId: string; threadId: string; reason: string };
const CONTEXT_CLOSED: ContextPanel = { kind: "closed" };
// "Use in branch": closed, or choosing the card that the answer or excerpt is pinned to.
export type PinPicker = { kind: "closed" } | { kind: "choosing"; conversationId: string; source: tree.PinSource };
// Tying a conversation to a project folder. Each step is a named function in "project conversations".
// closed:   no dialog.
// editing:  the dialog is open with the typed folder.
// checking: the server checks the folder.
// failed:   the server refused it; `reason` says why.
export type ProjectDialog =
  | { kind: "closed" }
  | { kind: "editing"; conversationId: string; directory: string }
  | { kind: "checking"; conversationId: string; directory: string }
  | { kind: "failed"; conversationId: string; directory: string; reason: string };
const PROJECT_CLOSED: ProjectDialog = { kind: "closed" };
const PIN_CLOSED: PinPicker = { kind: "closed" };

export const PANEL_MIN_WIDTH = 380;
const PANEL_MAX_SHARE = 0.7; // of the window: the widest the panel goes, and reading mode
const PANEL_DEFAULT_SHARE = 0.44;
const PANEL_DEFAULT_MIN = 460;
const PANEL_DEFAULT_MAX = 760;
const SIDEBAR_WIDTH = 248;
// default: 44% of the area right of the sidebar, 460 to 760, so the canvas keeps the larger part.
// set: a width the person dragged to.
export type PanelSize = { kind: "default" } | { kind: "set"; width: number };
// normal: the panel at its size. reading: the panel at 70% of the window for reading.
export type PanelMode = "normal" | "reading";
// Below this window width the sidebar starts collapsed, so the canvas has room for the tree.
const NARROW_WINDOW = 1400;
const COMPACT_MAX_WIDTH = 820;

export function layoutFor(windowWidth: number): Layout {
  return windowWidth < COMPACT_MAX_WIDTH ? "compact" : "wide";
}
const TOAST_MS = 1800;

export type State = {
  health: HealthState;
  listState: ListState;
  list: ConversationSummary[]; // newest first, as the server returns it
  conversations: Record<string, Conversation>; // loaded conversations, open or streaming in the background
  openId: string | null; // null only before boot has picked a conversation
  openState: OpenState;
  saveStates: Record<string, SaveState>;
  modelChoice: ModelChoice;
  splits: Record<string, SplitState>; // by thread id
  tip: FirstUseTip;
  selectedThreadId: string | null; // a thread of the open conversation
  tab: PanelTab;
  drafts: Record<string, string>; // the composer text of each thread, by thread id (also kept in localStorage)
  composerFocusTick: number;
  viewRequest: ViewRequest | null;
  sidebar: SidebarView;
  compactView: CompactView;
  panelSize: PanelSize;
  panelMode: PanelMode;
  panelWidth: number; // the width the panel has now, from panelSize, panelMode and the window (panelWidthFor)
  toast: ToastState;
  handoff: HandoffState;
  handoffDirectory: string; // the project folder last typed in the send dialog (also kept in localStorage)
  checklistRun: ChecklistRun;
  contextPanel: ContextPanel;
  pinPicker: PinPicker;
  projectDialog: ProjectDialog;
};

// ---------- preferences in localStorage ----------

const PREF_SIDEBAR = "prompt-tree:sidebar";
const PREF_PANEL_WIDTH = "prompt-tree:panel-width";
const PREF_PANEL_MODE = "prompt-tree:panel-mode";
const PREF_TIP = "prompt-tree:tip";
const PREF_FIRST_CONVERSATION = "prompt-tree:first-conversation";
const PREF_LAST_CONVERSATION = "prompt-tree:last-conversation";
const PREF_MODEL = "prompt-tree:model";
const PREF_HANDOFF_DIRECTORY = "prompt-tree:handoff-directory";

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable; preferences are only a convenience
  }
}

// The widest the panel may be in a window of this width.
export function panelMaxWidth(windowWidth: number): number {
  return Math.max(PANEL_MIN_WIDTH, Math.floor(windowWidth * PANEL_MAX_SHARE));
}

function clamp(value: number, min: number, max: number): number {
  return Math.round(Math.min(max, Math.max(min, value)));
}

// The panel's width for its size, its mode, the sidebar and the window. A stored width stays valid
// when the window shrinks: it is clamped here, every time.
function panelWidthFor(size: PanelSize, mode: PanelMode, sidebar: SidebarView, windowWidth: number): number {
  const max = panelMaxWidth(windowWidth);
  if (mode === "reading") return max;
  if (size.kind === "set") return clamp(size.width, PANEL_MIN_WIDTH, max);
  const area = windowWidth - (sidebar === "shown" ? SIDEBAR_WIDTH : 0);
  return clamp(clamp(area * PANEL_DEFAULT_SHARE, PANEL_DEFAULT_MIN, PANEL_DEFAULT_MAX), PANEL_MIN_WIDTH, max);
}

function initialSidebar(): SidebarView {
  if (window.innerWidth < NARROW_WINDOW) return "collapsed";
  return readPref(PREF_SIDEBAR) === "collapsed" ? "collapsed" : "shown";
}

function initialPanelSize(): PanelSize {
  const stored = Number(readPref(PREF_PANEL_WIDTH));
  return Number.isFinite(stored) && stored > 0 ? { kind: "set", width: stored } : { kind: "default" };
}

function initialPanelMode(): PanelMode {
  return readPref(PREF_PANEL_MODE) === "reading" ? "reading" : "normal";
}

// ---------- the store ----------

export const useStore = create<State>(() => ({
  health: { kind: "loading" },
  listState: { kind: "loading" },
  list: [],
  conversations: {},
  openId: null,
  openState: { kind: "idle" },
  saveStates: {},
  modelChoice: { kind: "none" },
  splits: {},
  tip: readPref(PREF_TIP) === "dismissed" ? { kind: "dismissed" } : { kind: "pending", conversationId: readPref(PREF_FIRST_CONVERSATION) },
  selectedThreadId: null,
  tab: "thread",
  drafts: {},
  composerFocusTick: 0,
  viewRequest: null,
  sidebar: initialSidebar(),
  compactView: "tree",
  panelSize: initialPanelSize(),
  panelMode: initialPanelMode(),
  panelWidth: panelWidthFor(initialPanelSize(), initialPanelMode(), initialSidebar(), window.innerWidth),
  toast: { kind: "hidden", text: "" },
  handoff: HANDOFF_IDLE,
  handoffDirectory: readPref(PREF_HANDOFF_DIRECTORY) ?? "",
  checklistRun: CHECKLIST_IDLE,
  contextPanel: CONTEXT_CLOSED,
  pinPicker: PIN_CLOSED,
  projectDialog: PROJECT_CLOSED,
}));

const get = useStore.getState;
const set = useStore.setState;

// ---------- selectors ----------

export function selectOpenConversation(s: State): Conversation | undefined {
  return s.openId === null ? undefined : s.conversations[s.openId];
}

// The send flow of the open conversation: a flow started in another conversation counts as idle here.
export function selectHandoff(s: State): HandoffState {
  return s.handoff.kind !== "idle" && s.handoff.conversationId === s.openId ? s.handoff : HANDOFF_IDLE;
}

const NO_MODELS: ModelInfo[] = [];

// The models the server offers (none until health has loaded).
// An example project folder in the form of the server's system, for the folder boxes.
export function selectFolderExample(s: State): string {
  return (s.health.kind === "ready" ? s.health.health.folderExample : undefined) ?? "/home/you/my-project";
}

export function selectModels(s: State): ModelInfo[] {
  // `?? NO_MODELS`: a server from before model providers sends no list.
  return s.health.kind === "ready" ? (s.health.health.models ?? NO_MODELS) : NO_MODELS;
}

export function selectOpenSaveState(s: State): SaveState {
  return s.openId === null ? SAVED : (s.saveStates[s.openId] ?? SAVED);
}

// Whether a conversation has a turn or the combined output in flight (the sidebar's live dot).
export function selectIsLive(id: string): (s: State) => boolean {
  return (s) => {
    const conv = s.conversations[id];
    return conv !== undefined && tree.conversationInFlight(conv);
  };
}

function inList(id: string): boolean {
  return get().list.some((c) => c.id === id);
}

// ---------- changing a conversation ----------

// edit:   saved about 500 ms after the last change
// stream: saved at most every 2 seconds while text streams in
// now:    saved right away (a turn or the output finished)
type SaveKind = "edit" | "stream" | "now";

// Every change to a conversation goes through here. It updates the cache and schedules a save.
// A conversation that is no longer in the cache (deleted) is left alone.
function writeConversation(id: string, change: (conv: Conversation) => Conversation, save: SaveKind = "edit") {
  const conv = get().conversations[id];
  if (!conv) return;
  const next = change(conv);
  if (next === conv) return;
  set((s) => ({ conversations: { ...s.conversations, [id]: next } }));
  markChanged(id, save);
}

function writeOpen(change: (conv: Conversation) => Conversation, save: SaveKind = "edit") {
  const id = get().openId;
  if (id !== null) writeConversation(id, change, save);
}

function openConversationNow(): Conversation | undefined {
  return selectOpenConversation(get());
}

// ---------- saving, per conversation ----------

type Handle = ReturnType<typeof setTimeout>;
// The delayed save: none due, one after an edit (500 ms), or one while text streams (2 s).
type SaveTimer = { kind: "none" } | { kind: "edit"; handle: Handle } | { kind: "stream"; handle: Handle };
// After a failed save, the next attempt runs on its own every SAVE_RETRY_MS until one succeeds.
type RetryTimer = { kind: "none" } | { kind: "waiting"; handle: Handle };
type SaveSlot = { timer: SaveTimer; retry: RetryTimer; chain: Promise<void> };
const NO_TIMER = { kind: "none" } as const;
const SAVE_RETRY_MS = 5000;
const saveSlots = new Map<string, SaveSlot>();
// The stored version each cached conversation's next save is based on (sent as X-Base-Version):
// "new" for a conversation made in this tab, else the updatedAt it was loaded with or last saved as.
const baseVersions = new Map<string, api.BaseVersion>();
const unsaved = new Set<string>(); // ids with changes that no save has picked up yet

function slotFor(id: string): SaveSlot {
  let slot = saveSlots.get(id);
  if (!slot) {
    slot = { timer: NO_TIMER, retry: NO_TIMER, chain: Promise.resolve() };
    saveSlots.set(id, slot);
  }
  return slot;
}

function setSaveState(id: string, state: SaveState) {
  const current = get().saveStates[id];
  if (current && current.kind === state.kind && (current.kind !== "conflict" || current === state)) return;
  set((s) => ({ saveStates: { ...s.saveStates, [id]: state } }));
}

function inConflict(id: string): boolean {
  return get().saveStates[id]?.kind === "conflict";
}

// In a conflict the change is kept for a later "Keep this tab's version", but nothing is saved.
function markChanged(id: string, kind: SaveKind) {
  unsaved.add(id);
  if (inConflict(id)) return;
  setSaveState(id, SAVING);
  scheduleSave(id, kind);
}

function clearSaveTimer(slot: SaveSlot) {
  if (slot.timer.kind !== "none") clearTimeout(slot.timer.handle);
  slot.timer = NO_TIMER;
}

function clearRetryTimer(slot: SaveSlot) {
  if (slot.retry.kind !== "none") clearTimeout(slot.retry.handle);
  slot.retry = NO_TIMER;
}

// One retry timer per conversation. It only saves if the conversation still exists and still has
// changes that no other save has picked up.
function scheduleRetry(id: string) {
  const slot = slotFor(id);
  if (slot.retry.kind === "waiting") return;
  const handle = setTimeout(() => {
    slot.retry = NO_TIMER;
    if (get().conversations[id] && unsaved.has(id) && !inConflict(id)) saveNow(id);
  }, SAVE_RETRY_MS);
  slot.retry = { kind: "waiting", handle };
}

function scheduleSave(id: string, kind: SaveKind) {
  const slot = slotFor(id);
  if (kind === "now") {
    clearSaveTimer(slot);
    saveNow(id);
    return;
  }
  if (kind === "stream") {
    if (slot.timer.kind === "none") slot.timer = { kind: "stream", handle: setTimeout(() => fireSave(id), 2000) };
    return;
  }
  if (slot.timer.kind === "stream") return; // a save is already due soon
  clearSaveTimer(slot);
  slot.timer = { kind: "edit", handle: setTimeout(() => fireSave(id), 500) };
}

function fireSave(id: string) {
  slotFor(id).timer = NO_TIMER;
  saveNow(id);
}

// Saves of one conversation run one after another, so an older body never overwrites a newer one.
// A blank conversation that was never stored is not stored. `keepalive` lets a save started while
// the page is being hidden or closed finish after the page is gone.
function saveNow(id: string, keepalive = false) {
  const slot = slotFor(id);
  slot.chain = slot.chain.then(async () => {
    const conv = get().conversations[id];
    if (!conv || !unsaved.has(id) || inConflict(id)) return;
    unsaved.delete(id);
    if (tree.isBlank(conv) && !inList(id)) {
      setSaveState(id, SAVED);
      return;
    }
    const base = baseVersions.get(id);
    if (base === undefined) return; // every cached conversation has a base version; nothing to save otherwise
    const stamped = { ...conv, updatedAt: Date.now() };
    try {
      const result = await api.saveConversation(stamped, base, keepalive);
      if (result.kind === "conflict") {
        unsaved.add(id);
        // Only a coding agent's branches were added meanwhile: take them and save again.
        if (await adoptAfterConflict(id)) {
          saveNow(id);
          return;
        }
        // Another tab or window saved a newer version, or deleted it: stop saving and ask.
        clearSaveTimer(slot);
        clearRetryTimer(slot);
        if (get().conversations[id]) setSaveState(id, { kind: "conflict", currentUpdatedAt: result.currentUpdatedAt });
        return;
      }
      baseVersions.set(id, stamped.updatedAt);
      clearRetryTimer(slot);
      if (!get().conversations[id]) return; // deleted while saving
      const summary = { id, title: stamped.title, updatedAt: stamped.updatedAt, ...(stamped.imported ? { imported: stamped.imported.source } : {}) };
      set((s) => ({ list: [summary, ...s.list.filter((c) => c.id !== id)] }));
      if (!unsaved.has(id)) setSaveState(id, SAVED);
    } catch {
      unsaved.add(id); // retried by the retry timer, or sooner with the next change
      setSaveState(id, FAILED);
      if (get().conversations[id]) scheduleRetry(id);
    }
  });
}

// ---------- streaming ----------

// turn and output stream into the conversation. title is collected silently and applied at the end;
// it is not a turn, so it never makes the conversation live and never blocks the composer.
type StreamTarget =
  | { kind: "turn"; conversationId: string; turnId: string }
  | { kind: "output"; conversationId: string }
  | { kind: "title"; conversationId: string; threadId: string }
  | { kind: "rewrite"; conversationId: string; threadId: string }
  | { kind: "table"; conversationId: string; turnId: string }
  | { kind: "checklist"; conversationId: string }
  | { kind: "summary"; conversationId: string; threadId: string };
type ShownTarget = Exclude<StreamTarget, { kind: "title" } | { kind: "rewrite" } | { kind: "table" } | { kind: "checklist" } | { kind: "summary" }>;
type StreamEnd =
  | { kind: "complete"; usage?: Usage }
  | { kind: "truncated"; usage?: Usage }
  | { kind: "failed"; reason: string }
  | { kind: "stopped" }
  | { kind: "interrupted" }; // the stream ended without a final event

// Key: the turn id, "output:<conversation id>", "title:<thread id>", "rewrite:<thread id>", "table:<turn id>", or "checklist:<conversation id>".
const streams = new Map<string, { target: StreamTarget; controller: AbortController }>();
const pendingText = new Map<string, { target: ShownTarget; text: string }>();
let flushTimer: ReturnType<typeof setTimeout> | null = null;

function streamKey(target: StreamTarget): string {
  switch (target.kind) {
    case "turn":
      return target.turnId;
    case "output":
      return `output:${target.conversationId}`;
    case "title":
      return `title:${target.threadId}`;
    case "rewrite":
      return `rewrite:${target.threadId}`;
    case "table":
      return `table:${target.turnId}`;
    case "checklist":
      return `checklist:${target.conversationId}`;
    case "summary":
      return `summary:${target.threadId}`;
  }
}

// Incoming text is batched and applied about once per frame. A timer (not requestAnimationFrame)
// keeps background tabs applying and saving text too.
function queueText(target: ShownTarget, text: string) {
  const key = streamKey(target);
  pendingText.set(key, { target, text: (pendingText.get(key)?.text ?? "") + text });
  if (flushTimer === null) flushTimer = setTimeout(flushText, 16);
}

function flushText() {
  if (flushTimer !== null) clearTimeout(flushTimer);
  flushTimer = null;
  for (const { target, text } of pendingText.values()) {
    writeConversation(
      target.conversationId,
      (conv) => (target.kind === "turn" ? tree.appendAnswerText(conv, target.turnId, text) : tree.appendOutputText(conv, text)),
      "stream",
    );
  }
  pendingText.clear();
}

// `onText` receives each piece of text as it arrives.
// `request.model` null: no model is available, so nothing is sent and the stream fails at once.
async function runStream(
  target: StreamTarget,
  request: { system?: string; messages: ChatMessage[]; model: string | null },
  onText: (text: string) => void,
  finish: (end: StreamEnd) => void,
) {
  const model = request.model;
  if (model === null) {
    finish({ kind: "failed", reason: NO_MODEL_REASON });
    return;
  }
  const controller = new AbortController();
  const key = streamKey(target);
  streams.set(key, { target, controller });
  let end: StreamEnd = { kind: "interrupted" };
  try {
    await api.streamComplete({ ...request, model }, controller.signal, (event: StreamEvent) => {
      if (event.type === "text") onText(event.text);
      else if (event.type === "done") end = event.outcome === "cut_off" ? { kind: "truncated", usage: event.usage } : { kind: "complete", usage: event.usage };
      else end = { kind: "failed", reason: event.message };
    });
  } catch (err) {
    if (controller.signal.aborted) end = { kind: "stopped" };
    else end = { kind: "failed", reason: err instanceof Error ? `Could not get an answer: ${err.message}` : "Could not get an answer" };
  }
  streams.delete(key);
  flushText();
  finish(end);
}

async function startTurnStream(conversationId: string, turnId: string) {
  if (get().health.kind === "loading") {
    // Sent before any model was chosen: the turn waits for health and takes the chosen model.
    const model = await chosenModelWhenReady();
    writeConversation(conversationId, (c) => (tree.findTurn(c, turnId)?.turn.model === null ? tree.setWaitingTurnModel(c, turnId, model) : c));
  }
  const conv = get().conversations[conversationId];
  const turn = conv ? tree.findTurn(conv, turnId)?.turn : undefined;
  // The turn can be gone (deleted) or no longer waiting while health was loading.
  if (!conv || turn?.status !== "waiting") return;
  if (conv.project) {
    void startAgentTurnStream(conversationId, turnId);
    return;
  }
  const request = tree.buildRequest(conv, turnId);
  const model = turn.model;
  const target: ShownTarget = { kind: "turn", conversationId, turnId };
  void runStream(target, { ...request, model }, (text) => queueText(target, text), (end) => {
    writeConversation(conversationId, (c) => endTurn(c, turnId, end), "now");
    requestTitle(conversationId, turnId);
  });
}

function endTurn(c: Conversation, turnId: string, end: StreamEnd): Conversation {
  switch (end.kind) {
    case "complete":
      return tree.completeTurn(tree.recordUsage(c, turnId, end.usage), turnId);
    case "truncated":
      return tree.truncateTurn(tree.recordUsage(c, turnId, end.usage), turnId);
    case "failed":
      return tree.failTurn(c, turnId, end.reason);
    case "stopped":
      return tree.stopTurn(c, turnId);
    case "interrupted":
      return tree.interruptTurn(c, turnId);
  }
}

const TITLE_SYSTEM =
  "You name conversation threads. Reply with a title of 2 to 5 words for the exchange below. Plain text only: no quotes, no markdown, no trailing punctuation.";
const TITLE_INPUT_CHARS = 1500;

// After the first turn of a thread finishes, live mode asks the model for a short title.
// Demo and no-key mode never ask: no model would write the title.
function requestTitle(conversationId: string, turnId: string) {
  const health = get().health;
  if (health.kind !== "ready" || health.health.mode !== "live") return;
  const conv = get().conversations[conversationId];
  const found = conv ? tree.threadToTitle(conv, turnId) : undefined;
  if (!found) return;
  const { thread, turn } = found;
  const content = `Prompt:\n${turn.prompt.slice(0, TITLE_INPUT_CHARS)}\n\nAnswer:\n${turn.answer.slice(0, TITLE_INPUT_CHARS)}`;
  let reply = "";
  const target: StreamTarget = { kind: "title", conversationId, threadId: thread.id };
  // The title comes from the model that wrote the answer, or the current choice if it is gone.
  const model = availableModel(turn.model);
  void runStream(target, { system: TITLE_SYSTEM, messages: [{ role: "user", content }], model }, (text) => (reply += text), (end) => {
    // The title is a cosmetic extra: if the request fails or is cut off, the prompt title stays and no error is shown.
    if (end.kind !== "complete") return;
    writeConversation(conversationId, (c) => tree.applyModelTitle(c, thread.id, tree.titleFromModel(reply)));
  });
}

function abortStreamsOf(conversationId: string) {
  for (const { target, controller } of streams.values()) {
    if (target.conversationId === conversationId) controller.abort();
  }
  for (const [key, { target }] of pendingText) {
    if (target.conversationId === conversationId) pendingText.delete(key);
  }
}

// ---------- the model choice ----------

const NO_MODEL_REASON = "No model is available. Set a provider key in .env (see .env.example) and restart the server.";

// The stored choice when the server still offers it, otherwise the server's default. Runs when
// health arrives, so a model that disappeared from the server is never used.
function settleModelChoice() {
  const models = selectModels(get());
  // The stored choice is one id, or several ids joined by newlines (models ticked together).
  const ticked = (readPref(PREF_MODEL) ?? "").split("\n").filter((id) => models.some((m) => m.id === id));
  if (ticked.length >= 2) {
    set({ modelChoice: { kind: "several", ids: ticked } });
    return;
  }
  const stored = ticked[0] ?? null;
  const health = get().health;
  const fallback = health.kind === "ready" ? health.health.defaultModel : null;
  const id = stored !== null ? stored : fallback !== null && models.some((m) => m.id === fallback) ? fallback : (models[0]?.id ?? null);
  set({ modelChoice: id === null ? { kind: "none" } : { kind: "chosen", id } });
}

export function chooseModel(id: string) {
  if (!selectModels(get()).some((m) => m.id === id)) return;
  set({ modelChoice: { kind: "chosen", id } });
  writePref(PREF_MODEL, id);
}

// The model id the next request uses, or null when none is available.
function chosenModel(): string | null {
  const choice = get().modelChoice;
  return choice.kind === "chosen" ? choice.id : choice.kind === "several" ? choice.ids[0]! : null;
}

// Resolves once health has arrived or failed, and the model choice is settled.
let healthSettled: () => void = () => {};
const healthDone = new Promise<void>((resolve) => (healthSettled = resolve));

// The chosen model, after waiting for health while it is still loading. Until health arrives no
// model is chosen, so a request made in the first instant after the page loads waits here instead
// of failing for lack of a model.
async function chosenModelWhenReady(): Promise<string | null> {
  if (get().health.kind === "loading") await healthDone;
  return chosenModel();
}

// `preferred` when the server offers it, otherwise the current choice.
function availableModel(preferred: string | null): string | null {
  return preferred !== null && selectModels(get()).some((m) => m.id === preferred) ? preferred : chosenModel();
}

// ---------- boot and the conversation list ----------

// Runs once; React's StrictMode calls effects twice in development.
let booted = false;

export async function boot() {
  if (booted) return;
  booted = true;
  watchAgentBranches();
  void api
    .getHealth()
    .then((health) => {
      set({ health: { kind: "ready", health } });
      settleModelChoice();
    })
    .catch(() => set({ health: { kind: "unreachable" } }))
    .finally(() => healthSettled());
  await reloadList();
  if (await openLinkedCard()) return;
  // The person may have opened or started a conversation while the list was loading.
  if (get().openId !== null) return;
  const lastId = readPref(PREF_LAST_CONVERSATION);
  const list = get().list;
  const target = list.find((c) => c.id === lastId) ?? list[0];
  if (target) await openConversation(target.id);
  else newConversation();
}

export async function reloadList() {
  set({ listState: { kind: "loading" } });
  try {
    const list = await api.listConversations();
    set({ list, listState: { kind: "ready" } });
  } catch (err) {
    set({ listState: { kind: "failed", reason: err instanceof Error ? err.message : "The server did not answer" } });
  }
}

// Leaving the open conversation: an empty selected branch is discarded, the selection is
// remembered for when it opens again, and a blank conversation that was never stored is dropped,
// unless its start box holds typed text (then "New conversation" brings it back).
const lastSelection = new Map<string, string>();

function leaveOpenConversation() {
  const id = get().openId;
  if (id === null) return;
  const selected = get().selectedThreadId;
  selectThread(null);
  const conv = get().conversations[id];
  if (!conv) return;
  if (selected && tree.findThread(conv, selected)) lastSelection.set(id, selected);
  if (tree.isBlank(conv) && !inList(id) && !get().drafts[tree.rootThread(conv).id]) {
    dropDrafts(conv.threads.map((t) => t.id));
    baseVersions.delete(id);
    set((s) => {
      const { [id]: _dropped, ...conversations } = s.conversations;
      return { conversations };
    });
  }
}

// Shows a conversation that is in the cache.
function showConversation(id: string) {
  const conv = get().conversations[id];
  if (!conv) return;
  const remembered = lastSelection.get(id);
  const selected = remembered && tree.findThread(conv, remembered) ? remembered : tree.rootThread(conv).id;
  set({ openId: id, openState: { kind: "idle" }, selectedThreadId: selected, viewRequest: null });
  if (inList(id)) writePref(PREF_LAST_CONVERSATION, id);
}

export async function openConversation(id: string) {
  const { openId, openState } = get();
  if (openId === id && openState.kind !== "failed") return;
  leaveOpenConversation();
  if (get().conversations[id]) {
    showConversation(id);
    return;
  }
  set({ openId: id, openState: { kind: "loading", id }, selectedThreadId: null, viewRequest: null });
  const stillLoading = () => {
    const s = get().openState;
    return s.kind === "loading" && s.id === id;
  };
  try {
    const result = await api.getConversation(id);
    if (result.kind === "missing") {
      set((s) => ({ list: s.list.filter((c) => c.id !== id) }));
      if (stillLoading()) {
        showToast("That conversation no longer exists");
        openFallback();
      }
      return;
    }
    if (!inList(id)) return; // deleted while it was loading
    baseVersions.set(id, result.conversation.updatedAt);
    // Repairs made on load (an interrupted turn shown as stopped) are not saved: they are made again
    // on every load, and saving them from a tab that only reads would overwrite another tab's answer.
    const conversation = tree.recoverConversation(result.conversation);
    set((s) => ({ conversations: { ...s.conversations, [id]: conversation } }));
    restoreDrafts(conversation);
    // Empty branches that hold no draft are dropped (also not saved); those with a draft stay.
    const withDrafts = new Set(Object.entries(get().drafts).filter(([, text]) => text.trim() !== "").map(([threadId]) => threadId));
    const kept = tree.discardEmptyBranches(conversation, withDrafts);
    if (kept !== conversation) set((s) => ({ conversations: { ...s.conversations, [id]: kept } }));
    if (stillLoading()) showConversation(id);
  } catch (err) {
    if (stillLoading()) {
      set({ openState: { kind: "failed", id, reason: err instanceof Error ? err.message : "The server did not answer" } });
    }
  }
}

// Tries again to open the conversation that failed to load.
export function retryOpen() {
  const s = get().openState;
  if (s.kind === "failed") void openConversation(s.id);
}

// Opens the newest conversation, or a new blank one.
function openFallback() {
  set({ openId: null, openState: { kind: "idle" } });
  const next = get().list[0];
  if (next) void openConversation(next.id);
  else newConversation();
}

// A new blank conversation. If the open one is already blank, it only focuses the start box.
export function newConversation() {
  const open = openConversationNow();
  if (open && tree.isBlank(open)) {
    focusComposer();
    return;
  }
  leaveOpenConversation();
  const kept = Object.values(get().conversations).find((c) => tree.isBlank(c) && !inList(c.id));
  if (kept) {
    set({ tab: "thread" });
    showConversation(kept.id);
    focusComposer();
    return;
  }
  const conv = tree.createConversation(Date.now());
  baseVersions.set(conv.id, "new");
  set((s) => ({ conversations: { ...s.conversations, [conv.id]: conv }, tab: "thread" }));
  showConversation(conv.id);
  focusComposer();
}

// Deleting first stops everything that could write the conversation again: the save timer,
// its streams, and any save in flight. Only then is DELETE sent, so a late PUT never recreates it.
export async function deleteConversation(id: string) {
  await forgetConversation(id);
  removeStoredDrafts(id);
  try {
    await api.deleteConversation(id);
  } catch {
    showToast("Could not delete the conversation");
    void reloadList();
  }
}

// Drops a conversation from this tab: its timers, streams, drafts and cached copy. Another
// conversation opens if it was the open one. Resolves when no save of it is running any more.
async function forgetConversation(id: string) {
  const slot = saveSlots.get(id);
  if (slot) {
    clearSaveTimer(slot);
    clearRetryTimer(slot);
  }
  unsaved.delete(id);
  abortStreamsOf(id);
  dropDrafts(get().conversations[id]?.threads.map((t) => t.id) ?? [], id);
  lastSelection.delete(id);
  baseVersions.delete(id);
  const wasOpen = get().openId === id;
  set((s) => {
    const { [id]: _conv, ...conversations } = s.conversations;
    const { [id]: _save, ...saveStates } = s.saveStates;
    return { conversations, saveStates, list: s.list.filter((c) => c.id !== id) };
  });
  if (wasOpen) openFallback();
  if (slot) await slot.chain;
  saveSlots.delete(id);
}

// ---------- save conflicts (another tab or window) ----------

// "Load the other version": this tab's answers for the conversation stop, then its copy is
// replaced by the stored one. If it was deleted meanwhile, the conflict becomes the deleted case.
export async function loadOtherVersion(id: string) {
  abortStreamsOf(id);
  const slot = saveSlots.get(id);
  if (slot) {
    clearSaveTimer(slot);
    clearRetryTimer(slot);
    await slot.chain;
  }
  let result: api.LoadResult;
  try {
    result = await api.getConversation(id);
  } catch {
    showToast("Could not load the other version");
    return;
  }
  // While the GET ran, the conversation may have been closed or deleted here, or the user chose
  // "Keep this tab's version": then the loaded copy is dropped.
  const before = get().conversations[id];
  if (!before || !inConflict(id)) return;
  if (result.kind === "missing") {
    setSaveState(id, { kind: "conflict", currentUpdatedAt: null });
    return;
  }
  const loaded = tree.recoverConversation(result.conversation);
  baseVersions.set(id, result.conversation.updatedAt);
  unsaved.delete(id);
  set((s) => ({ conversations: { ...s.conversations, [id]: loaded } }));
  setSaveState(id, SAVED);
  dropDrafts(before.threads.filter((t) => !tree.findThread(loaded, t.id)).map((t) => t.id), id);
  if (get().openId === id) set({ selectedThreadId: drawnSelection(loaded, get().selectedThreadId) });
}

// The selection after the conversation changed under it: a thread that is gone gives the root,
// a thread that is not drawn (its branches hidden above it) gives its nearest drawn ancestor.
function drawnSelection(conv: Conversation, selected: string | null): string {
  const root = tree.rootThread(conv).id;
  if (!selected || !tree.findThread(conv, selected)) return root;
  const drawn = new Set(tree.visibleThreads(conv).map((t) => t.id));
  const path = tree.ancestorPath(conv, selected);
  for (let i = path.length - 1; i >= 0; i--) if (drawn.has(path[i]!.id)) return path[i]!.id;
  return root;
}

// "Keep this tab's version" (or "Keep it" when it was deleted elsewhere): save this copy over the
// stored one, based on the version the server reported.
export function keepThisVersion(id: string) {
  const state = get().saveStates[id];
  if (state?.kind !== "conflict") return;
  baseVersions.set(id, state.currentUpdatedAt ?? "new");
  unsaved.add(id);
  setSaveState(id, SAVING);
  saveNow(id);
}

// "Close it": the conversation was deleted elsewhere; drop it from this tab too.
export function closeDeletedConversation(id: string) {
  removeStoredDrafts(id);
  void forgetConversation(id);
}

export function renameConversation(title: string) {
  writeOpen((conv) => tree.renameConversation(conv, title));
}

// ---------- UI preferences, toast ----------

export function setSidebar(sidebar: SidebarView) {
  set({ sidebar });
  writePref(PREF_SIDEBAR, sidebar);
  refreshPanelWidth();
}

// Recomputes the panel width (after the window, the sidebar, the size or the mode changed).
export function refreshPanelWidth() {
  const s = get();
  const panelWidth = panelWidthFor(s.panelSize, s.panelMode, s.sidebar, window.innerWidth);
  if (panelWidth !== s.panelWidth) set({ panelWidth });
}

// In the compact layout the sidebar lies over the screen: it closes once a conversation is picked.
export function closeSidebarIfCompact() {
  if (layoutFor(window.innerWidth) === "compact" && get().sidebar === "shown") setSidebar("collapsed");
}

export function toggleSidebar() {
  setSidebar(get().sidebar === "shown" ? "collapsed" : "shown");
}

// Dragging the edge: the panel takes that width (and leaves reading mode).
export function setPanelWidth(width: number) {
  const next = clamp(width, PANEL_MIN_WIDTH, panelMaxWidth(window.innerWidth));
  set({ panelSize: { kind: "set", width: next }, panelMode: "normal" });
  writePref(PREF_PANEL_WIDTH, String(next));
  writePref(PREF_PANEL_MODE, "normal");
  refreshPanelWidth();
}

export function togglePanelMode() {
  const panelMode: PanelMode = get().panelMode === "reading" ? "normal" : "reading";
  set({ panelMode });
  writePref(PREF_PANEL_MODE, panelMode);
  refreshPanelWidth();
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;

// One toast at a time; a new one replaces the current one.
export function showToast(text: string) {
  if (toastTimer !== null) clearTimeout(toastTimer);
  set({ toast: { kind: "shown", text } });
  toastTimer = setTimeout(() => {
    toastTimer = null;
    set({ toast: { kind: "hidden", text } });
  }, TOAST_MS);
}

// Copies text to the clipboard and says whether it worked.
export function copyWithToast(text: string) {
  void copyText(text).then((ok) => showToast(ok ? "Copied" : "Copy failed"));
}

// ---------- selection and view ----------

// Selects a thread of the open conversation (null clears the selection). The previously
// selected thread is discarded if it is an empty branch without a draft.
export function selectThread(threadId: string | null) {
  // The selected card is always a visible card: hidden branches above it are shown first.
  if (threadId !== null) writeOpen((c) => tree.showBranchesAbove(c, threadId));
  const { selectedThreadId } = get();
  if (selectedThreadId === threadId) return;
  const conv = openConversationNow();
  const previous = conv && selectedThreadId ? tree.findThread(conv, selectedThreadId) : undefined;
  if (previous && previous.parent !== null && previous.turns.length === 0 && (get().drafts[previous.id] ?? "").trim() === "") {
    writeOpen((c) => tree.deleteThread(c, previous.id));
    dropDrafts([previous.id]);
  }
  set({ selectedThreadId: threadId });
}

// Selects a thread and brings its card into view on the canvas.
export function goToThread(threadId: string, kind: "reveal" | "center" = "reveal") {
  selectThread(threadId);
  set({ tab: "thread" });
  requestView(threadId, kind);
}

// A card pressed on the canvas. In the compact layout its thread then fills the screen.
export function openCardFromCanvas(threadId: string) {
  goToThread(threadId);
  if (layoutFor(window.innerWidth) === "compact") setCompactView("panel");
}

export function setCompactView(compactView: CompactView) {
  set({ compactView });
}

export function setTab(tab: PanelTab) {
  set({ tab });
}

export function requestView(threadId: string, kind: "reveal" | "center") {
  set((s) => ({ viewRequest: { kind, threadId, tick: (s.viewRequest?.tick ?? 0) + 1 } }));
}

export function requestFit() {
  set((s) => ({ viewRequest: { kind: "fit", tick: (s.viewRequest?.tick ?? 0) + 1 } }));
}

// Drafts belong to threads of the open conversation.
export function setDraft(threadId: string, text: string) {
  set((s) => ({ drafts: { ...s.drafts, [threadId]: text } }));
  const id = get().openId;
  if (id !== null) storeDraftsSoon(id);
}

// The drafts of threads that no longer exist (discarded, deleted, merged away, or their
// conversation deleted) are dropped with them. `conversationId` defaults to the open one.
function dropDrafts(threadIds: Iterable<string>, conversationId = get().openId) {
  const drafts = { ...get().drafts };
  let changed = false;
  for (const id of threadIds) {
    if (id in drafts) {
      delete drafts[id];
      changed = true;
    }
  }
  if (!changed) return;
  set({ drafts });
  if (conversationId !== null) storeDraftsSoon(conversationId);
}

// ---------- drafts in localStorage ----------
// One key per stored conversation: a map of thread id to draft text, written shortly after the last
// change, removed when no draft is left. Only conversations on the server are kept (a blank one that
// was never saved disappears when left, and its drafts with it).

const DRAFTS_KEY_PREFIX = "prompt-tree:drafts:";
const DRAFTS_WRITE_MS = 400;
const draftWrites = new Map<string, Handle>();

function storeDraftsSoon(conversationId: string) {
  const pending = draftWrites.get(conversationId);
  if (pending !== undefined) clearTimeout(pending);
  draftWrites.set(
    conversationId,
    setTimeout(() => {
      draftWrites.delete(conversationId);
      storeDrafts(conversationId);
    }, DRAFTS_WRITE_MS),
  );
}

function storeDrafts(conversationId: string) {
  const conv = get().conversations[conversationId];
  if (!conv || !inList(conversationId)) return;
  const map: Record<string, string> = {};
  for (const t of conv.threads) {
    const text = get().drafts[t.id];
    if (text) map[t.id] = text;
  }
  try {
    if (Object.keys(map).length === 0) localStorage.removeItem(DRAFTS_KEY_PREFIX + conversationId);
    else localStorage.setItem(DRAFTS_KEY_PREFIX + conversationId, JSON.stringify(map));
  } catch {
    // storage unavailable; drafts then live only in memory
  }
}

function removeStoredDrafts(conversationId: string) {
  const pending = draftWrites.get(conversationId);
  if (pending !== undefined) clearTimeout(pending);
  draftWrites.delete(conversationId);
  try {
    localStorage.removeItem(DRAFTS_KEY_PREFIX + conversationId);
  } catch {
    // storage unavailable
  }
}

// A loaded conversation gets its stored drafts back. Drafts of threads that no longer exist are
// dropped from storage; a draft already typed in this tab wins over the stored one.
function restoreDrafts(conv: Conversation) {
  let stored: Record<string, unknown> = {};
  try {
    stored = JSON.parse(localStorage.getItem(DRAFTS_KEY_PREFIX + conv.id) ?? "{}") as Record<string, unknown>;
  } catch {
    return;
  }
  const restored: Record<string, string> = {};
  for (const [threadId, text] of Object.entries(stored)) {
    if (typeof text === "string" && text !== "" && tree.findThread(conv, threadId)) restored[threadId] = text;
  }
  set((s) => ({ drafts: { ...restored, ...s.drafts } }));
  if (Object.keys(restored).length !== Object.keys(stored).length) storeDrafts(conv.id);
}

// Asks the composer (or the start box) to take focus.
export function focusComposer() {
  set((s) => ({ composerFocusTick: s.composerFocusTick + 1 }));
}

// ---------- sending ----------

// The first prompt of a blank conversation goes into its root thread. It is saved at once,
// so the conversation shows in the list right away.
export function sendFirstPrompt(prompt: string) {
  const conv = openConversationNow();
  if (!conv || !tree.isBlank(conv)) return;
  const rootId = tree.rootThread(conv).id;
  const result = tree.appendTurn(conv, rootId, prompt, chosenModel(), Date.now());
  writeConversation(conv.id, () => result.conv, "now");
  // Several models ticked: the first one answers in the first card, each other one answers the same
  // question in a sibling card of it that does not see that answer (a same-message branch).
  // A project conversation is answered by its coding agent alone.
  const choice = get().modelChoice;
  if (choice.kind === "several" && !conv.project) {
    const items = choice.ids.slice(1).map((id) => ({ title: modelCardTitle(id, choice.ids), prompt, model: id }));
    fanOut(conv.id, (c) => c, rootId, result.turnId, items, "same-message", "keep");
  }
  setDraft(rootId, "");
  set({ selectedThreadId: rootId, tab: "thread", compactView: "panel" });
  const tip = get().tip;
  if (tip.kind === "pending" && tip.conversationId === null) {
    set({ tip: { kind: "pending", conversationId: conv.id } });
    writePref(PREF_FIRST_CONVERSATION, conv.id);
  }
  writePref(PREF_LAST_CONVERSATION, conv.id);
  void startTurnStream(conv.id, result.turnId);
}

// "Send": the turn is added to the given card.
export function continueHere(threadId: string, prompt: string) {
  const conv = openConversationNow();
  if (!conv) return;
  const result = tree.appendTurn(conv, threadId, prompt, chosenModel(), Date.now());
  writeConversation(conv.id, () => result.conv);
  setDraft(threadId, "");
  void startTurnStream(conv.id, result.turnId);
}

// "New branch": the turn goes into a new branch card after the last turn.
export function branchOff(threadId: string, prompt: string) {
  const conv = openConversationNow();
  if (!conv) return;
  const result = tree.branchOffWithPrompt(conv, threadId, prompt, chosenModel(), Date.now());
  writeConversation(conv.id, () => result.conv);
  selectThread(result.threadId);
  setDraft(threadId, "");
  set({ tab: "thread" });
  requestView(result.threadId, "reveal");
  void startTurnStream(conv.id, result.turnId);
}

// "Branch": an empty branch card after the turn, selected, with the composer focused.
export function branchFromTurn(threadId: string, turnId: string, draft = "") {
  const conv = openConversationNow();
  if (!conv) return;
  const result = tree.createBranch(conv, threadId, turnId, Date.now());
  writeConversation(conv.id, () => result.conv);
  selectThread(result.threadId);
  setDraft(result.threadId, draft);
  set({ tab: "thread" });
  requestView(result.threadId, "reveal");
  focusComposer();
}

// "New branch" with an empty box: an empty branch after the last turn, like Branch on that turn.
export function branchFromLastTurn(threadId: string) {
  const last = openConversationNow() && tree.findThread(openConversationNow()!, threadId)?.turns.at(-1);
  if (last && tree.canBranchFrom(last)) branchFromTurn(threadId, last.id);
}

// "Another branch from the same message": an empty sibling of this branch, selected, composer focused.
export function branchFromSameMessage(threadId: string) {
  const conv = openConversationNow();
  const result = conv ? tree.createSiblingBranch(conv, threadId, Date.now()) : undefined;
  if (!conv || !result) return;
  writeConversation(conv.id, () => result.conv);
  selectThread(result.threadId);
  set({ tab: "thread" });
  requestView(result.threadId, "reveal");
  focusComposer();
}

// "Branch per option": a branch after the turn titled with the option, its draft the option quoted.
function optionDraft(title: string): string {
  return `> ${title}\n\n`;
}

export function branchForOption(threadId: string, turnId: string, title: string) {
  const conv = openConversationNow();
  if (!conv) return;
  const result = tree.createBranch(conv, threadId, turnId, Date.now(), title);
  writeConversation(conv.id, () => result.conv);
  selectThread(result.threadId);
  setDraft(result.threadId, optionDraft(title));
  set({ tab: "thread" });
  requestView(result.threadId, "reveal");
  focusComposer();
}

// "Branch all": a branch for every option that has none yet; the first option's branch is selected.
export function branchAllOptions(threadId: string, turnId: string, titles: string[]) {
  const conv = openConversationNow();
  if (!conv || titles.length === 0) return;
  let next = conv;
  const ids: string[] = [];
  const created: string[] = [];
  const now = Date.now();
  titles.forEach((title, i) => {
    const existing = tree.optionBranch(next, turnId, title);
    if (existing) {
      ids.push(existing.id);
      return;
    }
    const result = tree.createBranch(next, threadId, turnId, now + i, title);
    next = result.conv;
    ids.push(result.threadId);
    created.push(result.threadId);
  });
  writeConversation(conv.id, () => next);
  for (const id of created) setDraft(id, optionDraft(tree.findThread(next, id)!.title));
  selectThread(ids[0]!);
  set({ tab: "thread" });
  requestView(ids[0]!, "reveal");
  focusComposer();
}

// ---------- "Ask each" ----------

// One question about every option of the thread's last answer: one rewrite request (silent, not a
// turn), then one branch per option with its own first turn, all started at once.
export async function askEach(threadId: string, question: string) {
  const conv = openConversationNow();
  const last = conv ? tree.findThread(conv, threadId)?.turns.at(-1) : undefined;
  if (!conv || !last || !tree.canBranchFrom(last) || get().splits[threadId]) return;
  const options = answerOptions(last.answer);
  if (options.length < 2) return;
  const split: SplitState = { kind: "splitting", conversationId: conv.id, turnId: last.id, options };
  set((s) => ({ splits: { ...s.splits, [threadId]: split } }));
  const model = await chosenModelWhenReady();
  if (model === null) {
    // Without a model nothing can rewrite the question: the fallback prompts.
    finishSplit(threadId, split, fallbackPrompts(options, question), model);
    return;
  }
  let reply = "";
  const target: StreamTarget = { kind: "rewrite", conversationId: conv.id, threadId };
  const request = { system: REWRITE_SYSTEM, messages: [{ role: "user" as const, content: rewriteMessage(last.answer, options, question) }], model };
  void runStream(target, request, (text) => (reply += text), (end) => {
    // Aborted because the thread or the conversation was deleted: nothing is created.
    if (end.kind === "stopped") {
      endSplit(threadId);
      return;
    }
    // A failed or cut-off rewrite, or a reply that is not one prompt per option, is not an error
    // for the person: the split still happens with the quoted question.
    const prompts = end.kind === "complete" ? parseRewrite(reply, options.length) : null;
    finishSplit(threadId, split, prompts ?? fallbackPrompts(options, question), model);
  });
}

function endSplit(threadId: string) {
  set((s) => {
    const { [threadId]: _done, ...splits } = s.splits;
    return { splits };
  });
}

// The branches go under the thread and turn the split started on, in its conversation, even when
// another conversation is open by now. If that thread or turn is gone, the result is dropped.
function finishSplit(threadId: string, split: SplitState, prompts: string[], model: string | null) {
  endSplit(threadId);
  const conv = get().conversations[split.conversationId];
  const thread = conv ? tree.findThread(conv, threadId) : undefined;
  if (!conv || !thread || !thread.turns.some((t) => t.id === split.turnId)) return;
  const options = split.options.map((title, i) => ({ title, prompt: prompts[i] ?? title, model }));
  set((s) => ({ drafts: { ...s.drafts, [threadId]: "" } }));
  storeDraftsSoon(conv.id);
  fanOut(conv.id, (c) => c, threadId, split.turnId, options, "after");
}

export function dismissTip() {
  set({ tip: { kind: "dismissed" } });
  writePref(PREF_TIP, "dismissed");
}

export function stopTurn(turnId: string) {
  streams.get(turnId)?.controller.abort();
}

export function retryTurn(turnId: string) {
  const conv = openConversationNow();
  if (!conv || !tree.retryAllowed(conv, turnId).ok) return;
  const removed = tree.excerptClips(conv, turnId).length;
  // The turn's own model when the server still offers it, otherwise the current choice.
  const model = availableModel(tree.findTurn(conv, turnId)?.turn.model ?? null);
  writeConversation(conv.id, (c) => tree.retryTurn(c, turnId, model));
  if (removed > 0) showToast(`Removed ${removed} ${removed === 1 ? "excerpt" : "excerpts"} from the old answer`);
  void startTurnStream(conv.id, turnId);
}

export function removeTurn(turnId: string) {
  writeOpen((c) => tree.removeTurn(c, turnId));
}

// ---------- thread actions ----------

export function renameThread(threadId: string, title: string) {
  writeOpen((c) => tree.renameThread(c, threadId, title));
}

export function toggleCardView(threadId: string) {
  writeOpen((c) => {
    const thread = tree.findThread(c, threadId);
    return thread ? tree.setCardView(c, threadId, thread.cardView === "open" ? "folded" : "open") : c;
  });
}

export function setAllCardViews(view: Thread["cardView"]) {
  writeOpen((c) => tree.setAllCardViews(c, view));
}

// Hiding the branches of a card that is above the selected card selects that card.
export function toggleBranchesView(threadId: string) {
  const conv = openConversationNow();
  const thread = conv ? tree.findThread(conv, threadId) : undefined;
  if (!conv || !thread) return;
  const next = thread.branchesView === "shown" ? "hidden" : "shown";
  const selected = get().selectedThreadId;
  if (next === "hidden" && selected && selected !== threadId && tree.subtreeIds(conv, threadId).has(selected)) {
    selectThread(threadId);
  }
  writeOpen((c) => tree.setBranchesView(c, threadId, next));
}

// In a project conversation, the session of a card whose turns moved gets the card's new place as
// its title, so the person's opencode session list matches the tree. A failed rename changes nothing
// in the tree; the next fork is titled anyway.
function renameMovedSession(conv: Conversation, threadId: string) {
  if (!conv.project) return;
  const sessionId = tree.cardAgentSession(conv, threadId);
  if (sessionId === null) return;
  api.renameAgentSession({ sessionId, title: tree.agentSessionTitle(conv, threadId) }).catch((err: unknown) => console.warn("Could not rename the agent session:", err));
}

export function splitOff(threadId: string, turnId: string) {
  const conv = openConversationNow();
  if (!conv) return;
  const result = tree.splitOff(conv, threadId, turnId, Date.now());
  writeConversation(conv.id, () => result.conv);
  renameMovedSession(result.conv, result.threadId);
  selectThread(result.threadId);
  requestView(result.threadId, "reveal");
}

export function mergeIntoParent(threadId: string) {
  const conv = openConversationNow();
  if (!conv) return;
  const result = tree.mergeIntoParent(conv, threadId);
  writeConversation(conv.id, () => result.conv);
  renameMovedSession(result.conv, result.threadId);
  // The merged card's draft joins the parent's: the parent's text, an empty line, then the child's.
  const draft = get().drafts[threadId] ?? "";
  if (result.threadId !== threadId) {
    const parentDraft = get().drafts[result.threadId] ?? "";
    if (draft !== "") setDraft(result.threadId, parentDraft !== "" ? `${parentDraft}\n\n${draft}` : draft);
    dropDrafts([threadId]);
  }
  set({ selectedThreadId: result.threadId });
}

// Deletes a card and everything below it; their answers in flight are stopped first.
export function deleteThread(threadId: string) {
  const conv = openConversationNow();
  const thread = conv ? tree.findThread(conv, threadId) : undefined;
  if (!conv || !thread || thread.parent === null) return;
  const ids = tree.subtreeIds(conv, threadId);
  for (const t of conv.threads) {
    if (!ids.has(t.id)) continue;
    for (const turn of t.turns) streams.get(turn.id)?.controller.abort();
    streams.get(`rewrite:${t.id}`)?.controller.abort();
  }
  const selected = get().selectedThreadId;
  if (selected && ids.has(selected)) set({ selectedThreadId: thread.parent.threadId });
  writeConversation(conv.id, (c) => tree.deleteThread(c, threadId));
  dropDrafts(ids);
}

// ---------- clips and output ----------

export function toggleAnswerClip(threadId: string, turnId: string) {
  writeOpen((c) => tree.toggleAnswerClip(c, threadId, turnId));
}

// "duplicate": the same text was already taken from this turn; nothing is added.
export function addExcerptClip(threadId: string, turnId: string, text: string): "added" | "duplicate" {
  const conv = openConversationNow();
  if (!conv) return "duplicate";
  const next = tree.addExcerptClip(conv, threadId, turnId, text);
  if (next === conv) return "duplicate";
  writeConversation(conv.id, () => next);
  return "added";
}

export function removeClip(clipId: string) {
  writeOpen((c) => tree.removeClip(c, clipId));
}

export function moveClipTo(clipId: string, toIndex: number) {
  writeOpen((c) => tree.moveClipTo(c, clipId, toIndex));
}

export function setOutputInstruction(instruction: string) {
  writeOpen((c) => tree.setOutputInstruction(c, instruction));
}

const COMBINE_SYSTEM = [
  "You combine pieces that a user selected from a branching conversation into one final document.",
  "Merge the pieces into a single coherent document in markdown, in the order given unless the user's instruction says otherwise.",
  "Remove repetition and connect the pieces with short transitions where needed.",
  "Do not invent facts, examples, or content that is not in the pieces. If the pieces disagree, say so plainly.",
  "Write the document as parts: a short opening, then one section per topic. End every part with a line of its own of the form <!-- sources: 1, 3 --> that lists the numbers of the pieces the part draws on.",
  "Answer with the document only, without remarks about the task.",
].join(" ");

// What Combine sends, and which branches each numbered piece came from. With a checklist that has
// ticked points and still matches the collection, the pieces are those points; otherwise the clips.
export function combineRequest(conv: Conversation): { system: string; message: string; refs: SourceRef[]; from: "clips" | "points" } {
  const checklist = tree.checklistOf(conv);
  const usePoints = checklist !== null && !tree.checklistOutdated(conv, checklist) && checklist.points.some((p) => p.ticked);
  const pieces = usePoints ? tree.pointPieces(conv, checklist) : tree.clipPieces(conv);
  const firstPrompt = tree.rootThread(conv).turns[0]?.prompt ?? "";
  const instruction = conv.output.instruction.trim();
  const goal = (conv.goal ?? "").trim();
  const message = [
    `The conversation started with this prompt:\n\n${firstPrompt}`,
    ...(goal !== "" ? [`The person's goal for this conversation, which the document should serve:\n\n${goal}`] : []),
    `The selected pieces, in order:\n\n${tree.piecesBody(pieces)}`,
    instruction ? `How to combine them: ${instruction}` : "No extra instruction was given.",
  ].join("\n\n---\n\n");
  return { system: COMBINE_SYSTEM, message, refs: tree.pieceRefs(pieces), from: usePoints ? "points" : "clips" };
}

export async function combine() {
  const open = openConversationNow();
  if (!open || open.clips.length === 0) return;
  const conversationId = open.id;
  let model = combineModel();
  writeConversation(conversationId, () => tree.startOutputFrom(open, model, combineRequest(open).refs));
  if (get().health.kind === "loading") {
    // Started before any model was chosen: the run waits for health and takes the chosen model.
    model = await chosenModelWhenReady();
    writeConversation(conversationId, (c) => (c.output.status === "waiting" ? tree.startOutputFrom(c, model, combineRequest(c).refs) : c));
  }
  const conv = get().conversations[conversationId];
  if (!conv || conv.output.status !== "waiting") return;
  const { system, message } = combineRequest(conv);
  const request = { system, messages: [{ role: "user" as const, content: message }], model };
  const target: ShownTarget = { kind: "output", conversationId };
  void runStream(target, request, (text) => queueText(target, text), (end) => {
    writeConversation(
      conversationId,
      (c) => {
        switch (end.kind) {
          case "complete":
            return tree.completeOutput(c);
          case "truncated":
            return tree.truncateOutput(c);
          case "failed":
            return tree.failOutput(c, end.reason);
          case "stopped":
            return tree.stopOutput(c);
          case "interrupted":
            return tree.interruptOutput(c);
        }
      },
      "now",
    );
  });
}

export function stopCombine() {
  const id = get().openId;
  if (id !== null) streams.get(`output:${id}`)?.controller.abort();
}

// Browsers cap the total body of keepalive requests in flight at 64 KB.
const KEEPALIVE_BUDGET = 64 * 1024;

// The page is being hidden or closed (visibilitychange to hidden, pagehide): every pending save runs
// now, through the save queue, instead of after its delay. Saves whose bodies fit in the keepalive
// budget can finish after the page is gone; larger ones are sent normally and may be cut off.
// The next load recovers turns that were in flight.
export function flushSavesOnHide() {
  flushText();
  let budget = KEEPALIVE_BUDGET;
  for (const id of [...unsaved]) {
    const conv = get().conversations[id];
    if (!conv || inConflict(id)) continue;
    const slot = slotFor(id);
    clearSaveTimer(slot);
    const size = new TextEncoder().encode(JSON.stringify(conv)).length;
    const keepalive = size <= budget;
    if (keepalive) budget -= size;
    saveNow(id, keepalive);
  }
}

// Leaving now would lose work: a conversation is in conflict, or has a failed save with changes
// not on the server. The page then asks the browser to confirm leaving.
export function leavingLosesWork(): boolean {
  return Object.entries(get().saveStates).some(([id, state]) => state.kind === "conflict" || (state.kind === "failed" && unsaved.has(id)));
}

// ---------- send to a coding agent ----------

// idle -> selecting. From the Output tab the output is included from the start.
export function startSelecting(includeOutput: boolean) {
  const openId = get().openId;
  if (openId === null) return;
  set({ handoff: { kind: "selecting", conversationId: openId, pick: { threadIds: [], includeOutput, instruction: "", constraints: "", cardTurns: "path" } } });
}

// Any state -> idle: leaves select mode and closes the dialog.
export function cancelHandoff() {
  set({ handoff: HANDOFF_IDLE });
}

// Changes the pick while selecting or composing; other states ignore it.
function changePick(change: (pick: tree.HandoffPick, conv: Conversation) => tree.HandoffPick) {
  const h = selectHandoff(get());
  const conv = openConversationNow();
  if ((h.kind !== "selecting" && h.kind !== "composing") || !conv) return;
  set({ handoff: { ...h, pick: change(h.pick, conv) } });
}

// Selecting: a card's checkbox.
export function togglePickedCard(threadId: string) {
  changePick((pick) => ({
    ...pick,
    threadIds: pick.threadIds.includes(threadId) ? pick.threadIds.filter((id) => id !== threadId) : [...pick.threadIds, threadId],
  }));
}

// Selecting: a card and every card below it. When all of them are picked already, they are all unpicked.
export function togglePickedBranch(threadId: string) {
  changePick((pick, conv) => {
    const ids = tree.branchCards(conv, threadId);
    const all = ids.every((id) => pick.threadIds.includes(id));
    return {
      ...pick,
      threadIds: all ? pick.threadIds.filter((id) => !ids.includes(id)) : [...pick.threadIds, ...ids.filter((id) => !pick.threadIds.includes(id))],
    };
  });
}

export function clearPickedCards() {
  changePick((pick) => ({ ...pick, threadIds: [] }));
}

export function setIncludeOutput(includeOutput: boolean) {
  changePick((pick) => ({ ...pick, includeOutput }));
}

export function setHandoffInstruction(instruction: string) {
  changePick((pick) => ({ ...pick, instruction }));
}

// path <-> own: whether picked cards bring the turns on their path from the first question.
export function setHandoffCardTurns(cardTurns: tree.HandoffCardTurns) {
  changePick((pick) => ({ ...pick, cardTurns }));
}

export function setHandoffConstraints(constraints: string) {
  changePick((pick) => ({ ...pick, constraints }));
}

export function setHandoffDirectory(directory: string) {
  set({ handoffDirectory: directory });
  writePref(PREF_HANDOFF_DIRECTORY, directory);
}

// selecting -> composing (the dialog opens), when there is something to send.
export function openComposer() {
  const h = selectHandoff(get());
  const conv = openConversationNow();
  if (h.kind !== "selecting" || !conv || tree.handoffDocument(conv, h.pick).kind !== "ready") return;
  set({ handoff: { kind: "composing", conversationId: h.conversationId, pick: h.pick } });
}

// composing | sent | failed -> selecting: the dialog closes and the picked cards stay picked.
export function closeComposer() {
  const h = selectHandoff(get());
  if (h.kind !== "composing" && h.kind !== "sent" && h.kind !== "failed") return;
  set({ handoff: { kind: "selecting", conversationId: h.conversationId, pick: h.pick } });
}

// failed -> composing: back to the dialog to change something and try again.
export function retryHandoff() {
  const h = selectHandoff(get());
  if (h.kind !== "failed") return;
  set({ handoff: { kind: "composing", conversationId: h.conversationId, pick: h.pick } });
}

// composing -> sending -> sent | failed.
export async function sendHandoff(target: HandoffTarget, options: { addToGitignore: boolean; workThreadId?: string }) {
  const h = selectHandoff(get());
  const conv = openConversationNow();
  if (h.kind !== "composing" || !conv) return;
  const doc = tree.handoffDocument(conv, h.pick);
  if (doc.kind !== "ready") return;
  const { conversationId, pick } = h;
  const directory = get().handoffDirectory;
  set({ handoff: { kind: "sending", conversationId, pick, target } });
  let next: HandoffState;
  try {
    const work = target === "opencode-work" && options.workThreadId ? tree.workSessionSource(conv, options.workThreadId) : null;
    if (target === "opencode-work" && (!conv.project || work === null)) throw new Error("Pick a card the agent answered in this project conversation.");
    const sent: HandoffResult =
      target === "opencode-work" && conv.project && work !== null
        ? {
            kind: "work",
            result: await api.startWorkSession({
              directory: conv.project.directory,
              sessionId: work.sessionId,
              userMessageId: work.userMessageId,
              title: `${tree.conversationTitle(conv)} - working session`,
              text: doc.text,
              agent: work.agent,
              model: work.turn.model,
            }),
          }
        : target === "claude-file"
        ? { kind: "file", result: await api.handoffToFile({ directory, text: doc.text, addToGitignore: options.addToGitignore }) }
        : {
            kind: "opencode",
            result: await api.handoffToOpencode({
              directory,
              text: doc.text,
              mode: target === "opencode-start" ? "start" : "context",
              title: `prompt-tree: ${tree.conversationTitle(conv)}`,
            }),
          };
    next = { kind: "sent", conversationId, pick, sent };
  } catch (err) {
    next = { kind: "failed", conversationId, pick, target, reason: err instanceof Error ? err.message : "The request failed." };
  }
  // The person may have closed the dialog or left the conversation meanwhile.
  const now = get().handoff;
  if (now.kind === "sending" && now.conversationId === conversationId) set({ handoff: next });
}

// ---------- many models and comparing ----------

// Ticks or unticks one model in the picker, keeping the others. Unticking down to one model goes
// back to "chosen"; the last ticked model cannot be unticked.
export function toggleModelTicked(id: string) {
  const models = selectModels(get());
  const choice = get().modelChoice;
  if (!models.some((m) => m.id === id) || choice.kind === "none") return;
  const ticked = choice.kind === "chosen" ? [choice.id] : choice.ids;
  const next = ticked.includes(id) ? ticked.filter((t) => t !== id) : [...ticked, id];
  if (next.length === 0) return;
  // Kept in the server's model order, so the new cards come in the same order every time.
  const ordered = models.map((m) => m.id).filter((m) => next.includes(m));
  set({ modelChoice: ordered.length === 1 ? { kind: "chosen", id: ordered[0]! } : { kind: "several", ids: ordered } });
  writePref(PREF_MODEL, ordered.join("\n"));
}

// Branches made at once, all from one turn, each with its first turn: Ask each (one per option) and
// a message sent to several models (one per model). `change` is applied first (sending from an empty
// branch removes that branch). The first new branch is selected when its conversation is open.
function fanOut(
  conversationId: string,
  change: (conv: Conversation) => Conversation,
  threadId: string,
  turnId: string,
  items: { title: string; prompt: string; model: string | null }[],
  branchKind: BranchKind,
  selection: "first-new" | "keep" = "first-new",
) {
  const conv = get().conversations[conversationId];
  if (!conv) return;
  const result = tree.createOptionBranches(change(conv), threadId, turnId, items, branchKind, Date.now());
  writeConversation(conversationId, () => result.conv, "now");
  const first = result.threadIds[0];
  if (first && selection === "first-new" && get().openId === conversationId) {
    selectThread(first);
    set({ tab: "thread" });
    requestView(first, "reveal");
  }
  for (const id of result.turnIds) void startTurnStream(conversationId, id);
}

// The title of a card made for a model: its name, with the provider when two ticked models share a name.
function modelCardTitle(id: string, ids: string[]): string {
  const models = selectModels(get());
  const model = models.find((m) => m.id === id);
  const name = model?.name ?? id;
  const twin = ids.some((other) => other !== id && models.find((m) => m.id === other)?.name === name);
  return twin && model ? `${model.providerName} ${name}` : name;
}

// "Send to N models": one new branch per ticked model, each answering the same message at once.
// From a card with answers they leave from its last turn. From an empty branch they leave from the
// turn that branch leaves from, and replace it (an option title it had is kept in front).
export function sendToModels(threadId: string, prompt: string) {
  const conv = openConversationNow();
  const choice = get().modelChoice;
  const thread = conv ? tree.findThread(conv, threadId) : undefined;
  if (!conv || !thread || choice.kind !== "several") return;
  const last = thread.turns.at(-1);
  let from: { threadId: string; turnId: string };
  let change = (c: Conversation) => c;
  let prefix = "";
  if (last) {
    if (!tree.canBranchFrom(last) || tree.threadInFlight(thread)) return;
    from = { threadId, turnId: last.id };
  } else if (thread.parent) {
    from = thread.parent;
    change = (c) => tree.deleteThread(c, threadId);
    prefix = thread.titleSource === "user" ? `${tree.threadTitle(thread)} · ` : "";
  } else return;
  const items = choice.ids.map((id) => ({ title: prefix + modelCardTitle(id, choice.ids), prompt, model: id }));
  setDraft(threadId, "");
  if (!last) dropDrafts([threadId]);
  fanOut(conv.id, change, from.threadId, from.turnId, items, "after");
}

// The comparison table being made, inside the compare view.
// idle:       nothing running; the saved table is shown when there is one.
// editing:    the person edits the criteria (columns); `note` explains a suggestion that did not work.
// suggesting: the model is asked for criteria.
// filling:    the model fills the table for `criteria`.
// failed:     filling failed; the criteria are kept for another try.
export type TableFlow =
  | { kind: "idle" }
  | { kind: "editing"; criteria: string[]; note: string | null }
  | { kind: "suggesting"; criteria: string[] }
  | { kind: "filling"; criteria: string[] }
  | { kind: "failed"; criteria: string[]; reason: string };
// What the compare view shows: the answers side by side, or the table.
export type CompareView = "answers" | "table";
// closed: no compare view. open: the siblings that leave from `turnId` are compared; `shown` is the
// answer shown on a phone, where the answers take turns.
export type CompareState =
  | { kind: "closed" }
  | { kind: "open"; conversationId: string; turnId: string; set: SiblingSet; view: CompareView; shown: number; flow: TableFlow };
const COMPARE_CLOSED: CompareState = { kind: "closed" };

export const useCompare = create<{ compare: CompareState }>(() => ({ compare: COMPARE_CLOSED }));
const setCompare = (compare: CompareState) => useCompare.setState({ compare });

// The compare view of the open conversation, or closed.
function openCompare(): Extract<CompareState, { kind: "open" }> | null {
  const c = useCompare.getState().compare;
  return c.kind === "open" && c.conversationId === get().openId ? c : null;
}

// closed -> open, on one set of siblings of a turn (at least two with an answer).
export function startCompare(turnId: string, set: SiblingSet) {
  const conv = openConversationNow();
  const siblings = conv ? tree.comparableSiblings(conv, turnId, set) : [];
  if (!conv || siblings.length < 2) return;
  const selected = get().selectedThreadId;
  const index = siblings.findIndex((x) => x.thread.id === selected);
  setCompare({ kind: "open", conversationId: conv.id, turnId, set, view: "answers", shown: Math.max(0, index), flow: { kind: "idle" } });
}

// open -> closed. A table request that is running keeps running and saves its table.
export function closeCompare() {
  setCompare(COMPARE_CLOSED);
}

// The Table view with no table yet opens on the criteria, so the first step is in view at once.
export function showCompareView(view: CompareView) {
  const c = openCompare();
  const conv = openConversationNow();
  if (!c || !conv) return;
  const first = view === "table" && c.flow.kind === "idle" && !tree.comparisonTable(conv, c.turnId, c.set);
  setCompare({ ...c, view, flow: first ? { kind: "editing", criteria: [""], note: null } : c.flow });
}

// On a phone: which answer is shown.
export function showCompareAnswer(index: number) {
  const c = openCompare();
  if (c) setCompare({ ...c, shown: index });
}

// "Continue from this one": the compare view closes and that card is selected, composer focused.
export function continueFromCompared(threadId: string) {
  closeCompare();
  goToThread(threadId);
  if (layoutFor(window.innerWidth) === "compact") setCompactView("panel");
  focusComposer();
}

// "Open card" from a table cell: the view closes and the card is selected and shown.
export function openComparedCard(threadId: string) {
  closeCompare();
  openCardFromCanvas(threadId);
}

function setFlow(flow: TableFlow) {
  const c = openCompare();
  if (c) setCompare({ ...c, flow });
}

// idle | failed -> editing: from the saved table's criteria, or empty for a first table.
export function editTableCriteria() {
  const c = openCompare();
  const conv = openConversationNow();
  if (!c || !conv) return;
  const criteria = c.flow.kind === "failed" ? c.flow.criteria : (tree.comparisonTable(conv, c.turnId, c.set)?.criteria ?? []);
  setFlow({ kind: "editing", criteria: criteria.length > 0 ? criteria : [""], note: null });
}

// editing -> editing: the person changed the criteria.
export function setTableCriteria(criteria: string[]) {
  const c = openCompare();
  if (c?.flow.kind === "editing") setFlow({ ...c.flow, criteria });
}

// editing -> idle: back to the table (or the empty state) without running anything.
export function cancelTableEdit() {
  setFlow({ kind: "idle" });
}

// The request a table step sends, exactly as previewed.
export function tableRequest(conv: Conversation, turnId: string, set: SiblingSet, step: "criteria" | "fill", criteria: string[]) {
  const options = compare.tableOptions(conv, turnId, set);
  const question = compare.tableQuestion(conv, turnId);
  const goal = conv.goal ?? "";
  const content = step === "criteria" ? compare.criteriaMessage(question, options, goal) : compare.tableMessage(question, options, compare.cleanCriteria(criteria), goal);
  return { system: step === "criteria" ? compare.CRITERIA_SYSTEM : compare.TABLE_SYSTEM, messages: [{ role: "user" as const, content }], options };
}

// editing -> suggesting -> editing with the model's criteria (or the old ones and a note on failure).
export async function suggestCriteria() {
  const c = openCompare();
  const conv = openConversationNow();
  if (!c || !conv || c.flow.kind !== "editing") return;
  const before = c.flow.criteria;
  setFlow({ kind: "suggesting", criteria: before });
  const model = await chosenModelWhenReady();
  const { system, messages } = tableRequest(conv, c.turnId, c.set, "criteria", before);
  let reply = "";
  const target: StreamTarget = { kind: "table", conversationId: conv.id, turnId: c.turnId };
  void runStream(target, { system, messages, model }, (text) => (reply += text), (end) => {
    const now = openCompare();
    if (!now || now.turnId !== c.turnId || now.flow.kind !== "suggesting") return;
    const criteria = end.kind === "complete" ? compare.parseCriteria(reply) : null;
    if (criteria) setFlow({ kind: "editing", criteria, note: null });
    else if (end.kind === "stopped") setFlow({ kind: "editing", criteria: before, note: null });
    else {
      const why = end.kind === "failed" ? end.reason : "The model's reply was not a list of criteria.";
      setFlow({ kind: "editing", criteria: before, note: `No criteria were suggested. ${why} Type your own, or try again.` });
    }
  });
}

// editing -> filling -> idle (the table is saved) | failed.
export async function fillTable() {
  const c = openCompare();
  const conv = openConversationNow();
  if (!c || !conv || c.flow.kind !== "editing") return;
  const criteria = compare.cleanCriteria(c.flow.criteria);
  if (criteria.length === 0) return;
  const { conversationId, turnId, set } = c;
  setFlow({ kind: "filling", criteria });
  const model = await chosenModelWhenReady();
  const { system, messages, options } = tableRequest(conv, turnId, set, "fill", criteria);
  let reply = "";
  const target: StreamTarget = { kind: "table", conversationId, turnId };
  void runStream(target, { system, messages, model }, (text) => (reply += text), (end) => {
    const cells = end.kind === "complete" ? compare.parseTable(reply, options.length, criteria.length) : null;
    if (cells) {
      const table = { id: tree.newId(), turnId, set, criteria, rows: options.map((o, i) => ({ threadId: o.threadId, cells: cells[i]! })), model, createdAt: Date.now() };
      writeConversation(conversationId, (cv) => tree.setComparisonTable(cv, table), "now");
    }
    const now = openCompare();
    if (!now || now.turnId !== turnId || now.set !== set || now.flow.kind !== "filling") return;
    if (cells) setFlow({ kind: "idle" });
    else if (end.kind === "stopped") setFlow({ kind: "editing", criteria, note: null });
    else {
      const why = end.kind === "failed" ? end.reason : end.kind === "truncated" ? "The reply was cut off." : "The model's reply was not a table with one row per option.";
      setFlow({ kind: "failed", criteria, reason: why });
    }
  });
}

// suggesting | filling -> editing: the running table request is stopped.
export function stopTableRequest() {
  const c = openCompare();
  if (c) streams.get(`table:${c.turnId}`)?.controller.abort();
}

// The table goes into the output as one excerpt of the turn the options leave from.
export function addTableToOutput(): "added" | "duplicate" {
  const c = openCompare();
  const conv = openConversationNow();
  const table = c && conv ? tree.comparisonTable(conv, c.turnId, c.set) : undefined;
  const found = c && conv ? tree.findTurn(conv, c.turnId) : undefined;
  if (!conv || !table || !found) return "duplicate";
  return addExcerptClip(found.thread.id, found.turn.id, tree.tableMarkdown(conv, table));
}

// The model Combine uses. follow: the composer's (first ticked) model. chosen: picked in the Output
// tab's picker, which leaves the composer's ticks alone.
export type CombineModel = { kind: "follow" } | { kind: "chosen"; id: string };
export const useCombineModel = create<{ combine: CombineModel }>(() => ({ combine: { kind: "follow" } }));

export function chooseCombineModel(id: string) {
  if (selectModels(get()).some((m) => m.id === id)) useCombineModel.setState({ combine: { kind: "chosen", id } });
}

// The chosen Combine model while the server still offers it, otherwise the composer's model.
function combineModel(): string | null {
  const c = useCombineModel.getState().combine;
  return c.kind === "chosen" ? availableModel(c.id) : chosenModel();
}

// ---------- branches asked by a coding agent (MCP) ----------

// A coding agent's ask_in_branch saves a new branch into the stored conversation (see "Coding agents"
// in CLAUDE.md). This tab adds such branches to its own copy instead of treating them as a conflict:
// when the server says so on GET /api/events, and when a save is refused with 409.
// adopted:          the branches were added to this tab's copy, which is now based on the stored version
// up_to_date:       the stored version is the one this copy is based on
// changed_elsewhere: some version in between came from another tab, so the conflict bar decides
// unavailable:      not cached here, never stored, in conflict already, or the server did not answer
type AgentAdoption =
  | { kind: "adopted"; branches: Thread[] }
  | { kind: "up_to_date" }
  | { kind: "changed_elsewhere" }
  | { kind: "unavailable" };

// Runs inside the conversation's save chain, so no save of it is in flight meanwhile. This tab's own
// changes stay as they are: unsaved ones are saved later as usual, based on the stored version.
async function adoptAgentBranches(id: string): Promise<AgentAdoption> {
  const base = baseVersions.get(id);
  if (typeof base !== "number" || inConflict(id)) return { kind: "unavailable" };
  let result: api.LoadResult;
  try {
    result = await api.getConversation(id);
  } catch {
    return { kind: "unavailable" };
  }
  if (result.kind === "missing") return { kind: "unavailable" };
  const stored = result.conversation;
  if (stored.updatedAt === base) return { kind: "up_to_date" };
  const branches = tree.agentBranchesSince(stored, base);
  if (branches === null) return { kind: "changed_elsewhere" };
  const current = get().conversations[id];
  if (!current || inConflict(id) || baseVersions.get(id) !== base) return { kind: "unavailable" };
  baseVersions.set(id, stored.updatedAt);
  set((s) => ({
    conversations: { ...s.conversations, [id]: tree.withAgentBranches(current, branches) },
    list: s.list.map((c) => (c.id === id ? { ...c, updatedAt: stored.updatedAt } : c)),
  }));
  return { kind: "adopted", branches };
}

function announceAgentBranches(branches: Thread[]) {
  const last = branches.at(-1);
  if (!last) return;
  const who = last.askedBy?.client ?? "A coding agent";
  showToast(branches.length === 1 ? `${who} added a branch: ${tree.threadTitle(last)}` : `${who} added ${branches.length} branches`);
}

// The 409 path: a refused save first tries to adopt the agent's branches. Returns whether it did,
// in which case the caller saves again on the new base. Called from inside the save chain.
async function adoptAfterConflict(id: string): Promise<boolean> {
  const adoption = await adoptAgentBranches(id);
  if (adoption.kind !== "adopted") return false;
  announceAgentBranches(adoption.branches);
  return true;
}

// Other parts of the app that follow server events (src/explorations.ts) listen on the same stream,
// because a browser allows only six connections per server across all tabs.
const treeEventListeners = new Set<(event: TreeEvent) => void>();

export function onTreeEvent(listener: (event: TreeEvent) => void) {
  treeEventListeners.add(listener);
}

// Listens, from boot (which runs once), for branches a coding agent adds. EventSource reconnects by
// itself; an event missed while disconnected is caught by the 409 of the next save.
function watchAgentBranches() {
  if (typeof EventSource === "undefined") return;
  // The page's own address goes along, so the links the server gives coding agents open this page.
  const source = new EventSource(`/api/events?page=${encodeURIComponent(window.location.origin)}`);
  source.onmessage = (message) => {
    const event = JSON.parse(String(message.data)) as TreeEvent;
    for (const listener of treeEventListeners) listener(event);
    if (event.type !== "agent_branch") return;
    const id = event.conversationId;
    if (!get().conversations[id]) {
      set((s) => ({ list: s.list.map((c) => (c.id === id ? { ...c, updatedAt: event.updatedAt } : c)) }));
      return;
    }
    const slot = slotFor(id);
    slot.chain = slot.chain.then(async () => {
      const adoption = await adoptAgentBranches(id);
      if (adoption.kind === "adopted") announceAgentBranches(adoption.branches);
    });
  };
}

// A link from a coding agent's MCP result: `?conversation=<id>&card=<thread id>` opens that
// conversation with that card selected and in view (the card is optional). The query is removed
// afterwards, so a reload opens the app as usual. Returns whether it opened the conversation.
async function openLinkedCard(): Promise<boolean> {
  const query = new URLSearchParams(window.location.search);
  const id = query.get("conversation");
  if (id === null) return false;
  window.history.replaceState(null, "", window.location.pathname + window.location.hash);
  if (!inList(id)) {
    showToast("That conversation no longer exists");
    return false;
  }
  await openConversation(id);
  const conv = get().conversations[id];
  const card = query.get("card");
  if (get().openId !== id || !conv) return false;
  if (card !== null && tree.findThread(conv, card)) openCardFromCanvas(card);
  else if (card !== null) showToast("That card no longer exists");
  return true;
}

// ---------- decide and deliver ----------

// Branch states, set from the card or the thread header.
export function chooseBranch(threadId: string, reason?: string) {
  writeOpen((c) => tree.chooseBranch(c, threadId, reason));
}

export function rejectBranch(threadId: string, reason?: string) {
  writeOpen((c) => tree.rejectBranch(c, threadId, reason));
}

export function reopenBranch(threadId: string) {
  writeOpen((c) => tree.reopenBranch(c, threadId));
}

export function setDecisionReason(threadId: string, reason: string) {
  writeOpen((c) => tree.setDecisionReason(c, threadId, reason));
}

export function setDecisionRecordUse(use: DecisionRecordUse) {
  writeOpen((c) => tree.setDecisionRecordUse(c, use));
}

// What the split into points sends (shown before it runs), and the numbered pieces it is about.
export function checklistRequest(conv: Conversation): { system: string; message: string; pieces: tree.Piece[] } {
  const pieces = tree.clipPieces(conv);
  return { system: CHECKLIST_SYSTEM, message: checklistMessage(conv, pieces), pieces };
}

export function selectChecklistRun(s: State): ChecklistRun {
  const run = s.checklistRun;
  return run.kind !== "idle" && run.conversationId === s.openId ? run : CHECKLIST_IDLE;
}

// idle | failed -> splitting -> idle (the points are stored in the conversation) | failed.
// The reply is collected silently, like the Ask each rewrite, and parsed as a whole.
export async function splitIntoPoints() {
  const open = openConversationNow();
  if (!open || open.clips.length === 0 || selectChecklistRun(get()).kind === "splitting") return;
  const conversationId = open.id;
  set({ checklistRun: { kind: "splitting", conversationId } });
  const model = get().health.kind === "loading" ? await chosenModelWhenReady() : chosenModel();
  const conv = get().conversations[conversationId] ?? open;
  const { system, message, pieces } = checklistRequest(conv);
  let reply = "";
  const target: StreamTarget = { kind: "checklist", conversationId };
  void runStream(target, { system, messages: [{ role: "user", content: message }], model }, (text) => (reply += text), (end) => {
    const run = get().checklistRun;
    if (run.kind !== "splitting" || run.conversationId !== conversationId) return;
    if (end.kind === "stopped") {
      set({ checklistRun: CHECKLIST_IDLE });
      return;
    }
    const points = end.kind === "complete" || end.kind === "truncated" ? parseChecklist(reply, pieces.length) : null;
    if (points === null) {
      const reason = end.kind === "failed" ? end.reason : end.kind === "interrupted" ? "The answer stopped early." : "The model's answer was not a list of points.";
      set({ checklistRun: { kind: "failed", conversationId, reason } });
      return;
    }
    writeConversation(conversationId, (c) => tree.setChecklist(c, tree.pieceRefs(pieces), points, model), "now");
    set({ checklistRun: CHECKLIST_IDLE });
  });
}

export function stopSplit() {
  const id = get().openId;
  if (id !== null) streams.get(`checklist:${id}`)?.controller.abort();
}

export function togglePoint(pointId: string) {
  writeOpen((c) => tree.togglePoint(c, pointId));
}

export function tickPoints(topic: string | null, ticked: boolean) {
  writeOpen((c) => tree.tickPoints(c, topic, ticked));
}

export function discardChecklist() {
  writeOpen((c) => tree.discardChecklist(c));
  set({ checklistRun: CHECKLIST_IDLE });
}

// ---------- context control ----------

// The context view of the open conversation: a view opened in another conversation counts as closed here.
export function selectContextPanel(s: State): ContextPanel {
  return s.contextPanel.kind !== "closed" && s.contextPanel.conversationId === s.openId ? s.contextPanel : CONTEXT_CLOSED;
}

export function selectPinPicker(s: State): PinPicker {
  return s.pinPicker.kind !== "closed" && s.pinPicker.conversationId === s.openId ? s.pinPicker : PIN_CLOSED;
}

function abortSummary() {
  const panel = get().contextPanel;
  if (panel.kind === "summary_writing") streams.get(`summary:${panel.threadId}`)?.controller.abort();
}

// closed | any -> context: the context view of a card of the open conversation.
export function openContextView(threadId: string) {
  const id = get().openId;
  if (id === null) return;
  abortSummary();
  set({ contextPanel: { kind: "context", conversationId: id, threadId } });
}

// any -> closed. A summary still being written is stopped and dropped.
export function closeContextView() {
  abortSummary();
  set({ contextPanel: CONTEXT_CLOSED });
}

// closed | context | summary_failed -> summary_confirm: shows what the summary request will send.
export function openSummary(threadId: string) {
  const id = get().openId;
  if (id === null) return;
  abortSummary();
  set({ contextPanel: { kind: "summary_confirm", conversationId: id, threadId } });
}

// summary_* -> context, for the same card.
export function backToContext() {
  const panel = get().contextPanel;
  if (panel.kind === "closed") return;
  abortSummary();
  set({ contextPanel: { kind: "context", conversationId: panel.conversationId, threadId: panel.threadId } });
}

// summary_confirm | summary_failed -> summary_writing -> summary_editing | summary_failed.
// The request is silent (not a turn); its text shows in the dialog as it arrives.
export async function writeSummary() {
  const panel = get().contextPanel;
  if (panel.kind !== "summary_confirm" && panel.kind !== "summary_failed") return;
  const { conversationId, threadId } = panel;
  const conv = get().conversations[conversationId];
  if (!conv || !tree.summaryAllowed(conv, threadId).ok) return;
  const stillWriting = () => {
    const now = get().contextPanel;
    return now.kind === "summary_writing" && now.conversationId === conversationId && now.threadId === threadId ? now : null;
  };
  set({ contextPanel: { kind: "summary_writing", conversationId, threadId, text: "" } });
  const model = await chosenModelWhenReady();
  const latest = get().conversations[conversationId];
  if (!stillWriting() || !latest) return;
  const target: StreamTarget = { kind: "summary", conversationId, threadId };
  void runStream(
    target,
    { ...tree.summaryRequest(latest, threadId), model },
    (text) => {
      const now = stillWriting();
      if (now) set({ contextPanel: { ...now, text: now.text + text } });
    },
    (end) => {
      const now = stillWriting();
      if (!now) return; // closed or left while it was written
      if ((end.kind === "complete" || end.kind === "truncated") && now.text.trim() !== "") {
        set({ contextPanel: { kind: "summary_editing", conversationId, threadId, text: now.text.trim() } });
        return;
      }
      const reason = end.kind === "failed" ? end.reason : "The summary came back empty or was cut off before any text arrived.";
      set({ contextPanel: { kind: "summary_failed", conversationId, threadId, reason } });
    },
  );
}

// summary_editing -> summary_editing with the person's text.
export function setSummaryText(text: string) {
  const panel = get().contextPanel;
  if (panel.kind === "summary_editing") set({ contextPanel: { ...panel, text } });
}

// summary_editing -> closed: the new branch starts from the summary, selected, its composer focused.
export function startSummaryBranch() {
  const panel = get().contextPanel;
  const conv = openConversationNow();
  if (panel.kind !== "summary_editing" || !conv || conv.id !== panel.conversationId) return;
  const result = tree.createSummaryBranch(conv, panel.threadId, panel.text, Date.now());
  if (!result) return;
  writeConversation(conv.id, () => result.conv);
  set({ contextPanel: CONTEXT_CLOSED, tab: "thread" });
  selectThread(result.threadId);
  requestView(result.threadId, "reveal");
  focusComposer();
}

export function setTurnLeftOut(threadId: string, turnId: string, leftOut: boolean) {
  writeOpen((c) => tree.setTurnLeftOut(c, threadId, turnId, leftOut));
}

export function removePin(threadId: string, pinId: string) {
  writeOpen((c) => tree.removePin(c, threadId, pinId));
}

export function setGoal(goal: string) {
  writeOpen((c) => tree.setGoal(c, goal));
}

// closed -> choosing: "Use in branch" on an answer or a selected excerpt.
export function openPinPicker(source: tree.PinSource) {
  const id = get().openId;
  if (id !== null) set({ pinPicker: { kind: "choosing", conversationId: id, source } });
}

export function closePinPicker() {
  set({ pinPicker: PIN_CLOSED });
}

// choosing -> closed: the source is pinned to the chosen card.
export function pinTo(targetId: string) {
  const picker = selectPinPicker(get());
  const conv = openConversationNow();
  if (picker.kind !== "choosing" || !conv) return;
  const next = tree.addPin(conv, targetId, picker.source);
  set({ pinPicker: PIN_CLOSED });
  if (next === conv) return;
  writeConversation(conv.id, () => next);
  const number = tree.pathNumbers(next)[targetId] ?? "";
  showToast(number === "ROOT" ? "Pinned to ROOT" : `Pinned to branch ${number}`);
}

// ---------- project conversations ----------

export function selectProjectDialog(s: State): ProjectDialog {
  const d = s.projectDialog;
  return d.kind !== "closed" && d.conversationId === s.openId ? d : PROJECT_CLOSED;
}

// The models that answer project conversations: those of every agent that is set up (opencode,
// Claude Code), the demo models in demo mode (recorded agent answers), none otherwise.
export function selectAgentModels(s: State): ModelInfo[] {
  if (s.health.kind !== "ready") return [];
  const agents = s.health.health.agents;
  if (agents?.opencode.kind === "demo") return s.health.health.models;
  const ids = [agents?.opencode, agents?.["claude-code"]].flatMap((target) => (target?.kind === "ready" ? target.models : []));
  return s.health.health.models.filter((m) => ids.includes(m.id));
}

// The agent that answers with a model: Claude Code for its models, opencode for every other.
export function agentOfModel(model: string | null): ProjectAgent {
  return model?.startsWith("claude-code:") ? "claude-code" : "opencode";
}

// The model a project conversation's turn uses: its own when the agent offers it, then the current
// choice when the agent offers that, then the agent's first model; null when there is no agent.
function agentModel(preferred: string | null): string | null {
  return agentModelIn(get(), preferred);
}

function agentModelIn(s: State, preferred: string | null): string | null {
  const ids = selectAgentModels(s).map((m) => m.id);
  const choice = s.modelChoice.kind === "chosen" ? s.modelChoice.id : s.modelChoice.kind === "several" ? (s.modelChoice.ids[0] ?? null) : null;
  return preferred !== null && ids.includes(preferred) ? preferred : choice !== null && ids.includes(choice) ? choice : (ids[0] ?? null);
}

// The agent the next message of a project conversation goes to (by the model it will use).
export function selectNextAgent(s: State): ProjectAgent {
  return agentOfModel(agentModelIn(s, null));
}

function noAgentReason(): string {
  const health = get().health;
  const target = health.kind === "ready" ? health.health.agents?.opencode : undefined;
  const claude = health.kind === "ready" ? health.health.agents?.["claude-code"] : undefined;
  const reasons = [target, claude].flatMap((t) => (t?.kind === "not_configured" ? [t.reason] : []));
  return reasons.length > 0 ? `No coding agent is set up for project conversations. ${reasons.join(" ")}` : "No coding agent is available for project conversations.";
}

// A turn of a project conversation: the agent answers in the project folder, in the session of the
// previous answered turn on the path (continued or forked on the server, see server/agent.ts). Tool
// lines, the session and the usage are written into the turn as they arrive.
async function startAgentTurnStream(conversationId: string, turnId: string) {
  const model = agentModel(tree.findTurn(get().conversations[conversationId]!, turnId)?.turn.model ?? null);
  writeConversation(conversationId, (c) => tree.startAgentTurn(tree.setWaitingTurnModel(c, turnId, model), turnId, agentOfModel(model)));
  const conv = get().conversations[conversationId];
  const found = conv ? tree.findTurn(conv, turnId) : undefined;
  if (!conv?.project || !found) return;
  if (model === null) {
    writeConversation(conversationId, (c) => tree.failTurn(c, turnId, noAgentReason()), "now");
    return;
  }
  const target: ShownTarget = { kind: "turn", conversationId, turnId };
  const controller = new AbortController();
  streams.set(turnId, { target, controller });
  const request = { directory: conv.project.directory, model, title: tree.agentSessionTitle(conv, found.thread.id), ...tree.agentRequestParts(conv, turnId) };
  let end: StreamEnd = { kind: "interrupted" };
  const onEvent = (event: AgentStreamEvent) => {
    switch (event.type) {
      case "text":
        queueText(target, event.text);
        break;
      case "session":
        writeConversation(conversationId, (c) => tree.setAgentSession(c, turnId, event.sessionId, event.userMessageId, event.origin), "now");
        break;
      case "tool":
        flushText();
        writeConversation(conversationId, (c) => tree.setAgentTool(c, turnId, event.line), "stream");
        break;
      case "done":
        end = event.outcome === "cut_off" ? { kind: "truncated", usage: event.usage } : { kind: "complete", usage: event.usage };
        break;
      case "error":
        end = { kind: "failed", reason: event.message };
        break;
    }
  };
  try {
    await api.streamAgentAnswer(request, controller.signal, onEvent);
  } catch (err) {
    end = controller.signal.aborted ? { kind: "stopped" } : { kind: "failed", reason: err instanceof Error ? `Could not get an answer: ${err.message}` : "Could not get an answer" };
  }
  streams.delete(turnId);
  flushText();
  writeConversation(conversationId, (c) => endTurn(c, turnId, end), "now");
  requestTitle(conversationId, turnId);
}

// closed -> editing, for the open conversation, with its folder or the last typed one.
export function openProjectDialog() {
  const conv = openConversationNow();
  if (!conv) return;
  set({ projectDialog: { kind: "editing", conversationId: conv.id, directory: conv.project?.directory ?? get().handoffDirectory } });
}

export function closeProjectDialog() {
  if (get().projectDialog.kind !== "checking") set({ projectDialog: PROJECT_CLOSED });
}

// editing | failed -> editing with the new text.
export function setProjectDirectory(directory: string) {
  const d = get().projectDialog;
  if (d.kind === "editing" || d.kind === "failed") set({ projectDialog: { kind: "editing", conversationId: d.conversationId, directory } });
}

// editing | failed -> checking -> closed (tied) | failed.
export async function tieProject() {
  const d = get().projectDialog;
  if (d.kind !== "editing" && d.kind !== "failed") return;
  const { conversationId, directory } = d;
  set({ projectDialog: { kind: "checking", conversationId, directory } });
  let next: ProjectDialog = PROJECT_CLOSED;
  try {
    const checked = await api.checkProject(directory);
    const conv = get().conversations[conversationId];
    const allowed = conv ? tree.projectChangeAllowed(conv) : { ok: false as const, reason: "The conversation is gone." };
    if (conv && (allowed.ok || conv.project?.directory === checked.directory)) {
      writeConversation(conversationId, (c) => tree.setProject(c, { directory: checked.directory, agent: agentOfModel(agentModel(null)) }), "now");
      setHandoffDirectory(checked.directory);
    } else {
      next = { kind: "failed", conversationId, directory, reason: allowed.ok ? "The conversation is gone." : allowed.reason };
    }
  } catch (err) {
    next = { kind: "failed", conversationId, directory, reason: err instanceof Error ? err.message : "The folder could not be checked." };
  }
  if (get().projectDialog.kind === "checking") set({ projectDialog: next });
}

// tied -> none: new messages go to the chosen model again. Answered turns keep their agent record.
export function untieProject() {
  const d = get().projectDialog;
  if (d.kind === "closed" || d.kind === "checking") return;
  writeConversation(d.conversationId, (c) => tree.setProject(c, null), "now");
  set({ projectDialog: PROJECT_CLOSED });
}

// From the Output tab: the hand-off dialog opens at once with the output included, so the plan can
// go to a working session without picking cards first.
export function startWorkFromOutput() {
  const conv = openConversationNow();
  if (!conv) return;
  const pick: tree.HandoffPick = { threadIds: [], includeOutput: true, instruction: "", constraints: "", cardTurns: "path" };
  set({ handoff: { kind: tree.handoffDocument(conv, pick).kind === "ready" ? "composing" : "selecting", conversationId: conv.id, pick } });
}
