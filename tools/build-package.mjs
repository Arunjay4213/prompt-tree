// Builds what the published package runs: the web app into dist/ (Vite) and the server with the
// prompt-tree command into bin/ (esbuild). Every dependency is bundled, so `npx prompt-tree-app`
// downloads one small package and installs nothing else.
// Run by `pnpm build`, and by npm before packing (`prepare`, which also runs for `npx github:...`).
// A plain Node script, so it runs the same in every shell, Windows included.

import { rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { build as buildServer } from "esbuild";
import { build as buildWeb } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url));
process.chdir(root);

await buildWeb({ logLevel: "warn" });

await rm("bin", { recursive: true, force: true });
await buildServer({
  entryPoints: ["server/cli.ts"],
  outdir: "bin",
  entryNames: "prompt-tree",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  splitting: false,
  platform: "node",
  format: "esm",
  target: "node22",
  // Some bundled dependencies are CommonJS and call require() for Node's own modules.
  banner: { js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);' },
  logLevel: "warning",
});

console.log("Built dist/ (web app) and bin/prompt-tree.mjs (command).");
