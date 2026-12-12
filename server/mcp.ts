// prompt-tree as an MCP server, so a coding agent (Claude Code, opencode, Codex CLI, Gemini CLI) can
// read the person's trees and ask them side questions. Streamable HTTP at POST /mcp, served by the
// official SDK (@modelcontextprotocol/server) with a fresh McpServer per request, so nothing is kept
// between requests.
//
// Everything a tool returns is built by the web app's own pure tree functions (src/tree.ts): a branch
// is the hand-off document for that one card, the outline walks the tree in its drawn order, and a
// side question's context comes from buildMessages, exactly as for a turn sent from the app.
//
// The one write is ask_in_branch: it adds a branch with one answered turn to the stored conversation,
// under the store's save lock, marked as asked by a coding agent (Thread.askedBy). An open tab hears
// about it on GET /api/events and adds the branch to its own copy; see "Coding agents" in CLAUDE.md.

import type { Hono } from "hono";
import {
  completable,
  createMcpHandler,
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  McpServer,
  originValidationResponse,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { CONVERSATION_ID_PATTERN } from "../shared/api";
import type { AskedBy, Conversation, Thread } from "../shared/api";
import { plural, relativeTime } from "../src/text";
import * as tree from "../src/tree";
import { publishTreeEvent } from "./events";
import { completeAnswer, DEFAULT_MODEL, MODELS, routeModel } from "./model";
import { cardAddress, pageAddress } from "./page";
import { listConversations, readConversation, updateConversation } from "./store";
import { registerExplorationTools, withDelivery } from "./mcpExplorations";

export const MCP_PATH = "/mcp";

// Results are kept short by default, because every character lands in the agent's context.
const DEFAULT_MAX_CHARS = 8000;
const EXCERPT_CHARS = 90;

const INSTRUCTIONS = [
  "prompt-tree holds the person's chats with language models, each grown as a tree of branches instead of one line.",
  "A card is one branch: a straight line of question-and-answer turns. ROOT is the first card; its branches are numbered 1, 2, 3, theirs 1.1, 1.2, and so on.",
  "A card only knows the turns on its own path back to the first question, never its sibling branches.",
  "Use it when the person refers to something they worked out, decided or discussed in prompt-tree, or to explore a side question without filling your own context (ask_in_branch).",
  "Start with list_conversations or search_tree, then read_outline to see the cards, then read_branch for the full text of one card.",
  "Before planning work from a conversation, read_decisions gives what the person chose and rejected, with reasons, and the open questions.",
  "When you would list options for the person to choose between, call open_exploration instead of writing them in your reply, then wait_for_decision until they answer; list_explorations shows explorations still waiting.",
].join(" ");

// " · <address>": the web address that opens the person's prompt-tree at this conversation (and card),
// which terminals make clickable. Empty when there is no page to open.
function link(conv: Conversation, thread?: Thread): string {
  const address = cardAddress(conv.id, thread?.id);
  return address === null ? "" : ` · ${address}`;
}

// The first line of results that list conversations: where the app runs.
function appLine(): string {
  const appPage = pageAddress();
  return appPage === null ? "prompt-tree has no built page to open (run pnpm build, or pnpm dev)." : `prompt-tree is open at ${appPage}; each link below opens it at that conversation or card.`;
}

// ---------- reading conversations ----------

async function loadById(id: string): Promise<Conversation | null> {
  if (!CONVERSATION_ID_PATTERN.test(id)) return null;
  const text = await readConversation(id);
  return text === null ? null : (JSON.parse(text) as Conversation);
}

async function loadAll(): Promise<Conversation[]> {
  const all: Conversation[] = [];
  for (const summary of await listConversations()) {
    const conv = await loadById(summary.id);
    if (conv && conv.threads.length > 0) all.push(conv);
  }
  return all;
}

// A conversation named by its id, by "latest" (or nothing) for the newest, or by words of its title
// when exactly one title contains them. Otherwise a reason that tells the agent what to do.
type Found<T> = { kind: "found"; value: T } | { kind: "not_found"; reason: string };

async function findConversation(ref: string | undefined): Promise<Found<Conversation>> {
  const wanted = (ref ?? "").trim();
  const byId = wanted === "" ? null : await loadById(wanted);
  if (byId) return { kind: "found", value: byId };
  const all = await loadAll();
  if (all.length === 0) return { kind: "not_found", reason: "prompt-tree has no conversations yet." };
  if (wanted === "" || wanted.toLowerCase() === "latest") return { kind: "found", value: all[0]! };
  const matches = all.filter((conv) => tree.conversationTitle(conv).toLowerCase().includes(wanted.toLowerCase()));
  if (matches.length === 1) return { kind: "found", value: matches[0]! };
  const hint = matches.length > 1 ? `${matches.length} titles contain "${wanted}"` : `No conversation has the id or title "${wanted}"`;
  return { kind: "not_found", reason: `${hint}. Call list_conversations for the ids.` };
}

// A card named by its path number ("ROOT", "2", "1.3", also "branch 1.3") or by its id.
function findCard(conv: Conversation, ref: string): Found<Thread> {
  const wanted = ref.trim().replace(/^branch\s+/i, "");
  const byId = tree.findThread(conv, wanted);
  if (byId) return { kind: "found", value: byId };
  const numbers = tree.pathNumbers(conv);
  const number = wanted.toUpperCase() === "ROOT" ? "ROOT" : wanted;
  const byNumber = conv.threads.find((t) => numbers[t.id] === number);
  if (byNumber) return { kind: "found", value: byNumber };
  return { kind: "not_found", reason: `"${tree.conversationTitle(conv)}" has no card "${ref}". Call read_outline to see its cards.` };
}

// " · chosen: <reason>" or " · rejected: <reason>", the state the person gave the branch; "" while open.
function decisionNote(thread: Thread): string {
  const d = tree.decisionOf(thread);
  if (d.kind === "open") return "";
  return ` · ${d.kind}${d.reason.trim() === "" ? "" : `: ${oneLine(d.reason, 160)}`}`;
}

// `2 "Trains"`, or `ROOT "Trip to Lisbon"`.
function cardName(numbers: Record<string, string>, thread: Thread): string {
  return `${numbers[thread.id] ?? "?"} "${tree.threadTitle(thread)}"`;
}

// One page of a long text, with a line that says how to get the rest (`more` says how, given the
// offset where the rest starts).
function page(text: string, offset: number, maxChars: number, more = (end: number) => `Call again with offset ${end} for the rest.`): string {
  if (offset >= text.length && text.length > 0) return `The text has only ${text.length} characters; nothing is left after offset ${offset}.`;
  const end = Math.min(text.length, offset + maxChars);
  const shown = text.slice(offset, end);
  if (offset === 0 && end === text.length) return shown;
  const rest = end < text.length ? more(end) : "This is the end.";
  return `${shown}\n\n[Characters ${offset} to ${end} of ${text.length}. ${rest}]`;
}

// What a card knows, as markdown: exactly the items of contextPlan, the same function that builds the
// request the app sends from this card and its context view. The goal, a summary start, pins from
// other branches, then every turn on the path in order. A turn the person left out is named but not
// written, so the reader knows it exists and that the model does not see it.
function branchDocument(conv: Conversation, thread: Thread): string {
  const numbers = tree.pathNumbers(conv);
  const plan = tree.contextPlan(conv, thread.id, thread.turns.length);
  const parts = [
    `# ${tree.conversationTitle(conv)}: card ${cardName(numbers, thread)}`,
    "What this card knows, in the order the model gets it: the goal, a summary start and pinned items when there are any, then every question and answer on its path from the first question down to this card's own turns. Sibling branches are not part of it.",
  ];
  let card: string | null = null;
  for (const item of plan.items) {
    switch (item.kind) {
      case "goal":
        parts.push(`## Goal of the conversation\n\n${item.text.trim()}`);
        break;
      case "summary":
        parts.push(`## Starts from a summary\n\nEverything above this point of the tree reaches the model only as this summary:\n\n${item.text.trim()}`);
        break;
      case "pin":
        parts.push(
          item.state === "sent"
            ? `## Pinned from ${item.from}\n\n${item.text.trim()}`
            : `## Pinned from ${item.from}\n\n(Missing: its answer was deleted or has no text, so nothing is sent.)`,
        );
        break;
      case "turn": {
        if (item.thread.id !== card) {
          card = item.thread.id;
          parts.push(`## Card ${cardName(numbers, item.thread)}`);
        }
        const head = `### ${numbers[item.thread.id] ?? "?"} message ${item.index + 1}`;
        if (item.state === "left_out") parts.push(`${head} (left out of this card's context; the model does not see it)\n\n**Question**\n\n${item.turn.prompt.trim()}`);
        else if (item.state === "sent") parts.push(`${head}\n\n**Question**\n\n${item.turn.prompt.trim()}\n\n**Answer**\n\n${item.turn.answer.trim()}`);
        break;
      }
    }
  }
  if (plan.items.length === 0) parts.push("This card has no answered turns yet.");
  return `${parts.join("\n\n")}\n`;
}

function outputSummary(conv: Conversation): string {
  const output = tree.handoffOutput(conv);
  switch (output.kind) {
    case "combined":
      return "a combined output document is written (read_output)";
    case "clips":
      return `${plural(output.count, "part")} collected for the output, not combined yet (read_output)`;
    case "none":
      return "nothing collected for the output yet";
  }
}

function oneLine(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 3).trimEnd()}...`;
}

function outline(conv: Conversation, withQuestions: boolean): string {
  const numbers = tree.pathNumbers(conv);
  const ids = tree.branchCards(conv, tree.rootThread(conv).id);
  const lines = [
    `"${tree.conversationTitle(conv)}" (conversation ${conv.id}): ${plural(ids.length, "card")}, ${plural(tree.turnCount(conv), "turn")}; ${outputSummary(conv)}.`,
    appLine(),
    "Each line: card number, title, turns, where it branches from, chosen or rejected with the person's reason (open cards say nothing), card id, and the link that opens the card in prompt-tree. Indented cards branch from the card above them.",
    "",
  ];
  for (const id of ids) {
    const thread = tree.findThread(conv, id)!;
    const number = numbers[id] ?? "?";
    const depth = number === "ROOT" ? 0 : number.split(".").length;
    let from = "";
    if (thread.parent) {
      const parent = tree.findThread(conv, thread.parent.threadId);
      const at = parent ? parent.turns.findIndex((t) => t.id === thread.parent!.turnId) + 1 : 0;
      const parentNumber = parent ? (numbers[parent.id] ?? "?") : "?";
      from = thread.branchKind === "same-message" ? ` · answers ${parentNumber} message ${at} again, with another model` : ` · from ${parentNumber} message ${at}`;
    }
    const agent = thread.askedBy ? ` · asked by ${thread.askedBy.client ?? "a coding agent"}` : "";
    lines.push(`${"  ".repeat(depth)}${cardName(numbers, thread)} · ${plural(thread.turns.length, "turn")}${from}${decisionNote(thread)}${agent} · id ${id}${link(conv, thread)}`);
    if (withQuestions) {
      thread.turns.forEach((turn, i) => lines.push(`${"  ".repeat(depth + 1)}${i + 1}. ${oneLine(turn.prompt, 120)}`));
    }
  }
  return lines.join("\n");
}

// ---------- search ----------

type Hit = { conv: Conversation; thread: Thread; message: number | null; field: "title" | "question" | "answer"; text: string; at: number; length: number };

// Where the query occurs in the text: the whole phrase, or (in words mode) every word.
function matchAt(text: string, query: string, mode: "phrase" | "words"): { at: number; length: number } | null {
  const lower = text.toLowerCase();
  if (mode === "phrase") {
    const at = lower.indexOf(query);
    return at < 0 ? null : { at, length: query.length };
  }
  const words = query.split(/\s+/).filter((w) => w !== "");
  const positions = words.map((w) => lower.indexOf(w));
  if (positions.some((p) => p < 0)) return null;
  const first = Math.min(...positions);
  return { at: first, length: words[positions.indexOf(first)]!.length };
}

function searchConversations(convs: Conversation[], query: string, mode: "phrase" | "words"): Hit[] {
  const hits: Hit[] = [];
  for (const conv of convs) {
    for (const thread of conv.threads) {
      const fields: Omit<Hit, "at" | "length">[] = [{ conv, thread, message: null, field: "title", text: thread.title }];
      thread.turns.forEach((turn, i) => {
        fields.push({ conv, thread, message: i + 1, field: "question", text: turn.prompt });
        fields.push({ conv, thread, message: i + 1, field: "answer", text: turn.answer });
      });
      const found = fields.flatMap((field) => {
        const match = matchAt(field.text, query, mode);
        return match ? [{ ...field, ...match }] : [];
      });
      // A title cut from a question repeats that question's match, so the title match is dropped then.
      const title = thread.title.trim().replace(/\.\.\.$/, "").toLowerCase();
      const repeated = (hit: Hit) => hit.field === "title" && found.some((h) => h.field === "question" && h.text.toLowerCase().includes(title));
      hits.push(...found.filter((hit) => !repeated(hit)));
    }
  }
  return hits;
}

function excerpt(hit: Hit): string {
  const start = Math.max(0, hit.at - EXCERPT_CHARS);
  const end = Math.min(hit.text.length, hit.at + hit.length + EXCERPT_CHARS);
  return `${start > 0 ? "..." : ""}${hit.text.slice(start, end).replace(/\s+/g, " ").trim()}${end < hit.text.length ? "..." : ""}`;
}

// ---------- a side question in a new branch ----------

type Asked = { threadId: string; number: string; title: string; answer: string; outcome: "complete" | "cut_off"; model: string; parentName: string; message: number };

async function askInBranch(
  convRef: string,
  cardRef: string,
  question: string,
  afterMessage: number | undefined,
  client: string | null,
  signal: AbortSignal,
): Promise<Found<Asked & { conv: Conversation }>> {
  const found = await findConversation(convRef);
  if (found.kind === "not_found") return found;
  const card = findCard(found.value, cardRef);
  if (card.kind === "not_found") return card;
  const turn = tree.sideQuestionTurn(card.value, afterMessage ?? null);
  if (!turn) {
    const reason = afterMessage === undefined ? "has no answered message to branch from yet" : `has no answered message ${afterMessage}`;
    return { kind: "not_found", reason: `Card ${cardName(tree.pathNumbers(found.value), card.value)} ${reason}.` };
  }
  // The model that answered the message branched from, when it is still available, else the default.
  const model = MODELS.some((m) => m.id === turn.model) ? turn.model! : DEFAULT_MODEL;
  const route = model === null ? null : routeModel(model);
  if (model === null || route === null || route.kind !== "model") {
    return { kind: "not_found", reason: "prompt-tree has no model set up, so it cannot answer. The person can add an API key in its .env, or run it in demo mode." };
  }

  const draft = tree.sideQuestionBranch(found.value, card.value.id, turn.id, question, model, Date.now());
  let answer = "";
  const end = await completeAnswer(route, { system: draft.request.system, messages: draft.request.messages }, async (text) => void (answer += text), signal);
  if (end.type === "disconnected") return { kind: "not_found", reason: "The request was cancelled before the answer arrived. Nothing was saved." };
  if (end.type === "error") return { kind: "not_found", reason: `The model failed: ${end.message} Nothing was saved.` };
  if (answer.trim() === "") return { kind: "not_found", reason: "The model returned an empty answer. Nothing was saved." };
  const outcome = end.outcome;

  // The person may have changed the conversation while the model answered, so the branch is added
  // to the stored version as it is now, under the save lock, after checking the message is still there.
  const written = await updateConversation<Asked>(found.value.id, (stored, savedAt) => {
    const at = tree.findTurn(stored, turn.id);
    if (!at || at.thread.id !== card.value.id) return { kind: "refused", reason: "The card or message was removed while the model answered. Nothing was saved." };
    const askedBy: AskedBy = { kind: "agent", client, basedOn: stored.updatedAt, savedAt };
    const branch = tree.sideQuestionBranch(stored, card.value.id, turn.id, question, model, savedAt);
    const conversation = { ...tree.answerSideQuestion(branch.conv, branch.threadId, branch.turnId, answer, outcome, askedBy), updatedAt: savedAt };
    const numbers = tree.pathNumbers(conversation);
    const thread = tree.findThread(conversation, branch.threadId)!;
    return {
      kind: "changed",
      conversation,
      result: {
        threadId: branch.threadId,
        number: numbers[branch.threadId] ?? "?",
        title: tree.threadTitle(thread),
        answer,
        outcome,
        model,
        parentName: cardName(numbers, at.thread),
        message: at.index + 1,
      },
    };
  });
  if (written.kind === "missing") return { kind: "not_found", reason: "The conversation was deleted while the model answered. Nothing was saved." };
  if (written.kind === "refused") return { kind: "not_found", reason: written.reason };
  const { result, conversation } = written;
  publishTreeEvent({ type: "agent_branch", conversationId: conversation.id, updatedAt: conversation.updatedAt, threadId: result.threadId, title: result.title, client });
  return { kind: "found", value: { ...result, conv: conversation } };
}

// ---------- the MCP server ----------

// The agent's own name: from the request's metadata (MCP 2026-07-28), or from the handshake of an
// older client when this instance saw it. null when it did not say.
function clientName(meta: unknown, handshake: string | undefined): string | null {
  const info = (meta as Record<string, { name?: unknown } | undefined> | undefined)?.["io.modelcontextprotocol/clientInfo"];
  return typeof info?.name === "string" ? info.name : (handshake ?? null);
}

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
const failure = (reason: string) => ({ content: [{ type: "text" as const, text: reason }], isError: true });

const conversationArg = z
  .string()
  .optional()
  .describe('The conversation id from list_conversations or search_tree. Words of its title also work when only one title has them. Leave out (or "latest") for the most recently changed conversation.');
const cardArg = z.string().describe('The card: its number from read_outline or search_tree ("ROOT", "2", "1.3") or its id.');
const offsetArg = z.number().int().min(0).optional().describe("Where to start reading, in characters. Use the offset a shortened result gives you.");
const maxCharsArg = z.number().int().min(500).max(200_000).optional().describe(`At most this many characters (default ${DEFAULT_MAX_CHARS}).`);

function cardUri(conv: Conversation, thread: Thread): string {
  return `prompt-tree://conversations/${conv.id}/cards/${thread.id}`;
}

