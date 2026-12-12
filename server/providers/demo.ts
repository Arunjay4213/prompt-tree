// Demo provider: no network, no key, no cost. Only offered in demo mode (`--demo` or DEMO_MODE=1).
// It replays answers from the recorded sample conversation (server/demo/sample.json) where a request
// matches it, and otherwise streams a short sample answer that has options, so every feature can be tried.

import type { Conversation } from "../../shared/api";
import { SAMPLE } from "../demo/sample";
import type { AnswerEnd, OnText, Provider, ProviderRequest } from "./common";

// These two must match the start of COMBINE_SYSTEM in src/store.ts and REWRITE_SYSTEM in src/text.ts,
// and the messages parsed below must match combineMessage in src/store.ts and rewriteMessage in src/text.ts.
const COMBINE_START = "You combine pieces";
const PIECES_HEADER = "The selected pieces, in order:\n\n";
const PIECE_HEADING = /^### Piece \d+ \((?:whole answer|excerpt), from the branch "(.*)"\)\n\n/gm;
const INSTRUCTION_HEADER = "\n\n---\n\nHow to combine them: ";
const NO_INSTRUCTION = "\n\n---\n\nNo extra instruction was given.";
const REWRITE_START = "You rewrite one follow-up question";
const OPTIONS_HEADER = "The options, in order:\n";
const QUESTION_HEADER = "\n\n---\n\nThe follow-up question:\n";
// These must match CRITERIA_SYSTEM, TABLE_SYSTEM, the option headings and CRITERIA_HEADER in src/compare.ts.
const CRITERIA_START = "You propose criteria";
const TABLE_START = "You fill a comparison table";
const OPTION_HEADING = /^### Option \d+: (.*)$/gm;
const CRITERIA_HEADER = "The criteria, in order:\n";
// Must match the start of SUMMARY_SYSTEM and the transcript headings of summaryRequest in src/tree.ts.
const SUMMARY_START = "You summarise a conversation";
const SUMMARY_TURN = /^## Question \d+\n\n([\s\S]*?)\n\n## Answer \d+\n\n([\s\S]*?)(?=\n\n## |(?![\s\S]))/gm;

const GENERIC_ANSWER = [
  "Demo mode does not call a model, so this is a sample answer. It has the shape of a real one, so every feature can be tried on it.",
  'Its headings become options to branch from when your question asks for options (for example "what are my options?"), and typing "each" in a follow-up brings up Ask each.',
  "### Branch per option\n\nOpen any option below as its own card. Each card only sees its own path back to the first question.",
  "### Ask each\n\nType one question and press Ask each. It becomes one card per option, and all of them are answered at once.",
  "### Combine\n\nAdd the answers you like to the output, then combine them into one document in the Output tab.",
  "- The suggested question on the start screen replays answers recorded from a real model.\n- Any other question gets this sample answer.",
  "For real answers, put an API key in `.env` and start the app with:\n\n```sh\npnpm dev\n```",
].join("\n\n");

// demo-b's sample answer: the same shape, some sentences the same and some different, so a message
// sent to both demo models shows what Compare marks as shared and as unique.
const GENERIC_ANSWER_B = [
  "This is the second demo model, so this sample answer is worded a little differently from the first one. Demo mode does not call a model.",
  'Its headings become options to branch from when your question asks for options (for example "what are my options?"), and typing "each" in a follow-up brings up Ask each.',
  "### Branch per option\n\nEvery option here can become a card of its own with one click. Each card only sees its own path back to the first question.",
  "### Ask each\n\nType one question and press Ask each. It becomes one card per option, and all of them are answered at once.",
  "### Compare\n\nWhen several models answer one message, Compare puts their answers side by side. It marks what only one of them said.",
  "- The suggested question on the start screen replays answers recorded from a real model.\n- Any other question gets this sample answer.",
].join("\n\n");

