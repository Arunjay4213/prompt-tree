// Demo answers for project conversations: never a connection to opencode. A question that was asked in
// the recorded project conversation (project-sample.json, recorded from opencode 2.5.1 with the free
// model opencode/big-pickle on a small sample project) replays its tool lines and answer; any other
// question gets a short sample answer that says it is one.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentAnswerRequest, AgentStreamEvent, AgentToolLine, Conversation } from "../../shared/api";
import { CONVERSATION_ID_PATTERN } from "../../shared/api";
import { DEMO } from "../env";
import { PROJECT_ROOT } from "../paths";

function loadProjectSample(): Conversation | null {
  try {
    const conversation = JSON.parse(readFileSync(join(PROJECT_ROOT, "server", "demo", "project-sample.json"), "utf8")) as Conversation;
    if (!CONVERSATION_ID_PATTERN.test(conversation.id) || !conversation.project) throw new Error("it is not a project conversation");
    return conversation;
  } catch (err) {
    console.warn(`Demo mode runs without the recorded project conversation: server/demo/project-sample.json could not be read (${(err as Error).message}).`);
    return null;
  }
}

export const PROJECT_SAMPLE: Conversation | null = DEMO ? loadProjectSample() : null;

function normal(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

const SAMPLE_ANSWER = [
  "Demo mode does not connect to opencode, so this is a sample answer. In a real project conversation a coding agent answers from the project folder, with read-only tools.",
  "The lines above this answer show what the agent did: each file it read and each search it ran. The questions of the recorded project conversation replay what a real agent did.",
].join("\n\n");

const SAMPLE_TOOLS: AgentToolLine[] = [
  { id: "demo-1", text: "listed **/* (demo)", status: "done" },
  { id: "demo-2", text: "read README.md (demo)", status: "done" },
];

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function demoAgentAnswer(request: AgentAnswerRequest, send: (event: AgentStreamEvent) => Promise<void>, signal: AbortSignal): Promise<void> {
  const recorded = PROJECT_SAMPLE?.threads.flatMap((t) => t.turns).find((turn) => turn.agent && normal(turn.prompt) === normal(request.prompt));
  const tools = recorded?.agent?.tools ?? SAMPLE_TOOLS;
  const text = recorded?.answer ?? SAMPLE_ANSWER;
  await send({ type: "session", sessionId: "demo-session", userMessageId: `demo-${Date.now()}`, origin: request.previous === null ? "new" : "continued" });
  for (const line of tools) {
    await send({ type: "tool", line: { ...line, status: "running" } });
    await pause(250);
    if (signal.aborted) return;
    await send({ type: "tool", line });
  }
  const chunkSize = Math.max(4, Math.ceil(text.length / 80));
  for (let start = 0; start < text.length; start += chunkSize) {
    await pause(20);
    if (signal.aborted) return;
    await send({ type: "text", text: text.slice(start, start + chunkSize) });
  }
  // A sample answer has no usage to report; a recorded one reports what opencode reported.
  if (recorded?.agent?.usage) await send({ type: "usage", usage: recorded.agent.usage });
  await send({ type: "done", outcome: "complete" });
}
