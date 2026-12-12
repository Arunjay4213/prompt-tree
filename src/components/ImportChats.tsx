// "Import chats" in the sidebar: bring a ChatGPT, Claude or Open WebUI export in as trees.
// The file is read by a worker in this browser (src/importWorker.ts) and never uploaded. The person sees
// the chats first (branched ones on top), picks some or all, and only those are saved to the local
// server, each as a normal conversation marked as imported. A chat imported before keeps its id, so it
// is shown as already imported and never saved twice.

import * as Dialog from "@radix-ui/react-dialog";
import { FileUp, GitBranch, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import * as api from "../api";
import { SOURCE_LABEL, type ChatSummary } from "../importChats";
import type { ImportWorkerReply, ImportWorkerRequest } from "../importWorker";
import { closeSidebarIfCompact, openConversation, reloadList, useStore } from "../store";
import { plural, relativeTime } from "../text";
import { Button, CheckMark, ICON, LabelSm } from "./ui";

// Where the import is.
// choosing:  waiting for a file; `problems` are the files of the last try that could not be used.
// reading:   the worker reads file `index` of `total`.
// listed:    the chats are shown and can be picked.
// importing: the picked chats are being saved, `saved` of `total`.
// done:      finished; the conversations that were saved, and how many were already there.
// failed:    a save failed; what was saved before it stays.
type ImportState =
  | { kind: "choosing"; problems: { name: string; reason: string }[] }
  | { kind: "reading"; name: string; index: number; total: number }
  | { kind: "listed"; chats: ChatSummary[]; empty: number; problems: { name: string; reason: string }[] }
  | { kind: "importing"; saved: number; total: number }
  | { kind: "done"; saved: { id: string; title: string }[]; existing: number }
  | { kind: "failed"; reason: string; saved: number };

const CHOOSING: ImportState = { kind: "choosing", problems: [] };
// Rows drawn at once; search narrows a longer list. Picking all still picks every match.
const SHOWN_ROWS = 150;

export function ImportChats() {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<ImportState>(CHOOSING);
  const worker = useRef<Worker | null>(null);

  const close = (next: boolean) => {
    if (next) return setOpen(true);
    if (state.kind === "importing") return; // saving cannot be left half done
    setOpen(false);
    worker.current?.terminate();
    worker.current = null;
    setTimeout(() => setState(CHOOSING), 250);
  };

  useEffect(() => () => worker.current?.terminate(), []);

  const readFiles = (files: File[]) => {
    worker.current?.terminate();
    const w = new Worker(new URL("../importWorker.ts", import.meta.url), { type: "module" });
    worker.current = w;
    w.onmessage = (event: MessageEvent<ImportWorkerReply>) => {
      const reply = event.data;
      if (reply.kind === "reading") setState({ kind: "reading", name: reply.name, index: reply.index, total: reply.total });
      else if (reply.kind === "listed") {
        setState(reply.chats.length === 0 ? { kind: "choosing", problems: reply.problems.length > 0 ? reply.problems : [{ name: files[0]?.name ?? "", reason: "The file holds no chats with messages." }] } : { kind: "listed", chats: reply.chats, empty: reply.empty, problems: reply.problems });
      }
    };
    w.onerror = () => setState({ kind: "choosing", problems: [{ name: files[0]?.name ?? "", reason: "The file could not be read. It may be too large for this browser's memory." }] });
    w.postMessage({ kind: "read", files } satisfies ImportWorkerRequest);
    setState({ kind: "reading", name: files[0]?.name ?? "", index: 0, total: files.length });
  };

  const importChats = (ids: string[]) => {
    const w = worker.current;
    if (w === null) return;
    setState({ kind: "importing", saved: 0, total: ids.length });
    const saved: { id: string; title: string }[] = [];
    let existing = 0;
    let handled = 0;
    // Batches are saved one after another, in the order the worker sends them.
    let chain = Promise.resolve();
    w.onmessage = (event: MessageEvent<ImportWorkerReply>) => {
      const reply = event.data;
      if (reply.kind !== "built") return;
      chain = chain.then(async () => {
        for (const conv of reply.conversations) {
          const result = await api.saveConversation(conv, "new");
          if (result.kind === "saved") saved.push({ id: conv.id, title: conv.title });
          else existing++;
          handled++;
          setState({ kind: "importing", saved: Math.min(handled, ids.length), total: ids.length });
        }
        if (reply.done) {
          await reloadList();
          setState({ kind: "done", saved, existing });
        }
      }).catch(async (err: unknown) => {
        w.onmessage = null;
        await reloadList();
        setState({ kind: "failed", reason: err instanceof Error ? err.message : "The server did not answer.", saved: saved.length });
      });
    };
    w.postMessage({ kind: "build", ids, importedAt: Date.now() } satisfies ImportWorkerRequest);
  };

  return (
    <Dialog.Root open={open} onOpenChange={close}>
      <Dialog.Trigger asChild>
        <Button variant="ghost" size="sm" icon={FileUp} className="mt-1.5 w-full" data-testid="import-open">
          Import chats
        </Button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="dialog-overlay fixed inset-0 z-50 grid items-start justify-items-center overflow-y-auto bg-overlay p-4 sm:px-6 sm:pt-[6vh]">
          <Dialog.Content
            data-testid="import-dialog"
            data-state-kind={state.kind}
            aria-describedby={undefined}
            className="dialog-content ticks w-full max-w-[640px] rounded-panel border border-fg bg-bg p-5 outline-none sm:p-6"
          >
            <Dialog.Title className="text-[18px] leading-[1.3] font-medium tracking-[-0.01em]">Import chats</Dialog.Title>
            {state.kind === "choosing" && <Choose problems={state.problems} onFiles={readFiles} />}
            {state.kind === "reading" && (
              <Progress
                label={state.total > 1 ? `Reading file ${state.index + 1} of ${state.total}` : "Reading the file"}
                detail={state.name}
              />
            )}
            {state.kind === "listed" && <Pick listed={state} onImport={importChats} onBack={() => setState(CHOOSING)} />}
            {state.kind === "importing" && <Progress label={`Importing ${state.saved} of ${plural(state.total, "chat")}`} detail="Saving them as conversations on this computer." />}
            {state.kind === "done" && <Done saved={state.saved} existing={state.existing} onClose={() => close(false)} />}
            {state.kind === "failed" && (
              <div className="mt-2">
                <p className="text-[14px] leading-[1.5] text-pretty text-muted">
                  The import stopped: {state.reason} {state.saved > 0 ? `${plural(state.saved, "conversation")} were saved before that and are in the list.` : "Nothing was saved."}
                </p>
                <div className="mt-6 flex justify-end">
                  <Button onClick={() => close(false)}>Close</Button>
                </div>
              </div>
            )}
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Choose({ problems, onFiles }: { problems: { name: string; reason: string }[]; onFiles: (files: File[]) => void }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="mt-1">
      <p className="text-[14px] leading-[1.5] text-pretty text-muted">
        Bring your history in from ChatGPT, Claude or Open WebUI. Every edited message and regenerated answer becomes its own branch, so you see the
        versions the chat app hides. The file is read in this browser and never uploaded.
      </p>
      <ul className="mt-4 space-y-2 border-y border-line-soft py-3 text-[13px] leading-[1.45] text-muted">
        <li>
          <span className="font-medium text-fg">ChatGPT:</span> Settings, Data controls, Export data. Unzip the download and pick{" "}
          <span className="font-mono text-[12px] text-fg">conversations.json</span> (large exports have several{" "}
          <span className="font-mono text-[12px] text-fg">conversations-000.json</span> files: pick them all).
        </li>
        <li>
          <span className="font-medium text-fg">Claude:</span> Settings, Privacy, Export data. Unzip it and pick{" "}
          <span className="font-mono text-[12px] text-fg">conversations.json</span>.
        </li>
        <li>
          <span className="font-medium text-fg">Open WebUI:</span> the JSON from Export chat or Export all chats.
        </li>
      </ul>
      {problems.length > 0 && (
        <div className="mt-3" data-testid="import-problems">
          {problems.map((p) => (
            <p key={p.name} className="text-[13px] leading-[1.45] text-fail">
              <span className="font-medium">{p.name}:</span> {p.reason}
            </p>
          ))}
        </div>
      )}
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        multiple
        hidden
        data-testid="import-file"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
      <div className="mt-5 flex justify-end gap-2">
        <Dialog.Close asChild>
          <Button>Cancel</Button>
        </Dialog.Close>
        <Button variant="primary" icon={FileUp} onClick={() => input.current?.click()}>
          Choose file
        </Button>
      </div>
    </div>
  );
}

function Progress({ label, detail }: { label: string; detail: string }) {
  return (
    <div className="mt-4 mb-2" role="status">
      <div className="flex items-center gap-2.5">
        <span className="live-dot" aria-hidden />
        <span className="text-[14px] font-medium">{label}</span>
      </div>
      <p className="mt-1.5 truncate pl-[18px] font-mono text-[12px] text-muted">{detail}</p>
    </div>
  );
}

function Pick({ listed, onImport, onBack }: { listed: Extract<ImportState, { kind: "listed" }>; onImport: (ids: string[]) => void; onBack: () => void }) {
  const known = useStore((s) => s.list);
  const already = useMemo(() => new Set(known.map((c) => c.id)), [known]);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Set<string>>(() => new Set(listed.chats.filter((c) => c.forks > 0 && !already.has(c.id)).map((c) => c.id)));
  const now = Date.now();

  const words = query.toLowerCase().split(/\s+/).filter((w) => w !== "");
  // Chats imported before go to the bottom, so what is new is on top.
  const matches = (words.length === 0 ? listed.chats : listed.chats.filter((c) => words.every((w) => c.title.toLowerCase().includes(w)))).toSorted(
    (a, b) => Number(already.has(a.id)) - Number(already.has(b.id)),
  );
  const pickable = matches.filter((c) => !already.has(c.id));
  const allPicked = pickable.length > 0 && pickable.every((c) => picked.has(c.id));
  const branched = listed.chats.filter((c) => c.forks > 0).length;
  const sources = new Set(listed.chats.map((c) => c.source));
  const kind = sources.size === 1 ? `${SOURCE_LABEL[listed.chats[0]!.source]} chat` : "chat";

  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const setAll = (on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      for (const c of pickable) if (on) next.add(c.id);
      else next.delete(c.id);
      return next;
    });

  return (
    <div className="mt-1">
      <p className="text-[14px] leading-[1.5] text-pretty text-muted">
        {plural(listed.chats.length, kind)}, {branched} with branches.
        {listed.empty > 0 && ` ${plural(listed.empty, "empty chat")} left out.`}
        {listed.problems.map((p) => ` ${p.name}: ${p.reason}`).join("")}
      </p>
      <label className="relative mt-3 block">
        <span className="sr-only">Search by title</span>
        <Search {...ICON} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-faint" />
        <input
          data-testid="import-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by title"
          spellCheck={false}
          autoComplete="off"
          className="block h-[38px] w-full rounded-cell border border-line bg-bg pr-3 pl-9 text-[13.5px] text-fg outline-none transition-colors placeholder:text-faint focus:border-fg"
        />
      </label>
      <div className="mt-3 flex items-center justify-between gap-3 border-b border-line-soft pb-2">
        <button
          type="button"
          role="checkbox"
          aria-checked={allPicked}
          aria-disabled={pickable.length === 0 || undefined}
          className="check-row"
          data-testid="import-all"
          onClick={() => pickable.length > 0 && setAll(!allPicked)}
        >
          <CheckMark checked={allPicked} />
          <span>{words.length > 0 ? `All ${plural(pickable.length, "match")}` : "All"}</span>
        </button>
        <LabelSm>{plural(picked.size, "chat")} picked</LabelSm>
      </div>
      <ul className="max-h-[min(46vh,420px)] overflow-y-auto" data-testid="import-list">
        {matches.slice(0, SHOWN_ROWS).map((c) => {
          const done = already.has(c.id);
          const on = picked.has(c.id) && !done;
          return (
            <li key={c.id} className="border-b border-line-soft">
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                aria-disabled={done || undefined}
                onClick={() => !done && toggle(c.id)}
                className={`flex w-full items-start gap-3 py-2.5 pr-1 text-left outline-offset-[-2px] ${done ? "cursor-default" : "hover:bg-surface"}`}
              >
                <span className="pt-[1px]">
                  <CheckMark checked={on} />
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block truncate text-[13.5px] leading-[1.3] font-medium tracking-[-0.005em] ${done ? "text-muted" : ""}`}>{c.title}</span>
                  <span className="label-sm mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                    {c.time !== null && <span>{relativeTime(c.time, now)}</span>}
                    <span>{plural(c.messages, "message")}</span>
                    {c.forks > 0 && (
                      <span className="flex items-center gap-1 text-fg">
                        <GitBranch size={12} strokeWidth={1.5} aria-hidden />
                        {c.forks} {c.forks === 1 ? "branch" : "branches"}
                      </span>
                    )}
                    {done && <span className="text-fg">Already imported</span>}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        {matches.length === 0 && <li className="py-3 text-[13px] text-muted">No chat title has these words.</li>}
        {matches.length > SHOWN_ROWS && (
          <li className="py-3 text-[13px] text-muted">
            {plural(matches.length - SHOWN_ROWS, "more chat")} not drawn. Search to narrow the list; All picks every match.
          </li>
        )}
      </ul>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button onClick={onBack}>Choose another file</Button>
        <Button
          variant="primary"
          data-testid="import-confirm"
          disabledReason={picked.size === 0 ? "Pick at least one chat" : null}
          onClick={() => onImport(listed.chats.filter((c) => picked.has(c.id) && !already.has(c.id)).map((c) => c.id))}
        >
          {picked.size === 0 ? "Import" : `Import ${plural(picked.size, "chat")}`}
        </Button>
      </div>
    </div>
  );
}

function Done({ saved, existing, onClose }: { saved: { id: string; title: string }[]; existing: number; onClose: () => void }) {
  const first = saved[0];
  return (
    <div className="mt-1">
      <p className="text-[14px] leading-[1.5] text-pretty text-muted" data-testid="import-done">
        {saved.length > 0 ? `${plural(saved.length, "conversation")} imported. They are in the list on the left, marked Imported.` : "Nothing new was imported."}
        {existing > 0 && ` ${plural(existing, "conversation")} ${existing === 1 ? "was" : "were"} already here and left as ${existing === 1 ? "it was" : "they were"}.`}
      </p>
      <div className="mt-6 flex flex-wrap justify-end gap-2">
        <Button onClick={onClose}>Close</Button>
        {first && (
          <Button
            variant="primary"
            onClick={() => {
              onClose();
              void openConversation(first.id);
              closeSidebarIfCompact();
            }}
          >
            Open {first.title.length > 32 ? `${first.title.slice(0, 30).trimEnd()}...` : first.title}
          </Button>
        )}
      </div>
    </div>
  );
}
