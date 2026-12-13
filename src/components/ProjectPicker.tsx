// Who answers the next message: the model picker, and for a conversation tied to a project folder the
// folder and the read-only coding agent instead. The folder button also ties a conversation to a
// folder (the dialog below). It shows only when a coding agent is set up, or in demo mode.

import * as Dialog from "@radix-ui/react-dialog";
import { useLayoutEffect, useRef, useState } from "react";
import { FolderCode, FolderPlus } from "lucide-react";
import type { State } from "../store";
import {
  closeProjectDialog,
  openProjectDialog,
  selectFolderExample,
  selectModels,
  selectNextAgent,
  selectOpenConversation,
  selectProjectDialog,
  setProjectDirectory,
  tieProject,
  untieProject,
  useStore,
} from "../store";
import * as tree from "../tree";
import { ModelPicker } from "./ModelPicker";
import { Button, ICON, IconButton, LabelSm, Tip } from "./ui";

// Whether project conversations can be offered: a coding agent is set up, or demo mode.
function agentOffered(s: State): boolean {
  if (s.health.kind !== "ready") return false;
  const kind = s.health.health.agents?.opencode.kind;
  return kind === "ready" || kind === "demo" || s.health.health.agents?.["claude-code"]?.kind === "ready";
}

// The names of the agents that can answer here, for the folder texts ("opencode", "Claude Code").
function selectAgentNames(s: State): string {
  const agents = s.health.kind === "ready" ? s.health.health.agents : undefined;
  const names = [agents?.opencode.kind === "ready" ? "opencode" : null, agents?.["claude-code"]?.kind === "ready" ? "Claude Code" : null].filter((n) => n !== null);
  return names.length === 0 ? "opencode" : names.join(" or ");
}

// Whether the composer row has anything to show for "who answers".
export function selectAnswererShown(s: State): boolean {
  return selectModels(s).length > 1 || agentOffered(s) || Boolean(selectOpenConversation(s)?.project);
}

function folderName(directory: string): string {
  // Both separators, because a Windows folder is written with backslashes.
  return directory.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || directory;
}

// `labelled`: the tie button has its words next to the icon (the start box has room for them).
// `several`: the model picker can tick several models (only for a conversation that is not tied).
export function Answerer({ className = "", labelled = false, several = false }: { className?: string; labelled?: boolean; several?: boolean }) {
  const project = useStore((s) => selectOpenConversation(s)?.project);
  const offered = useStore(agentOffered);
  if (!project) {
    return (
      <span className={`flex min-w-0 items-center gap-1 ${className}`}>
        <ModelPicker several={several} className="max-w-full" />
        {offered &&
          (labelled ? (
            <Tip content="Answer from a project folder with a read-only coding agent">
              <button type="button" data-testid="project-tie" onClick={openProjectDialog} className="action-btn shrink-0">
                <FolderPlus {...ICON} />
                Project folder
              </button>
            </Tip>
          ) : (
            <IconButton icon={FolderPlus} label="Answer from a project folder with a read-only coding agent" data-testid="project-tie" onClick={openProjectDialog} />
          ))}
        <ProjectDialog />
      </span>
    );
  }
  return <TiedAnswerer className={className} labelled={labelled} directory={project.directory} />;
}

// How the folder chip of a tied conversation shows.
// full: the folder icon and the folder name.
// icon: the icon only (the name is in its tooltip), because the row is too narrow for the name and
//       the model name both: the folder name gives way before the model name is cut.
type FolderChip = "full" | "icon";

// The widths around the names: chip padding, icon and gap (42), the gap between chip and picker (4),
// the picker's padding, chevron and gap (37).
const CHIP_FRAME = 42;
const PICKER_FRAME = 41;

// The smallest px limit in a computed max-width ("260px", "min(100%, 288.3px)"), or Infinity.
function pxLimit(maxWidth: string): number {
  const values = [...maxWidth.matchAll(/([\d.]+)px/g)].map((m) => Number(m[1]));
  return values.length > 0 ? Math.min(...values) : Infinity;
}