function buildServer(): McpServer {
  const appPage = pageAddress();
  const where = appPage === null ? "" : ` The person's prompt-tree app is open at ${appPage}; results include links that open it at a card, so give the person the link when they want to look or continue by hand.`;
  const server = new McpServer({ name: "prompt-tree", title: "prompt-tree", version: "0.1.0" }, { instructions: INSTRUCTIONS + where });

  server.registerTool(
    "list_conversations",
    {
      title: "List prompt-tree conversations",
      description:
        "List the person's prompt-tree conversations, newest first: id, title, number of cards and turns, and when each last changed. " +
        "Call this first when the person mentions something they explored in prompt-tree and you need the conversation id.",
      inputSchema: z.object({ limit: z.number().int().min(1).max(200).optional().describe("How many to list (default 20).") }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ limit }) => {
      const all = await loadAll();
      if (all.length === 0) return text("prompt-tree has no conversations yet.");
      const now = Date.now();
      const shown = all.slice(0, limit ?? 20);
      const lines = shown.map(
        (conv) => `- ${conv.id} "${tree.conversationTitle(conv)}" · ${plural(conv.threads.length, "card")}, ${plural(tree.turnCount(conv), "turn")} · changed ${relativeTime(conv.updatedAt, now)}${link(conv)}`,
      );
      const more = all.length > shown.length ? `\n\n${all.length - shown.length} older conversations are not shown; pass a larger limit to see them.` : "";
      return text(`${appLine()}\n${plural(all.length, "conversation")}, newest first:\n${lines.join("\n")}${more}`);
    },
  );

  server.registerTool(
    "search_tree",
    {
      title: "Search prompt-tree",
      description:
        "Search every prompt-tree conversation (or one) for a word or phrase in card titles, questions and answers. " +
        "Returns where each match is (conversation, card number and title, message number) with a short excerpt. " +
        "Matches the whole phrase first; if nothing matches, every word anywhere in the same text. Case does not matter. " +
        "Then read the full card with read_branch.",
      inputSchema: z.object({
        query: z.string().min(1).describe("The word or phrase to find."),
        conversation: conversationArg.describe("Only search this conversation (id or title words). Leave out to search all of them."),
        limit: z.number().int().min(1).max(50).optional().describe("How many matches to show (default 8)."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ query, conversation, limit }) => {
      let convs: Conversation[];
      if (conversation === undefined) convs = await loadAll();
      else {
        const found = await findConversation(conversation);
        if (found.kind === "not_found") return failure(found.reason);
        convs = [found.value];
      }
      const wanted = query.trim().toLowerCase();
      let mode: "phrase" | "words" = "phrase";
      let hits = searchConversations(convs, wanted, mode);
      if (hits.length === 0 && /\s/.test(wanted)) {
        mode = "words";
        hits = searchConversations(convs, wanted, mode);
      }
      if (hits.length === 0) return text(`Nothing in prompt-tree matches "${query}".`);
      const shown = hits.slice(0, limit ?? 8);
      const lines: string[] = [];
      let current: Conversation | null = null;
      let numbers: Record<string, string> = {};
      for (const hit of shown) {
        if (hit.conv !== current) {
          current = hit.conv;
          numbers = tree.pathNumbers(hit.conv);
          lines.push(`${lines.length > 0 ? "\n" : ""}Conversation "${tree.conversationTitle(hit.conv)}" (id ${hit.conv.id}):`);
        }
        const where = hit.field === "title" ? "card title" : `message ${hit.message} ${hit.field}`;
        lines.push(`- card ${cardName(numbers, hit.thread)}${decisionNote(hit.thread)}, ${where}${link(hit.conv, hit.thread)}\n  ${excerpt(hit)}`);
      }
      const how = mode === "words" ? "every word of " : "";
      const more = hits.length > shown.length ? ` (showing ${shown.length}; pass a larger limit for more)` : "";
      return text(`${hits.length} ${hits.length === 1 ? "match" : "matches"} for ${how}"${query}"${more}. ${appLine()}\n${lines.join("\n")}`);
    },
  );

  server.registerTool(
    "read_outline",
    {
      title: "Read a conversation's outline",
      description:
        "Show the shape of one prompt-tree conversation: every card with its number, title, number of turns, the card and message it branches from, and its id, indented as a tree. " +
        "Also says whether an output document exists. Set with_questions to also list each turn's question (cut to one line). " +
        "Use it to find which card holds what, then read_branch for the full text.",
      inputSchema: z.object({
        conversation: conversationArg,
        with_questions: z.boolean().optional().describe("Also list every turn's question, one line each (default false)."),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ conversation, with_questions }) => {
      const found = await findConversation(conversation);
      if (found.kind === "not_found") return failure(found.reason);
      return text(outline(found.value, with_questions ?? false));
    },
  );

  server.registerTool(
    "read_branch",
    {
      title: "Read a card with its path",
      description:
        "Read one card of a prompt-tree conversation as markdown: exactly what the model sees when the person continues that card. " +
        "That is the conversation's goal, a summary the card starts from, items pinned from other branches, and every question and answer on its path from the first question down to the card's own turns; turns the person left out are named but not written. " +
        `Long branches are cut at ${DEFAULT_MAX_CHARS} characters by default; the result then says which offset reads the rest.`,
      inputSchema: z.object({ conversation: conversationArg, card: cardArg, offset: offsetArg, max_chars: maxCharsArg }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ conversation, card, offset, max_chars }) => {
      const found = await findConversation(conversation);
      if (found.kind === "not_found") return failure(found.reason);
      const thread = findCard(found.value, card);
      if (thread.kind === "not_found") return failure(thread.reason);
      const open = cardAddress(found.value.id, thread.value.id);
      const head = (offset ?? 0) === 0 && open !== null ? `Open this card in prompt-tree: ${open}\n\n` : "";
      return text(head + page(branchDocument(found.value, thread.value), offset ?? 0, max_chars ?? DEFAULT_MAX_CHARS));
    },
  );

  server.registerTool(
    "read_output",
    {
      title: "Read the output document",
      description:
        "Read the output of one prompt-tree conversation: the final document the person combined from the parts they collected across branches, " +
        "or, when it is not combined yet, the collected parts in order. This is usually the person's conclusion, so prefer it to reading every branch. " +
        `Cut at ${DEFAULT_MAX_CHARS} characters by default, with the offset for the rest.`,
      inputSchema: z.object({ conversation: conversationArg, offset: offsetArg, max_chars: maxCharsArg }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ conversation, offset, max_chars }) => {
      const found = await findConversation(conversation);
      if (found.kind === "not_found") return failure(found.reason);
      const output = tree.handoffOutput(found.value);
      const open = cardAddress(found.value.id);
      const name = `"${tree.conversationTitle(found.value)}"${open === null ? "" : ` (open it: ${open})`}`;
      if (output.kind === "none") return text(`${name} has no output yet: nothing was collected or combined. Use read_outline and read_branch instead.`);
      const head = output.kind === "combined" ? `The combined output document of ${name}:` : `${name} has ${plural(output.count, "collected part")}, not combined into one document yet:`;
      return text(page(`${head}\n\n${output.text}`, offset ?? 0, max_chars ?? DEFAULT_MAX_CHARS));
    },
  );

  server.registerTool(
    "read_decisions",
    {
      title: "Read the decision record",
      description:
        "Read what the person decided in one prompt-tree conversation: the branches they marked chosen and rejected, each with their reason, " +
        "and the open questions (branches still open that are not on the way to a chosen one). " +
        "Read this before planning work from a conversation: follow the decisions, never bring back a rejected option, and ask the person about open questions instead of guessing.",
      inputSchema: z.object({ conversation: conversationArg }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ conversation }) => {
      const found = await findConversation(conversation);
      if (found.kind === "not_found") return failure(found.reason);
      const conv = found.value;
      const open = cardAddress(conv.id);
      const name = `"${tree.conversationTitle(conv)}"${open === null ? "" : ` (open it: ${open})`}`;
      const record = tree.decisionRecordMarkdown(conv);
      if (record === "") return text(`Nothing in ${name} is marked chosen or rejected yet, so there is no decision record. read_output and read_outline show what was explored.`);
      return text(`The decision record of ${name}, from the branch states the person set:\n\n${record}`);
    },
  );

  server.registerTool(
    "ask_in_branch",
    {
      title: "Ask a side question in a new branch",
      description:
        "Ask a question in the person's prompt-tree as a new branch off one card, and get the answer. " +
        "The model sees only that card's path (its questions and answers back to the first question) plus your question, not your own context, " +
        "so this explores a side question without filling your context. It costs one model call with the person's configured model. " +
        "The branch is saved in their tree, marked as asked by a coding agent, and shows up in an open prompt-tree tab. " +
        "Returns the answer and the new card's number and id, so you can ask a follow-up on the new card. " +
        "Use it when the person asks you to check something against what they worked out in prompt-tree, or to try an alternative without derailing the main line.",
      inputSchema: z.object({
        conversation: conversationArg,
        card: cardArg.describe('The card to branch from: its number ("ROOT", "2", "1.3") or its id.'),
        question: z.string().min(1).describe("The question to ask, written so it makes sense after that card's conversation."),
        after_message: z.number().int().min(1).optional().describe("Branch after this message of the card (1 is its first). Default: its last answered message."),
        max_chars: maxCharsArg.describe(`Return at most this many characters of the answer (default ${DEFAULT_MAX_CHARS}); the full answer is saved either way and read_branch reads it.`),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ conversation, card, question, after_message, max_chars }, ctx) => {
      const client = clientName(ctx.mcpReq._meta, server.server.getClientVersion()?.name);
      const asked = await askInBranch(conversation ?? "", card, question, after_message, client, ctx.mcpReq.signal);
      if (asked.kind === "not_found") return failure(asked.reason);
      const a = asked.value;
      const cut = a.outcome === "cut_off" ? " The answer was cut off at the model's length limit." : "";
      const head =
        `New card ${a.number} "${a.title}" (id ${a.threadId}) in "${tree.conversationTitle(a.conv)}" (conversation ${a.conv.id}), ` +
        `branched after message ${a.message} of card ${a.parentName}. Answered by ${a.model}.${cut} ` +
        `It is saved in the person's tree; ask a follow-up with card "${a.number}".`;
      const more = () => `The full answer is saved: read it with read_branch on card "${a.number}".`;
      const open = cardAddress(a.conv.id, a.threadId);
      const tail = open === null ? "" : `\n\nOpen the new branch in prompt-tree to read or continue it: ${open}`;
      return text(`${head}\n\n${page(a.answer, 0, max_chars ?? DEFAULT_MAX_CHARS, more)}${tail}`);
    },
  );

  // The agent brings you in: open_exploration, wait_for_decision, end_exploration, list_explorations.
  registerExplorationTools(server, {
    clientName: (meta) => clientName(meta, server.server.getClientVersion()?.name),
    findCard: async (convRef, cardRef) => {
      const found = await findConversation(convRef);
      if (found.kind === "not_found") return found;
      const card = findCard(found.value, cardRef);
      if (card.kind === "not_found") return card;
      const turn = tree.sideQuestionTurn(card.value, null);
      if (!turn) return { kind: "not_found", reason: `Card ${cardName(tree.pathNumbers(found.value), card.value)} has no answered message to branch from yet.` };
      return { kind: "found", conversationId: found.value.id, threadId: card.value.id, turnId: turn.id };
    },
  });

  // Resources: each conversation's outline and each card, so an agent's @-mention can attach them.
  server.registerResource(
    "outline",
    new ResourceTemplate("prompt-tree://conversations/{conversation}/outline", {
      list: async () => ({
        resources: (await loadAll()).map((conv) => ({
          uri: `prompt-tree://conversations/${conv.id}/outline`,
          name: `${tree.conversationTitle(conv)} (outline)`,
          mimeType: "text/plain",
        })),
      }),
    }),
    { title: "Conversation outline", description: "Every card of a prompt-tree conversation, as a tree.", mimeType: "text/plain" },
    async (uri, { conversation }) => {
      const conv = await loadById(String(conversation));
      if (!conv) throw new Error(`No prompt-tree conversation ${String(conversation)}.`);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: outline(conv, true) }] };
    },
  );

  server.registerResource(
    "card",
    new ResourceTemplate("prompt-tree://conversations/{conversation}/cards/{card}", {
      list: async () => ({
        resources: (await loadAll()).flatMap((conv) => {
          const numbers = tree.pathNumbers(conv);
          return tree.branchCards(conv, tree.rootThread(conv).id).map((id) => {
            const thread = tree.findThread(conv, id)!;
            return { uri: cardUri(conv, thread), name: `${tree.conversationTitle(conv)} / ${cardName(numbers, thread)}`, mimeType: "text/markdown" };
          });
        }),
      }),
    }),
    { title: "Card with its path", description: "One card of a prompt-tree conversation with every turn on its path from the first question.", mimeType: "text/markdown" },
    async (uri, { conversation, card }) => {
      const conv = await loadById(String(conversation));
      const thread = conv ? tree.findThread(conv, String(card)) : undefined;
      if (!conv || !thread) throw new Error(`No prompt-tree card ${String(card)} in conversation ${String(conversation)}.`);
      const open = cardAddress(conv.id, thread.id);
      const head = open === null ? "" : `Open this card in prompt-tree: ${open}\n\n`;
      return { contents: [{ uri: uri.href, mimeType: "text/markdown", text: head + branchDocument(conv, thread) }] };
    },
  );

  // The hand-off as a prompt: a slash command in Claude Code, opencode and Gemini CLI.
  server.registerPrompt(
    "handoff",
    {
      title: "Hand off from prompt-tree",
      description:
        "Bring a prompt-tree conversation into this session as context: its output document and the questions and answers of the chosen cards (all cards when none are named), built by prompt-tree's own hand-off.",
      argsSchema: z.object({
        conversation: completable(z.string().optional(), async (value) =>
          (await loadAll()).map((conv) => conv.id).filter((id) => id.startsWith(value ?? "")).slice(0, 20),
        ).describe('Conversation id, words of its title, or "latest" (the default).'),
        cards: z.string().optional().describe('Card numbers or ids separated by commas, for example "2, 1.3". Default: every card.'),
        instruction: z.string().optional().describe("What you want done with it; it goes at the top of the document."),
      }),
    },
    async ({ conversation, cards, instruction }) => {
      const found = await findConversation(conversation);
      if (found.kind === "not_found") throw new Error(found.reason);
      const conv = found.value;
      const refs = (cards ?? "").split(",").map((ref) => ref.trim()).filter((ref) => ref !== "");
      const threadIds: string[] = [];
      for (const ref of refs) {
        const card = findCard(conv, ref);
        if (card.kind === "not_found") throw new Error(card.reason);
        threadIds.push(card.value.id);
      }
      const picked = refs.length > 0 ? threadIds : conv.threads.map((t) => t.id);
      const doc = tree.handoffDocument(conv, { threadIds: picked, includeOutput: true, instruction: instruction ?? "", constraints: "", cardTurns: "path" });
      if (doc.kind === "refused") throw new Error(doc.reason);
      return {
        description: `prompt-tree: ${tree.conversationTitle(conv)} (${plural(doc.cards, "card")}, ${plural(doc.turns, "turn")})`,
        messages: [{ role: "user" as const, content: { type: "text" as const, text: doc.text } }],
      };
    },
  );

  return server;
}

const handler = createMcpHandler(() => buildServer(), { onerror: (err) => console.warn(`MCP: ${err.message}`) });

// The server answers only this machine's own programs and pages. It binds to 127.0.0.1; on top of that
// a Host that is not localhost is refused (a web page that rebinds its own domain to 127.0.0.1 sends its
// domain), and so is an Origin that is not localhost (a page of another site in the browser). Coding
// agents and curl send no Origin. Used for /mcp and for every /api route (server/index.ts). Hosts in
// PROMPT_TREE_ALLOWED_HOSTS are accepted too.
export function refuseNonLocal(request: Request): Response | undefined {
  return hostHeaderValidationResponse(request, [...localhostAllowedHostnames(), ...EXTRA_HOSTS]) ?? originValidationResponse(request, [...localhostAllowedOrigins(), ...EXTRA_HOSTS]);
}

// PROMPT_TREE_ALLOWED_HOSTS: host names the person allows on purpose, besides localhost, comma
// separated (for example "192.168.1.20,my-laptop.tail1234.ts.net"), so a phone or another device of
// their own can use the app through `vite --host` or a Tailscale address. Empty by default.
const EXTRA_HOSTS = (process.env.PROMPT_TREE_ALLOWED_HOSTS ?? "")
  .split(",")
  .map((host) => host.trim().toLowerCase())
  .filter((host) => host !== "");

export function mountMcp(app: Hono): void {
  app.all(MCP_PATH, (c) => refuseNonLocal(c.req.raw) ?? withDelivery(c.req.raw, () => handler.fetch(c.req.raw)));
}
