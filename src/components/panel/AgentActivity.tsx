// What the coding agent did for one turn of a project conversation: one compact line per tool call
// ("read src/tide.js", "searched for RETRY_LIMIT"), while it works and after, then a quiet line with
// how the session came about and the tokens and cost opencode reported.

import { Check, FileText, Search, FolderTree, X, type LucideIcon } from "lucide-react";
import type { AgentSessionOrigin, AgentToolLine, AgentTurn, AgentUsage } from "../../../shared/api";
import { ICON, LabelSm, LiveDot } from "../ui";

function iconFor(line: AgentToolLine): LucideIcon {
  if (line.text.startsWith("read ")) return FileText;
  if (line.text.startsWith("searched ")) return Search;
  if (line.text.startsWith("listed ")) return FolderTree;
  return Check;
}

function compact(n: number): string {
  return n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

export function usageText(usage: AgentUsage): string {
  const input = usage.input + usage.cacheRead + usage.cacheWrite;
  const cached = usage.cacheRead > 0 ? ` (${compact(usage.cacheRead)} cached)` : "";
  const cost = usage.cost === 0 ? "free" : `$${usage.cost < 0.01 ? usage.cost.toFixed(4) : usage.cost.toFixed(2)}`;
  return `${compact(input)} in${cached} · ${compact(usage.output)} out · ${cost}`;
}

// Said only when it is worth knowing; a continued or new session needs no note.
function originNote(origin: AgentSessionOrigin | null): string | null {
  switch (origin) {
    case "forked":
      return "New session forked from the earlier answer";
    case "from_transcript":
      return "New session that got the earlier messages as text";
    case "rebuilt":
      return "The earlier session was gone in opencode, so a new one got the earlier messages as text; files read before are not in it";
    case "new":
    case "continued":
    case null:
      return null;
  }
}

export function AgentActivity({ agent, live }: { agent: AgentTurn; live: boolean }) {
  const note = originNote(agent.origin);
  if (agent.tools.length === 0 && (note === null || live)) return null;
  return (
    <div data-testid="agent-activity" className="mt-1 mb-3">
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

// Under a finished agent answer: the tokens and cost opencode reported for it.
export function AgentUsageLine({ usage }: { usage: AgentUsage | null }) {
  if (usage === null) return null;
  return (
    <LabelSm className="mt-3 block text-muted">
      <span data-testid="agent-usage" className="num">{usageText(usage)}</span>
    </LabelSm>
  );
}
