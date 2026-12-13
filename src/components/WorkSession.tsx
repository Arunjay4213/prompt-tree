// "Start working session" in the hand-off dialog of a project conversation: the one action that lets
// the coding agent change files. It forks the session of the chosen card and sends it the document.
// opencode: the read-only rules are lifted on that fork only and the agent starts at once. Claude Code:
// the fork reads the document (still read-only) and the person resumes it in a terminal, where their
// own Claude Code settings decide what it may do. Nothing starts until the person presses the button.

import { useState } from "react";
import type { Conversation, WorkSessionResult } from "../../shared/api";
import { sendHandoff, useStore, type HandoffTarget } from "../store";
import * as tree from "../tree";
import { Button, LabelSm } from "./ui";

export function WorkSessionView({ conv, blocked, sending }: { conv: Conversation; blocked: string | null; sending: HandoffTarget | null }) {
  const cards = tree.workSessionCards(conv);
  const numbers = tree.pathNumbers(conv);
  const [picked, setPicked] = useState<string>(() => cards[0]?.id ?? "");
  const card = cards.find((t) => t.id === picked) ?? cards[0];
  const folder = conv.project?.directory ?? "";
  const agent = card ? (tree.workSessionSource(conv, card.id)?.agent ?? "opencode") : "opencode";
  const agentName = agent === "claude-code" ? "Claude Code" : "opencode";
  const target = useStore((s) => (s.health.kind === "ready" ? (agent === "claude-code" ? s.health.health.agents?.["claude-code"]?.kind : s.health.health.agents?.opencode.kind) : undefined));
  const unavailable =
    target === "demo" ? `Demo mode does not connect to ${agentName}, so it cannot start a working session` : target !== "ready" ? `${agentName} is not set up on this server` : null;
  if (!card) {
    return (
      <div data-testid="work-session-none" className="rounded-cell bg-surface px-3 py-2.5">
        <p className="text-[13.5px] leading-[1.5] text-pretty text-muted">No card has an answer from the agent yet, so there is no session to start from.</p>
      </div>
    );
  }
  const name = (t: typeof card) => `${t.parent === null ? "ROOT" : numbers[t.id]} · ${tree.threadTitle(t)}`;
  return (
    <div data-testid="work-session">
      <div className="rounded-cell border border-accent px-3 py-2.5">
        <LabelSm className="text-fg">The agent can change files</LabelSm>
        {agent === "claude-code" ? (
          <>
            <p className="mt-1 text-[13.5px] leading-[1.5] text-pretty text-fg">
              This forks Claude Code's session of the card below and gives the fork this document. You then get a command that resumes the fork in your
              terminal, in <span className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{folder}</span>, with your normal Claude Code tools: there it
              can edit and create files and run commands, as your Claude Code settings allow.
            </p>
            <p className="mt-1.5 text-[13.5px] leading-[1.5] text-pretty text-muted">
              Reading the document is one answer on your Claude plan; the agent replies with its first steps and waits for you. The planning sessions of this
              conversation stay read-only.
            </p>
          </>
        ) : (
          <>
            <p className="mt-1 text-[13.5px] leading-[1.5] text-pretty text-fg">
              This forks the agent's session of the card below and lifts the read-only rules on that fork only. The agent then gets this document and starts
              working in <span className="font-mono text-[12.5px] [overflow-wrap:anywhere]">{folder}</span> at once, with every tool your opencode allows: it can
              edit and create files and run commands there.
            </p>
            <p className="mt-1.5 text-[13.5px] leading-[1.5] text-pretty text-muted">
              One line in front of the document tells the agent that the read-only limits are lifted. The planning sessions of this conversation stay read-only.
            </p>
          </>
        )}
      </div>
      <label className="mt-3 block">
        <span className="text-[13px] font-medium text-fg">Continue from the session of</span>
        <select
          data-testid="work-session-card"
          value={card.id}
          onChange={(e) => setPicked(e.target.value)}
          className="mt-1.5 block h-[38px] w-full rounded-cell border border-line bg-bg px-2.5 text-[14px] text-fg outline-none transition-colors focus:border-fg"
        >
          {cards.map((t) => (
            <option key={t.id} value={t.id}>
              {name(t)}
              {tree.decisionOf(t).kind === "chosen" ? " (chosen)" : ""}
            </option>
          ))}
        </select>
      </label>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        <Button
          variant="primary"
          data-testid="work-session-start"
          disabledReason={unavailable ?? blocked}
          onClick={() => void sendHandoff("opencode-work", { addToGitignore: false, workThreadId: card.id })}
        >
          {sending === "opencode-work" ? "Starting..." : "Start working session"}
        </Button>
      </div>
    </div>
  );
}

export function workSentText(result: WorkSessionResult): { label: string; title: string; description: string; open: string } {
  if (result.agent === "claude-code") {
    return {
      label: "Working session ready",
      title: "Resume it in your terminal",
      description: `Claude Code read the document in a fork of the planning session and is waiting. Run this command to continue it in ${result.directory}: from there it can change files, as your Claude Code settings allow.`,
      open: "Resume it in Claude Code",
    };
  }
  return {
    open: "Open it in opencode",
    label: "Working session started",
    title: "The agent is working in your project",
    description: `This session can change files in ${result.directory}. It started from the planning session with everything the agent read there, and is working on the document now. Open it in opencode to follow it.`,
  };
}
