// GET /api/events: tells open tabs, as Server-Sent Events, that a coding agent added a branch to a
// stored conversation (see TreeEvent in shared/api.ts), so the tab shows it without a reload.

import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { TreeEvent } from "../shared/api";

const listeners = new Set<(event: TreeEvent) => void>();

export function publishTreeEvent(event: TreeEvent): void {
  for (const listener of listeners) listener(event);
}

// A comment line every 25 seconds keeps idle proxies and browsers from closing the stream.
const KEEP_ALIVE_MS = 25_000;

export function treeEvents(c: Context) {
  return streamSSE(c, async (stream) => {
    const listener = (event: TreeEvent) => void stream.writeSSE({ data: JSON.stringify(event) });
    listeners.add(listener);
    const timer = setInterval(() => void stream.write(": keep-alive\n\n"), KEEP_ALIVE_MS);
    await new Promise<void>((resolve) => stream.onAbort(resolve));
    clearInterval(timer);
    listeners.delete(listener);
  });
}
