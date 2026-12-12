// The agent brings you in: the bar above the canvas for an exploration a coding agent opened, and
// the "Send back to agent" dialog. The flow's states are in src/explorations.ts; the text that is sent
// comes from tree.explorationSendText, so the preview is exactly what the agent receives.

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Conversation, Exploration } from "../../shared/api";
import {
  canSendBack,
  closeSendBack,
  endByPerson,
  explorationFor,
  explorationView,
  openSendBack,
  selectSendBack,
  sendBack,
  setSendBackNote,
  togglePickedForSend,
  useExplorations,
  type ConversationAsk,
  type ExplorationView,
  type SendBackFlow,
} from "../explorations";
import { selectOpenConversation, useStore } from "../store";
import { relativeTime } from "../text";
import * as tree from "../tree";
import { Button, CheckRow, Label, LabelSm, LiveDot } from "./ui";

// Re-render every 15 seconds so "2m ago" stays true.
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

// The agent's own name, or "your coding agent" when it did not say (capitalised at a sentence start).
function agentName(e: Exploration, start = false): string {
  return e.client ?? (start ? "Your coding agent" : "your coding agent");
}

// One plain sentence about the agent and the last decision sent.
function statusLine(e: Exploration, v: ExplorationView, now: number, nothingMarked: boolean): string {
  const who = agentName(e, true);
  const hint = nothingMarked ? " Mark options chosen or rejected on their cards, then send it back." : "";
  switch (v.kind) {
    case "waiting":
      return `${who} is waiting for your decision.${hint}`;
    case "not_started":
      return `${who} has not started waiting yet. What you send is kept until it does.${hint}`;
    case "left":
      return `${who} was waiting and left ${relativeTime(v.at, now)}. What you send is kept for its next wait.`;
    case "delivering":
      return `Sent ${relativeTime(v.sentAt, now)}. Delivering to the waiting agent.`;
    case "kept":
      return `Sent ${relativeTime(v.sentAt, now)}. No agent is waiting, so it is kept and delivered to the next waiting call.`;
    case "seen":
      return `Sent ${relativeTime(v.sentAt, now)}, seen by ${agentName(e)} ${relativeTime(v.seenAt, now)}.${v.waitingAgain ? ` ${who} is waiting again.` : ""}`;
    case "ended": {
      const by = v.by === "person" ? "you" : agentName(e);
      return `Ended by ${by} ${relativeTime(v.at, now)}.${v.note ? ` "${v.note}"` : ""}`;
    }
  }
}

function headLabel(e: Exploration, v: ExplorationView): string {
  if (v.kind === "ended") return "Exploration ended";
  if (v.kind === "seen" && !v.waitingAgain) return `Decision sent to ${agentName(e)}`;
  return `Decision for ${agentName(e)}`;
}

