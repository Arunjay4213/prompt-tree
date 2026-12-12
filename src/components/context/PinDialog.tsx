// "Use in branch": pins an answer or a selected excerpt into another card's context. The person
// picks the card from a list in tree order; cards that already see it are shown with the reason.

import * as Dialog from "@radix-ui/react-dialog";
import { useMemo } from "react";
import { closePinPicker, pinTo, selectOpenConversation, selectPinPicker, useStore } from "../../store";
import { plainPreview } from "../../text";
import * as tree from "../../tree";
import { Button, Label, LabelSm, Tag } from "../ui";

export function PinDialog() {
  const picker = useStore(selectPinPicker);
  const conv = useStore(selectOpenConversation);
  const source = picker.kind === "choosing" ? picker.source : null;
  const found = conv && source ? tree.findTurn(conv, source.turnId) : undefined;
  const targets = useMemo(() => (conv && source ? tree.pinTargets(conv, source) : []), [conv, source]);
  const numbers = useMemo(() => (conv ? tree.pathNumbers(conv) : {}), [conv]);
  const open = source !== null && found !== undefined;
  const text = source?.kind === "excerpt" ? source.text : (found?.turn.answer ?? "");
  const what = source?.kind === "excerpt" ? "excerpt" : "answer";

  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && closePinPicker()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 grid grid-cols-1 items-start justify-items-center overflow-y-auto bg-overlay p-4 sm:px-6 sm:pt-[6vh]">
          <Dialog.Content data-testid="pin-dialog" className="dialog-content ticks w-full max-w-[560px] rounded-panel border border-fg bg-bg p-5 outline-none sm:p-6">
            {open && (
              <>
                <Dialog.Title className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">Use in another branch</Dialog.Title>
                <Dialog.Description className="mt-1 text-[14px] leading-[1.5] text-pretty text-muted">
                  Pins this {what} to the card you choose. Its next messages send it as context, marked as coming from another branch. The tree does not change.
                </Dialog.Description>

                <div className="mt-4 rounded-cell border border-line-soft px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-2">
                    <LabelSm className="num shrink-0 text-fg">{numbers[found.thread.id]}</LabelSm>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">
                      {tree.threadTitle(found.thread)}, message {found.index + 1}
                    </span>
                    <Tag className="shrink-0">{what === "answer" ? "Answer" : "Excerpt"}</Tag>
                  </div>
                  <p className="mt-1 line-clamp-3 text-[13px] leading-[1.45] text-muted">{plainPreview(text)}</p>
                </div>

                <Label className="mt-5 block">Pin to</Label>
                <ul className="scroll-y mt-2 max-h-[320px] border-y border-line-soft" data-testid="pin-targets">
                  {targets.map(({ thread, number, allowed }) => (
                    <li key={thread.id} className="border-b border-line-soft last:border-b-0">
                      <button
                        type="button"
                        data-testid={`pin-target-${number}`}
                        aria-disabled={!allowed.ok || undefined}
                        onClick={allowed.ok ? () => pinTo(thread.id) : undefined}
                        className="flex min-h-[38px] w-full min-w-0 items-center gap-3 px-2 py-1.5 text-left transition-colors hover:bg-surface aria-disabled:cursor-not-allowed aria-disabled:hover:bg-transparent"
                      >
                        <LabelSm className="num w-12 shrink-0 text-fg">{number}</LabelSm>
                        <span className={`min-w-0 flex-1 truncate text-[13.5px] font-medium ${allowed.ok ? "text-fg" : "text-muted"}`}>
                          {thread.turns.length === 0 && thread.title.trim() === "" ? "New branch" : tree.threadTitle(thread)}
                        </span>
                        {!allowed.ok && <span className="shrink-0 text-[12.5px] text-muted">{allowed.reason}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="mt-5 flex justify-end">
                  <Dialog.Close asChild>
                    <Button>Cancel</Button>
                  </Dialog.Close>
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
