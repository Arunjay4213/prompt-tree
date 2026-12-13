import { Copy, Download, ListChecks, Paperclip, Printer, Square, SquareTerminal, TextSelect } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import type { Conversation, FinalOutput } from "../../shared/api";
import {
  combine,
  combineRequest,
  copyWithToast,
  discardChecklist,
  selectChecklistRun,
  selectOpenConversation,
  setCompactView,
  setOutputInstruction,
  splitIntoPoints,
  startSelecting,
  startWorkFromOutput,
  stopCombine,
  useStore,
} from "../store";
import { ChangedNote, ChecklistPanel, DecisionRecordSection, DocumentBody, documentForExport, ExportSection, plannedCalls, printDocument, SendPreview } from "./Deliver";
import { useLayout } from "./layout";
import { downloadText, modelName, plural } from "../text";
import * as tree from "../tree";
import { useStreamText } from "./Markdown";
import { ClipList } from "./panel/ClipList";
import { ModelPicker } from "./ModelPicker";
import { Button, ICON, IconButton, Label, LabelSm, LiveDot, Skeleton } from "./ui";


// The Output tab: the clips in order, the Combine step, and the combined document.
export function OutputPanel() {
  const conv = useStore(selectOpenConversation);
  if (!conv) return null;
  const clips = conv.clips.length;

  return (
    <div className="scroll-y min-h-0 flex-1 overflow-x-hidden" data-testid="output-body">
      <div className="mx-auto max-w-[808px] px-6 pt-6 pb-12">
        <div className="flex h-5 items-center justify-between gap-4">
          <Label>Final output</Label>
          {clips > 0 && <LabelSm className="num">{plural(clips, "clip")}</LabelSm>}
        </div>
        {clips === 0 ? (
          <>
            <EmptyOutput />
            {!tree.isBlank(conv) && (
              <div className="mt-4">
                <SendToAgentButton />
              </div>
            )}
          </>
        ) : (
          <>
            <div className="mt-4">
              <ClipList conv={conv} />
            </div>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button
                size="sm"
                icon={Copy}
                data-testid="copy-clips"
                onClick={() => {
                  const record = tree.includedDecisionRecord(conv);
                  copyWithToast(record !== "" ? `${tree.clipsAsMarkdown(conv)}\n\n${record}` : tree.clipsAsMarkdown(conv));
                }}
              >
                Copy clips
              </Button>
              <SendToAgentButton />
            </div>
            <Combine conv={conv} />
          </>
        )}
        {conv.output.status !== "empty" && <CombinedDocument conv={conv} />}
        <DecisionRecordSection conv={conv} />
        {!tree.isBlank(conv) && <ExportSection conv={conv} />}
      </div>
    </div>
  );
}

// Starts select mode with the output included, so the cards picked on the canvas go along with it.
function SendToAgentButton() {
  const layout = useLayout();
  const project = useStore((s) => selectOpenConversation(s)?.project !== undefined);
  if (project) {
    return (
      <Button
        size="sm"
        icon={SquareTerminal}
        data-testid="output-work-session"
        tip="Opens the hand-off with the output. You pick the session and read what it allows before anything starts."
        onClick={startWorkFromOutput}
      >
        Start working session
      </Button>
    );
  }
  return (
    <Button
      size="sm"
      icon={SquareTerminal}
      data-testid="output-handoff"
      tip="Pick cards on the canvas and send them with the output"
      onClick={() => {
        startSelecting(true);
        if (layout === "compact") setCompactView("tree");
      }}
    >
      Send to coding agent
    </Button>
  );
}

function EmptyOutput() {
  return (
    <div className="mt-4 border-y border-line-soft py-6">
      <h2 className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">Nothing collected yet</h2>
      <p className="mt-3 text-[13.5px] leading-[1.6] text-pretty text-muted">
        Press <Paperclip {...ICON} className="inline-block align-[-3px] text-fg" /> on a card, or <span className="font-medium text-fg">Add to output</span> under
        an answer, to collect the whole answer.
      </p>
      <p className="mt-2 text-[13.5px] leading-[1.6] text-pretty text-muted">
        Select text <TextSelect {...ICON} className="inline-block align-[-3px] text-fg" /> inside an answer to collect just that part as an excerpt.
      </p>
    </div>
  );
}