// Shown under the top bar while the open conversation holds an exploration (laid out like the
// conflict bar: one row when the column is wide, the buttons on a second row when it is narrow).
export function ExplorationBar() {
  const conv = useStore(selectOpenConversation);
  const selectedId = useStore((s) => s.selectedThreadId);
  const byId = useExplorations((s) => s.byId);
  const end = useExplorations((s) => s.end);
  const now = useNow();
  if (!conv) return null;
  const e = explorationFor(byId, conv, selectedId);
  if (!e) return null;
  const v = explorationView(e);
  const live = v.kind === "waiting" || v.kind === "delivering" || (v.kind === "seen" && v.waitingAgain);
  const record = tree.explorationRecord(conv, e.cardId);
  const nothingMarked = record.decided.length === 0 && record.rejected.length === 0;
  const ending = end.kind === "ending" && end.explorationId === e.id;
  return (
    <div
      data-testid="exploration-bar"
      data-view={v.kind}
      className={`@container shrink-0 border-b bg-bg ${live ? "border-accent" : "border-line"}`}
    >
      <div className="flex flex-col gap-2 px-4 py-2.5 @min-[700px]:flex-row @min-[700px]:items-center @min-[700px]:gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span className="mt-[5px] flex shrink-0">{live ? <LiveDot /> : <span className={`dot ${v.kind === "ended" ? "bg-line" : "bg-muted"}`} aria-hidden />}</span>
          <div className="min-w-0">
            <LabelSm className="block text-muted">{headLabel(e, v)}</LabelSm>
            <p className="line-clamp-2 text-[13.5px] leading-[1.4] font-medium text-pretty text-fg" data-testid="exploration-question">
              {e.question}
            </p>
            <p className="mt-0.5 text-[13px] leading-[1.45] text-pretty text-muted" data-testid="exploration-status" aria-live="polite">
              {statusLine(e, v, now, nothingMarked)}
            </p>
          </div>
        </div>
        {e.status.kind === "open" && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 pl-[18px] @min-[700px]:pl-0">
            <Button
              size="sm"
              data-testid="exploration-end"
              tip="Close this exploration. A waiting agent is told to stop waiting."
              disabledReason={ending ? "Ending..." : null}
              onClick={() => void endByPerson(e.id)}
            >
              End
            </Button>
            {canSendBack(e) && (
              <Button size="sm" variant="primary" data-testid="exploration-send" onClick={() => openSendBack(e.id)}>
                Send back to agent
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- the dialog ----------

export function SendBackDialog() {
  const flow = useExplorations(selectSendBack);
  const conv = useStore(selectOpenConversation);
  const e = useExplorations((s) => (flow.kind === "closed" ? undefined : s.byId[flow.explorationId]));
  const open = flow.kind !== "closed" && conv !== undefined && e !== undefined && e.conversationId === conv.id;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && flow.kind !== "sending" && closeSendBack()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 grid items-start justify-items-center overflow-y-auto bg-overlay p-4 sm:px-6 sm:pt-[6vh]">
          <Dialog.Content
            data-testid="send-back-dialog"
            className="dialog-content ticks w-full max-w-[640px] rounded-panel border border-fg bg-bg p-5 outline-none sm:p-6"
          >
            {open && <Compose conv={conv} e={e} flow={flow} />}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Compose({ conv, e, flow }: { conv: Conversation; e: Exploration; flow: Exclude<SendBackFlow, { kind: "closed" }> }) {
  const text = useMemo(() => tree.explorationSendText(conv, e.cardId, flow.note, flow.pickedIds), [conv, e.cardId, flow.note, flow.pickedIds]);
  const record = tree.explorationRecord(conv, e.cardId);
  const numbers = tree.pathNumbers(conv);
  const cards = tree.branchCards(conv, e.cardId).filter((id) => (tree.findThread(conv, id)?.turns.length ?? 0) > 0);
  const empty = record.decided.length === 0 && record.rejected.length === 0 && flow.note.trim() === "" && flow.pickedIds.length === 0;
  const blocked = empty ? "Mark an option chosen or rejected, or write a note" : flow.kind === "sending" ? "Sending..." : null;
  const waiting = e.presence.kind === "waiting";
  const who = agentName(e, true);
  return (
    <>
      <Dialog.Title className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">Send back to agent</Dialog.Title>
      <Dialog.Description className="mt-1 text-[14px] leading-[1.5] text-pretty text-muted">
        {who} gets exactly the text below: what you chose and rejected with your reasons, what is still open, your note, and the cards you pick.
      </Dialog.Description>

      <section className="mt-5">
        <Label>Note</Label>
        <NoteBox value={flow.note} onChange={setSendBackNote} />
      </section>

      {cards.length > 0 && (
        <section className="mt-4">
          <Label>Include cards in full (optional)</Label>
          {/* A big exploration lists many cards; they scroll inside their own box so the preview stays in view. */}
          <div className="scroll-y mt-2 flex max-h-[172px] flex-col overflow-y-auto rounded-cell border border-line-soft px-1 py-1">
            {cards.map((id) => {
              const thread = tree.findThread(conv, id)!;
              return (
                <CheckRow key={id} checked={flow.pickedIds.includes(id)} onChange={() => togglePickedForSend(id)} data-testid="send-back-card">
                  <span className="num text-muted">{numbers[id] === "ROOT" ? "ROOT" : numbers[id]}</span> {tree.threadTitle(thread)}
                </CheckRow>
              );
            })}
          </div>
        </section>
      )}

      <section className="mt-5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <Label>What is sent</Label>
          <span className="label-sm num text-muted">
            {text.length.toLocaleString("en-US")} characters · about {tree.roughTokens(text).toLocaleString("en-US")} tokens
          </span>
        </div>
        <pre
          data-testid="send-back-preview"
          className="scroll-y mt-2 max-h-[220px] overflow-x-hidden rounded-cell border border-line-soft bg-surface px-3 py-2.5 font-mono text-[12px] leading-[1.55] break-words whitespace-pre-wrap text-fg"
        >
          {text}
        </pre>
      </section>

      {flow.kind === "failed" && (
        <div role="alert" className="mt-4 rounded-cell border border-fail px-3 py-2.5">
          <LabelSm className="block text-fail">Not sent</LabelSm>
          <p className="text-[13.5px] leading-[1.45] text-fg">{flow.reason}</p>
        </div>
      )}

      <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-[13px] leading-[1.45] text-pretty text-muted" data-testid="send-back-presence">
          {waiting ? `${who} is waiting and gets it at once.` : `No agent is waiting right now. It is kept and delivered to the next waiting call.`}
        </p>
        <div className="flex shrink-0 justify-end gap-2">
          <Button onClick={closeSendBack} disabledReason={flow.kind === "sending" ? "Sending..." : null}>
            Cancel
          </Button>
          <Button variant="primary" data-testid="send-back-confirm" disabledReason={blocked} onClick={() => void sendBack(text)}>
            {flow.kind === "failed" ? "Try again" : "Send back to agent"}
          </Button>
        </div>
      </div>
    </>
  );
}

function NoteBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
    el.style.overflowY = el.scrollHeight + 2 > 160 ? "auto" : "hidden";
  }, [value]);
  return (
    <div className="mt-2 rounded-cell border border-line transition-colors focus-within:border-fg">
      <textarea
        ref={ref}
        data-testid="send-back-note"
        value={value}
        onChange={(ev) => onChange(ev.target.value)}
        rows={2}
        aria-label="Note for the agent"
        placeholder="Optional: anything the agent should know. For example: keep the old API working until March."
        className="block min-h-[64px] w-full resize-none bg-transparent px-3 py-2.5 text-[15px] leading-[1.5] text-fg outline-none placeholder:text-muted"
      />
    </div>
  );
}

// ---------- the sidebar ----------

// Before a conversation's time in the sidebar: an agent waits on it now (accent dot), or one of its
// explorations is still unanswered.
export function AskMark({ ask }: { ask: ConversationAsk }) {
  if (ask === "none") return null;
  return (
    <span className="flex shrink-0 items-center gap-2 whitespace-nowrap text-fg" data-testid="row-ask" data-ask={ask}>
      <span className={`dot ${ask === "waiting" ? "bg-accent" : "bg-muted"}`} aria-hidden />
      {ask === "waiting" ? "Agent waiting" : "Your decision"}
    </span>
  );
}
