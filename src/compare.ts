// The pure parts of comparing sibling answers: marking what they share and what is unique to each
// (plain text comparison in the browser, no model call), and the two requests of the comparison
// table (suggest criteria, fill the table) with the parsing of their replies.

import type { Conversation, SiblingSet, Usage } from "../shared/api";
import { plainPreview, promptPreview } from "./text";
import * as tree from "./tree";

// ---------- marking shared and unique sentences ----------

// One sentence of an answer. shared: another answer has a sentence that says nearly the same.
// unique: no other answer does. plain: too short to compare (a heading of one word, a list mark).
export type Mark = "shared" | "unique" | "plain";
export type Sentence = { text: string; mark: Mark };
// A block of an answer as drawn in the compare view: a heading, a list item, a paragraph, or a code
// block (code is shown as it is and never marked).
export type Block = { kind: "heading" | "item" | "para"; sentences: Sentence[] } | { kind: "code"; text: string };

// marked:        the marks help: shown.
// too-different: the answers share almost no sentence; marking everything as unique tells nothing.
// too-alike:     the answers say nearly the same; marking everything as shared tells nothing.
export type Marking = "marked" | "too-different" | "too-alike";
export type Comparison = { marking: Marking; answers: Block[][]; sharedShare: number };

// Two sentences count as the same when the mean of two Dice similarities reaches this: of their content
// words, and of their pairs of neighbouring content words (so word order matters, and two sentences
// that only use the same words in different statements do not match).
const SIMILAR = 0.5;
const MIN_WORDS = 3; // sentences with fewer content words are not compared
const TOO_DIFFERENT = 0.08; // shared share of the compared text below which marks are not shown
const TOO_ALIKE = 0.85; // and above which

const STOP = new Set(
  "the and for are but not you your with this that from have has had was were will would can could should into than then them they their there these those what when where which while who why how its also just more most some such only very much many may might must our out over per any all each both other about after before being does doing done here been off own same too use used using via yet".split(
    " ",
  ),
);

