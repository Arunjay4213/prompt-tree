// Decide and deliver: the prompts for the split into points, and the exports of the whole tree.
// Pure functions over Conversation; no React and no fetch in this file.

import type { Conversation, Thread } from "../shared/api";
import * as tree from "./tree";

// ---------- checklist combine: the split into points ----------

// The demo provider recognises this request by the start of the system prompt
// (server/providers/demo.ts, CHECKLIST_START).
export const CHECKLIST_SYSTEM = [
  "You split pieces that a user collected from a branching conversation into separate points, so the user can pick which points go into a final document.",
  "Each point is one fact, recommendation, step or caveat, in one or two plain sentences, in the words of the pieces.",
  "Group the points by topic: give every point a short topic of one to four words, and use the same topic text for points that belong together.",
  "Do not invent anything that is not in the pieces. Leave out repetition: a point that two pieces share is one point that lists both pieces.",
  'Answer with a JSON array only, no prose and no code fence: [{"topic": "...", "point": "...", "pieces": [1, 2]}], where "pieces" lists the numbers of the pieces the point comes from.',
].join(" ");

// The split request: the same numbered pieces Combine would get, and the person's instruction.
export function checklistMessage(conv: Conversation, pieces: tree.Piece[]): string {
  const firstPrompt = tree.rootThread(conv).turns[0]?.prompt ?? "";
  const instruction = conv.output.instruction.trim();
  return [
    `The conversation started with this prompt:\n\n${firstPrompt}`,
    `The selected pieces, in order:\n\n${tree.piecesBody(pieces)}`,
    instruction ? `The final document is meant to be: ${instruction}` : "No extra instruction was given.",
  ].join("\n\n---\n\n");
}

// The model's reply as points, or null when it is not a usable list. Piece numbers outside 1..count
// are dropped; a point that names none keeps no source.
export function parseChecklist(reply: string, count: number): { topic: string; text: string; pieces: number[] }[] | null {
  const start = reply.indexOf("[");
  const end = reply.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const points: { topic: string; text: string; pieces: number[] }[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const { topic, point, pieces } = item as { topic?: unknown; point?: unknown; pieces?: unknown };
    if (typeof point !== "string" || point.trim() === "") continue;
    const numbers = Array.isArray(pieces) ? pieces.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= count) : [];
    points.push({
      topic: typeof topic === "string" && topic.trim() !== "" ? topic.replace(/\s+/g, " ").trim().slice(0, 60) : "Other",
      text: point.replace(/\s+/g, " ").trim(),
      pieces: [...new Set(numbers)],
    });
  }
  return points.length > 0 ? points : null;
}

// ---------- exports ----------

function stateLabel(thread: Thread): string {
  const d = tree.decisionOf(thread);
  if (d.kind === "open") return "";
  return d.kind === "chosen" ? "chosen" : "rejected";
}

// Every card is written, so a same-message card's repeated first question is left out (its place line
// names the message it answers again).
function turnsMarkdown(conv: Conversation, thread: Thread, number: string): string {
  return thread.turns
    .filter(tree.canBranchFrom)
    .map((turn) => {
      const index = thread.turns.indexOf(turn) + 1;
      const asked = tree.repeatsParentQuestion(conv, thread, turn);
      if (asked && tree.canBranchFrom(asked)) return `### ${number} message ${index}\n\n**Answer** (to the same question)\n\n${tree.shiftHeadings(turn.answer.trim(), 3)}`;
      return `### ${number} message ${index}\n\n**Question**\n\n${turn.prompt.trim()}\n\n**Answer**\n\n${tree.shiftHeadings(turn.answer.trim(), 3)}`;
    })
    .join("\n\n");
}

