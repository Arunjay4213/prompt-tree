// MCP tools of "The agent brings you in": a coding agent opens an exploration in the person's tree
// when a decision is theirs, waits with one blocking call, and gets the decision back.
// The exploration record and the waiting live in server/explorations.ts.
//
// A waiting call that took the person's decision must really deliver it. The take is recorded on the
// HTTP exchange that runs the call (AsyncLocalStorage, set by mountMcp), and the exchange confirms it
// when the whole answer was handed to the connection, or undoes it when the connection closed first.

import { AsyncLocalStorage } from "node:async_hooks";
import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { Exploration } from "../shared/api";
import { plural, relativeTime } from "../src/text";
import { confirmTake, endExploration, listExplorations, needsDecision, openExploration, undoTake, waitForDecision } from "./explorations";
import type { OpenWhere, WaitOutcome } from "./explorations";
import { cardAddress } from "./page";

// How long one wait_for_decision call stays open before it answers "still waiting". Claude Code
// gives up on an HTTP request that has no response headers after 60 seconds, and on a call that sent
// nothing for 5 minutes; progress notifications count as something. opencode allows 12 hours and
// ignores progress. So a client that asks for progress (a progressToken) gets a progress notification
// at once (which starts the response) and every 30 seconds, and waits up to 4 minutes; any other client
// gets 50 seconds, which fits under every limit with no progress at all.
export const WAIT_LIMIT_MS = 4 * 60_000;
const SHORT_WAIT_MS = 50_000;
const PROGRESS_EVERY_MS = 30_000;

// ---------- delivery of a take, per HTTP exchange ----------

type Take = { exploration: string; take: number };
type Exchange = { signal: AbortSignal; takes: Take[]; state: ExchangeState };
// open:      the answer is still being written.
// delivered: the whole answer was handed to the connection; its takes are confirmed.
// dropped:   the connection closed first; its takes were undone.
type ExchangeState = "open" | "delivered" | "dropped";

const exchanges = new AsyncLocalStorage<Exchange>();

function delivered(exchange: Exchange) {
  if (exchange.state !== "open") return;
  exchange.state = "delivered";
  for (const t of exchange.takes) void confirmTake(t.exploration);
}

function dropped(exchange: Exchange) {
  if (exchange.state !== "open") return;
  exchange.state = "dropped";
  for (const t of exchange.takes) void undoTake(t.exploration, t.take);
}

// Runs one MCP HTTP exchange with take tracking: the response body is passed through, and its end
// (all bytes read by the connection) confirms the takes, while a cancelled body or a closed request
// undoes them.
export async function withDelivery(request: Request, run: () => Promise<Response>): Promise<Response> {
  const exchange: Exchange = { signal: request.signal, takes: [], state: "open" };
  request.signal.addEventListener("abort", () => dropped(exchange), { once: true });
  const response = await exchanges.run(exchange, run);
  if (response.body === null) {
    delivered(exchange);
    return response;
  }
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read();
        if (done) {
          controller.close();
          delivered(exchange);
        } else controller.enqueue(value);
      } catch (err) {
        dropped(exchange);
        controller.error(err);
      }
    },
    cancel(reason) {
      dropped(exchange);
      return reader.cancel(reason);
    },
  });
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

// The tool call's take joins its exchange. A connection that already closed undoes it at once.
function recordTake(exploration: string, take: number) {
  const exchange = exchanges.getStore();
  if (!exchange) return void confirmTake(exploration);
  if (exchange.state === "dropped" || exchange.signal.aborted) return void undoTake(exploration, take);
  exchange.takes.push({ exploration, take });
}

function exchangeSignal(): AbortSignal {
  return exchanges.getStore()?.signal ?? new AbortController().signal;
}

// ---------- results ----------

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
const failure = (reason: string) => ({ content: [{ type: "text" as const, text: reason }], isError: true });

function link(e: Exploration): string {
  return cardAddress(e.conversationId, e.cardId) ?? "(prompt-tree has no page to open)";
}

function presenceLine(e: Exploration, now: number): string {
  switch (e.presence.kind) {
    case "not_started":
      return "no agent has waited on it yet";
    case "waiting":
      return `an agent is waiting on it (since ${relativeTime(e.presence.since, now)})`;
    case "left":
      return `the last wait ended ${relativeTime(e.presence.at, now)}`;
  }
}

const READ_MORE = (e: Exploration) =>
  `Read any card in full with read_branch (conversation "${e.conversationId}", card number as above), or the whole tree with read_outline.`;

