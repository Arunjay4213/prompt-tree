// CI check of the packaged command, as a person runs it: pack the package, install the tarball into an
// empty folder (with a space in its name), start it with npx in demo mode, and check that the page
// answers, a demo answer streams, the smoke script passes against it, conversations are saved in this
// system's per-user folder and survive a restart, and Ctrl+C (or a terminate signal) stops it and
// leaves no process behind. Run after `pnpm build`: node tools/ci/check-package.mjs

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { anyAlive, check, expectedDataRoot, finish, must, portOpen, post, ROOT, sleep, sse, start, stop, waitFor, WINDOWS } from "./lib.mjs";

const PORT = Number(process.env.PT_PORT ?? 8814);
const work = mkdtempSync(join(tmpdir(), "pt ci package "));
const install = join(work, "empty folder");
mkdirSync(install);

// npm is npm.cmd on Windows, which only runs through a shell; the shell splits arguments at spaces, so
// each one is quoted there (the folders here have spaces in their names).
const npm = (args, cwd) => spawnSync("npm", WINDOWS ? args.map((a) => `"${a}"`) : args, { cwd, encoding: "utf8", shell: WINDOWS });

// 1. Pack and install the tarball into an empty folder.
const packed = npm(["pack", "--ignore-scripts", "--pack-destination", work], ROOT);
must(packed.status === 0, "npm pack", packed.stderr);
const tarball = readdirSync(work).find((name) => name.endsWith(".tgz"));
must(Boolean(tarball), "the tarball exists");
const installed = npm(["install", "--no-audit", "--no-fund", join(work, tarball)], install);
must(installed.status === 0, "npm install of the tarball into an empty folder", installed.stderr);
const deps = readdirSync(join(install, "node_modules")).filter((name) => !name.startsWith("."));
check(deps.length === 1 && deps[0] === "prompt-tree-app", "the package installs nothing else", deps.join(", "));

// The per-user folder starts empty, so the demo sample is seeded in it.
const dataRoot = expectedDataRoot();
rmSync(join(dataRoot, "demo"), { recursive: true, force: true });

// Starts `npx prompt-tree-app --demo --no-open --port <PORT>` in the install folder, as typed in a terminal.
async function startApp() {
  const run = start("npx", ["prompt-tree-app", "--demo", "--no-open", "--port", String(PORT)], { cwd: install, shell: WINDOWS });
  const [, url] = await waitFor(run, /is running at (http:\/\/127\.0\.0\.1:\d+)/);
  return { run, url };
}

async function stopsCleanly(run, how, signal, group) {
  const started = Date.now();
  stop(run, signal, group);
  const ended = await Promise.race([run.exit.then(() => true), sleep(15000).then(() => false)]);
  // npm forwards the signal to the command and exits; give the command a moment to finish exiting too.
  for (let i = 0; i < 50 && (anyAlive(run, install) || (await portOpen(PORT))); i++) await sleep(100);
  check(ended, `${how} stops it`, `still running after 15 s:\n${run.output}`);
  check(!(await portOpen(PORT)), `${how}: the port is free again`);
  check(!anyAlive(run, install), `${how}: no process is left behind`, "a process of the run is still alive");
  if (!WINDOWS && signal === "SIGINT") check(/prompt-tree stopped/.test(run.output), `${how}: it says it stopped`, run.output);
  console.log(`     (stopped in ${Date.now() - started} ms)`);
}

// 2. First start: the page, one demo answer, the data folder.
let { run, url } = await startApp();
check(url === `http://127.0.0.1:${PORT}`, "it listens on the asked port", url);
const page = await fetch(url);
const html = await page.text();
check(page.status === 200 && html.includes('id="root"'), "the page answers");
const health = await (await fetch(`${url}/api/health`)).json();
check(health.mode === "demo" && health.models.length === 2, "demo mode with the two demo models", JSON.stringify(health.models));
const events = await sse(await post(url, "/api/complete", { model: health.models[0].id, messages: [{ role: "user", content: "Hello from CI" }] }));
check(events.filter((e) => e.type === "text").length > 3 && events.at(-1).type === "done", "a demo answer streams in pieces and ends with done", JSON.stringify(events.slice(-2)));

const saved = run.output.match(/Conversations are saved in (.+)/)?.[1]?.trim();
check(saved === join(dataRoot, "demo"), "conversations are saved in this system's per-user folder", `printed ${saved}, expected ${join(dataRoot, "demo")}`);
check(existsSync(join(dataRoot, "demo")) && readdirSync(join(dataRoot, "demo")).some((n) => n.endsWith(".json")), "the demo sample was seeded into that folder");
const id = `ci-keep-${Date.now()}`;
const conversation = { id, title: "CI keep", createdAt: Date.now(), updatedAt: Date.now(), threads: [{ id: "t1", parent: null, title: "CI keep", titleSource: "user", turns: [] }], clips: [], output: { status: "idle", text: "" } };
const put = await fetch(`${url}/api/conversations/${id}`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Base-Version": "new" }, body: JSON.stringify(conversation) });
check(put.ok, "a conversation is saved", `${put.status} ${await put.text()}`);
check(existsSync(join(dataRoot, "demo", `${id}.json`)), "its file is in the per-user folder");

// 3. The smoke script against the packaged app.
const smoke = spawnSync(process.execPath, [join(ROOT, "tools", "e2e.mjs")], { cwd: ROOT, env: { ...process.env, PROMPT_TREE_URL: url }, encoding: "utf8" });
console.log(smoke.stdout.replace(/^/gm, "     ") + smoke.stderr);
check(smoke.status === 0, "pnpm e2e passes against the packaged app");

// 4. Ctrl+C stops it. Windows: the whole tree is ended, as closing the window does.
await stopsCleanly(run, WINDOWS ? "ending the process tree" : "Ctrl+C", "SIGINT", true);

// 5. A second start keeps the conversation; a terminate signal to the group (as `kill` of a job or a
// service manager sends it) also stops it. A SIGTERM to the npx process alone does not reach the app:
// npm does not forward it to the command it started.
({ run, url } = await startApp());
const again = await fetch(`${url}/api/conversations/${id}`);
check(again.ok && (await again.json()).title === "CI keep", "the conversation survives a restart");
await stopsCleanly(run, WINDOWS ? "ending the process tree again" : "SIGTERM", "SIGTERM", true);

rmSync(join(dataRoot, "demo", `${id}.json`), { force: true });
rmSync(work, { recursive: true, force: true });
finish();
