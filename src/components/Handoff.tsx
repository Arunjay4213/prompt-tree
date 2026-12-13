// Send to a coding agent: the select bar above the canvas and the dialog. The flow's states and
// steps are in store.ts (HandoffState); the document comes from tree.handoffDocument.

import * as Dialog from "@radix-ui/react-dialog";
import { Copy, Download } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Conversation, OpencodeTarget } from "../../shared/api";
import {
  cancelHandoff,
  clearPickedCards,
  closeComposer,
  openComposer,
  retryHandoff,
  selectFolderExample,
  selectHandoff,
  selectOpenConversation,
  sendHandoff,
  setHandoffCardTurns,
  setHandoffConstraints,
  setHandoffDirectory,
  setHandoffInstruction,
  setIncludeOutput,
  useStore,
  type HandoffResult,
  type HandoffState,
  type HandoffTarget,
} from "../store";
import { copyText, downloadText, plural } from "../text";
import * as tree from "../tree";
import { Button, CheckRow, IconButton, Label, LabelSm } from "./ui";
import { WorkSessionView, workSentText } from "./WorkSession";

// The output switch's label, or the reason it cannot be used.
function outputLabel(output: tree.HandoffOutput): { label: string; reason: string | null } {
  switch (output.kind) {
    case "combined":
      return { label: "Include the combined document", reason: null };
    case "clips":
      return { label: `Include the ${plural(output.count, "collected clip")}`, reason: null };
    case "none":
      return { label: "Include the output", reason: "Nothing is in the output yet" };
  }
}

function sizeLine(text: string): string {
  return `${text.length.toLocaleString("en-US")} characters · about ${tree.roughTokens(text).toLocaleString("en-US")} tokens`;
}

// ---------- the bar above the canvas ----------

// Shown in select mode, under the top bar (laid out like the conflict bar: one row when the column
// is wide, the buttons on a second row when it is narrow).
export function HandoffBar() {
  const conv = useStore(selectOpenConversation);
  const handoff = useStore(selectHandoff);
  if (!conv || handoff.kind === "idle") return null;
  const { pick } = handoff;
  const count = pick.threadIds.filter((id) => tree.findThread(conv, id)).length;
  const output = tree.handoffOutput(conv);
  const { label, reason } = outputLabel(output);
  const doc = tree.handoffDocument(conv, pick);
  return (
    <div data-testid="handoff-bar" className="@container shrink-0 border-b border-accent bg-bg">
      <div className="flex flex-col gap-2 px-4 py-2 @min-[760px]:flex-row @min-[760px]:items-center @min-[760px]:gap-4">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1">
          <div className="flex min-h-[30px] items-center gap-3">
            <span className="dot shrink-0 bg-accent" aria-hidden />
            <p className="text-[13.5px] leading-[1.4] font-medium whitespace-nowrap text-fg" data-testid="handoff-count">
              {plural(count, "card")} selected
            </p>
          </div>
          <CheckRow checked={pick.includeOutput} onChange={setIncludeOutput} disabledReason={reason} data-testid="handoff-include-output">
            {label}
          </CheckRow>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 pl-[18px] @min-[760px]:pl-0">
          {count === 0 ? (
            <span className="mr-1 text-[13px] text-muted">Click cards to select them.</span>
          ) : (
            <Button size="sm" variant="ghost" data-testid="handoff-clear" onClick={clearPickedCards}>
              Clear
            </Button>
          )}
          <Button size="sm" data-testid="handoff-cancel" onClick={cancelHandoff}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" data-testid="handoff-open" disabledReason={doc.kind === "refused" ? doc.reason : null} onClick={openComposer}>
            Send to coding agent
          </Button>
        </div>
      </div>
      <HandoffDialog conv={conv} handoff={handoff} />
    </div>
  );
}

// ---------- the dialog ----------

type Tab = "work" | "opencode" | "claude" | "other";
// A project conversation offers "Working session" first.
const WORK_TAB: { value: Tab; label: string } = { value: "work", label: "Working session" };
const TABS: { value: Tab; label: string }[] = [
  { value: "opencode", label: "opencode" },
  { value: "claude", label: "Claude Code" },
  { value: "other", label: "Other agent" },
];