function waitResult(id: string, outcome: WaitOutcome): ReturnType<typeof text> {
  switch (outcome.kind) {
    case "missing":
      return failure(`There is no exploration "${id}". list_explorations shows the open ones.`);
    case "closed":
      return text("The wait was cancelled.");
    case "replaced":
      return text(`Another wait_for_decision call on exploration ${id} took over. Stop waiting here.`);
    case "time_limit":
      return text(
        `Still waiting: the person has not sent a decision on exploration ${id} yet. ` +
          `Call wait_for_decision again with exploration "${id}" right away to keep waiting. ` +
          `If the person tells you in the terminal to go on without it, call end_exploration instead. Link: ${link(outcome.exploration)}`,
      );
    case "decision":
    case "ended": {
      const e = outcome.exploration;
      if (outcome.sends.length > 0) recordTake(e.id, outcome.take);
      const sent = outcome.sends.map((s) => s.text).join("\n\n---\n\n");
      const ended = e.status.kind === "ended" ? e.status : null;
      const endLine = ended
        ? `The exploration was ended by ${ended.by === "person" ? "the person" : "the agent"}${ended.note ? ` with this note: "${ended.note}"` : ""}. Stop waiting: do not call wait_for_decision on it again.`
        : `The exploration stays open. When you are done with it, call end_exploration. If you need the person again, ask in the terminal, or open a new exploration for a new decision.`;
      if (sent === "") return text(`${endLine}\nLink: ${link(e)}`);
      return text(`The person sent their decision on "${e.question}" (exploration ${e.id}):\n\n${sent}\n\n${endLine}\n${READ_MORE(e)} Link: ${link(e)}`);
    }
  }
}

// ---------- the tools ----------

type Helpers = {
  clientName: (meta: unknown) => string | null;
  findCard: (conversation: string, card: string) => Promise<{ kind: "found"; conversationId: string; threadId: string; turnId: string } | { kind: "not_found"; reason: string }>;
};

const explorationArg = z.string().min(1).describe('The exploration id that open_exploration or list_explorations gave, for example "3f9a1c2e".');