function Combine({ conv }: { conv: Conversation }) {
  const output = conv.output;
  const ref = useRef<HTMLTextAreaElement>(null);
  const running = tree.outputInFlight(output);
  const run = useStore(selectChecklistRun);
  const splitting = run.kind === "splitting";
  const request = combineRequest(conv);
  const checklist = tree.checklistOf(conv);
  const usable = checklist !== null && !tree.checklistOutdated(conv, checklist);
  const ticked = usable ? checklist.points.filter((p) => p.ticked).length : 0;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 200)}px`;
    el.style.overflowY = el.scrollHeight + 2 > 200 ? "auto" : "hidden";
  }, [output.instruction]);

  return (
    <section className="mt-8">
      <Label>Combine</Label>
      <div className="mt-3 rounded-cell border border-line transition-colors focus-within:border-fg">
        <textarea
          ref={ref}
          value={output.instruction}
          onChange={(e) => setOutputInstruction(e.target.value)}
          rows={1}
          aria-label="How to combine"
          placeholder="Optional: how should these be combined?"
          className="block min-h-[46px] w-full resize-none bg-transparent px-3 py-3 text-[15px] leading-[1.5] text-fg outline-none placeholder:text-muted"
        />
      </div>
      <ChecklistPanel conv={conv} />
      <div className="@container mt-3 flex flex-wrap items-center justify-end gap-2">
        {checklist === null ? (
          <Button
            icon={ListChecks}
            data-testid="checklist-split"
            tip="Asks the model to split the collection into points by topic, so you tick which go in"
            disabledReason={splitting ? "Splitting now" : running ? "Wait for the document to finish" : null}
            onClick={() => void splitIntoPoints()}
            className="mr-auto"
          >
            Pick points first
          </Button>
        ) : (
          <span className="mr-auto flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" data-testid="checklist-discard" onClick={discardChecklist}>
              Discard points
            </Button>
            <Button
              size="sm"
              data-testid="checklist-again"
              disabledReason={splitting ? "Splitting now" : running ? "Wait for the document to finish" : null}
              onClick={() => void splitIntoPoints()}
            >
              Split again
            </Button>
          </span>
        )}
        <ModelPicker combine className="max-w-[min(100%,40cqw)]" />
        {running ? (
          <Button icon={Square} data-testid="combine-stop" onClick={stopCombine}>
            Stop
          </Button>
        ) : (
          <Button
            variant="primary"
            data-testid="combine-run"
            disabledReason={splitting ? "Wait for the split to finish" : usable && ticked === 0 ? "Tick at least one point" : null}
            onClick={() => void combine()}
          >
            {usable ? `Combine ${plural(ticked, "point")}` : "Combine into one document"}
          </Button>
        )}
      </div>
      <SendPreview calls={plannedCalls(conv, request)} />
    </section>
  );
}

function fileName(conv: Conversation): string {
  const base = conv.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50)
    .replace(/-$/, "");
  return base || "prompt-tree-output";
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

// The status next to COMBINED DOCUMENT.
function OutputState({ output }: { output: FinalOutput }) {
  switch (output.status) {
    case "waiting":
      return (
        <LabelSm className="flex items-center gap-2 text-fg">
          <LiveDot />
          Thinking
        </LabelSm>
      );
    case "streaming":
      return (
        <LabelSm className="flex items-center gap-2 text-fg">
          <LiveDot />
          Writing
        </LabelSm>
      );
    case "complete":
      return <LabelSm className="num">{plural(wordCount(output.text), "word")}</LabelSm>;
    case "truncated":
      return <LabelSm>Cut off</LabelSm>;
    case "stopped":
      return <LabelSm className="text-fg">Stopped</LabelSm>;
    case "failed":
      return <LabelSm className="text-fail">Failed</LabelSm>;
    case "empty":
      return null;
  }
}

function CombinedDocument({ conv }: { conv: Conversation }) {
  const output = conv.output;
  const hasText = output.text.trim() !== "";
  const failed = output.status === "failed";
  const text = useStreamText(output.text, tree.outputInFlight(output));

  return (
    <section className="mt-8">
      <div className="flex h-7 items-center gap-3">
        <Label className="shrink-0">Combined document</Label>
        {output.status !== "empty" && (
          <span className="label-sm min-w-0 truncate" data-testid="output-model">
            {modelName(output.model)}
          </span>
        )}
        <span className="shrink-0 whitespace-nowrap">
          <OutputState output={output} />
        </span>
        <span className="flex-1" />
        <span className="-mr-1.5 flex shrink-0">
          <IconButton
            icon={Copy}
            label="Copy as markdown"
            data-testid="output-copy"
            disabledReason={hasText ? null : "Nothing to copy yet"}
            onClick={() => copyWithToast(documentForExport(conv))}
          />
          <IconButton
            icon={Download}
            label="Download as .md"
            data-testid="output-download"
            disabledReason={hasText ? null : "Nothing to download yet"}
            onClick={() => downloadText(`${fileName(conv)}.md`, documentForExport(conv))}
          />
          <IconButton
            icon={Printer}
            label="Print or save as PDF"
            data-testid="output-print"
            disabledReason={hasText && !tree.outputInFlight(output) ? null : "Nothing to print yet"}
            onClick={() => printDocument(conv)}
          />
        </span>
      </div>
      <div className="@container">
        <ChangedNote conv={conv} />
      </div>
      <div data-testid="output-document" className={`ticks mt-3 rounded-cell border p-5 ${failed ? "border-fail" : "border-line"}`}>
        {output.status === "waiting" && (
          <div className="space-y-3 py-1" aria-label="Waiting for the document">
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-11/12" />
            <Skeleton className="h-3 w-3/5" />
          </div>
        )}
        {failed && (
          <div role="alert">
            <p className="text-[13.5px] leading-[1.5] [overflow-wrap:anywhere] text-fg">{output.error ?? "The request failed."}</p>
            <p className="mt-1 text-[13px] leading-[1.5] text-muted">Press Combine into one document to try again.</p>
          </div>
        )}
        {hasText && !failed && <DocumentBody conv={conv} text={text} live={tree.outputInFlight(output)} />}
        {output.status === "stopped" && !hasText && <p className="text-[13.5px] leading-[1.5] text-muted">Stopped before any text arrived.</p>}
        {output.status === "truncated" && (
          <p className="mt-4 border-t border-line-soft pt-3 text-[13px] leading-[1.5] text-muted">
            The document reached the model's length limit and was cut off here.
          </p>
        )}
      </div>
    </section>
  );
}