function TiedAnswerer({ className, labelled, directory }: { className: string; labelled: boolean; directory: string }) {
  const root = useRef<HTMLSpanElement>(null);
  const [chip, setChip] = useState<FolderChip>("full");
  // The room is the row the parent marks with data-answerer-room (its width does not depend on the
  // chip), or the parent. A change of its width renders again, so the choice below is made again.
  const [, setRoomWidth] = useState(0);
  useLayoutEffect(() => {
    const el = root.current;
    const room = el?.closest<HTMLElement>("[data-answerer-room]") ?? el?.parentElement;
    if (!room) return;
    const observer = new ResizeObserver(() => setRoomWidth(room.clientWidth));
    observer.observe(room);
    return () => observer.disconnect();
  }, []);
  // Made from the names' natural widths and the room, never from the chip itself, so it settles at
  // once and is made again on every render (the composer's buttons give up room around it first).
  useLayoutEffect(() => {
    const el = root.current;
    const room = el?.closest<HTMLElement>("[data-answerer-room]") ?? el?.parentElement;
    const name = el?.querySelector<HTMLElement>('[data-testid="model-picker"] span');
    const folder = el?.querySelector<HTMLElement>('[data-testid="project-badge"] [data-folder-name]');
    const label = el?.querySelector<HTMLElement>("[data-read-only]");
    if (!el || !room || !folder) return;
    const need = Math.min(folder.scrollWidth, 200) + CHIP_FRAME + (label ? label.scrollWidth + 6 : 0) + (name ? name.scrollWidth + PICKER_FRAME : 0);
    const available = Math.min(room.clientWidth, pxLimit(getComputedStyle(el).maxWidth));
    const next: FolderChip = need <= available ? "full" : "icon";
    if (next !== chip) setChip(next);
  });
  const shown = folderName(directory);
  const agent = useStore((s) => (selectNextAgent(s) === "claude-code" ? "Claude Code" : "opencode"));
  return (
    <span ref={root} data-testid="answerer" data-chip={chip} className={`flex min-w-0 items-center gap-1 ${className}`}>
      <Tip content={`${agent} answers in ${directory}. It can read and search the files there and cannot change them. Click to see or change the folder.`}>
        <button
          type="button"
          data-testid="project-badge"
          onClick={openProjectDialog}
          className="inline-flex h-[30px] min-w-0 shrink-0 items-center gap-1.5 rounded-cell px-2 text-[13px] font-medium text-fg transition-colors duration-150 ease-out-expo hover:bg-surface"
        >
          <FolderCode {...ICON} className="shrink-0 text-muted" />
          {/* In icon state the name stays for screen readers and for the composer's width measure. */}
          <span data-folder-name className={chip === "full" ? "max-w-[200px] min-w-0 truncate" : "sr-only"}>
            {shown}
          </span>
          {labelled && (
            <span data-read-only className={chip === "full" ? "label-sm shrink-0 text-muted" : "sr-only"}>
              read-only
            </span>
          )}
        </button>
      </Tip>
      <span className="flex min-w-[72px] shrink">
        <ModelPicker scope="agent" className="max-w-full" />
      </span>
      <ProjectDialog />
    </span>
  );
}

function ProjectDialog() {
  const dialog = useStore(selectProjectDialog);
  const folderExample = useStore(selectFolderExample);
  const project = useStore((s) => selectOpenConversation(s)?.project);
  // A string or null, so the selector returns the same value while nothing changed.
  const lockReason = useStore((s) => {
    const conv = selectOpenConversation(s);
    const allowed = conv ? tree.projectChangeAllowed(conv) : null;
    return allowed && !allowed.ok ? allowed.reason : null;
  });
  const target = useStore((s) => (s.health.kind === "ready" ? s.health.health.agents?.opencode : undefined));
  const agents = useStore(selectAgentNames);
  const open = dialog.kind !== "closed";
  const directory = dialog.kind === "closed" ? "" : dialog.directory;
  const checking = dialog.kind === "checking";
  const locked = project !== undefined && lockReason !== null;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && closeProjectDialog()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 grid items-start justify-items-center overflow-y-auto bg-overlay p-4 sm:px-6 sm:pt-[10vh]">
          <Dialog.Content data-testid="project-dialog" className="dialog-content ticks w-full max-w-[520px] rounded-panel border border-fg bg-bg p-5 outline-none sm:p-6">
            <Dialog.Title className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">{project ? "Project folder" : "Answer from a project folder"}</Dialog.Title>
            <Dialog.Description className="mt-1 text-[14px] leading-[1.5] text-pretty text-muted">
              A coding agent ({agents}, the agent of the model you pick) answers every message of this conversation in the folder. It can read and search the
              files there and cannot change them or run commands. Each branch becomes a session of that agent: in your opencode, titled after this conversation,
              or in Claude Code's session list for the folder.
            </Dialog.Description>
            {target?.kind === "demo" && (
              <p className="mt-2 text-[13.5px] leading-[1.5] text-pretty text-muted">Demo mode does not connect to opencode: answers here are recorded or sample answers.</p>
            )}
            <form
              className="mt-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!locked) void tieProject();
              }}
            >
              <label className="block">
                <span className="text-[13px] font-medium text-fg">Folder</span>
                <input
                  data-testid="project-directory"
                  value={directory}
                  readOnly={locked || checking}
                  onChange={(e) => setProjectDirectory(e.target.value)}
                  placeholder={folderExample}
                  spellCheck={false}
                  autoComplete="off"
                  autoFocus
                  className="mt-1.5 block h-[38px] w-full rounded-cell border border-line bg-bg px-3 font-mono text-[13px] text-fg outline-none transition-colors read-only:bg-surface placeholder:text-muted focus:border-fg"
                />
              </label>
              {locked && <p className="mt-2 text-[13px] leading-[1.5] text-pretty text-muted">{lockReason}</p>}
              {dialog.kind === "failed" && (
                <div role="alert" data-testid="project-error" className="mt-3 rounded-cell border border-fail px-3 py-2.5">
                  <LabelSm className="text-fail">Not tied</LabelSm>
                  <p className="mt-1 text-[13.5px] leading-[1.5] [overflow-wrap:anywhere] text-fg">{dialog.reason}</p>
                </div>
              )}
              <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-4">
                {project && (
                  <Button variant="ghost" data-testid="project-untie" disabledReason={checking ? "Checking the folder" : null} onClick={untieProject} tip="New messages go to the chosen model again. Answers so far stay as they are.">
                    Untie
                  </Button>
                )}
                <span className="flex-1" />
                <Button data-testid="project-cancel" disabledReason={checking ? "Checking the folder" : null} onClick={closeProjectDialog}>
                  {locked ? "Close" : "Cancel"}
                </Button>
                {!locked && (
                  <Button type="submit" variant="primary" data-testid="project-save" disabledReason={directory.trim() === "" ? "Type the folder first" : checking ? "Checking the folder" : null}>
                    {checking ? "Checking..." : project ? "Change folder" : "Tie to folder"}
                  </Button>
                )}
              </div>
            </form>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
