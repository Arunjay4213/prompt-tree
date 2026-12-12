// Decide and deliver in the Output tab: the combined document with its sources, the checklist
// (split into points, tick, combine), the decision record, what a call will send, and the exports.

import { ChevronRight, Copy, FileJson, FileText, RotateCw } from "lucide-react";
import { useState } from "react";
import type { Checklist, Conversation } from "../../shared/api";
import {
  checklistRequest,
  combine,
  copyWithToast,
  layoutFor,
  requestView,
  selectChecklistRun,
  selectThread,
  setCompactView,
  setDecisionRecordUse,
  stopSplit,
  tickPoints,
  togglePoint,
  useStore,
} from "../store";
import { fileBase, jsonCanvas, treeMarkdown } from "../deliver";
import { downloadText, plural } from "../text";
import * as tree from "../tree";
import { Markdown } from "./Markdown";
import { Button, CheckRow, ICON, Label, LabelSm, LiveDot, Skeleton, Tag } from "./ui";

// A source link: selects the card and brings it into view (in the compact layout, the tree is shown).
function goToSource(threadId: string) {
  selectThread(threadId);
  requestView(threadId, "center");
  if (layoutFor(window.innerWidth) === "compact") setCompactView("tree");
}

function sizeLine(text: string): string {
  return `${text.length.toLocaleString("en-US")} characters · about ${tree.roughTokens(text).toLocaleString("en-US")} tokens`;
}

// ---------- what a call will send ----------

export type PlannedCall = { label: string; system: string; message: string };

// closed: one line with the size; open: the exact system prompt and message of each call.
type PreviewView = "closed" | "open";

// "Show what will be sent": the exact text of the model calls the buttons above make, before they run.
export function SendPreview({ calls }: { calls: PlannedCall[] }) {
  const [view, setView] = useState<PreviewView>("closed");
  const total = calls.reduce((n, c) => n + c.system.length + c.message.length, 0);
  return (
    <div className="mt-2">
      <button
        type="button"
        data-testid="send-preview-toggle"
        aria-expanded={view === "open"}
        onClick={() => setView(view === "open" ? "closed" : "open")}
        className="-ml-1.5 flex min-h-[30px] items-center gap-1.5 rounded-cell px-1.5 text-[13px] font-medium text-muted transition-colors hover:bg-surface hover:text-fg"
      >
        <ChevronRight {...ICON} className={`transition-transform duration-200 ${view === "open" ? "rotate-90" : ""}`} />
        {view === "open" ? "Hide what will be sent" : "Show what will be sent"}
        <span className="label-sm num text-muted">about {tree.roughTokens(" ".repeat(total)).toLocaleString("en-US")} tokens</span>
      </button>
      {view === "open" &&
        calls.map((call) => (
          <div key={call.label} className="mt-2">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <LabelSm className="text-fg">{call.label}</LabelSm>
              <span className="label-sm num text-muted">{sizeLine(call.system + call.message)}</span>
            </div>
            <pre
              data-testid="send-preview"
              className="scroll-y mt-1.5 max-h-[200px] overflow-x-hidden rounded-cell border border-line-soft bg-surface px-3 py-2.5 font-mono text-[12px] leading-[1.55] break-words whitespace-pre-wrap text-fg"
            >
              {`SYSTEM\n${call.system}\n\nMESSAGE\n${call.message}`}
            </pre>
          </div>
        ))}
    </div>
  );
}

// ---------- checklist combine ----------

