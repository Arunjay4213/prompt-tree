// The compare view: the answers of sibling cards side by side, with what they share and what is
// unique to each marked (src/compare.ts, in the browser), and the comparison table the model fills.
// On a phone the answers take turns, with tabs to switch.

import * as Dialog from "@radix-ui/react-dialog";
import { Check, CornerDownRight, Paperclip, Plus, Sparkles, Square, Table2, X } from "lucide-react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ComparisonTable, Conversation } from "../../shared/api";
import { compareAnswers, usageLabel, type Block, type Sentence } from "../compare";
import "../compare.css";
import {
  addTableToOutput,
  cancelTableEdit,
  closeCompare,
  continueFromCompared,
  copyWithToast,
  editTableCriteria,
  fillTable,
  openComparedCard,
  selectOpenConversation,
  setTableCriteria,
  showCompareAnswer,
  showCompareView,
  showToast,
  stopTableRequest,
  suggestCriteria,
  tableRequest,
  toggleAnswerClip,
  useCompare,
  useStore,
  type CompareState,
  type TableFlow,
} from "../store";
import { modelName, plural, promptPreview } from "../text";
import * as tree from "../tree";
import { useLayout } from "./layout";
import { Button, ICON, IconButton, Label, LabelSm, LiveDot, Tip } from "./ui";

type Open = Extract<CompareState, { kind: "open" }>;

