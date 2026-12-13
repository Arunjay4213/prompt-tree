// The small context pieces that sit in other components: the entry to the context view in the
// thread header, the quiet marks on a card, the long-path note on a card, and the summary a
// clean branch starts from at the top of its thread.

import { EyeOff, Layers, Pin, ScrollText } from "lucide-react";
import { goToThread, openContextView, openSummary, selectOpenConversation, selectThread, useStore } from "../../store";
import * as tree from "../../tree";
import { Markdown } from "../Markdown";
import { LabelSm, Tip } from "../ui";

// "1.2k" for a compact count in a label.
function shortCount(tokens: number): string {
  return tokens < 1000 ? String(tokens) : `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
}

// In the thread header's first row, at the right: opens the context view of the card.
// `usage`: what the card's own answers used, added to the tooltip when known.
export function ContextButton({ threadId, usage = null }: { threadId: string; usage?: string | null }) {
  const tokens = useStore((s) => {
    const conv = selectOpenConversation(s);
    return conv ? tree.contextTokens(conv, threadId) : 0;
  });
  const long = tokens >= tree.LONG_CONTEXT_TOKENS;
  return (
    <Tip content={`What the next message sends: about ${tokens.toLocaleString("en-US")} tokens. Click to see and change it.${usage ? ` ${usage}` : ""}`}>
      <button
        type="button"
        data-testid="context-open"
        onClick={() => openContextView(threadId)}
        className="-mr-2 ml-auto flex h-[30px] shrink-0 items-center gap-2 rounded-cell px-2 text-[13px] font-medium text-muted transition-colors hover:bg-surface hover:text-fg"
      >
        <Layers size={15} strokeWidth={1.5} aria-hidden />
        Context
        <span className="label-sm num text-muted">
          ~{shortCount(tokens)}
          {long ? " · long" : ""}
        </span>
      </button>
    </Tip>
  );
}

// Quiet marks in a card's header when its context is not just its path: turns left out, pins,
// a start from a summary. One string from the store, so streaming text does not re-render them.
export function CardContextMarks({ threadId }: { threadId: string }) {
  const key = useStore((s) => {
    const conv = selectOpenConversation(s);
    const thread = conv && tree.findThread(conv, threadId);
    // Cheap test first: most cards have no context settings at all.
    if (!conv || !thread || (!thread.excluded?.length && !thread.pins?.length && thread.start?.kind !== "summary")) return "0|0|0";
    const marks = tree.contextMarks(conv, threadId);
    return `${marks.leftOut}|${marks.pinned}|${marks.summary ? 1 : 0}`;
  });
  const [leftOut, pinned, summary] = key.split("|").map(Number) as [number, number, number];
  if (leftOut === 0 && pinned === 0 && summary === 0) return null;
  return (
    <span className="flex shrink-0 items-center gap-2 text-muted" data-testid="card-context-marks">
      {summary > 0 && (
        <Tip content="Starts from a summary instead of the whole path">
          <span className="flex items-center" data-testid="card-mark-summary">
            <ScrollText size={13} strokeWidth={1.5} aria-label="Starts from a summary" />
          </span>
        </Tip>
      )}
      {leftOut > 0 && (
        <Tip content={`${leftOut} ${leftOut === 1 ? "message is" : "messages are"} left out of this card's context`}>
          <span className="flex items-center gap-1" data-testid="card-mark-left-out">
            <EyeOff size={13} strokeWidth={1.5} aria-label="Left out" />
            <LabelSm className="num text-muted">{leftOut}</LabelSm>
          </span>
        </Tip>
      )}
      {pinned > 0 && (
        <Tip content={`${pinned} pinned from other branches`}>
          <span className="flex items-center gap-1" data-testid="card-mark-pinned">
            <Pin size={13} strokeWidth={1.5} aria-label="Pinned" />
            <LabelSm className="num text-muted">{pinned}</LabelSm>
          </span>
        </Tip>
      )}
    </span>
  );
}

// At the bottom of a card whose context passed LONG_CONTEXT_TOKENS: a quiet note that offers a
// clean branch from a summary. Returns the token count in thousands, so it re-renders rarely.
export function LongPathNote({ threadId }: { threadId: string }) {
  const thousands = useStore((s) => {
    const conv = selectOpenConversation(s);
    const tokens = conv ? tree.contextTokens(conv, threadId) : 0;
    return tokens >= tree.LONG_CONTEXT_TOKENS ? Math.floor(tokens / 1000) : 0;
  });
  if (thousands === 0) return null;
  return (
    <div data-testid="card-long-note" className="flex items-center gap-2 border-t border-line-soft px-3 py-2">
      <p className="min-w-0 flex-1 text-[12.5px] leading-[1.4] text-muted">
        Long path, about {thousands}k tokens. Answers get worse past {tree.LONG_CONTEXT_TOKENS / 1000}k.
      </p>
      <button
        type="button"
        data-testid="card-long-summary"
        className="nopan -mr-1.5 flex h-[30px] shrink-0 items-center rounded-cell px-2 text-[13px] font-medium text-fg transition-colors hover:bg-surface"
        onClick={(e) => {
          e.stopPropagation();
          selectThread(threadId);
          openSummary(threadId);
        }}
      >
        Start clean
      </button>
    </div>
  );
}

// At the top of a card that starts from a summary, in the Thread tab: the summary it sends in place
// of the path, and a link to the card it summarises.
export function SummaryStart({ threadId }: { threadId: string }) {
  const facts = useStore((s) => {
    const conv = selectOpenConversation(s);
    const thread = conv && tree.findThread(conv, threadId);
    if (!conv || !thread || thread.start?.kind !== "summary") return null;
    return thread.start.text + "\u0000" + (thread.parent?.threadId ?? "") + "\u0000" + (thread.parent ? (tree.pathNumbers(conv)[thread.parent.threadId] ?? "") : "");
  });
  if (facts === null) return null;
  const [text, parentId, number] = facts.split("\u0000") as [string, string, string];
  return (
    <div data-testid="summary-start" className="mb-2 rounded-cell bg-surface px-4 py-3">
      <div className="flex min-w-0 items-center gap-2">
        <LabelSm className="min-w-0 flex-1 truncate text-muted">Starts from a summary</LabelSm>
        {parentId !== "" && (
          <button
            type="button"
            onClick={() => goToThread(parentId)}
            className="-mr-2 flex h-[30px] shrink-0 items-center rounded-cell px-2 text-[13px] font-medium text-muted transition-colors hover:bg-bg hover:text-fg"
          >
            Open the summarised card <span className="label-sm num ml-2 text-fg">{number}</span>
          </button>
        )}
      </div>
      <div className="clip-markdown mt-1">
        <Markdown text={text} />
      </div>
      <p className="mt-2 text-[13px] leading-[1.5] text-muted">This text is sent in place of the conversation above it. Nothing else from that path is sent.</p>
    </div>
  );
}
