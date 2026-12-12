// The recorded sample conversation that demo mode ships with (sample.json), plus the one fact a
// conversation does not store: the question that was asked with Ask each (script.json).
// Read once at startup, only in demo mode. Read with fs from server/demo under the project root, so it
// works the same under `tsx` in dev, in `pnpm start`, and from the bundled prompt-tree command.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CONVERSATION_ID_PATTERN } from "../../shared/api";
import type { Conversation } from "../../shared/api";
import { DEMO } from "../env";
import { PROJECT_ROOT } from "../paths";

// One recorded point of the split into points; `pieces` are the sample's clip numbers (from 1).
export type RecordedPoint = { topic: string; point: string; pieces: number[] };

export type Sample = { conversation: Conversation; askEachQuestion: string | null; checklist: RecordedPoint[] };

function readJson(name: string): unknown {
  return JSON.parse(readFileSync(join(PROJECT_ROOT, "server", "demo", name), "utf8"));
}

function loadSample(): Sample | null {
  let conversation: Conversation;
  try {
    conversation = readJson("sample.json") as Conversation;
    const first = conversation.threads?.[0]?.turns?.[0];
    if (!CONVERSATION_ID_PATTERN.test(conversation.id) || typeof first?.prompt !== "string" || typeof conversation.output?.text !== "string") {
      throw new Error("it is not a conversation with a first turn and an output");
    }
  } catch (err) {
    console.warn(`Demo mode runs without the sample conversation: server/demo/sample.json could not be read (${(err as Error).message}).`);
    return null;
  }
  let askEachQuestion: string | null = null;
  let checklist: RecordedPoint[] = [];
  try {
    const script = readJson("script.json") as { askEach?: { question?: unknown }; checklist?: { points?: unknown } };
    const question = script.askEach?.question;
    if (typeof question === "string") askEachQuestion = question;
    if (Array.isArray(script.checklist?.points)) checklist = script.checklist.points as RecordedPoint[];
  } catch {
    // Without script.json, Ask each in demo mode always builds its prompts from the question,
    // and the split into points uses the paragraphs of the pieces.
  }
  return { conversation, askEachQuestion, checklist };
}

export const SAMPLE: Sample | null = DEMO ? loadSample() : null;