export function CompareDialog() {
  const compare = useCompare((s) => s.compare);
  const openId = useStore((s) => s.openId);
  const open = compare.kind === "open" && compare.conversationId === openId;
  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && closeCompare()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 bg-overlay" />
        <Dialog.Content
          data-testid="compare-view"
          aria-describedby={undefined}
          className="dialog-content fixed inset-0 z-50 flex flex-col overflow-hidden bg-bg outline-none min-[820px]:inset-6 min-[820px]:rounded-panel min-[820px]:border min-[820px]:border-fg"
        >
          {open && <CompareBody compare={compare} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function CompareBody({ compare }: { compare: Open }) {
  const conv = useStore(selectOpenConversation);
  const turn = conv ? tree.findTurn(conv, compare.turnId) : undefined;
  if (!conv || !turn) return null;
  const siblings = tree.comparableSiblings(conv, compare.turnId, compare.set);
  const numbers = tree.pathNumbers(conv);
  return (
    <>
      <header className="shrink-0 border-b border-line-soft px-4 pt-3 pb-3 min-[820px]:px-6">
        <div className="flex h-[34px] items-center gap-3">
          <Label className="shrink-0">
            Compare <span className="num text-fg">{siblings.length}</span>
          </Label>
          <div role="tablist" aria-label="Show" className="flex shrink-0 items-center rounded-cell border border-line p-[2px]">
            {(["answers", "table"] as const).map((v) => (
              <button
                key={v}
                type="button"
                role="tab"
                aria-selected={compare.view === v}
                data-testid={`compare-view-${v}`}
                onClick={() => showCompareView(v)}
                className={`h-[28px] rounded-[4px] px-3 text-[13px] font-medium whitespace-nowrap transition-colors ${compare.view === v ? "bg-fg text-bg" : "text-muted hover:text-fg"}`}
              >
                {v === "answers" ? "Answers" : "Table"}
              </button>
            ))}
          </div>
          <span className="flex-1" />
          <Dialog.Close asChild>
            <IconButton icon={X} label="Close (Escape)" data-testid="compare-close" />
          </Dialog.Close>
        </div>
        <Dialog.Title className="mt-2 line-clamp-2 text-[15px] leading-[1.45] font-medium text-pretty text-fg">
          <span className="label-sm num mr-2 align-[1px] text-muted">{numbers[turn.thread.id]}</span>
          {promptPreview(turn.turn.prompt)}
        </Dialog.Title>
      </header>
      {compare.view === "answers" ? (
        <AnswersView conv={conv} siblings={siblings} numbers={numbers} shown={Math.min(compare.shown, siblings.length - 1)} />
      ) : (
        <TableView conv={conv} compare={compare} numbers={numbers} />
      )}
    </>
  );
}

// ---------- answers side by side ----------

function AnswersView({ conv, siblings, numbers, shown }: { conv: Conversation; siblings: tree.SiblingAnswer[]; numbers: Record<string, string>; shown: number }) {
  const compact = useLayout() === "compact";
  const answers = siblings.map((x) => x.turn.answer);
  const key = answers.join("\u0000");
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const comparison = useMemo(() => compareAnswers(answers), [key]);
  // shown: the marks are drawn. hidden: the person turned them off. Only offered when they help.
  const [marks, setMarks] = useState<"shown" | "hidden">("shown");
  const marked = comparison.marking === "marked" && marks === "shown";
  const columns = compact ? [shown] : siblings.map((_, i) => i);

  return (
    <>
      <div className="flex min-h-[44px] shrink-0 flex-wrap items-center gap-x-5 gap-y-1 border-b border-line-soft px-4 py-2 min-[820px]:px-6">
        {comparison.marking === "marked" ? (
          <>
            <div role="tablist" aria-label="Marks" className="flex shrink-0 items-center rounded-cell border border-line p-[2px]">
              {(["shown", "hidden"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="tab"
                  aria-selected={marks === m}
                  data-testid={`compare-marks-${m}`}
                  onClick={() => setMarks(m)}
                  className={`h-[26px] rounded-[4px] px-2.5 text-[13px] font-medium whitespace-nowrap transition-colors ${marks === m ? "bg-fg text-bg" : "text-muted hover:text-fg"}`}
                >
                  {m === "shown" ? "Marked" : "Plain"}
                </button>
              ))}
            </div>
            {marked && (
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-muted">
                <span className="flex items-center gap-2">
                  <span className="cmp-unique px-1 text-fg">Text</span> only in this answer
                </span>
                <span className="flex items-center gap-2">
                  <span className="cmp-shared">Text</span> also in another answer
                </span>
              </span>
            )}
          </>
        ) : (
          <p data-testid="compare-plain-note" className="text-[13px] leading-[1.45] text-pretty text-muted">
            {comparison.marking === "too-different"
              ? "These answers share almost no sentences, so nothing is marked. Read them side by side."
              : "These answers say nearly the same thing, so nothing is marked."}
          </p>
        )}
      </div>
      {compact && (
        <div role="tablist" aria-label="Answer" className="flex shrink-0 gap-1 overflow-x-auto border-b border-line-soft px-4 py-2">
          {siblings.map(({ thread: t }, i) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={i === shown}
              data-testid={`compare-tab-${i}`}
              onClick={() => showCompareAnswer(i)}
              className={`flex h-[32px] max-w-[200px] shrink-0 items-center gap-2 rounded-cell border px-3 text-[13px] font-medium transition-colors ${
                i === shown ? "border-fg bg-fg text-bg" : "border-line text-muted hover:text-fg"
              }`}
            >
              <span className="num shrink-0 text-[11px]">{numbers[t.id]}</span>
              <span className="min-w-0 truncate">{tree.threadTitle(t)}</span>
            </button>
          ))}
        </div>
      )}
      {/* One scrolling box for all columns, so they scroll together. */}
      <div data-testid="compare-scroll" className="min-h-0 flex-1 overflow-auto">
        <div className="grid min-h-full min-w-full" style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(${compact ? 0 : 320}px, 1fr))` }}>
          {columns.map((i, col) => (
            <AnswerColumn key={siblings[i]!.thread.id} conv={conv} answer={siblings[i]!} number={numbers[siblings[i]!.thread.id] ?? ""} blocks={comparison.answers[i]!} marked={marked} first={col === 0} />
          ))}
        </div>
      </div>
    </>
  );
}

function AnswerColumn({ conv, answer, number, blocks, marked, first }: { conv: Conversation; answer: tree.SiblingAnswer; number: string; blocks: Block[]; marked: boolean; first: boolean }) {
  const { thread, turn } = answer;
  const clipped = tree.answerClip(conv, turn.id) !== undefined;
  const more = thread.turns.length - 1 - thread.turns.findIndex((t) => t.id === turn.id);
  return (
    <section data-testid="compare-column" className={`@container min-w-0 ${first ? "" : "border-l border-line-soft"}`}>
      <div className="sticky top-0 z-10 border-b border-line-soft bg-bg px-4 pt-3 pb-2 min-[820px]:px-5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="label-sm num shrink-0 text-fg">{number}</span>
          <span className="min-w-0 truncate text-[13.5px] font-medium">{tree.threadTitle(thread)}</span>
        </div>
        <div className="mt-1 flex min-w-0 items-center gap-3">
          <span className="label-sm min-w-0 truncate text-muted">{modelName(turn.model)}</span>
          {turn.usage && <span className="label-sm num min-w-0 truncate text-muted">{usageLabel(turn.usage)}</span>}
        </div>
        <div className="mt-2 -ml-2 flex flex-wrap items-center gap-1">
          <Tip content="Closes this view and selects this card, ready for your next message.">
            <button type="button" data-testid="compare-continue" onClick={() => continueFromCompared(thread.id)} className="action-btn">
              <CornerDownRight {...ICON} />
              <span className="@max-[339px]:sr-only">Continue from this one</span>
            </button>
          </Tip>
          <Tip content={clipped ? "Takes this answer out of the final output." : "Adds this answer to the final output."}>
            <button type="button" data-testid="compare-clip" onClick={() => toggleAnswerClip(thread.id, turn.id)} className={`action-btn ${clipped ? "action-btn-on" : ""}`}>
              {clipped ? <Check {...ICON} /> : <Paperclip {...ICON} />}
              <span className="@max-[339px]:sr-only">{clipped ? "In output" : "Add to output"}</span>
            </button>
          </Tip>
        </div>
      </div>
      <div className="px-4 pt-4 pb-10 min-[820px]:px-5">
        {blocks.map((b, i) => (
          <AnswerBlock key={i} block={b} marked={marked} />
        ))}
        {more > 0 && <p className="mt-6 text-[13px] text-muted">This card has {plural(more, "more message")} after this answer. Open the card to read them.</p>}
      </div>
    </section>
  );
}

function AnswerBlock({ block, marked }: { block: Block; marked: boolean }) {
  if (block.kind === "code") {
    return <pre className="my-3 overflow-x-auto rounded-panel bg-panel p-3 font-mono text-[12.5px] leading-[1.55] text-panel-fg">{block.text}</pre>;
  }
  const text = <Sentences sentences={block.sentences} marked={marked} />;
  if (block.kind === "heading") return <h3 className="mt-5 mb-2 text-[16px] leading-[1.35] font-medium tracking-[-0.01em] first:mt-0">{text}</h3>;
  if (block.kind === "item")
    return (
      <p className="relative mb-1.5 pl-4 text-[15px] leading-[1.6] text-pretty">
        <span aria-hidden className="absolute left-0 text-muted">
          -
        </span>
        {text}
      </p>
    );
  return <p className="mb-3 text-[15px] leading-[1.6] text-pretty">{text}</p>;
}

function Sentences({ sentences, marked }: { sentences: Sentence[]; marked: boolean }) {
  return (
    <>
      {sentences.map((s, i) => (
        <span key={i}>
          {i > 0 && " "}
          <span data-mark={marked ? s.mark : "plain"} className={marked ? (s.mark === "shared" ? "cmp-shared" : s.mark === "unique" ? "cmp-unique" : "") : ""}>
            {s.text}
          </span>
        </span>
      ))}
    </>
  );
}

// ---------- the comparison table ----------

function useTableModel(): string | null {
  return useStore((s) => (s.modelChoice.kind === "chosen" ? s.modelChoice.id : s.modelChoice.kind === "several" ? s.modelChoice.ids[0]! : null));
}

function TableView({ conv, compare, numbers }: { conv: Conversation; compare: Open; numbers: Record<string, string> }) {
  const table = tree.comparisonTable(conv, compare.turnId, compare.set);
  const flow = compare.flow;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto max-w-[1100px] px-4 py-5 min-[820px]:px-6">
        {flow.kind === "idle" && table ? (
          <TableResult conv={conv} table={table} numbers={numbers} />
        ) : flow.kind === "failed" ? (
          <div data-testid="table-failed" className="rounded-cell border border-fail p-4">
            <LabelSm className="text-fail">Failed</LabelSm>
            <p className="mt-1 text-[14px] leading-[1.5] text-pretty text-fg">{flow.reason}</p>
            <Button size="sm" className="mt-3" onClick={editTableCriteria}>
              Back to the criteria
            </Button>
          </div>
        ) : flow.kind === "idle" ? null : (
          <CriteriaEditor conv={conv} compare={compare} flow={flow} hasTable={table !== undefined} />
        )}
      </div>
    </div>
  );
}

function TableResult({ conv, table, numbers }: { conv: Conversation; table: ComparisonTable; numbers: Record<string, string> }) {
  const add = () => showToast(addTableToOutput() === "added" ? "Table added to the output" : "This table is already in the output");
  // Whether the table scrolls sideways with more to the right: then its right edge fades.
  const wrap = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState<"no" | "yes">("no");
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const check = () => setMore(el.scrollWidth - el.scrollLeft - el.clientWidth > 1 ? "yes" : "no");
    const observer = new ResizeObserver(check);
    observer.observe(el);
    el.addEventListener("scroll", check, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", check);
    };
  }, []);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Label>
          Comparison table <span className="num">· {plural(table.rows.length, "row")}</span> · {modelName(table.model)}
        </Label>
        <span className="flex-1" />
        <Button size="sm" icon={Sparkles} data-testid="table-edit" tip="Change the columns and ask the model to fill the table again." onClick={editTableCriteria}>
          Change criteria
        </Button>
        <Button size="sm" variant="ghost" tip="Copies the table as markdown." onClick={() => copyWithToast(tree.tableMarkdown(conv, table))}>
          Copy
        </Button>
        <Button size="sm" variant="primary" icon={Paperclip} data-testid="table-add-output" tip="Adds the whole table to the final output as one item." onClick={add}>
          Add to output
        </Button>
      </div>
      <div ref={wrap} data-more={more} className="cmp-table-wrap mt-3 overflow-x-auto rounded-cell border border-line">
        <table data-testid="comparison-table" className="w-full min-w-[560px] border-collapse text-left">
          <thead>
            <tr className="border-b border-line">
              <th className="label-sm w-[22%] px-3 py-2 font-normal">Option</th>
              {table.criteria.map((c, i) => (
                <th key={i} className="label-sm px-3 py-2 font-normal">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((r) => {
              const thread = tree.findThread(conv, r.threadId)!;
              const number = numbers[r.threadId] ?? "";
              const open = () => openComparedCard(r.threadId);
              return (
                <tr key={r.threadId} className="border-b border-line-soft align-top last:border-b-0">
                  <th className="px-1 py-1 font-normal">
                    <Tip content={`Open card ${number}`}>
                      <button type="button" onClick={open} className="flex w-full items-start gap-2 rounded-cell px-2 py-1.5 text-left text-[13.5px] font-medium text-fg hover:bg-surface">
                        <span className="label-sm num shrink-0 pt-[2px] text-fg">{number}</span>
                        <span className="min-w-0">{tree.threadTitle(thread)}</span>
                      </button>
                    </Tip>
                  </th>
                  {table.criteria.map((_, i) => (
                    <td key={i} className="px-1 py-1">
                      <Tip content={`From card ${number}. Click to open it.`}>
                        <button type="button" data-testid="table-cell" onClick={open} className="w-full rounded-cell px-2 py-1.5 text-left text-[14px] leading-[1.45] text-pretty text-fg hover:bg-surface">
                          {r.cells[i] || <span className="text-muted">Not stated</span>}
                        </button>
                      </Tip>
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-3 text-[13px] leading-[1.5] text-pretty text-muted">Each row comes from one card. Click a cell to open the card it came from.</p>
    </>
  );
}

type EditingFlow = Exclude<TableFlow, { kind: "idle" } | { kind: "failed" }>;

function CriteriaEditor({ conv, compare, flow, hasTable }: { conv: Conversation; compare: Open; flow: EditingFlow; hasTable: boolean }) {
  const model = useTableModel();
  const running = flow.kind !== "editing";
  const criteria = flow.criteria;
  const usable = criteria.map((c) => c.trim()).filter((c) => c !== "");
  const request = tableRequest(conv, compare.turnId, compare.set, "fill", criteria);
  const preview = `${request.system}\n\n---\n\n${request.messages[0]!.content}`;
  const chars = preview.length;
  const set = (i: number, value: string) => setTableCriteria(criteria.map((c, j) => (j === i ? value : c)));
  const noModel = model === null ? "No model is available" : null;

  return (
    <div data-testid="criteria-editor">
      <h2 className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">Compare these {request.options.length} cards in a table</h2>
      <p className="mt-1 max-w-[680px] text-[14px] leading-[1.5] text-pretty text-muted">
        One row per card, one column per criterion. The model fills each cell with a few words from that card's own text. Choose the columns first, or let the model suggest them.
      </p>

      <div className="mt-5 flex items-center gap-3">
        <Label>Criteria (columns)</Label>
        <span className="flex-1" />
        <Button
          size="sm"
          icon={Sparkles}
          data-testid="table-suggest"
          tip={`One request to ${model ? modelName(model) : "the model"}: the question and the ${request.options.length} cards shown below, without the criteria. Replaces the criteria here.`}
          disabledReason={running ? "A request is running" : noModel}
          onClick={() => void suggestCriteria()}
        >
          Suggest criteria
        </Button>
      </div>
      <ul className="mt-2 flex flex-col gap-2">
        {criteria.map((c, i) => (
          <li key={i} className="flex items-center gap-2">
            <span className="label-sm num w-6 shrink-0 text-muted">{String(i + 1).padStart(2, "0")}</span>
            <input
              value={c}
              disabled={running}
              data-testid="table-criterion"
              aria-label={`Criterion ${i + 1}`}
              placeholder="For example: Monthly cost"
              onChange={(e) => set(i, e.target.value)}
              className="h-[34px] min-w-0 flex-1 rounded-cell border border-line bg-bg px-3 text-[14px] text-fg outline-none placeholder:text-muted focus:border-fg disabled:bg-surface/40"
            />
            <IconButton
              icon={X}
              label="Remove this criterion"
              disabledReason={running ? "A request is running" : criteria.length === 1 ? "A table needs at least one column" : null}
              onClick={() => setTableCriteria(criteria.filter((_, j) => j !== i))}
            />
          </li>
        ))}
      </ul>
      <Button
        size="sm"
        variant="ghost"
        icon={Plus}
        className="mt-2"
        disabledReason={running ? "A request is running" : criteria.length >= 8 ? "At most eight columns" : null}
        onClick={() => setTableCriteria([...criteria, ""])}
      >
        Add a criterion
      </Button>
      {flow.kind === "editing" && flow.note && <p className="mt-3 text-[13.5px] leading-[1.5] text-pretty text-fail">{flow.note}</p>}

      <div className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-1">
        <Label>What will be sent</Label>
        <LabelSm className="num text-muted">
          1 request to {model ? modelName(model) : "no model"} · {chars.toLocaleString("en-US")} characters · about {tree.roughTokens(preview).toLocaleString("en-US")} tokens
        </LabelSm>
      </div>
      <pre data-testid="table-preview" className="mt-2 max-h-[220px] overflow-auto rounded-cell bg-surface p-3 font-mono text-[12px] leading-[1.55] whitespace-pre-wrap text-fg">
        {preview}
      </pre>

      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        {running ? (
          <>
            <LabelSm className="mr-auto flex items-center gap-2 text-fg">
              <LiveDot />
              {flow.kind === "suggesting" ? "Suggesting criteria" : "Filling the table"}
            </LabelSm>
            <Button size="sm" icon={Square} data-testid="table-stop" onClick={stopTableRequest}>
              Stop
            </Button>
          </>
        ) : (
          <>
            {hasTable && (
              <Button variant="ghost" onClick={cancelTableEdit}>
                Back to the table
              </Button>
            )}
            <Button
              variant="primary"
              icon={Table2}
              data-testid="table-fill"
              tip={`Sends the request shown above to ${model ? modelName(model) : "the model"} and fills the table.`}
              disabledReason={noModel ?? (usable.length === 0 ? "Type at least one criterion first" : null)}
              onClick={() => void fillTable()}
            >
              Fill table
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