// The whole tree as one markdown file: every card in tree order under a heading with its path
// number, title and state, then where it branches from, its reason, and its questions and answers.
export function treeMarkdown(conv: Conversation): string {
  const numbers = tree.pathNumbers(conv);
  const blocks = [
    `# ${tree.conversationTitle(conv)}`,
    "Exported from prompt-tree. Each section is one card of the tree, in tree order. A branch saw only the messages on its own path back to ROOT.",
  ];
  for (const thread of tree.treeOrder(conv)) {
    const place = tree.placeLine(conv, thread, numbers);
    const state = stateLabel(thread);
    const parts = [`## ${place.number} ${tree.threadTitle(thread)}${state !== "" ? ` (${state})` : ""}`];
    const d = tree.decisionOf(thread);
    const lines = [place.from, d.kind !== "open" ? `${d.kind === "chosen" ? "Chosen" : "Rejected"}${d.reason !== "" ? `: ${d.reason}` : "."}` : null].filter(
      (x): x is string => x !== null,
    );
    if (lines.length > 0) parts.push(lines.join(" "));
    const turns = turnsMarkdown(conv, thread, place.number);
    parts.push(turns !== "" ? turns : "_No answers yet._");
    blocks.push(parts.join("\n\n"));
  }
  const record = tree.decisionRecordMarkdown(conv);
  if (record !== "") blocks.push(record);
  return `${blocks.join("\n\n")}\n`;
}

// JSON Canvas 1.0 (https://jsoncanvas.org): text nodes and edges, opened by Obsidian and other tools.
type CanvasNode = { id: string; type: "text"; text: string; x: number; y: number; width: number; height: number; color?: string };
type CanvasEdge = { id: string; fromNode: string; fromSide: "right"; toNode: string; toSide: "left"; label?: string };

const NODE_WIDTH = 440;
const NODE_GAP_X = 120;
const NODE_GAP_Y = 40;

// A text node's height from its text: about 60 characters per line and 24px per line, between 120 and 720
// (the tools scroll a taller text inside its node).
function nodeHeight(text: string): number {
  const lines = text.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 60)), 0);
  return Math.min(720, Math.max(120, 48 + lines * 24));
}

// The tree as a JSON Canvas: one text node per card (path number, title, state, questions and
// answers), laid out left to right like the canvas, every card shown (hidden branches too), and one
// edge per branch from its parent card. Chosen cards are green (preset color 4), rejected red (1).
export function jsonCanvas(conv: Conversation): string {
  const numbers = tree.pathNumbers(conv);
  const nodes: CanvasNode[] = [];
  const edges: CanvasEdge[] = [];
  const place = (thread: Thread, depth: number, top: number): number => {
    const number = numbers[thread.id] ?? "?";
    const state = stateLabel(thread);
    const d = tree.decisionOf(thread);
    const head = `## ${number} ${tree.threadTitle(thread)}${state !== "" ? ` (${state})` : ""}`;
    const reason = d.kind !== "open" && d.reason !== "" ? `\n\n${d.kind === "chosen" ? "Chosen" : "Rejected"}: ${d.reason}` : "";
    const text = `${head}${reason}\n\n${turnsMarkdown(conv, thread, number) || "_No answers yet._"}`;
    const height = nodeHeight(text);
    nodes.push({
      id: thread.id,
      type: "text",
      text,
      x: depth * (NODE_WIDTH + NODE_GAP_X),
      y: top,
      width: NODE_WIDTH,
      height,
      ...(d.kind === "chosen" ? { color: "4" } : d.kind === "rejected" ? { color: "1" } : {}),
    });
    let bottom = top + height;
    let next = top;
    for (const child of tree.childThreads(conv, thread.id)) {
      const at = thread.turns.findIndex((t) => t.id === child.parent!.turnId) + 1;
      edges.push({ id: `${thread.id}-${child.id}`, fromNode: thread.id, fromSide: "right", toNode: child.id, toSide: "left", label: child.branchKind === "same-message" ? `message ${at} again` : `after message ${at}` });
      next = place(child, depth + 1, next) + NODE_GAP_Y;
      bottom = Math.max(bottom, next - NODE_GAP_Y);
    }
    return bottom;
  };
  place(tree.rootThread(conv), 0, 0);
  return `${JSON.stringify({ nodes, edges }, null, 2)}\n`;
}

// A file name from the conversation title: "postgres-search-options".
export function fileBase(conv: Conversation): string {
  const base = tree
    .conversationTitle(conv)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 50)
    .replace(/-$/, "");
  return base || "prompt-tree";
}