function HandoffDialog({ conv, handoff }: { conv: Conversation; handoff: Exclude<HandoffState, { kind: "idle" }> }) {
  const open = handoff.kind !== "selecting";
  // Kept here, so going back from a failure shows the same agent and choices.
  const [tab, setTab] = useState<Tab>(conv.project ? "work" : "opencode");
  const [addToGitignore, setAddToGitignore] = useState(false);
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && handoff.kind !== "sending" && closeComposer()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 grid items-start justify-items-center overflow-y-auto bg-overlay p-4 sm:px-6 sm:pt-[6vh]">
          <Dialog.Content
            data-testid="handoff-dialog"
            data-state-kind={handoff.kind}
            className="dialog-content ticks w-full max-w-[640px] rounded-panel border border-fg bg-bg p-5 outline-none sm:p-6"
          >
            {handoff.kind === "sent" ? (
              <SentView sent={handoff.sent} />
            ) : handoff.kind === "failed" ? (
              <FailedView reason={handoff.reason} />
            ) : (
              <Compose conv={conv} handoff={handoff} tab={tab} setTab={setTab} addToGitignore={addToGitignore} setAddToGitignore={setAddToGitignore} />
            )}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Compose({
  conv,
  handoff,
  tab,
  setTab,
  addToGitignore,
  setAddToGitignore,
}: {
  conv: Conversation;
  handoff: Extract<HandoffState, { kind: "selecting" | "composing" | "sending" }>;
  tab: Tab;
  setTab: (tab: Tab) => void;
  addToGitignore: boolean;
  setAddToGitignore: (add: boolean) => void;
}) {
  const opencode = useStore((s) => (s.health.kind === "ready" ? s.health.health.handoff?.opencode : undefined));
  const directory = useStore((s) => s.handoffDirectory);
  const { pick } = handoff;
  const doc = useMemo(() => tree.handoffDocument(conv, pick), [conv, pick]);
  const output = tree.handoffOutput(conv);
  const { label, reason } = outputLabel(output);
  const sending: HandoffTarget | null = handoff.kind === "sending" ? handoff.target : null;
  const text = doc.kind === "ready" ? doc.text : "";
  const cards = pick.threadIds.filter((id) => tree.findThread(conv, id)).length;
  const blocked = doc.kind === "refused" ? doc.reason : sending ? "Sending..." : null;

  return (
    <>
      <Dialog.Title className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">Send to coding agent</Dialog.Title>
      <Dialog.Description className="mt-1 text-[14px] leading-[1.5] text-pretty text-muted">
        {cards === 0 && pick.includeOutput && output.kind !== "none" ? (
          "The output, each part tagged with its branch, then your constraints"
        ) : (
          <>
            {pick.includeOutput && output.kind !== "none" ? "The output and " : ""}
            {plural(cards, "picked card")}
            {pick.cardTurns === "path" ? " with the messages on their path from the first question" : " with only their own messages"}, each tagged with its branch, then your constraints
          </>
        )}
        {tree.hasDecisions(conv) ? ", the decisions, rejected options and open questions" : ""}, and the task last.
      </Dialog.Description>

      <section className="mt-5">
        <Label>Task</Label>
        <AutoTextarea
          value={pick.instruction}
          onChange={setHandoffInstruction}
          label="Task for the agent"
          testId="handoff-instruction"
          placeholder="Optional: what should the agent do? For example: Implement option B in this repo."
        />
      </section>

      <section className="mt-4">
        <Label>Constraints</Label>
        <AutoTextarea
          value={pick.constraints}
          onChange={setHandoffConstraints}
          label="Constraints for the agent, one per line"
          testId="handoff-constraints"
          rows={1}
          placeholder="Optional, one per line. For example: No new dependencies."
        />
      </section>

      <section className="mt-5">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
          <Label>Preview</Label>
          <span className="label-sm num text-muted" data-testid="handoff-size">
            {doc.kind === "ready" ? sizeLine(text) : doc.reason}
          </span>
        </div>
        <pre
          data-testid="handoff-preview"
          className="scroll-y mt-2 max-h-[200px] overflow-x-hidden rounded-cell border border-line-soft bg-surface px-3 py-2.5 font-mono text-[12px] leading-[1.55] break-words whitespace-pre-wrap text-fg"
        >
          {text}
        </pre>
        <div className="mt-2 flex flex-wrap gap-x-4">
          <CheckRow checked={pick.includeOutput} onChange={setIncludeOutput} disabledReason={reason}>
            {label}
          </CheckRow>
          <CheckRow checked={pick.cardTurns === "own"} onChange={(on) => setHandoffCardTurns(on ? "own" : "path")} data-testid="handoff-own-only">
            Only the picked cards' own messages
          </CheckRow>
        </div>
      </section>

      <section className="mt-5">
        <Label>Agent</Label>
        <div role="tablist" aria-label="Agent" className="mt-2 flex w-fit max-w-full items-center rounded-cell border border-line p-[2px]">
          {(conv.project ? [WORK_TAB, ...TABS] : TABS).map((t) => (
            <button
              key={t.value}
              type="button"
              role="tab"
              aria-selected={tab === t.value}
              data-testid={`handoff-tab-${t.value}`}
              onClick={() => setTab(t.value)}
              className={`h-[30px] rounded-[4px] px-3 text-[13px] font-medium whitespace-nowrap transition-colors ${tab === t.value ? "bg-fg text-bg" : "text-muted hover:text-fg"}`}
            >
              {t.label}
            </button>
          ))}
        </div>
        <div className="mt-3">
          {tab === "work" && conv.project && <WorkSessionView conv={conv} blocked={blocked} sending={sending} />}
          {tab === "opencode" && <OpencodeTargetView target={opencode} directory={directory} blocked={blocked} sending={sending} />}
          {tab === "claude" && (
            <>
              <p className="text-[13.5px] leading-[1.5] text-pretty text-muted">
                Writes the document to <span className="font-mono text-[12.5px] text-fg">.prompt-tree/context-&lt;date-time&gt;.md</span> in the project folder and
                gives you one command that starts Claude Code with it as the first message.
              </p>
              <DirectoryField directory={directory} />
              <CheckRow className="mt-2" checked={addToGitignore} onChange={setAddToGitignore} data-testid="handoff-gitignore">
                Add .prompt-tree/ to this project's .gitignore
              </CheckRow>
              <div className="mt-3 flex flex-wrap justify-end gap-2">
                <Button
                  variant="primary"
                  data-testid="handoff-write-file"
                  disabledReason={blocked ?? (directory.trim() === "" ? "Type the project folder first" : null)}
                  onClick={() => void sendHandoff("claude-file", { addToGitignore })}
                >
                  {sending === "claude-file" ? "Writing..." : "Write file"}
                </Button>
              </div>
            </>
          )}
          {tab === "other" && <OtherTargetView conv={conv} text={text} blocked={doc.kind === "refused" ? doc.reason : null} />}
        </div>
      </section>

      <div className="mt-6 flex justify-end border-t border-line-soft pt-4">
        <Button data-testid="handoff-close" disabledReason={sending ? "Wait for the request to finish" : null} onClick={closeComposer}>
          Back to selection
        </Button>
      </div>
    </>
  );
}

function OpencodeTargetView({
  target,
  directory,
  blocked,
  sending,
}: {
  target: OpencodeTarget | undefined;
  directory: string;
  blocked: string | null;
  sending: HandoffTarget | null;
}) {
  if (target === undefined || target.kind === "not_configured") {
    return (
      <div data-testid="handoff-opencode-off" className="rounded-cell bg-surface px-3 py-2.5">
        <LabelSm className="text-fg">Not configured</LabelSm>
        <p className="mt-1 text-[13.5px] leading-[1.5] text-pretty text-muted">
          {target?.reason ?? "The server did not say whether opencode is set up."}
        </p>
      </div>
    );
  }
  const reason = blocked ?? (directory.trim() === "" ? "Type the project folder first" : null);
  return (
    <>
      <p className="text-[13.5px] leading-[1.5] text-pretty text-muted">
        Starts a new session in your opencode at <span className="font-mono text-[12.5px] text-fg">{target.url}</span>, with the agent and tools your
        opencode has. Context only adds the document without a model call; it goes to the agent with your first message there. Send and start begins work now.
      </p>
      <DirectoryField directory={directory} />
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button data-testid="handoff-opencode-context" disabledReason={reason} onClick={() => void sendHandoff("opencode-context", { addToGitignore: false })}>
          {sending === "opencode-context" ? "Sending..." : "Send as context only"}
        </Button>
        <Button variant="primary" data-testid="handoff-opencode-start" disabledReason={reason} onClick={() => void sendHandoff("opencode-start", { addToGitignore: false })}>
          {sending === "opencode-start" ? "Sending..." : "Send and start"}
        </Button>
      </div>
    </>
  );
}

function OtherTargetView({ conv, text, blocked }: { conv: Conversation; text: string; blocked: string | null }) {
  const [copied, setCopied] = useCopied();
  return (
    <>
      <p className="text-[13.5px] leading-[1.5] text-pretty text-muted">Paste the document into any agent, or give it the file.</p>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button
          icon={Copy}
          data-testid="handoff-copy"
          disabledReason={blocked}
          onClick={() => void copyText(text).then((ok) => setCopied(ok ? "Copied" : "Copy failed"))}
        >
          {copied ?? "Copy to clipboard"}
        </Button>
        <Button variant="primary" icon={Download} data-testid="handoff-save" disabledReason={blocked} onClick={() => downloadText(`${fileBase(conv)}-context.md`, text)}>
          Save as file
        </Button>
      </div>
    </>
  );
}

function fileBase(conv: Conversation): string {
  const base = tree
    .conversationTitle(conv)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50)
    .replace(/-$/, "");
  return base || "prompt-tree";
}

