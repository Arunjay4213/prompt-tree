import { Bot } from "lucide-react";
import type { Thread } from "../../shared/api";
import { Tip } from "./ui";

// A quiet mark in a card's header when a coding agent asked the card's question through prompt-tree's
// MCP server (the ask_in_branch tool), so the person can tell those branches from their own.
export function AgentMark({ thread }: { thread: Thread }) {
  if (!thread.askedBy) return null;
  const who = thread.askedBy.client ?? "a coding agent";
  return (
    <Tip content={`Asked by ${who} through MCP`}>
      <span role="img" aria-label={`Asked by ${who}`} data-testid="agent-mark" className="flex shrink-0 text-muted">
        <Bot size={15} strokeWidth={1.5} aria-hidden />
      </span>
    </Tip>
  );
}
