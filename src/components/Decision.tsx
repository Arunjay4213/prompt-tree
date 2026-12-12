// Branch states: the quiet mark and the menu on a card, and the switch with the reason in the
// thread header. The state itself is BranchDecision (shared/api.ts); the transitions are
// chooseBranch, rejectBranch, reopenBranch and setDecisionReason (tree.ts, store.ts).

import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Check, Flag, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import type { BranchDecision } from "../../shared/api";
import { chooseBranch, layoutFor, rejectBranch, reopenBranch, selectThread, setDecisionReason } from "../store";
import { ICON, LabelSm, Tip } from "./ui";
import { MENU_CONTENT, MenuItem } from "./Menu";

// A request to put the focus in the reason box of a thread header, made after a state is set from
// a card. The tick makes a repeated request a new one.
type ReasonFocus = { kind: "none" } | { kind: "asked"; threadId: string; tick: number };
const useReasonFocus = create<{ focus: ReasonFocus }>(() => ({ focus: { kind: "none" } }));

function askForReason(threadId: string) {
  const tick = useReasonFocus.getState().focus.kind === "asked" ? Date.now() : 1;
  useReasonFocus.setState({ focus: { kind: "asked", threadId, tick } });
}

const STATE_TEXT = { chosen: "Chosen", rejected: "Rejected" } as const;

// The quiet mark after a card's title: a small check or cross and CHOSEN or REJECTED. Its tooltip
// holds the reason.
export function DecisionMark({ decision }: { decision: BranchDecision }) {
  if (decision.kind === "open") return null;
  const Icon = decision.kind === "chosen" ? Check : X;
  return (
    <Tip content={decision.reason !== "" ? decision.reason : `${STATE_TEXT[decision.kind]}, no reason given`}>
      <span
        data-testid="card-decision"
        data-decision={decision.kind}
        tabIndex={-1}
        className={`flex shrink-0 items-center gap-1 ${decision.kind === "chosen" ? "text-fg" : "text-muted"}`}
      >
        <Icon size={12} strokeWidth={2} aria-hidden />
        <LabelSm className={decision.kind === "chosen" ? "text-fg" : "text-muted"}>{STATE_TEXT[decision.kind]}</LabelSm>
      </span>
    </Tip>
  );
}