// Trimmed, lower case, whitespace collapsed.
function normal(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

// All whitespace removed, so an excerpt matches its answer however its lines were joined.
function squash(text: string): string {
  return text.replace(/\s+/g, "");
}

// What the replay rules need from the sample. The options are the branches that leave from the
// root's first turn, in the order they were created, each with its title and first prompt and answer.
type Replay = {
  answersByPrompt: Map<string, string>;
  options: { title: string; prompt: string; answer: string }[];
  askEachQuestion: string | null;
  document: string;
  // Every recorded answer with all whitespace removed, to recognise collected pieces.
  answersSquashed: string[];
};

function replayFrom(conversation: Conversation, askEachQuestion: string | null): Replay {
  const answersByPrompt = new Map<string, string>();
  for (const thread of conversation.threads) {
    for (const turn of thread.turns) answersByPrompt.set(normal(turn.prompt), turn.answer);
  }
  const firstTurnId = conversation.threads[0]!.turns[0]!.id;
  const options = conversation.threads
    .filter((t) => t.parent?.turnId === firstTurnId && t.turns.length > 0)
    .map((t) => ({ title: t.title, prompt: t.turns[0]!.prompt, answer: t.turns[0]!.answer }));
  const answersSquashed = conversation.threads.flatMap((t) => t.turns.map((turn) => squash(turn.answer)));
  return { answersByPrompt, options, askEachQuestion, document: conversation.output.text, answersSquashed };
}

const REPLAY: Replay | null = SAMPLE ? replayFrom(SAMPLE.conversation, SAMPLE.askEachQuestion) : null;

// The collected pieces of a Combine request, in order, each with the title of its branch.
function piecesOf(message: string): { branch: string; text: string }[] {
  const start = message.indexOf(PIECES_HEADER) + PIECES_HEADER.length;
  const end = message.endsWith(NO_INSTRUCTION) ? message.length - NO_INSTRUCTION.length : message.lastIndexOf(INSTRUCTION_HEADER);
  const body = message.slice(start, end);
  const headings = [...body.matchAll(PIECE_HEADING)];
  return headings.map((heading, i) => ({
    branch: heading[1]!,
    text: body.slice(heading.index + heading[0].length, headings[i + 1]?.index ?? body.length).trim(),
  }));
}

// The sample's recorded document when every collected piece comes from the sample's answers,
// otherwise a document that joins the collected pieces in order.
function combineReply(message: string): string {
  const pieces = piecesOf(message);
  const fromSample = REPLAY !== null && pieces.length > 0
    && pieces.every((piece) => REPLAY.answersSquashed.some((answer) => answer.includes(squash(piece.text))));
  if (fromSample) return REPLAY.document;
  return [
    "# Combined document",
    "Demo mode does not call a model, so this document joins the collected items in order. With an API key, the model merges them into one document.",
    ...pieces.map((piece, i) => `## ${i + 1}. ${piece.branch}\n\n${piece.text}`),
  ].join("\n\n");
}

// The Ask each rewrite: one prompt per option, as a JSON array.
function rewriteReply(message: string): string {
  const optionsAt = message.lastIndexOf(OPTIONS_HEADER);
  const questionAt = message.lastIndexOf(QUESTION_HEADER);
  const titles = message
    .slice(optionsAt + OPTIONS_HEADER.length, questionAt)
    .split("\n")
    .map((line) => line.replace(/^\d+\.\s*/, "").trim())
    .filter(Boolean);
  const question = message.slice(questionAt + QUESTION_HEADER.length).trim();
  if (REPLAY && REPLAY.askEachQuestion !== null && normal(question) === normal(REPLAY.askEachQuestion) && REPLAY.options.length === titles.length) {
    return JSON.stringify(REPLAY.options.map((o) => o.prompt));
  }
  // "What does each cost?" about "Trains" becomes "What does Trains cost?".
  // "Which is cheapest?" becomes "For Trains, which is cheapest?".
  const each = /\beach( one| option| of them)?\b/i;
  const lowered = /^[A-Z][a-z]/.test(question) ? question[0]!.toLowerCase() + question.slice(1) : question;
  return JSON.stringify(titles.map((title) => (each.test(question) ? question.replace(each, title) : `For ${title}, ${lowered}`)));
}

// ---------- the comparison table ----------

// Recorded for the sample's three options (the branches of its first answer), written from their
// recorded answers: the criteria a model would suggest, and the cells for each criterion.
const SAMPLE_CRITERIA = ["Monthly cost", "What breaks first", "Extra infrastructure"];
const SAMPLE_CELLS: Record<string, Record<string, string>> = {
  "postgresql full-text search": {
    "monthly cost": "No service fee; about $20-$100+ for storage and capacity",
    "what breaks first": "Query latency and write speed as the index grows",
    "extra infrastructure": "None: runs inside PostgreSQL",
  },
  "pg_trgm fuzzy search": {
    "monthly cost": "$0 if the database has room, else a bigger instance",
    "what breaks first": "Latency on broad or very short searches",
    "extra infrastructure": "None: a PostgreSQL extension",
  },
  "dedicated search engine": {
    "monthly cost": "$50-$300 managed Meilisearch or Typesense; $100-$500+ OpenSearch",
    "what breaks first": "RAM and disk headroom",
    "extra infrastructure": "A separate search service to run and back up",
  },
};

type TableOption = { title: string; text: string };

// The options of a table request, each with its title and its text.
function tableOptionsOf(message: string): TableOption[] {
  const headings = [...message.matchAll(OPTION_HEADING)];
  return headings.map((h, i) => {
    const end = headings[i + 1]?.index ?? message.indexOf("\n\n---\n\n", h.index);
    return { title: h[1]!.trim(), text: message.slice(h.index + h[0].length, end < 0 ? message.length : end).trim() };
  });
}

function isSampleOptions(options: TableOption[]): boolean {
  return options.length > 0 && options.every((o) => SAMPLE_CELLS[normal(o.title)] !== undefined);
}

function criteriaReply(message: string): string {
  return JSON.stringify(isSampleOptions(tableOptionsOf(message)) ? SAMPLE_CRITERIA : ["Main point", "Best for", "Watch out for"]);
}

// A cell for any other option: the first sentence of its answer that shares a word with the
// criterion, else its sentence at the criterion's position, cut to twelve words.
function demoCell(option: TableOption, criterion: string, column: number): string {
  const answer = option.text.slice(option.text.indexOf("Answer:") + 7).replace(/[#*`>|-]/g, " ");
  const sentences = answer.split(/(?<=[.!?])\s+/).map((x) => x.replace(/\s+/g, " ").trim()).filter((x) => x.split(" ").length >= 3);
  const keys = criterion.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
  const hit = sentences.find((x) => keys.some((k) => x.toLowerCase().includes(k))) ?? sentences[column % Math.max(1, sentences.length)] ?? "Not stated";
  const words = hit.split(" ");
  return words.length > 12 ? `${words.slice(0, 12).join(" ")}...` : hit;
}

function tableReply(message: string): string {
  const options = tableOptionsOf(message);
  const at = message.lastIndexOf(CRITERIA_HEADER);
  const criteria = message
    .slice(at + CRITERIA_HEADER.length)
    .split("\n")
    .map((line) => line.replace(/^\d+\.\s*/, "").trim())
    .filter(Boolean);
  return JSON.stringify(options.map((o) => criteria.map((c, i) => SAMPLE_CELLS[normal(o.title)]?.[normal(c)] ?? demoCell(o, c, i))));
}

// "Clean branch from a summary": demo mode writes no real summary, so it puts one together from the
// transcript: each question's first line, and each answer's first sentence.
function summaryReply(message: string): string {
  const turns = [...message.matchAll(SUMMARY_TURN)].map((m) => ({ question: m[1]!, answer: m[2]! }));
  const firstLine = (text: string) => text.split("\n").find((line) => line.trim() !== "" && !line.trim().startsWith(">"))?.trim() ?? text.trim();
  const firstSentence = (text: string) => {
    const plain = text.replace(/```[\s\S]*?```/g, " ").replace(/[#*`>|]/g, "").replace(/\s+/g, " ").trim();
    return plain.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? plain.slice(0, 160);
  };
  return [
    "### What was asked",
    ...turns.map((t) => `- ${firstLine(t.question)}`),
    "### What was established",
    ...turns.map((t) => `- ${firstSentence(t.answer)}`),
    "### What is still open",
    "- Demo mode does not call a model, so this summary was put together from the first sentence of each answer. With an API key, the model writes it and lists the open points. Edit it before you start the branch.",
  ].join("\n");
}

function chatReply(prompt: string): string {
  if (REPLAY === null) return GENERIC_ANSWER;
  const recorded = REPLAY.answersByPrompt.get(normal(prompt));
  if (recorded !== undefined) return recorded;
  const lowered = prompt.toLowerCase();
  const option = REPLAY.options.find((o) => lowered.includes(o.title.toLowerCase()));
  return option?.answer ?? GENERIC_ANSWER;
}

// First match wins: Combine, then the Ask each rewrite, then the two table requests, then a recorded
// prompt, then an option title, then the sample answer.
function replyFor(request: ProviderRequest, modelName: string): string {
  const prompt = request.messages.at(-1)?.content ?? "";
  if (request.system?.startsWith(COMBINE_START)) return combineReply(prompt);
  if (request.system?.startsWith(REWRITE_START)) return rewriteReply(prompt);
  if (request.system?.startsWith(CRITERIA_START)) return criteriaReply(prompt);
  if (request.system?.startsWith(TABLE_START)) return tableReply(prompt);
  if (request.system?.startsWith(SUMMARY_START)) return summaryReply(prompt);
  const reply = chatReply(prompt);
  return reply === GENERIC_ANSWER && modelName === "demo-b" ? GENERIC_ANSWER_B : reply;
}

async function complete(modelName: string, request: ProviderRequest, onText: OnText, signal: AbortSignal): Promise<AnswerEnd> {
  const text = replyFor(request, modelName);
  // About 100 chunks at 20 ms each: roughly 2 seconds in total.
  const chunkSize = Math.max(4, Math.ceil(text.length / 100));
  for (let start = 0; start < text.length; start += chunkSize) {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (signal.aborted) return { type: "disconnected" };
    await onText(text.slice(start, start + chunkSize));
  }
  // No model ran, so the usage is an estimate (about four characters per token), so the token
  // labels can be seen in demo mode. No price: costUsd stays null.
  const sent = (request.system ?? "").length + request.messages.reduce((n, m) => n + m.content.length, 0);
  return { type: "done", outcome: "complete", usage: { inputTokens: Math.ceil(sent / 4), outputTokens: Math.ceil(text.length / 4), costUsd: null } };
}

export const demo: Provider = {
  id: "demo",
  label: "Demo",
  modelNames: ["demo-a", "demo-b"],
  complete,
};
