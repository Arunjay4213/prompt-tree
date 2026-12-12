import { Bot } from "lucide-react";
import type { Thread } from "../../shared/api";
import { Tip } from "./ui";

// A quiet mark in a card's header when a coding agent asked the card's question through prompt-tree's
// MCP server (the ask_in_branch tool), or wrote it to bring the person into a decision (open_exploration),
// so the person can tell those branches from their own.
export function AgentMark({ thread }: { thread: Thread }) {
  if (!thread.askedBy) return null;
  const who = thread.askedBy.client ?? "a coding agent";
  // A card of an exploration was written by the agent itself (its question, or its case for an option).
  const what = thread.askedBy.exploration ? `Written by ${who} for your decision` : `Asked by ${who} through MCP`;
  return (
    <Tip content={what}>
      <span role="img" aria-label={what} data-testid="agent-mark" className="flex shrink-0 text-muted">
        <Bot size={15} strokeWidth={1.5} aria-hidden />
      </span>
    </Tip>
  );
}
