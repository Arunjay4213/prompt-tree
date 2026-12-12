// Who answers the next message: the model picker, and for a conversation tied to a project folder the
// folder and the read-only coding agent instead. The folder button also ties a conversation to a
// folder (the dialog below). It shows only when a coding agent is set up, or in demo mode.

import * as Dialog from "@radix-ui/react-dialog";
import { FolderCode, FolderPlus } from "lucide-react";
import type { State } from "../store";
import {
  closeProjectDialog,
  openProjectDialog,
  selectModels,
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
  return kind === "ready" || kind === "demo";
}

// Whether the composer row has anything to show for "who answers".
export function selectAnswererShown(s: State): boolean {
  return selectModels(s).length > 1 || agentOffered(s) || Boolean(selectOpenConversation(s)?.project);
}

function folderName(directory: string): string {
  return directory.replace(/\/+$/, "").split("/").pop() || directory;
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
  return (
    <span className={`flex min-w-0 items-center gap-1 ${className}`}>
      <Tip content={`opencode answers in ${project.directory}. It can read and search the files there and cannot change them. Click to see or change the folder.`}>
        <button
          type="button"
          data-testid="project-badge"
          onClick={openProjectDialog}
          className="inline-flex h-[30px] min-w-[64px] shrink items-center gap-1.5 rounded-cell px-2 text-[13px] font-medium text-fg transition-colors duration-150 ease-out-expo hover:bg-surface"
        >
          <FolderCode {...ICON} className="shrink-0 text-muted" />
          <span className="min-w-0 truncate">{folderName(project.directory)}</span>
          {labelled && <span className="label-sm shrink-0 text-muted">read-only</span>}
        </button>
      </Tip>
      {/* The model name gives way first, so the folder name stays readable. */}
      <span className="flex min-w-0 shrink-[4]">
        <ModelPicker scope="agent" className="max-w-full" />
      </span>
      <ProjectDialog />
    </span>
  );
}

function ProjectDialog() {
  const dialog = useStore(selectProjectDialog);
  const project = useStore((s) => selectOpenConversation(s)?.project);
  // A string or null, so the selector returns the same value while nothing changed.
  const lockReason = useStore((s) => {
    const conv = selectOpenConversation(s);
    const allowed = conv ? tree.projectChangeAllowed(conv) : null;
    return allowed && !allowed.ok ? allowed.reason : null;
  });
  const target = useStore((s) => (s.health.kind === "ready" ? s.health.health.agents?.opencode : undefined));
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
              A coding agent (opencode) answers every message of this conversation in the folder. It can read and search the files there and cannot change them,
              run commands or read .env files. Each branch becomes a session in your opencode, titled after this conversation.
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
                  placeholder="/home/you/my-project"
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