function DirectoryField({ directory }: { directory: string }) {
  const folderExample = useStore(selectFolderExample);
  return (
    <label className="mt-3 block">
      <span className="text-[13px] font-medium text-fg">Project folder</span>
      <input
        data-testid="handoff-directory"
        value={directory}
        onChange={(e) => setHandoffDirectory(e.target.value)}
        placeholder={folderExample}
        spellCheck={false}
        autoComplete="off"
        className="mt-1.5 block h-[38px] w-full rounded-cell border border-line bg-bg px-3 font-mono text-[13px] text-fg outline-none transition-colors placeholder:text-muted focus:border-fg"
      />
    </label>
  );
}

function AutoTextarea({
  value,
  onChange,
  label,
  placeholder,
  testId,
  rows = 2,
}: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  placeholder: string;
  testId: string;
  rows?: number;
}) {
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
        data-testid={testId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={rows}
        aria-label={label}
        placeholder={placeholder}
        className={`block ${rows === 1 ? "min-h-[46px]" : "min-h-[64px]"} w-full resize-none bg-transparent px-3 py-2.5 text-[15px] leading-[1.5] text-fg outline-none placeholder:text-muted`}
      />
    </div>
  );
}

// A short "Copied" in place of a button's text, since the page's toast sits under the dialog.
function useCopied(): [string | null, (text: string) => void] {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (text === null) return;
    const timer = setTimeout(() => setText(null), 1500);
    return () => clearTimeout(timer);
  }, [text]);
  return [text, setText];
}