export function registerExplorationTools(server: McpServer, helpers: Helpers): void {
  server.registerTool(
    "open_exploration",
    {
      title: "Bring the person in on a decision",
      description:
        "Use this instead of writing options in your reply. When you are about to list two or more approaches for the person to pick from " +
        "(architecture, data model, a library, scope, user-facing behaviour, how something reaches the user), open an exploration: " +
        "prompt-tree puts your question, context and one card per option with your case into the person's tree (no model call), " +
        "where they can ask follow-ups in any option, compare them, mark options chosen or rejected with reasons, and send the decision back to you. " +
        "A list of options in your reply ends your turn without an answer; this keeps you working once they decide. " +
        "Do NOT use it for a question with one sensible answer, a yes/no confirmation, or a missing fact: just ask in the terminal. " +
        "After it returns, give the person the link in one line, then call wait_for_decision with the id and wait; do not guess the answer meanwhile.",
      inputSchema: z.object({
        question: z.string().min(1).max(300).describe("The decision, as one question the person can answer, for example \"Which storage should the cache use?\""),
        context: z.string().max(2000).describe("What the person needs to know to decide, in a few sentences: the goal, the constraint that makes it a choice, what you found. Not a full report."),
        options: z
          .array(z.object({ title: z.string().min(1).max(80).describe("A short name for the option."), case: z.string().min(1).max(2000).describe("Your honest case for it: what it gives, what it costs, when it is the right pick.") }))
          .max(8)
          .optional()
          .describe("The options you see, two to eight. Leave out when you have none; the person can still explore."),
        conversation: z.string().optional().describe("Optional: put the exploration under a card of this existing conversation (id or title words) instead of a new conversation. Needs card."),
        card: z.string().optional().describe('Optional, with conversation: the card to branch from ("ROOT", "2", or its id).'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ question, context, options, conversation, card }, ctx) => {
      const client = helpers.clientName(ctx.mcpReq._meta);
      let where: OpenWhere = { kind: "new_conversation" };
      if (conversation !== undefined || card !== undefined) {
        if (conversation === undefined || card === undefined) return failure("Give both conversation and card to put the exploration under a card, or neither for a new conversation.");
        const found = await helpers.findCard(conversation, card);
        if (found.kind === "not_found") return failure(found.reason);
        where = { kind: "under_card", conversationId: found.conversationId, threadId: found.threadId, turnId: found.turnId };
      }
      const opened = await openExploration({ question, context, options: options ?? [] }, client, where);
      if (opened.kind === "refused") return failure(opened.reason);
      const e = opened.exploration;
      const count = options?.length ? ` with ${plural(options.length, "option")}` : "";
      return text(
        `Opened exploration ${e.id}${count} in prompt-tree: ${link(e)}\n` +
          `Tell the person in one line that the decision is waiting for them at that link. ` +
          `Then call wait_for_decision with exploration "${e.id}". It blocks until they send their decision back (or answers "still waiting" after a few minutes; then call it again).`,
      );
    },
  );

  server.registerTool(
    "wait_for_decision",
    {
      title: "Wait for the person's decision",
      description:
        "Wait for the person to send their decision on an exploration you opened. This call blocks: it returns only when the person presses Send back to agent, " +
        `when the exploration is ended, or after a few minutes with "still waiting", and then you call it again at once. ` +
        "Nothing else wakes it, so do not poll other tools meanwhile. The result is short: what they chose and rejected with reasons, open questions, their note, and a link. " +
        "If it says the exploration ended, stop waiting.",
      inputSchema: z.object({ exploration: explorationArg }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ exploration }, ctx) => {
      const id = exploration.trim().toLowerCase();
      const signal = AbortSignal.any([exchangeSignal(), ctx.mcpReq.signal]);
      const token = (ctx.mcpReq._meta as { progressToken?: string | number } | undefined)?.progressToken;
      let beats = 0;
      const beat = () =>
        void ctx.mcpReq
          .notify({ method: "notifications/progress", params: { progressToken: token, progress: ++beats, message: "Waiting for the person's decision in prompt-tree" } })
          .catch(() => undefined);
      if (token !== undefined) beat();
      const timer = token === undefined ? undefined : setInterval(beat, PROGRESS_EVERY_MS);
      try {
        return waitResult(id, await waitForDecision(id, token === undefined ? SHORT_WAIT_MS : WAIT_LIMIT_MS, signal));
      } finally {
        clearInterval(timer);
      }
    },
  );

  server.registerTool(
    "end_exploration",
    {
      title: "End an exploration",
      description:
        "End an exploration you opened, when you have what you need or the decision no longer matters. The person then sees it as ended by you, and nothing more can be sent. " +
        "Call it once you have acted on the decision.",
      inputSchema: z.object({ exploration: explorationArg, note: z.string().max(500).optional().describe("Optional: one line for the person, for example what you did with their decision.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ exploration, note }) => {
      const id = exploration.trim().toLowerCase();
      const ended = await endExploration(id, "agent", note ?? "");
      if (ended.kind === "missing") return failure(`There is no exploration "${id}".`);
      if (ended.kind === "refused") return failure(ended.reason);
      const s = ended.exploration.status;
      const who = s.kind === "ended" && s.by === "person" ? "It had already been ended by the person." : "Ended.";
      return text(`${who} Exploration ${id} is closed. ${link(ended.exploration)}`);
    },
  );

  server.registerTool(
    "list_explorations",
    {
      title: "List explorations waiting for a decision",
      description:
        "List the explorations in prompt-tree that are still open and waiting for the person's decision, newest first, with their id, question and link. " +
        "Use it at the start of a session to pick up an exploration an earlier session opened: call wait_for_decision with its id.",
      inputSchema: z.object({ all: z.boolean().optional().describe("Also list answered and ended ones (default false).") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ all }) => {
      const now = Date.now();
      const shown = (await listExplorations()).filter((e) => all || needsDecision(e)).slice(0, 20);
      if (shown.length === 0) return text(all ? "prompt-tree has no explorations." : "No exploration is waiting for a decision.");
      const lines = shown.map((e) => {
        const state = e.status.kind === "ended" ? `ended by the ${e.status.by}` : `open, ${presenceLine(e, now)}`;
        const sent = e.sends.length > 0 ? `, ${plural(e.sends.length, "decision")} sent` : "";
        return `- ${e.id} "${e.question.replace(/\s+/g, " ").slice(0, 120)}" · opened ${relativeTime(e.createdAt, now)} by ${e.client ?? "a coding agent"} · ${state}${sent} · ${link(e)}`;
      });
      return text(`${all ? "Explorations" : "Explorations waiting for the person's decision"}, newest first:\n${lines.join("\n")}`);
    },
  );
}