// The points split out of the collection, grouped by topic, each with a check box and the branches
// it came from; or the split while it runs, or why it failed.
export function ChecklistPanel({ conv }: { conv: Conversation }) {
  const run = useStore(selectChecklistRun);
  const checklist = tree.checklistOf(conv);
  if (run.kind === "splitting") {
    return (
      <div className="mt-4 rounded-cell border border-line p-4" data-testid="checklist-splitting">
        <div className="flex items-center gap-2">
          <LiveDot />
          <LabelSm className="text-fg">Splitting into points</LabelSm>
          <span className="flex-1" />
          <Button size="sm" variant="ghost" onClick={stopSplit}>
            Stop
          </Button>
        </div>
        <div className="mt-3 space-y-2.5">
          <Skeleton className="h-3 w-11/12" />
          <Skeleton className="h-3 w-4/5" />
          <Skeleton className="h-3 w-3/5" />
        </div>
      </div>
    );
  }
  return (
    <>
      {run.kind === "failed" && (
        <div role="alert" className="mt-4 rounded-cell border border-fail px-3 py-2.5" data-testid="checklist-failed">
          <LabelSm className="text-fail">Split failed</LabelSm>
          <p className="mt-1 text-[13.5px] leading-[1.5] [overflow-wrap:anywhere] text-fg">{run.reason}</p>
        </div>
      )}
      {checklist && <Points conv={conv} checklist={checklist} />}
    </>
  );
}