// ---------- after sending ----------

function CommandBox({ command }: { command: string }) {
  const [copied, setCopied] = useCopied();
  return (
    <div className="mt-2 flex items-start gap-2 rounded-panel bg-panel py-2 pr-2 pl-3">
      <code data-testid="handoff-command" className="min-w-0 flex-1 py-1 font-mono text-[12.5px] leading-[1.55] break-all text-panel-fg">
        {command}
      </code>
      <IconButton
        icon={Copy}
        label={copied ?? "Copy command"}
        className="shrink-0 text-panel-muted hover:bg-panel-2 hover:text-panel-fg"
        onClick={() => void copyText(command).then((ok) => setCopied(ok ? "Copied" : "Copy failed"))}
      />
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_1fr] items-baseline gap-3 border-b border-line-soft py-2 last:border-b-0">
      <LabelSm className="text-muted">{label}</LabelSm>
      <div className="min-w-0 text-[13.5px] leading-[1.45] [overflow-wrap:anywhere] text-fg">{children}</div>
    </div>
  );
}

function SentView({ sent }: { sent: HandoffResult }) {
  if (sent.kind === "work") return <WorkSentView result={sent.result} />;
  return <HandoffSentView sent={sent} />;
}

function WorkSentView({ result }: { result: Extract<HandoffResult, { kind: "work" }>["result"] }) {
  const text = workSentText(result);
  return (
    <div data-testid="handoff-sent" data-sent-kind="work">
      <div className="flex items-center gap-2">
        <span className="dot shrink-0 bg-accent" aria-hidden />
        <LabelSm className="text-fg">{text.label}</LabelSm>
      </div>
      <Dialog.Title className="mt-2 text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">{text.title}</Dialog.Title>
      <Dialog.Description className="mt-1 text-[14px] leading-[1.5] text-pretty text-muted">{text.description}</Dialog.Description>
      <div className="mt-4 border-y border-line-soft">
        <Field label="Session">{result.title}</Field>
        <Field label="Id">
          <span className="font-mono text-[12.5px]">{result.sessionId}</span>
        </Field>
        <Field label="Folder">
          <span className="font-mono text-[12.5px]">{result.directory}</span>
        </Field>
      </div>
      <div className="mt-4">
        <Label>{text.open}</Label>
        <CommandBox command={result.command} />
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button variant="primary" data-testid="handoff-done" onClick={cancelHandoff}>
          Done
        </Button>
      </div>
    </div>
  );
}

