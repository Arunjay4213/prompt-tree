// The context view of one card: exactly what the next message from it sends, item by item, built
// by tree.contextPlan (the same function that builds every request). From here a turn can be left
// out and brought back, a pin removed, the conversation's goal set, and a clean branch started
// from a summary of the path.

import * as Dialog from "@radix-ui/react-dialog";
import { ArrowLeft, RotateCcw, ScrollText, Square } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Conversation } from "../../../shared/api";
import {
  backToContext,
  closeContextView,
  goToThread,
  openSummary,
  removePin,
  selectContextPanel,
  selectModels,
  selectOpenConversation,
  setGoal,
  setSummaryText,
  setTurnLeftOut,
  startSummaryBranch,
  useStore,
  writeSummary,
  type ContextPanel,
} from "../../store";
import { modelName, plainPreview, plural, promptPreview } from "../../text";
import * as tree from "../../tree";
import { Markdown } from "../Markdown";
import { Button, Label, LabelSm, LiveDot, Tag } from "../ui";

// "about 1,240 tokens"
export function aboutTokens(tokens: number): string {
  return `about ${tokens.toLocaleString("en-US")} ${tokens === 1 ? "token" : "tokens"}`;
}

export function ContextDialog() {
  const panel = useStore(selectContextPanel);
  const conv = useStore(selectOpenConversation);
  const thread = conv && panel.kind !== "closed" ? tree.findThread(conv, panel.threadId) : undefined;
  const open = panel.kind !== "closed" && conv !== undefined && thread !== undefined;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && closeContextView()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 grid grid-cols-1 items-start justify-items-center overflow-y-auto bg-overlay p-4 sm:px-6 sm:pt-[6vh]">
          <Dialog.Content
            data-testid="context-dialog"
            data-panel={panel.kind}
            aria-describedby={undefined}
            className="dialog-content ticks w-full max-w-[640px] rounded-panel border border-fg bg-bg p-5 outline-none sm:p-6"
          >
            {open && panel.kind === "context" && <ContextList conv={conv} threadId={panel.threadId} />}
            {open && panel.kind !== "context" && <SummaryFlow conv={conv} panel={panel} />}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ---------- the context list ----------

function ContextList({ conv, threadId }: { conv: Conversation; threadId: string }) {
  const thread = tree.findThread(conv, threadId)!;
  const plan = useMemo(() => tree.contextPlan(conv, threadId, thread.turns.length), [conv, threadId, thread.turns.length]);
  const numbers = useMemo(() => tree.pathNumbers(conv), [conv]);
  const turns = plan.items.filter((i): i is Extract<tree.ContextItem, { kind: "turn" }> => i.kind === "turn");
  const pins = plan.items.filter((i): i is Extract<tree.ContextItem, { kind: "pin" }> => i.kind === "pin");
  const summary = plan.items.find((i): i is Extract<tree.ContextItem, { kind: "summary" }> => i.kind === "summary");
  const goal = plan.items.find((i): i is Extract<tree.ContextItem, { kind: "goal" }> => i.kind === "goal");
  const sent = turns.filter((t) => t.state === "sent").length;
  const summaryAllowed = tree.summaryAllowed(conv, threadId);
  const long = plan.tokens >= tree.LONG_CONTEXT_TOKENS;
  // A project conversation: the agent's session already holds the path; only the goal, the summary
  // and the pins go with the new message.
  const agent = conv.project !== undefined;
  const sentNow = plan.system ? tree.roughTokens(plan.system) : 0;

  return (
    <>
      <Dialog.Title className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">What the next message sends</Dialog.Title>
      <p className="mt-1 text-[14px] leading-[1.5] text-pretty text-muted">
        <LabelSm className="num mr-2 text-fg">{numbers[threadId]}</LabelSm>
        {agent ? (
          <>
            {tree.threadTitle(thread)}. A coding agent answers this card. Its session in opencode already holds the path below and the files it read. Your next
            message goes to that session, with the goal, a summary start and the pins sent along with it, clearly marked.
          </>
        ) : (
          <>{tree.threadTitle(thread)}. Everything below goes to the model, in this order, with your next message from this card.</>
        )}
      </p>

      {long && (
        <div data-testid="context-long" className="mt-4 rounded-cell bg-surface px-4 py-3 text-[13.5px] leading-[1.5] text-pretty text-fg">
          This path is long: {aboutTokens(plan.tokens)}. Past about {tree.LONG_CONTEXT_TOKENS.toLocaleString("en-US")} tokens, most models answer noticeably worse.
          A clean branch from a summary starts fresh with what matters.
        </div>
      )}

      <GoalSection key={conv.id} goal={conv.goal ?? ""} tokens={goal?.tokens ?? 0} />

      {summary && (
        <section className="mt-5" data-testid="context-summary">
          <div className="flex items-center justify-between gap-4">
            <Label>Starts from a summary</Label>
            <LabelSm className="num text-muted">{Math.round(summary.tokens).toLocaleString("en-US")}</LabelSm>
          </div>
          <div className="clip-markdown scroll-y mt-2 max-h-[180px] rounded-cell border border-line-soft px-3 py-2.5 text-fg">
            <Markdown text={summary.text} />
          </div>
          {summary.summarised && (
            <button
              type="button"
              className="-ml-2 mt-1 flex h-[30px] items-center rounded-cell px-2 text-[13px] font-medium text-muted transition-colors hover:bg-surface hover:text-fg"
              onClick={() => {
                closeContextView();
                goToThread(summary.summarised!.threadId);
              }}
            >
              Open the card it summarises ({numbers[summary.summarised.threadId] ?? "?"})
            </button>
          )}
        </section>
      )}

      {pins.length > 0 && (
        <section className="mt-5" data-testid="context-pins">
          <div className="flex items-center justify-between gap-4">
            <Label>Pinned from other branches</Label>
            <LabelSm className="shrink-0 text-muted">Tokens</LabelSm>
          </div>
          <ul className="mt-2 border-y border-line-soft">
            {pins.map((item) => (
              <li key={item.pin.id} data-testid="context-pin" className="border-b border-line-soft py-2.5 last:border-b-0">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-[1.4] font-medium [overflow-wrap:anywhere] text-fg">From {item.from}</span>
                  <Tag className="shrink-0">{item.pin.kind === "answer" ? "Answer" : "Excerpt"}</Tag>
                  <LabelSm className="num w-10 shrink-0 text-right text-muted">{item.state === "sent" ? item.tokens.toLocaleString("en-US") : "0"}</LabelSm>
                  <Button size="sm" variant="ghost" data-testid="context-pin-remove" className="-mr-2 shrink-0" onClick={() => removePin(threadId, item.pin.id)}>
                    Remove
                  </Button>
                </div>
                <p className="mt-1 line-clamp-2 text-[13px] leading-[1.45] text-muted">
                  {item.state === "sent" ? plainPreview(item.text) : "The answer this pointed to was deleted or has no text, so nothing is sent."}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="mt-5" data-testid="context-path">
        <div className="flex items-center justify-between gap-4">
          <Label>{agent ? "In the agent's session" : summary ? "Messages after the summary" : "Path from the first question"}</Label>
          <LabelSm className="shrink-0 text-muted">Tokens</LabelSm>
        </div>
        {turns.length === 0 ? (
          <p className="mt-2 text-[13.5px] leading-[1.5] text-muted">No messages yet. The next message starts this card.</p>
        ) : (
          <ul className="mt-2 border-y border-line-soft">
            {turns.map((item, i) => {
              const newCard = i === 0 || turns[i - 1]!.thread.id !== item.thread.id;
              return (
                <li key={item.turn.id}>
                  {newCard && (
                    <div className={`flex h-9 min-w-0 items-center gap-2 ${i > 0 ? "border-t border-line-soft" : ""}`}>
                      <LabelSm className="num shrink-0 text-fg">{numbers[item.thread.id]}</LabelSm>
                      <span className="min-w-0 truncate text-[13px] font-medium text-fg">{tree.threadTitle(item.thread)}</span>
                      {item.thread.id === threadId && <span className="shrink-0 text-[13px] text-muted">This card</span>}
                    </div>
                  )}
                  <TurnRow threadId={threadId} item={item} agent={agent} />
                </li>
              );
            })}
          </ul>
        )}
        {agent && turns.length > 0 && (
          <p data-testid="context-agent-note" className="mt-2 text-[13px] leading-[1.5] text-pretty text-muted">
            Leaving a message out is not offered here: the agent's session holds the whole path and cannot forget part of it. To ask without a later message,
            branch from the message before it.
          </p>
        )}
      </section>

      <div className="mt-4 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p data-testid="context-total" className="text-[14px] leading-[1.5] font-medium text-fg">
          {agent ? `Sent now: ${sentNow > 0 ? `${aboutTokens(sentNow)} of goal, summary and pins, plus ` : ""}your new message` : `Total ${aboutTokens(plan.tokens)}, plus your new message`}
        </p>
        {turns.length > 0 && !agent && (
          <span className="text-[13px] text-muted">
            {plural(sent, "message")} of {turns.length} sent{pins.length > 0 ? `, ${plural(pins.length, "pin")}` : ""}
          </span>
        )}
      </div>
      <p className="mt-1 text-[12.5px] leading-[1.45] text-muted">
        {agent ? `The model also reads the session: the path, ${aboutTokens(plan.tokens - sentNow)}, and the files the agent read. ` : ""}Token counts are estimates: about four
        characters per token.
      </p>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
        <Button
          icon={ScrollText}
          data-testid="context-summary-start"
          tip="Asks the model for a summary of this path, which you can edit, then starts a new branch from it."
          disabledReason={summaryAllowed.ok ? null : summaryAllowed.reason}
          onClick={() => openSummary(threadId)}
        >
          Clean branch from a summary
        </Button>
        <Dialog.Close asChild>
          <Button variant="primary" data-testid="context-done">
            Done
          </Button>
        </Dialog.Close>
      </div>
    </>
  );
}

function TurnRow({ threadId, item, agent }: { threadId: string; item: Extract<tree.ContextItem, { kind: "turn" }>; agent: boolean }) {
  const leftOut = item.state === "left_out";
  const noAnswer = item.state === "no_answer";
  return (
    <div data-testid="context-turn" data-state={item.state} className="flex min-w-0 items-start gap-2 py-2 sm:gap-3">
      <LabelSm className={`num w-6 shrink-0 pt-[3px] ${leftOut || noAnswer ? "" : "text-fg"}`}>{String(item.index + 1).padStart(2, "0")}</LabelSm>
      <div className="min-w-0 flex-1">
        <p className={`truncate text-[13.5px] leading-[1.45] font-medium ${leftOut || noAnswer ? "text-muted line-through decoration-line" : "text-fg"}`}>
          {promptPreview(item.turn.prompt)}
        </p>
        {noAnswer ? (
          <LabelSm className="text-muted">No answer, not sent</LabelSm>
        ) : leftOut ? (
          <LabelSm className="text-muted">Left out</LabelSm>
        ) : (
          <p className="truncate text-[13px] leading-[1.45] text-muted">{plainPreview(item.turn.answer)}</p>
        )}
      </div>
      <LabelSm className="num w-10 shrink-0 pt-[3px] text-right text-muted">{noAnswer ? "0" : leftOut ? "0" : item.tokens.toLocaleString("en-US")}</LabelSm>
      {agent ? null : noAnswer ? (
        <span className="w-[88px] shrink-0" aria-hidden />
      ) : (
        <Button
          size="sm"
          variant="ghost"
          data-testid="context-turn-toggle"
          className="-my-0.5 w-[88px] shrink-0 justify-center px-0"
          tip={leftOut ? "Sends this message again with the next message from this card." : "Leaves this question and answer out of the next messages from this card."}
          onClick={() => setTurnLeftOut(threadId, item.turn.id, !leftOut)}
        >
          {leftOut ? "Bring back" : "Leave out"}
        </Button>
      )}
    </div>
  );
}

// viewing: the goal (or the offer to set one). editing: a box with the draft.
type GoalEdit = { kind: "viewing" } | { kind: "editing"; draft: string };

function GoalSection({ goal, tokens }: { goal: string; tokens: number }) {
  const [edit, setEdit] = useState<GoalEdit>({ kind: "viewing" });
  const save = (draft: string) => {
    setGoal(draft);
    setEdit({ kind: "viewing" });
  };
  return (
    <section className="mt-5" data-testid="context-goal">
      <div className="flex items-center justify-between gap-4">
        <Label>Goal of this conversation</Label>
        {goal !== "" && edit.kind === "viewing" && <LabelSm className="num text-muted">{tokens.toLocaleString("en-US")}</LabelSm>}
      </div>
      {edit.kind === "editing" ? (
        <>
          <GrowingTextarea
            value={edit.draft}
            onChange={(draft) => setEdit({ kind: "editing", draft })}
            onSubmit={() => save(edit.draft)}
            label="Goal of this conversation"
            placeholder="What are you trying to decide or make, and what are the constraints? For example: Pick a search setup a two-person team can run for under $100 a month."
            testId="context-goal-input"
            maxHeight={160}
          />
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEdit({ kind: "viewing" })}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" data-testid="context-goal-save" onClick={() => save(edit.draft)}>
              Save goal
            </Button>
          </div>
        </>
      ) : goal === "" ? (
        <div className="mt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <p className="text-[13.5px] leading-[1.5] text-pretty text-muted">No goal set. A goal is sent with every branch's messages and with Combine.</p>
          <Button size="sm" data-testid="context-goal-set" onClick={() => setEdit({ kind: "editing", draft: "" })}>
            Set a goal
          </Button>
        </div>
      ) : (
        <div className="mt-1 flex items-start gap-3">
          <p data-testid="context-goal-text" className="min-w-0 flex-1 text-[14px] leading-[1.5] [overflow-wrap:anywhere] whitespace-pre-wrap text-fg">
            {goal}
          </p>
          <div className="-mr-2 flex shrink-0 items-center">
            <Button size="sm" variant="ghost" data-testid="context-goal-edit" onClick={() => setEdit({ kind: "editing", draft: goal })}>
              Edit
            </Button>
            <Button size="sm" variant="ghost" data-testid="context-goal-remove" tip="Removes the goal from every branch." onClick={() => setGoal("")}>
              Remove
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

// A bordered box that grows with its text up to `maxHeight`, like the Combine box.
// Ctrl+Enter (or Cmd+Enter) submits.
function GrowingTextarea({
  value,
  onChange,
  onSubmit,
  label,
  placeholder,
  testId,
  maxHeight,
  minHeight = 64,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  label: string;
  placeholder?: string;
  testId: string;
  maxHeight: number;
  minHeight?: number;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(Math.max(el.scrollHeight + 2, minHeight), maxHeight)}px`;
    el.style.overflowY = el.scrollHeight + 2 > maxHeight ? "auto" : "hidden";
  }, [value, maxHeight, minHeight]);
  return (
    <div className="mt-2 rounded-cell border border-line transition-colors focus-within:border-fg">
      <textarea
        ref={ref}
        autoFocus
        data-testid={testId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onSubmit();
          }
        }}
        rows={2}
        aria-label={label}
        placeholder={placeholder}
        className="block w-full resize-none bg-transparent px-3 py-2.5 text-[15px] leading-[1.5] text-fg outline-none placeholder:text-muted"
      />
    </div>
  );
}

// ---------- clean branch from a summary ----------

function SummaryFlow({ conv, panel }: { conv: Conversation; panel: Exclude<ContextPanel, { kind: "closed" } | { kind: "context" }> }) {
  const thread = tree.findThread(conv, panel.threadId)!;
  const numbers = tree.pathNumbers(conv);
  const models = useStore(selectModels);
  const chosen = useStore((s) => (s.modelChoice.kind === "chosen" ? s.modelChoice.id : null));
  const request = useMemo(() => tree.summaryRequest(conv, panel.threadId), [conv, panel.threadId]);
  const preview = `${request.system}\n\n${request.messages[0]?.content ?? ""}`;
  const sentTurns = tree.contextPlan(conv, panel.threadId, thread.turns.length).items.filter((i) => i.kind === "turn" && i.state === "sent").length;
  const allowed = tree.summaryAllowed(conv, panel.threadId);
  const model = chosen ? modelName(chosen) : models.length === 0 ? "no model" : "the chosen model";

  return (
    <>
      <Dialog.Title className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">Clean branch from a summary</Dialog.Title>
      <p className="mt-1 text-[14px] leading-[1.5] text-pretty text-muted">
        <LabelSm className="num mr-2 text-fg">{numbers[panel.threadId]}</LabelSm>
        The model summarises this path: what was asked, what was established, what is still open. You edit the summary, then a new branch starts from it
        instead of the whole path.
      </p>

      {panel.kind === "summary_confirm" && (
        <section className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <Label>What is sent</Label>
            <span className="label-sm num text-muted" data-testid="summary-size">
              {plural(sentTurns, "message")} · {aboutTokens(tree.roughTokens(preview))} · to {model}
            </span>
          </div>
          <pre
            data-testid="summary-preview"
            className="scroll-y mt-2 max-h-[200px] overflow-x-hidden rounded-cell border border-line-soft bg-surface px-3 py-2.5 font-mono text-[12px] leading-[1.55] break-words whitespace-pre-wrap text-fg"
          >
            {preview}
          </pre>
          <p className="mt-2 text-[13px] leading-[1.5] text-muted">This is one extra model request. Nothing changes until you start the branch.</p>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" icon={ArrowLeft} onClick={backToContext}>
              Back to context
            </Button>
            <Button variant="primary" data-testid="summary-write" disabledReason={allowed.ok ? null : allowed.reason} onClick={() => void writeSummary()}>
              Write summary
            </Button>
          </div>
        </section>
      )}

      {panel.kind === "summary_writing" && (
        <section className="mt-5">
          <LabelSm className="flex items-center gap-2 text-fg">
            <LiveDot />
            Writing
          </LabelSm>
          <div className="scroll-y mt-2 max-h-[320px] min-h-[120px] rounded-cell border border-line-soft px-3 py-2.5 text-[14px] leading-[1.55] [overflow-wrap:anywhere] whitespace-pre-wrap text-fg">
            {panel.text}
          </div>
          <div className="mt-5 flex justify-end">
            <Button icon={Square} data-testid="summary-stop" onClick={() => openSummary(panel.threadId)}>
              Stop
            </Button>
          </div>
        </section>
      )}

      {panel.kind === "summary_editing" && (
        <section className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <Label>Summary</Label>
            <span className="label-sm num text-muted">{aboutTokens(tree.roughTokens(panel.text))} instead of {aboutTokens(tree.contextTokens(conv, panel.threadId))}</span>
          </div>
          <GrowingTextarea
            value={panel.text}
            onChange={setSummaryText}
            onSubmit={startSummaryBranch}
            label="Summary"
            testId="summary-text"
            maxHeight={360}
            minHeight={200}
          />
          <p className="mt-2 text-[13px] leading-[1.5] text-muted">Edit anything. The new branch sends this text in place of the path, and links back to this card.</p>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" icon={RotateCcw} onClick={() => openSummary(panel.threadId)}>
              Write it again
            </Button>
            <Button
              variant="primary"
              data-testid="summary-branch"
              disabledReason={panel.text.trim() === "" ? "The summary is empty" : null}
              onClick={startSummaryBranch}
            >
              Start branch from summary
            </Button>
          </div>
        </section>
      )}

      {panel.kind === "summary_failed" && (
        <section className="mt-5">
          <div className="rounded-cell border border-fail px-4 py-3" role="alert">
            <LabelSm className="text-fail">Failed</LabelSm>
            <p className="mt-1 text-[14px] leading-[1.5] [overflow-wrap:anywhere] text-fg">{panel.reason}</p>
          </div>
          <div className="mt-5 flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" icon={ArrowLeft} onClick={backToContext}>
              Back to context
            </Button>
            <Button variant="primary" icon={RotateCcw} onClick={() => void writeSummary()}>
              Try again
            </Button>
          </div>
        </section>
      )}
    </>
  );
}