// The card's state menu: a flag button in the header (shown on hover, or while a state is set),
// with Mark as chosen, Mark as rejected and Reopen. Choosing a state from the card opens the card in
// the panel with the focus in its reason box (wide layout), so a reason is one more step away.
export function DecisionMenu({ threadId, decision, disabledReason }: { threadId: string; decision: BranchDecision; disabledReason: string | null }) {
  // Whether the closing menu hands the focus to the reason box instead of back to its button.
  const focusReason = useRef(false);
  const set = (next: "chosen" | "rejected" | "open") => {
    focusReason.current = false;
    if (next === "chosen") chooseBranch(threadId);
    else if (next === "rejected") rejectBranch(threadId);
    else reopenBranch(threadId);
    if (next !== "open" && layoutFor(window.innerWidth) === "wide") {
      selectThread(threadId);
      focusReason.current = true;
    }
  };
  if (disabledReason !== null) return null;
  return (
    <DropdownMenu.Root>
      <Tip content="Mark as chosen or rejected">
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            aria-label="Mark as chosen or rejected"
            data-testid="card-decision-menu"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            className={`nopan icon-btn pt-decision-btn data-[state=open]:bg-surface data-[state=open]:text-fg ${decision.kind !== "open" ? "pt-decision-set" : ""}`}
          >
            <Flag {...ICON} />
          </button>
        </DropdownMenu.Trigger>
      </Tip>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={6}
          collisionPadding={8} className={MENU_CONTENT}
          onClick={(e) => e.stopPropagation()}
          onCloseAutoFocus={(e) => {
            if (!focusReason.current) return;
            e.preventDefault();
            focusReason.current = false;
            askForReason(threadId);
          }}
        >
          <MenuItem
            label="Mark as chosen"
            description={decision.kind === "chosen" ? "This branch is already chosen." : "This is the way to go. It goes into the decision record."}
            disabledReason={decision.kind === "chosen" ? "This branch is already chosen." : null}
            testId="decision-choose"
            onSelect={() => set("chosen")}
          />
          <MenuItem
            label="Mark as rejected"
            description={decision.kind === "rejected" ? "This branch is already rejected." : "Ruled out. The card fades but stays, and a hand-off says not to bring it back."}
            disabledReason={decision.kind === "rejected" ? "This branch is already rejected." : null}
            testId="decision-reject"
            onSelect={() => set("rejected")}
          />
          <MenuItem
            label="Reopen"
            description="Not decided yet. The reason is removed."
            disabledReason={decision.kind === "open" ? "This branch is open already." : null}
            testId="decision-reopen"
            onSelect={() => set("open")}
          />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

const OPTIONS: { value: BranchDecision["kind"]; label: string; tip: string }[] = [
  { value: "open", label: "Open", tip: "Not decided yet." },
  { value: "chosen", label: "Chosen", tip: "This is the way to go." },
  { value: "rejected", label: "Rejected", tip: "Ruled out. The card fades but stays." },
];

// The thread header's state switch (Open, Chosen, Rejected), one click each.
export function DecisionSwitch({ threadId, decision }: { threadId: string; decision: BranchDecision }) {
  return (
    <div role="radiogroup" aria-label="Branch state" data-testid="decision-switch" className="flex w-fit shrink-0 items-center rounded-cell border border-line p-[2px]">
      {OPTIONS.map((o) => (
        <Tip key={o.value} content={o.tip}>
          <button
            type="button"
            role="radio"
            aria-checked={decision.kind === o.value}
            data-testid={`decision-${o.value}`}
            onClick={() => {
              if (o.value === "chosen") chooseBranch(threadId);
              else if (o.value === "rejected") rejectBranch(threadId);
              else reopenBranch(threadId);
            }}
            className={`h-[26px] rounded-[4px] px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors ${
              decision.kind === o.value ? "bg-fg text-bg" : "text-muted hover:text-fg"
            }`}
          >
            {o.label}
          </button>
        </Tip>
      ))}
    </div>
  );
}

// The one-line reason of a chosen or rejected branch. Enter or leaving the box saves; Escape puts
// back the saved reason.
export function ReasonField({ threadId, decision }: { threadId: string; decision: Exclude<BranchDecision, { kind: "open" }> }) {
  const [draft, setDraft] = useState(decision.reason);
  const input = useRef<HTMLInputElement>(null);
  const focus = useReasonFocus((s) => s.focus);
  useEffect(() => setDraft(decision.reason), [decision.reason]);
  useEffect(() => {
    if (focus.kind !== "asked" || focus.threadId !== threadId) return;
    // The request is answered inside the timer: clearing it at once would re-run this effect and
    // cancel the timer before it fires.
    const timer = setTimeout(() => {
      input.current?.focus();
      useReasonFocus.setState({ focus: { kind: "none" } });
    }, 50);
    return () => clearTimeout(timer);
  }, [focus, threadId]);
  const save = () => {
    if (draft.trim() !== decision.reason) setDecisionReason(threadId, draft);
  };
  return (
    <input
      ref={input}
      data-testid="decision-reason"
      value={draft}
      maxLength={200}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          save();
          e.currentTarget.blur();
        }
        if (e.key === "Escape") {
          setDraft(decision.reason);
          e.currentTarget.blur();
        }
      }}
      aria-label={decision.kind === "chosen" ? "Why this was chosen" : "Why this was rejected"}
      placeholder={decision.kind === "chosen" ? "Why chosen? Optional, one line" : "Why rejected? Optional, one line"}
      className="block h-[32px] w-full min-w-0 rounded-cell border border-line bg-bg px-2.5 text-[13.5px] text-fg outline-none transition-colors placeholder:text-muted focus:border-fg"
    />
  );
}
