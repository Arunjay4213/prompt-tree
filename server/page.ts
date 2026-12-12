// Where the web page is, so MCP results can link straight to a card (`?conversation=<id>&card=<id>`,
// opened by openLinkedCard in src/store.ts).

import { existsSync } from "node:fs";
import { join } from "node:path";
import { PROJECT_ROOT } from "./store";

export const PORT = Number(process.env.PORT ?? 8787);

// Where the page comes from.
// vite:  `pnpm dev` or `pnpm dev:demo` runs Vite next to this server and Vite serves the page
//        (pnpm names the script that started this server).
// built: the built app in dist/, served from here (`pnpm build` then `pnpm start`).
// none:  no built app, so this server answers the API only.
export type PageSource = "vite" | "built" | "none";

export const DIST_DIR = join(PROJECT_ROOT, "dist");
export const HAS_BUILT_APP = existsSync(join(DIST_DIR, "index.html"));
export const PAGE_SOURCE: PageSource = ["dev:server", "dev:server:demo"].includes(process.env.npm_lifecycle_event ?? "") ? "vite" : HAS_BUILT_APP ? "built" : "none";

// The page's own address as the browser uses it: the origin the last tab sent when it opened
// GET /api/events (`?page=<location.origin>`). Through Vite's proxy the Host header is the server's
// own, so the tab says it. Before any tab has connected: Vite's port (WEB_PORT, as vite.config.ts
// uses it) or this server's own port.
let seenPage: string | null = null;

export function notePage(origin: string | undefined): void {
  if (origin === undefined) return;
  try {
    const url = new URL(origin);
    if ((url.protocol === "http:" || url.protocol === "https:") && url.origin === origin) seenPage = origin;
  } catch {
    // not an origin; keep what was known
  }
}

// null when there is no page to open (no built app and no Vite).
export function pageAddress(): string | null {
  if (seenPage !== null) return seenPage;
  switch (PAGE_SOURCE) {
    case "vite":
      return `http://localhost:${process.env.WEB_PORT ?? "5173"}`;
    case "built":
      return `http://127.0.0.1:${PORT}`;
    case "none":
      return null;
  }
}

// The web address that opens prompt-tree at this conversation, and at this card when one is given.
export function cardAddress(conversationId: string, threadId?: string): string | null {
  const page = pageAddress();
  if (page === null) return null;
  const query = new URLSearchParams({ conversation: conversationId });
  if (threadId !== undefined) query.set("card", threadId);
  return `${page}/?${query.toString()}`;
}