function HandoffSentView({ sent }: { sent: Exclude<HandoffResult, { kind: "work" }> }) {
  const password = useStore((s) => s.health.kind === "ready" && s.health.health.handoff?.opencode.kind === "ready" && s.health.health.handoff.opencode.password);
  return (
    <div data-testid="handoff-sent">
      <div className="flex items-center gap-2">
        <span className="dot shrink-0 bg-pass" aria-hidden />
        <LabelSm className="text-pass">{sent.kind === "opencode" ? (sent.result.mode === "start" ? "Agent started" : "Sent as context") : "File written"}</LabelSm>
      </div>
      <Dialog.Title className="mt-2 text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">
        {sent.kind === "opencode" ? "The opencode session is ready" : "The context file is ready"}
      </Dialog.Title>
      <Dialog.Description className="mt-1 text-[14px] leading-[1.5] text-pretty text-muted">
        {sent.kind === "file"
          ? "Run this command in a terminal. It starts Claude Code in the project folder with the file as its first message."
          : sent.result.mode === "context"
            ? "opencode holds the document and has not called a model. It reaches the agent together with your first message in the session."
            : "The agent is working on the document now. Open the session to follow it."}
      </Dialog.Description>
      <div className="mt-4 border-y border-line-soft">
        {sent.kind === "opencode" ? (
          <>
            <Field label="Session">{sent.result.title}</Field>
            <Field label="Id">
              <span className="font-mono text-[12.5px]">{sent.result.sessionId}</span>
            </Field>
            <Field label="Folder">
              <span className="font-mono text-[12.5px]">{sent.result.directory}</span>
            </Field>
          </>
        ) : (
          <>
            <Field label="File">
              <span className="font-mono text-[12.5px]">{sent.result.path}</span>
            </Field>
            <Field label="Gitignore">
              {sent.result.gitignore === "added"
                ? "Added .prompt-tree/ to the project's .gitignore."
                : sent.result.gitignore === "present"
                  ? "The project's .gitignore already ignores .prompt-tree/."
                  : "Not ignored yet. Add .prompt-tree/ to the project's .gitignore so context files are not committed."}
            </Field>
          </>
        )}
      </div>
      <div className="mt-4">
        <Label>{sent.kind === "opencode" ? "Open it in opencode" : "Start Claude Code"}</Label>
        <CommandBox command={sent.result.command} />
        {sent.kind === "opencode" && password && (
          <p className="mt-2 text-[13px] leading-[1.5] text-muted">The terminal needs OPENCODE_SERVER_PASSWORD set to your opencode server's password.</p>
        )}
      </div>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button data-testid="handoff-back" onClick={closeComposer}>
          Back to selection
        </Button>
        <Button variant="primary" data-testid="handoff-done" onClick={cancelHandoff}>
          Done
        </Button>
      </div>
    </div>
  );
}

function FailedView({ reason }: { reason: string }) {
  return (
    <div data-testid="handoff-failed">
      <Dialog.Title className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">Not sent</Dialog.Title>
      <Dialog.Description asChild>
        <div role="alert" className="mt-3 rounded-cell border border-fail px-3 py-2.5">
          <LabelSm className="text-fail">Failed</LabelSm>
          <p className="mt-1 text-[13.5px] leading-[1.5] [overflow-wrap:anywhere] text-fg" data-testid="handoff-reason">
            {reason}
          </p>
        </div>
      </Dialog.Description>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button data-testid="handoff-failed-close" onClick={closeComposer}>
          Close
        </Button>
        <Button variant="primary" data-testid="handoff-retry" onClick={retryHandoff}>
          Back to the dialog
        </Button>
      </div>
    </div>
  );
}
