// What the coding agent did for one turn of a project conversation: one compact line per tool call
// ("read src/tide.js", "searched for RETRY_LIMIT"), while it works and after, then a quiet line with
// how the session came about. Tokens and cost are on the answer's label row (Turn.usage).

import { Check, FileText, FolderTree, Lock, Search, X, type LucideIcon } from "lucide-react";
import type { AgentSessionOrigin, AgentToolLine, AgentTurn } from "../../../shared/api";
import { ICON, LiveDot, Tip } from "../ui";

function iconFor(line: AgentToolLine): LucideIcon {
  if (line.text.startsWith("read ")) return FileText;
  if (line.text.startsWith("searched ")) return Search;
  if (line.text.startsWith("listed ")) return FolderTree;
  return Check;
}


// The agent's name as people know it. Turns saved before Claude Code existed have no agent field set to it.
function agentName(agent: AgentTurn["agent"] | undefined): string {
  return agent === "claude-code" ? "Claude Code" : "opencode";
}

// Said only when it is worth knowing; a continued or new session needs no note.
function originNote(origin: AgentSessionOrigin | null, name: string): string | null {
  switch (origin) {
    case "forked":
      return "New session forked from the earlier answer";
    case "from_transcript":
      return "New session that got the earlier messages as text";
    case "rebuilt":
      return `The earlier session was gone in ${name}, so a new one got the earlier messages as text; files read before are not in it`;
    case "new":
    case "continued":
    case null:
      return null;
  }
}

export function AgentActivity({ agent, live }: { agent: AgentTurn; live: boolean }) {
  const note = originNote(agent.origin, agentName(agent.agent));
  return (
    <div data-testid="agent-activity" className="mt-1 mb-3">
      <Tip content="The agent could read, list and search the project's files, and could not change them or run commands.">
        <p tabIndex={0} data-testid="agent-read-only" className="label-sm mb-1 flex w-fit items-center gap-1.5 text-muted outline-none">
          <Lock {...ICON} size={12} />
          {agentName(agent.agent)} agent · read-only
        </p>
      </Tip>
      {agent.tools.length > 0 && (
        <ul aria-label="What the agent did" className="space-y-0.5">
          {agent.tools.map((line) => {
            const Icon = line.status === "failed" ? X : iconFor(line);
            return (
              <li key={line.id} data-testid="agent-tool" data-status={line.status} className="flex min-w-0 items-start gap-2 font-mono text-[12.5px] leading-[1.6] text-muted">
                {line.status === "running" && live ? <LiveDot /> : <Icon {...ICON} size={13} className={`mt-[4px] shrink-0 ${line.status === "failed" ? "text-fail" : ""}`} />}
                <span className={`min-w-0 ${line.status === "failed" ? "text-fail [overflow-wrap:anywhere]" : "truncate"}`} title={line.text}>
                  {line.text}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {note && !live && <p className="mt-1 text-[12.5px] leading-[1.5] text-muted">{note}</p>}
    </div>
  );
}
