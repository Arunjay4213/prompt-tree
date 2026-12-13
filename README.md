# prompt-tree

[![CI](https://github.com/Arunjay4213/prompt-tree/actions/workflows/ci.yml/badge.svg)](https://github.com/Arunjay4213/prompt-tree/actions/workflows/ci.yml)

Works on macOS, Windows and Linux: every pull request is checked on all three (see "Development").

prompt-tree is a local web app for talking to a language model in a tree of branches instead of one long chat.

In a normal chat, every side question lands in the same thread, and the model reads all of it from then on.
Here you start a branch for each side question, and each branch sends the model only its own path back to the first question.
When you are done, you collect the best answers and excerpts from any branch and combine them into one final document.

It runs on your machine with your own OpenAI, Anthropic, OpenRouter, Ollama or other OpenAI-compatible keys or endpoints, or through a local opencode server.
To look around first, [demo mode](#try-it-in-one-minute) needs no API key and replays a recorded conversation.

![A question about adding search to a Postgres app gets an answer with three options. One follow-up question is sent to all three with Ask each, and three cards answer at the same time. A branch is opened and shows the whole conversation above it. Answers are added to the output and combined into one document.](docs/demo.gif)

- Decide per message whether it continues the current card or starts a new branch, and move messages between cards later.
- Send one question to every option in an answer at once with Ask each, and get one card per option.
- Read the whole conversation a branch can see, from the first question down, inside the branch itself.
- Collect whole answers or selected excerpts from any branch, combine them into one document, and pick the model for each message.

## Start it in one command

You need Node 22 or newer.

```sh
npx prompt-tree-app
```

With Bun installed, `bunx prompt-tree-app` does the same (the server still runs on Node).
Until the package is published on npm, run it straight from GitHub with `npx github:Arunjay4213/prompt-tree` (the first start builds the app and takes about a minute).

It opens prompt-tree in your browser, with nothing to set up:

- API keys already in your environment are used (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, and the other variables in `.env.example`).
- A running Ollama on this machine is found by itself, and all its installed models are offered.
- A logged-in Claude Code is found by itself too (see below).
- With no key, no Ollama and no logged-in Claude Code, it starts in demo mode and prints the one line that adds a key, for example `OPENAI_API_KEY=sk-... npx prompt-tree-app` (in PowerShell: `$env:OPENAI_API_KEY="sk-..."; npx prompt-tree-app`).
- Conversations are saved in your user folder, so they are still there next time: `~/.local/share/prompt-tree` on Linux and WSL, `~/Library/Application Support/prompt-tree` on macOS, `%APPDATA%\prompt-tree` on Windows.
- If port 8787 is taken it uses the next free one, and Ctrl+C stops it.
  `--port <number>` picks the port, `--no-open` does not open the browser, `--demo` forces demo mode, and `--help` lists the options.

### With a Claude subscription and no API key

If Claude Code is installed and logged in with your Claude plan, prompt-tree answers through it, with nothing to set up.
Run `npx prompt-tree-app` as above: with no API key and no Ollama it starts with real answers from Claude Code and prints one line saying that they use your Claude plan.
The model picker then lists the models your Claude Code offers under Claude Code.
Every answer is one `claude -p` run of your own `claude` command, so prompt-tree never sees your login.
A plain conversation gets no tools at all, runs in an empty folder outside your projects, and loads none of your settings, hooks, MCP servers, CLAUDE.md or memory, so it answers like a plain chat model.
Every model call of the app goes this way: answers, Ask each, several models at once, Combine, the checklist, the comparison table, the summary and the MCP tool `ask_in_branch`.
A project conversation can use Claude Code as its read-only coding agent (see "Plan with a coding agent in your project").
Answers start a few seconds later than with an API key, because each one starts a new process.
They count against your plan's usage limits, and when a limit is reached the answer shows Claude Code's own message.
prompt-tree shows no cost for them, because the figure Claude Code reports for a plan is an estimate at API prices, not what you pay.
Plain answers leave nothing behind (`--no-session-persistence`); project conversations keep one Claude Code session per branch in `~/.claude/projects/<folder>/`, which is what lets a branch continue.
Set `PROMPT_TREE_CLAUDE_CODE=off` to leave Claude Code out.
The default model is `opus`, as Claude Code offers it; pick `sonnet` or `haiku` in the picker to spend less of your plan.
On Windows both installs work: the native `claude.exe` is started directly, and an npm `claude.cmd` is handled by starting the program it names, never through a shell.
If Claude Code is not found or not logged in, the model picker says so in one line, with what to do.

## Try it from a clone

You need Node 22 or newer and pnpm.
If `pnpm -v` does not print a version, install pnpm with `npm install -g pnpm`.
If that fails with `EACCES` (common when Node came from a Linux package manager), use one of the other ways on [pnpm.io/installation](https://pnpm.io/installation).

```sh
git clone https://github.com/Arunjay4213/prompt-tree.git
cd prompt-tree
pnpm install
pnpm dev:demo
```

Open http://localhost:5173.
Demo mode needs no API key and makes no network calls.
It opens with a conversation recorded from a real model, about three ways to add search to a Postgres app, already branched and combined.
Click a card on the canvas to read its branch, or press New conversation and then the "Try: ..." button to watch the recorded answers arrive.

## Use real models

```sh
cp .env.example .env
```

Open `.env`, set at least one provider, then run:

```sh
pnpm dev
```

Never commit `.env`.

A provider is active when its settings are in `.env`.
You can set several and pick the model per message.
`.env.example` explains every variable.

- **OpenAI** (Responses API): `OPENAI_API_KEY`, and optionally `OPENAI_MODELS` (comma separated).
- **Anthropic** (Messages API): `ANTHROPIC_API_KEY`, and optionally `ANTHROPIC_MODELS`.
  Claude support is written against Anthropic's current API but has not yet been verified with a real key.
- **Any OpenAI-compatible endpoint** (Chat Completions): `COMPATIBLE_BASE_URL` and `COMPATIBLE_MODELS`, plus `COMPATIBLE_API_KEY` if the endpoint needs one and `COMPATIBLE_NAME` for the label in the model picker.
  OpenRouter: `COMPATIBLE_BASE_URL=https://openrouter.ai/api/v1` with your OpenRouter key.
  Ollama on the same machine needs no setting: a running Ollama is found by itself (`OLLAMA_HOST` points it elsewhere).
- **opencode**: run `opencode serve`, set `OPENCODE_URL` to the address it prints and `OPENCODE_PASSWORD` to its password, and optionally `OPENCODE_MODELS` (as `provider/model`).
  opencode supplies whatever access it holds, such as a ChatGPT plan, GitHub Copilot, API keys or local models, and prompt-tree never sees those logins.
  Each answer runs in a new opencode session with every tool denied, and the session is deleted afterwards.
  Sessions left behind when opencode stops mid-answer are deleted the next time prompt-tree starts.
  The sessions use a plain chat agent that prompt-tree writes into the folder its sessions run in, so opencode's coding-agent instructions do not apply.

The opencode path has two limits.
The earlier messages of a branch are sent as one transcript inside a single prompt.
opencode still adds its date and environment context, and your global AGENTS.md if you have one.
So answers can read a little differently from the same model called directly.

`DEFAULT_MODEL` picks the default model, as `<provider>:<model name>` (for example `openai:gpt-6-luna`).
`PORT` changes the server port (default 8787).

## How to use it

Type a first question on the start screen.
The answer appears in the root card on the canvas and in the panel on the right.

![The sample conversation as a tree on the canvas: the root question, one branch per option, and a second-level branch, with the panel showing the root card](docs/tree.png)

### Sending

The composer under the panel has up to three actions.

- **Send** (Enter) adds your message to the selected card.
- **New branch** (Ctrl+Enter) starts a new card after the last message of the selected card.
  With an empty box it starts an empty card.
- **Ask each** (Ctrl+Shift+Enter) appears when the last answer lists options, or when your question says "each" and the last answer has headings or a list.
  It sends your question to every option at once: one new card per option, titled with the option, all answering in parallel.
  The question is rewritten for each card so it asks about that option only.

Shift+Enter makes a new line.
When your question says "each", "both", "every" or similar, Ask each becomes the main button.

![The composer with a question typed and Ask each as the main button, under an answer that lists three options](docs/ask-each.png)

### Branching from an earlier point

- **Branch**, under any finished answer, starts an empty card right after it.
- **Branch per option** appears under an answer that lists options.
  Click an option to start a card for it, or **Branch all** to start one for each.
- Select text in an answer to get **Branch with selection** (a new card whose message starts with the selection quoted) and **Add to output**.
- **Another branch from the same message**, at the top of a branch, starts a sibling card.

### Reading a branch

Opening a branch shows everything it can see, from the root down to the branch, as one scroll grouped by generation.
Every earlier answer is shown in full, and you can copy it or add it to the output from there.
The dropdown at the top of the panel lists the generations on the path (`ROOT`, `1`, `1.1`, ...) and jumps to the one you choose.
Each earlier generation has an **Open card** button.

![A second-level branch open in the panel, with the earlier conversation above it and the generation dropdown open](docs/branch.png)

### Seeing and changing what a branch sends

**Context**, at the top right of the panel, shows exactly what your next message from the card sends to the model: every question and answer on its path, in order, each with a rough token count, and the total.
It is built by the same function that builds the real request, so it cannot drift from what is sent.
Token counts are estimates (about four characters per token).

- **Leave out** takes a question and answer out of that card's context, and **Bring back** returns it. A card with something left out shows a small crossed-out eye with the count.
- **Use in branch**, under an answer or on a text selection, pins that answer or excerpt to another card's context without changing the tree. The model receives it marked as coming from another branch, and the context view lists it with where it came from and a **Remove** button. A card with pins shows a pin with the count.
- **Set a goal** in the context view gives the conversation one short text (what you are trying to decide or make, and the constraints). Every branch's messages and Combine receive it. It is empty until you set it.
- **Clean branch from a summary** shows what it will send, asks the model for a summary of the path (what was asked, what was established, what is still open), lets you edit it, and starts a new branch whose context is that summary instead of the whole path. The new card shows that it starts from a summary and links back to the card it summarises.
- A card whose context passes about 32,000 tokens shows a quiet note with a **Start clean** button for the same action. On the NoLiMa long-context benchmark (2025), most tested models scored under half their short-context score at 32K tokens.

Left-out turns and pins belong to one card: its own branches start without them.

### Keeping the tree readable

The `...` menu next to a card's title has **Collapse card** (show only its title on the map) and **Hide branches** (hide every card that comes from it).
**Fold all cards**, **Open all cards** and **Fit view** are in the top bar.
A conversation opens with the whole tree in view, zoomed out as far as the window needs.

In a window narrower than 820px, the tree and the thread take turns on the screen.
Switch between them with **Tree** and **Thread** in the top bar, or tap a card to open its thread.

### Changing your mind

- **Move to a new branch**, in the `...` menu under a message, moves that message and the ones after it into their own card.
- **Merge into parent**, in the card's `...` menu, puts a branch's messages back into the card it came from.

Both keep what the model sees for every message exactly the same.

### Final output

**Add to output** under an answer saves the whole answer, and a text selection saves an excerpt.
The Output tab lists what you saved.
You can reorder, remove or copy the items, add an optional instruction, and press **Combine into one document** to have the model write the final text.
The result can be copied, downloaded as a `.md` file, or printed and saved as PDF with the browser's own print dialog.

Each part of the combined document ends with links to the branches it came from; a click goes to that card.
When one of those branches changes later (a new message, a retry), the document says which parts may be out of date and offers Combine again.

**Pick points first** is an optional step before Combine: the model splits what you collected into short points, grouped by topic, each with the branch it came from.
You tick the points you want, and Combine then writes the document from the ticked points only.
Show what will be sent, under the buttons, shows the exact text of each model call before it runs.

![The Output tab in reading mode with collected answers, the combine instruction, and the combined document below them](docs/output.png)

### Deciding

A branch can be open, chosen or rejected, with an optional one-line reason.
Set it with the Open, Chosen and Rejected switch under the branch's title, or with the flag button on the card's header (shown on hover), which then puts the cursor in the reason box.
A chosen card shows a small check, a rejected card a cross, and a rejected card fades on the canvas; it is never hidden, and Open brings it back.

Once something is chosen or rejected, the Output tab shows a decision record built from the states and reasons, without a model call: what was decided, the options that were rejected and why, and the open questions (open branches that are not on the way to a chosen one).
Add to the output puts it at the end of what is copied, downloaded and printed.

The Output tab can also export the whole tree: as one Markdown file (every card under a heading with its path number, title and state), or as a JSON Canvas file (jsoncanvas.org) that opens in Obsidian and other canvas tools.

### Send to a coding agent

When the tree has worked something out, you can hand it to a coding agent as its starting context.
Press the terminal button in the top bar (or Send to coding agent in the Output tab), then click the cards you want.
Select branch on a card picks it and every card below it, and one switch adds the output (the combined document, or the collected clips).
Send to coding agent opens a dialog with an optional task and optional constraints (one per line), a preview of the markdown document, and its size in characters and rough tokens.
The document is short and ordered for an agent: the first question, then the excerpts (the output, and the questions and answers of the picked cards on their path from the first question, each shared turn once), each tagged with the branch it came from; the constraints; the decisions with their reasons; the rejected options with theirs, so the agent does not bring them back; the open questions, marked "ask the user, do not guess"; and the task last.
The switch "Only the picked cards' own messages" leaves out the turns above them, for a shorter document.

- **opencode**: with `OPENCODE_URL` (and `OPENCODE_PASSWORD`) set, prompt-tree creates a new session in your `opencode serve` for the project folder you type, with your normal agent and tools, and keeps it.
  Send as context only queues the document without calling a model; it reaches the agent with your first message in that session.
  Send and start sends it as a prompt and the agent starts working.
  The dialog then shows the session and the command that opens it: `opencode --server <url> --session <id> <folder>`.
- **Claude Code**: prompt-tree writes `.prompt-tree/context-<date-time>.md` into the project folder and shows one command that starts Claude Code with the file as its first message, in the form of your system's shell.
  On macOS and Linux (bash or zsh): `cd <folder> && claude "$(cat .prompt-tree/context-<date-time>.md)"`.
  On Windows (PowerShell): `cd -LiteralPath '<folder>'; if ($?) { claude 'Read .prompt-tree\context-<date-time>.md and follow the instruction at its top.' }`, because PowerShell 5.1 and npm's `claude.cmd` cannot pass a long multi-line message safely.
  A tick box adds `.prompt-tree/` to the project's `.gitignore`; nothing else in the project is touched, and no file is ever overwritten.
- **Any other agent**: Copy to clipboard, or Save as file.

The document goes only to your own disk and your own opencode server.
Demo mode supports selecting, the preview, copy and save, and writing the Claude Code file; the opencode target shows how to set it up.

### Plan with a coding agent in your project

A conversation can be tied to a project folder, so a coding agent answers it from the project's files instead of a plain model answering from memory.
Press Project folder on the start screen (or the folder button next to the model in the composer), type the folder, and press Tie to folder; the server checks that the folder exists.
The composer then shows the folder's name, and every answer comes from a coding agent working in that folder: opencode, or Claude Code when you pick one of its models.
opencode needs `OPENCODE_URL` (and `OPENCODE_PASSWORD`) set to your `opencode serve`, as for Send to coding agent; Claude Code needs only to be installed and logged in.
The button shows only when one of them is set up, or in demo mode.

- **Read-only**: the agent can read, list and search the project's files (opencode's `read`, `glob` and `grep` tools) and nothing else: no edits, no commands, no web, no files outside the folder, and no `.env` files.
  This is a rule list on each opencode session (deny everything, then allow those three), not opencode's plan agent, which still lets the model run shell commands.
- **What the agent did**: each answer lists the agent's tool calls as short lines while it works and after ("read src/tide.js", "searched for RETRY_LIMIT"), with refused calls in red, then the tokens and cost opencode reported.
  The label over the answer says which agent and model answered and that it was read-only.
- **Branches are sessions**: each card is an opencode session.
  Continuing a card sends only your new message to its session.
  A branch from an earlier message forks the session from just before the next message, so the branch has what the agent read and said up to that point and nothing after it, and the agent does not read the project again.
  Two branches can answer at once.
  Sessions are kept and show in your opencode session list, titled with the conversation's title and the card's place (`... - branch 1.2`).
  If a session was deleted in opencode, the next answer starts a new session from the text of the path and says so.
- **Context**: the agent's session is its context, so the context view lists the path as "In the agent's session" and does not offer Leave out.
  The goal, a summary start and pins are sent with each new message, clearly marked.
- **Start working session**: in a project conversation, Send to coding agent (and Start working session in the Output tab) has a Working session tab.
  It forks the session of the card you choose, lifts the read-only rules on that fork only, and sends it the hand-off document with one line saying the limits are lifted; the agent then starts changing files in the folder.
  The dialog says exactly that before anything runs, and nothing starts until you press the button.
  It then shows the command that opens the session: `opencode --server <url> --session <id> <folder>`.
  The planning sessions stay read-only.

With Claude Code the same rules hold, built from its own options:

- Every run gets only the Read, Grep and Glob tools, in "don't ask" mode, with no MCP servers and no settings files, so no hooks run; the limits are passed on every run, because Claude Code does not store them on the session.
- A card continues its session with `--resume`, and a branch forks it at the last message of the turn it leaves from (`--fork-session --resume-session-at`).
- The tool lines come from the tool calls Claude Code reports, and two branches from one turn can answer at once.
- Sessions are the transcripts in `~/.claude/projects/<folder>/`, so `claude --resume` in that folder finds them; they cannot be renamed, so they keep their first message as their name.
- Start working session forks the card's session and gives the fork the hand-off document as one read-only message (one answer on your plan), then shows `cd <folder> && claude --resume <id>` (on Windows the same in PowerShell form).
  You run that in a terminal, where your own Claude Code settings and permission prompts decide what it may change.

Demo mode has a recorded project conversation (a small sample project, recorded from opencode with its free model) and never connects to opencode: its questions replay what the agent did, other questions get a sample answer, and Start working session explains that demo mode cannot start one.

### Let a coding agent ask the tree (MCP)

prompt-tree is also an MCP server, so a coding agent can read your trees and ask them side questions from the terminal.
The server prints its address at start: `http://127.0.0.1:8787/mcp` (or your `PORT`).
Add it to your agent with one line (start prompt-tree first):

- **Claude Code**: `claude mcp add --transport http prompt-tree http://127.0.0.1:8787/mcp` (add `--scope project` to write it to the project's `.mcp.json`, which is `{"mcpServers": {"prompt-tree": {"type": "http", "url": "http://127.0.0.1:8787/mcp"}}}`).
- **opencode**: `opencode mcp add prompt-tree --url http://127.0.0.1:8787/mcp` (add `--global` for every project).
- **Codex CLI**: `codex mcp add prompt-tree --url http://127.0.0.1:8787/mcp`, or in `~/.codex/config.toml`: `[mcp_servers.prompt-tree]` with `url = "http://127.0.0.1:8787/mcp"`.
- **Gemini CLI**: `gemini mcp add --transport http prompt-tree http://127.0.0.1:8787/mcp`, or in `.gemini/settings.json`: `{"mcpServers": {"prompt-tree": {"httpUrl": "http://127.0.0.1:8787/mcp"}}}`.

What the agent gets:

- Tools to list conversations, search every card, read a conversation's outline, read one card as the model sees it (goal, summary start, pins, its path, and which turns are left out), read the output document, and read the decision record (chosen and rejected branches with their reasons, and the open questions).
  The outline and search show which cards are chosen or rejected.
  Results are short by default and say how to read more.
- **ask_in_branch**: the agent names a card and a question, and prompt-tree answers it in a new branch from that card, with your configured model (one model call; demo mode uses the demo answers).
  The model gets exactly what that card would send (goal, pins, left-out turns, summary start), so the agent explores a side question without filling its own context.
  The branch is saved in your tree with a small robot mark, and an open prompt-tree tab shows it at once.
- Every result links to the card in prompt-tree (`http://localhost:5173/?conversation=...&card=...`), so you can open a branch from the terminal, read it and continue it by hand.
- Each card and each conversation outline as a resource, so you can attach a card with an @-mention (`@prompt-tree:` in Claude Code).
- A `handoff` prompt that brings a conversation into the session, built by the same hand-off as Send to coding agent.
  It is a slash command: `/mcp__prompt-tree__handoff latest 2,1.3 "Plan the change"` in Claude Code, `/prompt-tree:handoff` in opencode, `/handoff` in Gemini CLI.
  Its arguments are the conversation (id, words of its title, or `latest`), the cards (default: all), and an instruction.

Only programs on your own machine can reach it: the server listens on 127.0.0.1, and a request from a web page (a foreign `Origin` or `Host`) is refused.

### The agent brings you in

When a coding agent connected over MCP (see above) reaches a choice that is yours to make, it can open an exploration in your tree instead of picking for you or asking in a long terminal message.
Setup is the same one line as above; nothing else to install.

- The agent calls `open_exploration` with the question, a few sentences of context and the options it sees, each with its case. No model call is made.
- A new conversation (or a branch under a card it names) appears with the question card and one card per option, each marked with a robot as written by the agent. The sidebar row says `Agent waiting` or `Your decision`, and the agent gives you the link.
- You decide with everything the app has: ask a follow-up in any option, Ask each, mark options chosen or rejected with a reason.
- A bar above the tree says whether the agent is waiting right now, was waiting and left, or has not started waiting. `Send back to agent` opens a dialog that shows exactly what the agent will get: what you chose and rejected with your reasons, what is still open, an optional note, and any cards you pick to include in full.
- The agent waits with one blocking call, `wait_for_decision`. Only your Send back, or an end, wakes it. After a few minutes it answers "still waiting" and the agent calls again: 4 minutes for agents that ask for progress updates (Claude Code), 50 seconds otherwise, because Claude Code gives up on a request that has not started answering after 60 seconds.
- After you send, the bar shows `Sent`, then `seen` once a waiting call took it. If no agent is waiting, the decision is kept and delivered to the next waiting call, and the bar says so. If the agent's connection drops while it is taking the decision, the take is undone.
- Either side can end the exploration (`End` on the bar, or the agent's `end_exploration`). It then says who ended it, and a waiting call is told to stop. Closing the tab ends nothing.
- `list_explorations` shows explorations still waiting for a decision, so a new agent session can pick one up.

Optional, for Claude Code: a session-start hook that lists waiting explorations in every new session. Add it to your own `.claude/settings.json` if you want it (prompt-tree never installs it):

```json
{"hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": "curl -sf http://127.0.0.1:8787/api/explorations | node -e \"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const o=JSON.parse(s).filter(e=>e.status.kind==='open'&&!e.sends.some(x=>x.status.kind==='seen'));if(o.length)console.log('prompt-tree explorations waiting for a decision: '+o.map(e=>e.id+' \\\"'+e.question+'\\\"').join('; ')+'. Call wait_for_decision to pick one up.')})\" || true"}]}]}}
```

### Import your ChatGPT or Claude history

**Import chats**, under New conversation in the sidebar, brings in a data export from ChatGPT, Claude or Open WebUI.
Every edited message and every regenerated answer in it becomes its own branch card, so the versions a chat app hides show up as a map.
The line you last looked at in the chat app stays on the first card, and the other versions branch off where they were made, in the order they were made.

- ChatGPT: Settings, Data controls, Export data, then unzip and pick `conversations.json` (large exports split it into `conversations-000.json`, `conversations-001.json` and so on: pick them all).
- Claude: Settings, Privacy, Export data, then unzip and pick `conversations.json`.
  Claude exports from 2026 on hold edits and retries; older ones hold only the shown line, and Claude exports never name the model.
- Open WebUI: the JSON from Export chat or Export all chats.

The file is read in your browser and never uploaded; only the chats you import are saved, on your own disk.
The list shows each chat's title, date, number of messages and number of branches, with branched chats first, and you can search by title and pick some or all.
Images and files become a line such as `[Image: map.png]`, because the export holds no file contents; code blocks, tool output and long chats come in as they are.
Hidden system messages, memory and reasoning steps are left out.
A chat whose very first message was edited or regenerated becomes one conversation per version ("..., version 2"), because a tree has one first card.
A chat imported before is shown as already imported and is never saved twice.
Imported conversations say where they came from in the sidebar and work like any other: continue any branch with any model.

### Models

The model picker sits next to the composer buttons.
The choice applies to the next message, so different branches can use different models.
Each answer shows which model wrote it.

### Several models at once, and comparing

- In the composer's model picker, tick the box of more than one model.
  The send button becomes **Send to 2** (or 3, ...): one new card per model, all from the same point, all answering the same message at once, each titled with its model.
  Continue from any of them as from any card; untick the extra models to go back to one.
- The start box has the same picker, so the first question can go to several models too (**Start with 2**).
  The first ticked model answers in the first card; each other model answers the same question in a card beside it, labelled with the model.
  Those cards never see the first card's answer: each model gets only the question.
- **Compare** appears under an answer that has two or more branches with answers (made by Ask each, by several models, or by hand), and at the top of each of those branches.
  For a first question sent to several models it is **Compare 2 answers**, and it includes the first card's own answer.
  It shows their first answers side by side, scrolling together; on a phone they take turns with tabs.
  Text only one answer says sits on a shaded band, text another answer also says is quieter.
  The marking is plain text comparison in the browser, with no model call.
  When the answers share almost nothing, or nearly everything, nothing is marked and the view says so.
  Each answer has **Continue from this one** and **Add to output**.
- **Table**, in the compare view, asks the model to fill a table: one row per card, one column per criterion, each cell a few words from that card.
  You type the criteria or let the model suggest them, and the exact request is shown before anything is sent.
  Click a cell to open the card it came from; **Add to output** puts the whole table in the output as one item.
  Demo mode replays a table for the sample conversation's three options.
- Where the provider reports token usage, each answer shows its tokens in and out, and the panel header shows the sum for the card.
  OpenAI, Anthropic, opencode and most OpenAI-compatible servers report usage; opencode also reports a cost, which is then shown.
  prompt-tree keeps no price list, so no other cost is shown.
- The model picker in the Output tab picks the model for Combine only; it does not change the composer's ticks.
  Demo mode shows estimated counts (about four characters per token).

### Reading mode

The book button at the top right of the panel widens it for long answers.

### Keyboard on the canvas

When you are not typing:

- Arrow keys move the selection: Left to the parent, Right to the first branch, Up and Down to siblings.
- Enter puts the cursor in the composer of the selected card.
- F collapses or expands the selected card.
- Escape clears the selection.

Alt+N starts a new conversation from anywhere in the app.

## Privacy

- The server listens only on 127.0.0.1, so other machines cannot reach it.
- It also refuses any request whose `Host` or `Origin` is not localhost, so a page of another site cannot read your conversations or start a model call.
  For the same reason the app opens only on this machine: a phone that reaches Vite through `--host` is refused.
  To use it from your own phone or another device on purpose, set `PROMPT_TREE_ALLOWED_HOSTS` to a comma-separated list of the names or addresses you open it at (for example `192.168.1.20,my-laptop.tail1234.ts.net`).
  It is empty by default, and the server itself still listens only on 127.0.0.1, so the device reaches it through Vite started with `--host` (`pnpm dev:server` and `pnpm dev:web --host`) or a Tailscale proxy.
- Your keys stay in your environment or `.env` on your machine and are sent only to the provider you configured.
- Conversations are JSON files on your disk: in the per-user folder above when started with `npx`, or in the clone's `data/conversations` with `pnpm dev`; demo mode uses a `demo` folder next to it.
- An imported export is read in the browser; nothing of it leaves your machine.
- Nothing is sent anywhere else: there are no analytics, and fonts and icons are bundled.
- Unsent drafts and interface preferences (panel width, chosen model, dismissed tip) are kept in the browser's local storage.

## How it works

For a new message in a branch, the app walks up to the root.
From each ancestor card it takes the messages up to the one the branch leaves from, then adds the branch's own earlier messages.
Sibling branches are never included.

The web app saves the whole conversation after each change.
Every save names the stored version it is based on.
If another tab saved first, the server refuses the save, and the tab asks which version to keep instead of overwriting it.

With a real model, a card first takes its title from your first message and then gets a short title written by the model.
A title you type yourself is never replaced.

Demo mode keeps its conversations in `data/demo`, apart from real ones.
When that folder is empty at server start, the recorded sample is copied in again.
The suggested question replays the recorded answers.
Any other question gets a short sample answer with three headings.
The headings become options to branch from when your question asks for options, and a follow-up that says "each" brings up Ask each.
Combine replays the recorded document when everything you collected comes from the sample, and otherwise joins the collected items in order.
The two demo models are `demo-a` and `demo-b`.

## Project layout

- `shared/api.ts` - the contract between the web app and the server: data shapes and the HTTP API.
- `server/index.ts` - the Hono server: JSON routes, the streaming route, and serving the built app.
- `server/model.ts` - the model registry: available models, the server mode, and routing a request to its provider.
- `server/cli.ts` - the `npx prompt-tree-app` command: port, browser, demo-mode choice; bundled with the server into `bin/` by `tools/build-package.mjs`.
- `server/paths.ts` - where the server finds its files and keeps conversations.
- `server/providers/` - one file per provider (OpenAI, Anthropic, compatible, Ollama, opencode, demo).
- `server/demo/` - the recorded sample conversation for demo mode and the question that was asked with Ask each.
- `server/store.ts` - the JSON file store with atomic writes and the version check.
- `src/tree.ts` - all tree logic as pure functions (branch, split, merge, delete, context, numbering, layout).
- `src/store.ts` - the app state, streaming, and saving.
- `src/importChats.ts` and `src/importWorker.ts` - reading ChatGPT, Claude and Open WebUI exports into trees, off the page's thread.
- `src/components/` - the React interface: canvas, cards, panel, sidebar, top bar, composer.
- `tools/e2e.mjs` - the browser run behind `pnpm e2e`.
- `tools/ci/` and `.github/workflows/ci.yml` - the checks every pull request runs on Linux, macOS and Windows.
- `docs/` - the images in this README.
- `data/` - stored conversations (not committed).
- `CLAUDE.md` - behaviour specification and engineering rules.
- `DESIGN.md` - visual specification.

## Development

- `pnpm typecheck` checks the web app and the server.
- `pnpm build` builds the web app into `dist/` and the `prompt-tree` command into `bin/`; `pnpm install` runs it too (the `prepare` script, which is also what makes `npx github:...` work).
- `node bin/prompt-tree.mjs` runs the command the way `npx` does, with conversations in the per-user folder.
- `pnpm build` then `pnpm start` serves the built app from the server alone, on http://127.0.0.1:8787.
  To try the built app in demo mode, run `pnpm build`, then `pnpm start:demo`, and open http://127.0.0.1:8787.
- `pnpm e2e` drives the running demo app in a real browser through the main flows.
  Start `pnpm dev:demo` first, and run `pnpm exec playwright install chromium` once beforehand.
- CI (`.github/workflows/ci.yml`) runs on ubuntu, macOS and Windows with Node 22 for every pull request, with no keys and nothing spent.
  It installs, typechecks and builds; packs the package, installs the tarball into an empty folder and starts it with `npx` in demo mode; runs `pnpm e2e` against it; checks the per-user data folder, a save that survives a restart, and that stopping it leaves no process behind (`tools/ci/check-package.mjs`).
  A fake `claude` (`tools/ci/fake-claude.cjs`, installed as a shell script, or on Windows the way npm installs Claude Code) checks the Claude Code path: the prompt on standard input with quotes, line breaks and shell characters, the system prompt file, a project folder with a space as the working folder, continue and fork, the hand-off file and `.gitignore`, and the shown commands pasted into bash, zsh, PowerShell 5.1 and PowerShell 7 (`tools/ci/check-claude-code.mjs`).
  What CI cannot cover: a real, logged-in Claude Code on each system, so a change in Claude Code's own output is not caught there; the native `claude.exe` on Windows (CI uses the npm shim); a true Ctrl+C on Windows (CI ends the process tree, which is what closing the window does); and opening a real browser.

## Credits

- [React Flow](https://reactflow.dev) by xyflow for the canvas.
- [Geist](https://vercel.com/font) and Geist Mono fonts.
- [Lucide](https://lucide.dev) icons.
- [Radix](https://www.radix-ui.com) primitives for menus, tooltips and dialogs.
- [dnd-kit](https://dndkit.com) for reordering saved items.
- [Hono](https://hono.dev) for the server.

## License

MIT, see [LICENSE](LICENSE).