function Points({ conv, checklist }: { conv: Conversation; checklist: Checklist }) {
  const numbers = tree.pathNumbers(conv);
  const groups = tree.checklistTopics(checklist);
  const ticked = checklist.points.filter((p) => p.ticked).length;
  const outdated = tree.checklistOutdated(conv, checklist);
  const branchesOf = (pieces: number[]) => [
    ...new Set(pieces.flatMap((n) => checklist.refs.find((r) => r.n === n)?.threadIds ?? []).map((id) => numbers[id]).filter((x): x is string => x !== undefined)),
  ];
  return (
    <div className="mt-4" data-testid="checklist">
      <div className="flex min-h-[30px] flex-wrap items-center gap-x-3 gap-y-1">
        <Label>Points</Label>
        <span className="label-sm num text-muted" data-testid="checklist-count">
          {ticked} of {checklist.points.length} ticked
        </span>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" onClick={() => tickPoints(null, ticked < checklist.points.length)}>
          {ticked < checklist.points.length ? "Tick all" : "Untick all"}
        </Button>
      </div>
      {outdated && (
        <p className="mt-2 rounded-cell bg-surface px-3 py-2 text-[13px] leading-[1.5] text-pretty text-fg" data-testid="checklist-outdated">
          The collection changed after these points were split, so Combine uses the collected items again. Split again to pick points from the new collection.
        </p>
      )}
      <div className={`mt-2 border-y border-line ${outdated ? "opacity-60" : ""}`}>
        {groups.map((group) => {
          const all = group.points.every((p) => p.ticked);
          return (
            <section key={group.topic} className="border-b border-line-soft py-2 last:border-b-0">
              <div className="flex min-h-[30px] items-center gap-2">
                <h3 className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-fg">{group.topic}</h3>
                <Button size="sm" variant="ghost" onClick={() => tickPoints(group.topic, !all)}>
                  {all ? "Untick topic" : "Tick topic"}
                </Button>
              </div>
              <ul>
                {group.points.map((point) => {
                  const from = branchesOf(point.pieces);
                  return (
                    <li key={point.id}>
                      <CheckRow checked={point.ticked} onChange={() => togglePoint(point.id)} className="check-row-top w-[calc(100%+6px)] py-1.5" data-testid="checklist-point">
                        <span className="text-[13.5px] leading-[1.5] font-normal text-pretty text-fg">{point.text}</span>
                        {from.length > 0 && <span className="label-sm num ml-2 whitespace-nowrap text-muted">From {from.join(", ")}</span>}
                      </CheckRow>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
    </div>
  );
}

// The calls the Combine buttons make, for SendPreview.
export function plannedCalls(conv: Conversation, combineCall: { system: string; message: string; from: "clips" | "points" }): PlannedCall[] {
  const calls: PlannedCall[] = [{ label: combineCall.from === "points" ? "Combine the ticked points" : "Combine", system: combineCall.system, message: combineCall.message }];
  const checklist = tree.checklistOf(conv);
  if (checklist === null || tree.checklistOutdated(conv, checklist)) {
    const split = checklistRequest(conv);
    calls.push({ label: "Split into points", system: split.system, message: split.message });
  }
  return calls;
}

// ---------- the combined document with its sources ----------

// The document's parts, each followed by links to the branches it came from, and a note on the
// parts whose source changed after the document was written.
export function DocumentBody({ conv, text, live }: { conv: Conversation; text: string; live: boolean }) {
  const parts = tree.documentParts(text);
  const changed = live ? new Set<string>() : tree.changedSources(conv);
  const numbers = tree.pathNumbers(conv);
  return (
    <div data-testid="document-parts">
      {parts.map((part, i) => {
        const from = tree.partThreads(conv, part);
        const stale = tree.partChanged(conv, part, changed);
        return (
          <div key={i} data-testid="document-part" data-stale={stale || undefined} className={i > 0 ? "mt-4" : ""}>
            <div data-print-md>
              <Markdown text={part.text} />
            </div>
            {(from.length > 0 || stale) && (
              <div className="mt-2 flex flex-wrap items-center gap-x-1 gap-y-1 border-t border-line-soft pt-2" data-testid="part-sources">
                <LabelSm className="mr-1 text-muted">From</LabelSm>
                {from.map((thread) => (
                  <button
                    key={thread.id}
                    type="button"
                    data-testid="part-source"
                    onClick={() => goToSource(thread.id)}
                    className="flex h-[30px] max-w-full min-w-0 items-center gap-1.5 rounded-cell px-2 text-[13px] font-medium text-fg transition-colors hover:bg-surface"
                  >
                    <span className="label-sm num shrink-0 text-muted">{numbers[thread.id]}</span>
                    <span className="min-w-0 truncate">{tree.threadTitle(thread)}</span>
                  </button>
                ))}
                {stale && (
                  <span className="ml-1 flex items-center gap-1.5" data-testid="part-stale">
                    <span className="dot shrink-0 bg-fail" aria-hidden />
                    <LabelSm className="text-fail">May be out of date</LabelSm>
                  </span>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// Above the document when a source branch changed after it was written: which branches, how many
// parts, and Combine again.
export function ChangedNote({ conv }: { conv: Conversation }) {
  const changed = tree.changedSources(conv);
  if (changed.size === 0 || tree.outputInFlight(conv.output)) return null;
  const numbers = tree.pathNumbers(conv);
  const parts = tree.documentParts(conv.output.text).filter((p) => tree.partChanged(conv, p, changed)).length;
  const names = [...changed].map((id) => {
    const t = tree.findThread(conv, id);
    return t ? `${numbers[id]} ${tree.threadTitle(t)}` : "a deleted branch";
  });
  return (
    <div className="mt-3 flex flex-col gap-2 rounded-cell bg-surface px-3 py-2.5 @min-[520px]:flex-row @min-[520px]:items-center" data-testid="document-changed">
      <p className="min-w-0 flex-1 text-[13.5px] leading-[1.5] text-pretty text-fg">
        {names.length === 1 ? "Branch" : "Branches"} {names.join(", ")} changed after this document was written
        {parts > 0 ? `, so ${plural(parts, "part")} may be out of date.` : "."}
      </p>
      <Button size="sm" icon={RotateCw} className="shrink-0 self-start @min-[520px]:self-auto" disabledReason={conv.clips.length === 0 ? "Nothing is collected" : null} onClick={() => void combine()}>
        Combine again
      </Button>
    </div>
  );
}

// The document as it is copied, downloaded and printed: without source markers, with the decision
// record at the end when it is added to the output.
export function documentForExport(conv: Conversation): string {
  const record = tree.includedDecisionRecord(conv);
  const doc = tree.cleanDocument(conv.output.text);
  return record !== "" ? `${doc}\n\n${record}\n` : `${doc}\n`;
}

// Print or save as PDF: the rendered document alone, in a hidden frame with a plain print style.
// No PDF library: the browser's own print dialog saves it as PDF.
export function printDocument(conv: Conversation) {
  const parts = [...document.querySelectorAll<HTMLElement>("[data-print-md]")].map((el) => el.innerHTML).join("\n");
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc || !frame.contentWindow) {
    frame.remove();
    return;
  }
  const title = tree.conversationTitle(conv).replace(/</g, "&lt;");
  doc.open();
  doc.write(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><style>${PRINT_CSS}</style></head><body>${parts}</body></html>`);
  doc.close();
  const win = frame.contentWindow;
  const cleanup = () => setTimeout(() => frame.remove(), 1000);
  win.addEventListener("afterprint", cleanup, { once: true });
  setTimeout(() => {
    win.focus();
    win.print();
  }, 100);
}

const PRINT_CSS = `
@page { margin: 18mm 16mm; }
body { font: 11pt/1.55 "Geist Variable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: #09090b; max-width: 720px; margin: 0 auto; }
h1, h2, h3, h4 { font-weight: 600; line-height: 1.25; break-after: avoid; }
h1 { font-size: 20pt; margin: 0 0 12pt; } h2 { font-size: 15pt; margin: 18pt 0 8pt; } h3 { font-size: 12.5pt; margin: 14pt 0 6pt; }
p, ul, ol { margin: 0 0 8pt; } li { margin: 2pt 0; }
pre { background: #f1efec; border: 1px solid #e4e2de; border-radius: 6px; padding: 8pt 10pt; white-space: pre-wrap; word-break: break-word; font: 9pt/1.5 ui-monospace, Menlo, Consolas, monospace; break-inside: avoid; }
code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 0.9em; }
table { border-collapse: collapse; width: 100%; margin: 0 0 8pt; } th, td { border: 1px solid #c6c4bf; padding: 4pt 6pt; text-align: left; vertical-align: top; }
blockquote { border-left: 2px solid #09090b; margin: 0 0 8pt; padding-left: 10pt; color: #5f5e5a; }
button, svg { display: none !important; }
a { color: inherit; }
`;

// ---------- the decision record ----------

// Shown in the Output tab once a branch is chosen or rejected. Built from the states and reasons,
// with no model call. It can be added to the output (then it is copied, downloaded, printed and
// handed off with the document) and copied on its own.
export function DecisionRecordSection({ conv }: { conv: Conversation }) {
  if (!tree.hasDecisions(conv)) return null;
  const markdown = tree.decisionRecordMarkdown(conv);
  const record = tree.decisionRecord(conv);
  const included = tree.decisionRecordUse(conv) === "included";
  return (
    <section className="mt-8" data-testid="decision-record">
      <div className="flex min-h-[28px] flex-wrap items-center gap-x-3 gap-y-1">
        <Label className="shrink-0">Decision record</Label>
        <LabelSm className="num text-muted">
          {record.decided.length} chosen · {record.rejected.length} rejected · {plural(record.open.length, "open question")}
        </LabelSm>
        {included && <Tag variant="output">In output</Tag>}
      </div>
      <div className={`mt-3 rounded-cell border px-5 py-4 ${included ? "border-accent" : "border-line"}`} data-print-md={included || undefined}>
        <Markdown text={markdown.replace(/^## Decision record\n\n/, "")} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <CheckRow checked={included} onChange={(on) => setDecisionRecordUse(on ? "included" : "left_out")} data-testid="decision-record-include">
          Add to the output
        </CheckRow>
        <span className="flex-1" />
        <Button size="sm" icon={Copy} onClick={() => copyWithToast(markdown)}>
          Copy record
        </Button>
      </div>
    </section>
  );
}

// ---------- export ----------

// The whole tree as one Markdown file, or as a JSON Canvas file for Obsidian and other tools.
export function ExportSection({ conv }: { conv: Conversation }) {
  return (
    <section className="mt-8" data-testid="export">
      <Label>Export the tree</Label>
      <p className="mt-2 text-[13.5px] leading-[1.5] text-pretty text-muted">
        Every card with its place in the tree, its state and its messages. JSON Canvas opens in Obsidian and other canvas tools.
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" icon={FileText} data-testid="export-markdown" onClick={() => downloadText(`${fileBase(conv)}-tree.md`, treeMarkdown(conv))}>
          Tree as Markdown
        </Button>
        <Button
          size="sm"
          icon={FileJson}
          data-testid="export-canvas"
          onClick={() => downloadText(`${fileBase(conv)}.canvas`, jsonCanvas(conv), "application/json")}
        >
          Tree as JSON Canvas
        </Button>
      </div>
    </section>
  );
}