// The content words of a sentence in order: lower case, at least three letters, no common words, a
// plural s dropped.
function contentWords(text: string): string[] {
  const out: string[] = [];
  for (const w of text.toLowerCase().match(/[a-z0-9$][a-z0-9_$.-]*[a-z0-9]|[a-z0-9]/g) ?? []) {
    if (w.length < 3 || STOP.has(w)) continue;
    out.push(w.length > 4 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
  }
  return out;
}

type Shape = { words: Set<string>; pairs: Set<string> };

function shapeOf(text: string): Shape {
  const list = contentWords(text);
  return { words: new Set(list), pairs: new Set(list.slice(1).map((w, i) => `${list[i]} ${w}`)) };
}

function similar(a: Shape, b: Shape): boolean {
  const pairs = a.pairs.size === 0 && b.pairs.size === 0 ? dice(a.words, b.words) : dice(a.pairs, b.pairs);
  return (dice(a.words, b.words) + pairs) / 2 >= SIMILAR;
}

function dice(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return (2 * both) / (a.size + b.size);
}

// Sentence ends: . ! ? followed by space and a capital, digit, quote or bracket.
function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+(?=[A-Z0-9"'(`$])/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

type RawBlock = { kind: "heading" | "item" | "para"; sentences: string[] } | { kind: "code"; text: string };

// An answer's markdown as blocks of plain sentences. Paragraph lines are joined; inline marks
// (bold, code ticks, links) are dropped by plainPreview.
function blocksOf(markdown: string): RawBlock[] {
  const blocks: RawBlock[] = [];
  let para: string[] = [];
  let code: string[] | null = null;
  const flush = () => {
    if (para.length > 0) blocks.push({ kind: "para", sentences: splitSentences(plainPreview(para.join(" "))) });
    para = [];
  };
  for (const line of markdown.split("\n")) {
    if (/^\s{0,3}(```|~~~)/.test(line)) {
      if (code === null) {
        flush();
        code = [];
      } else {
        blocks.push({ kind: "code", text: code.join("\n") });
        code = null;
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }
    if (line.trim() === "") {
      flush();
      continue;
    }
    if (/^\s*#{1,6}\s/.test(line)) {
      flush();
      blocks.push({ kind: "heading", sentences: [plainPreview(line).replace(/:$/, "")] });
      continue;
    }
    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flush();
      blocks.push({ kind: "item", sentences: splitSentences(plainPreview(line)) });
      continue;
    }
    para.push(line);
  }
  if (code !== null) blocks.push({ kind: "code", text: (code as string[]).join("\n") });
  flush();
  return blocks.filter((b) => b.kind === "code" || b.sentences.length > 0);
}

// Marks each sentence of each answer as shared (some other answer has a sentence that says nearly
// the same) or unique, and decides whether the marks are worth showing.
export function compareAnswers(answers: string[]): Comparison {
  const raw = answers.map(blocksOf);
  const shapes = raw.map((blocks) => blocks.flatMap((b) => (b.kind === "code" ? [] : b.sentences.map(shapeOf))));
  let comparedChars = 0;
  let sharedChars = 0;
  const marked = raw.map((blocks, i) =>
    blocks.map((b): Block => {
      if (b.kind === "code") return b;
      return {
        kind: b.kind,
        sentences: b.sentences.map((text) => {
          const own = shapeOf(text);
          if (own.words.size < (b.kind === "heading" ? 2 : MIN_WORDS)) return { text, mark: "plain" };
          const shared = shapes.some((others, j) => j !== i && others.some((o) => similar(own, o)));
          comparedChars += text.length;
          if (shared) sharedChars += text.length;
          return { text, mark: shared ? "shared" : "unique" };
        }),
      };
    }),
  );
  const sharedShare = comparedChars === 0 ? 0 : sharedChars / comparedChars;
  const marking: Marking = sharedShare < TOO_DIFFERENT ? "too-different" : sharedShare > TOO_ALIKE ? "too-alike" : "marked";
  return { marking, answers: marked, sharedShare };
}

// ---------- the comparison table ----------

// The demo provider recognises these two requests by the start of their system prompts and reads
// the options and criteria back from the message (server/providers/demo.ts). Change them together.
export const CRITERIA_SYSTEM =
  "You propose criteria for comparing options side by side in a table. Reply with only a JSON array of 3 to 5 short criteria (each 1 to 4 words), the ones that best tell these options apart for the question asked. No other text.";
export const TABLE_SYSTEM =
  "You fill a comparison table. Rows are the options, columns are the criteria. Use only what each option's own text says. Reply with only a JSON array with one array per option, in the order given, each holding one cell per criterion, in the order given. Each cell is at most 12 words. Write \"Not stated\" when an option's text does not say. No other text.";

const OPTION_CHARS = 6000; // of each option's text, so one long branch cannot crowd out the others

export const OPTIONS_HEADER = "The options, in order:";
export const CRITERIA_HEADER = "The criteria, in order:";

// One option of the table: a card, its path number, and the text the model gets from it: the
// answering turn, and for a branch also its later questions and answers, in order.
export type TableOption = { threadId: string; number: string; title: string; text: string };

export function tableOptions(conv: Conversation, turnId: string, set: SiblingSet): TableOption[] {
  const numbers = tree.pathNumbers(conv);
  return tree.comparableSiblings(conv, turnId, set).map(({ thread, turn }) => {
    // A turn the person left out of that card's context is left out here too.
    const excluded = new Set(thread.excluded ?? []);
    const turns = (thread.parent?.turnId === turnId ? thread.turns.filter(tree.canBranchFrom) : [turn]).filter((t) => !excluded.has(t.id));
    return {
      threadId: thread.id,
      number: numbers[thread.id] ?? "?",
      title: tree.threadTitle(thread),
      text: turns
        .map((t) => `Question: ${promptPreview(t.prompt).trim()}\n\nAnswer:\n${t.answer.trim()}`)
        .join("\n\n")
        .slice(0, OPTION_CHARS),
    };
  });
}

// The conversation goal, when set, goes first, as with Combine.
function optionsBlock(question: string, options: TableOption[], goal: string): string {
  return [
    ...(goal.trim() !== "" ? [`The person's goal for this conversation, which the comparison should serve:\n${goal.trim()}`] : []),
    `The question these options answer:\n${question}`,
    `${OPTIONS_HEADER}\n\n${options.map((o, i) => `### Option ${i + 1}: ${o.title}\n\n${o.text}`).join("\n\n")}`,
  ].join("\n\n---\n\n");
}

// The question the siblings answer: the prompt of the turn they leave from.
export function tableQuestion(conv: Conversation, turnId: string): string {
  return promptPreview(tree.findTurn(conv, turnId)?.turn.prompt ?? "").trim();
}

export function criteriaMessage(question: string, options: TableOption[], goal: string): string {
  return optionsBlock(question, options, goal);
}

export function tableMessage(question: string, options: TableOption[], criteria: string[], goal: string): string {
  return [optionsBlock(question, options, goal), `${CRITERIA_HEADER}\n${criteria.map((c, i) => `${i + 1}. ${c}`).join("\n")}`].join("\n\n---\n\n");
}

function parseJson(reply: string): unknown {
  const body = reply.trim().replace(/^```[a-z]*\s*/i, "").replace(/\s*```$/, "").trim();
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

// The suggested criteria, or null unless the reply is a JSON array of 1 to 8 non-empty strings.
export function parseCriteria(reply: string): string[] | null {
  const parsed = parseJson(reply);
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 8) return null;
  if (!parsed.every((c) => typeof c === "string" && c.trim() !== "")) return null;
  return (parsed as string[]).map((c) => c.trim());
}

// The table's cells, one row per option, or null unless the reply is exactly `rows` arrays of
// `columns` strings. Cells longer than 140 characters are cut.
export function parseTable(reply: string, rows: number, columns: number): string[][] | null {
  const parsed = parseJson(reply);
  if (!Array.isArray(parsed) || parsed.length !== rows) return null;
  if (!parsed.every((r) => Array.isArray(r) && r.length === columns && r.every((c) => typeof c === "string"))) return null;
  return (parsed as string[][]).map((r) => r.map((c) => (c.trim().length > 140 ? `${c.trim().slice(0, 137)}...` : c.trim())));
}

// The criteria as the person typed them: trimmed, empty ones dropped, at most 8.
export function cleanCriteria(criteria: string[]): string[] {
  return criteria.map((c) => c.trim()).filter((c) => c !== "").slice(0, 8);
}

// ---------- tokens ----------

// 1234 -> "1,234"; 12345 -> "12.3K"; 1234567 -> "1.23M" (short, for labels).
export function shortTokens(n: number): string {
  if (n < 10_000) return n.toLocaleString("en-US");
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 100_000 ? 1 : 0)}K`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

// A cost the provider reported, in dollars with enough digits to be seen: "$1.25", "$0.042",
// "$0.0042", "<$0.0001". Never called for a zero cost (shownCost).
export function dollars(usd: number): string {
  if (usd >= 1) return `$${usd.toFixed(2)}`;
  if (usd >= 0.01) return `$${usd.toFixed(3)}`;
  if (usd >= 0.0001) return `$${usd.toFixed(4)}`;
  return "<$0.0001";
}

// The cost to show, or null for none: no price known, or a reported cost of zero (a free model).
export function shownCost(usd: number | null): string | null {
  return usd === null || usd <= 0 ? null : dollars(usd);
}

// One answer's usage as a short label: "1,234 IN · 567 OUT", with the cost when it is not zero.
export function usageLabel(usage: Usage): string {
  const shown = shownCost(usage.costUsd);
  const cost = shown === null ? "" : ` · ${shown}`;
  return `${shortTokens(usage.inputTokens)} in · ${shortTokens(usage.outputTokens)} out${cost}`;
}
