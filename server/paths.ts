// Where the server finds its own files and where it keeps conversations.
//
// How the server was started decides the data folder:
// repo:    from a clone with pnpm (pnpm dev, pnpm start). Conversations live in the repo's `data` folder,
//          as they always have, so existing conversations stay where their owner put them.
// package: through the `prompt-tree` command (npx, or an npm install). The package folder is a cache
//          that npm may replace or delete, so conversations live in a per-user folder instead.
// server/cli.ts is the command's entry point and passes `--package` (see there).

import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type LaunchKind = "repo" | "package";

export const LAUNCH: LaunchKind = process.argv.includes("--package") ? "package" : "repo";

// The repo root or the package root. This file is one folder below it, and so is the bundled
// command (bin/prompt-tree.mjs), so the same relative path works for both.
export const PROJECT_ROOT = fileURLToPath(new URL("..", import.meta.url));

// The per-user data folder, in the place each system expects application data.
// Linux and WSL: $XDG_DATA_HOME/prompt-tree, or ~/.local/share/prompt-tree.
// macOS: ~/Library/Application Support/prompt-tree. Windows: %APPDATA%\prompt-tree.
function userDataDir(): string {
  switch (process.platform) {
    case "win32":
      return join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "prompt-tree");
    case "darwin":
      return join(homedir(), "Library", "Application Support", "prompt-tree");
    default:
      return join(process.env.XDG_DATA_HOME || join(homedir(), ".local", "share"), "prompt-tree");
  }
}

// The folder that holds the `conversations` and `demo` folders.
export const DATA_ROOT = LAUNCH === "package" ? userDataDir() : join(PROJECT_ROOT, "data");
