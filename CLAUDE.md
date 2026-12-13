# prompt-tree

A local web app for talking to a model in a tree instead of one long line.
You ask something, then follow different directions as separate branches.
Each branch only sees the messages on its own path back to the root, so side questions do not pollute the main thread.
At the end you pick the parts you want from any branch and combine them into one final output.

The interface is the product.
The server is deliberately small.
The quality bar for the interface is https://arunjay.dev/blamingo, and the visual specification is `DESIGN.md`.

## Run

- `pnpm dev` starts the server (port 8787) and the web app (port 5173, proxies `/api` to the server).
- `pnpm dev:demo` does the same in demo mode (the server gets `--demo`): recorded and sample answers, no key, no cost (see "Demo mode" below).
- Demo mode is on when the server is started with `--demo` or when `DEMO_MODE=1` is in the environment or `.env`. Scripts use `--demo`, because `VAR=value command` does not work in Windows shells.
- `pnpm typecheck` checks both the web app and the server.
- `pnpm e2e` drives the running demo app in a real browser through the main flows (`tools/e2e.mjs`). Run `pnpm dev:demo` first. `PROMPT_TREE_URL` points it at another port.
- `pnpm build` then `pnpm start` serves the built app from the server alone; `pnpm start:demo` does the same in demo mode.
- Keys live in `.env`. Never read, print, or commit `.env`.
- Models come from providers. A provider is active when its key (or base URL) is set in `.env`; see "Models and providers" below.
- `PORT` overrides the server port (the Vite proxy follows it).
- `npx prompt-tree-app` (or `bunx prompt-tree-app`) runs `bin/prompt-tree.mjs`, built from `server/cli.ts` by `tools/build-package.mjs` (`pnpm build`, and the `prepare` script). Every dependency is bundled, so the published package has none; all packages are devDependencies.
- The command reads provider keys from the environment, finds a running Ollama, then a logged-in Claude Code (`claude auth status`), starts in demo mode when none is there (and prints the one line that adds a key), takes the next free port when 8787 is taken, opens the browser unless `--no-open`, and stops on Ctrl+C.
- Data folder: a run from the repo keeps conversations in `data/` as before; the command keeps them in the per-user folder (`server/paths.ts`), because the npx cache can be replaced at any time. Existing files are never moved.
- Scripts stay plain Node, so they run in cmd and PowerShell too.

## Layout of the code

- `shared/api.ts` is the contract: the conversation data shapes and the HTTP API. Read it first.
- `server/` is a small Hono server: a stateless streaming proxy to the model providers plus a JSON file store (`data/conversations/<id>.json`, or `data/demo/<id>.json` in demo mode; under the per-user folder instead when started with the `prompt-tree` command).
- `server/providers/` has one file per provider. Each exports the same small function shape, so adding a provider is adding one file and one line in the registry.
- `src/` is the React app (Vite, TypeScript, Tailwind v4, `@xyflow/react` for the canvas, zustand for state, Radix primitives for tooltips and dialogs).
- `src/tree.ts` holds all tree logic as pure functions over `Conversation`.
- `src/store.ts` holds the state, the streaming, and the saving.
- `src/deliver.ts` holds the prompt of the split into points and the tree exports (Markdown, JSON Canvas), as pure functions.
- The web app owns the conversation state. It saves the whole conversation with `PUT` after changes. The server never edits a conversation, with two exceptions: a coding agent's side question (see "Coding agents ask the tree") and the cards a coding agent writes when it opens an exploration (see "The agent brings you in").

## Engineering rules

- Simple, robust code. Plain functions. No abstraction with a single caller. No speculative options.
- No unit-test suites. Verify by running the real app end to end in a browser and looking at it.
- Checks stay small. A check covers the change that was just made, runs in under two minutes, and is thrown away afterwards. Do not build up private check scripts across rounds and do not re-run everything after every change.
- CI (`.github/workflows/ci.yml`, scripts in `tools/ci/`) runs on Linux, macOS and Windows for every pull request, with a fake `claude` instead of Claude Code and no keys. Per-system logic lives in one named function each: `server/shell.ts` (shown commands, opening the browser), `server/paths.ts` (data folder), `server/providers/claudecommand.ts` (finding claude), `writeFileAtomic` in `server/store.ts` (Windows refuses a rename over an open file for a moment, so it is retried).
- The repo keeps exactly one smoke script, `tools/e2e.mjs`: the main path only, about a minute to run. A new feature does not add a flow to it unless it is part of the main path.
- No implicit state machines. States are named union types (see `TurnStatus`, `CardView`, `OutputStatus`). Every transition is a named function. Never encode a state as a mix of booleans, nulls, or sentinel values.
- All tree operations (branch, split, merge, delete, context building, numbering, layout) are pure functions in `src/tree.ts`, so they can be read and checked in one place.
- Colors, fonts, radii and easing come from the tokens in `src/index.css`. No raw hex values in components.
- Never use the em dash character. Use a plain dash.
- In long markdown files, put each sentence on its own line.
- No commit attribution lines (no Co-Authored-By).

## Product behaviour

`DESIGN.md` says how everything looks. This section says what it does.

### Core idea

- A **thread** is a straight line of turns (prompt + answer) and is drawn as **one card**.
- Continuing a thread adds a turn to the same card. No new card appears. This is how a direction stays compact.
- **Branching** creates a new card connected to the turn it branched from. The user decides, per message, whether it continues the card or becomes a branch.
- The choice is reversible:
  - **Move to a new branch** (on any turn except the first of a card) moves that turn and the later turns of the card into a new branch card.
  - **Merge into parent** (on a card that branches from the *last* turn of its parent) appends its turns to the parent card.
  - Both keep the model context of every turn exactly the same.
- Cards can be **folded** to one line, and a card can **hide its branches** (the whole subtree below it), so a big tree stays readable.
- **Clips**: the user marks whole answers or selected excerpts, from any branch, for the final output.
- The **Output** tab lists the clips in order, lets the user reorder and remove them, copy them as markdown, or ask the model to combine them into one final document.
- **Branch states**: a branch is open, chosen or rejected (see "Decide and deliver").

### Model context

The messages sent for a new turn in thread T: walk from T up through `parent` links to the root.
For each ancestor thread, include its turns up to and including the turn the child branched from.
Then T's own earlier turns, then the new prompt.
Only turns that are `complete`, `truncated`, or `stopped` with text are included.
Sibling branches never appear, except as pins (see "Context control").

### Context control

- `contextPlan` in `src/tree.ts` is the one function that decides what a message sends. `buildRequest` uses it for every turn, and the context view shows its items. Never build a request for a turn any other way.
- The request is: an optional `system` text, then the path's questions and answers, then the new prompt. The system text holds, in this order and separated by `---`: the conversation's goal, the summary the path starts from, and the pins. With none of these there is no system text, exactly as before.
- **Context view**: the `Context` button at the right of the thread header's first row (with the rough token count of the next message) opens a dialog that lists every item: the goal, the summary, the pins, then every turn on the path with its state (`sent`, `left_out`, `no_answer`) and a rough token count (characters / 4, always written as "about"), and the total.
- **Leave out**: a turn on the path can be left out of the card's context and brought back (`Thread.excluded`). It applies to messages sent from that card only, not to its branches. A card with left-out turns shows a crossed-out eye and the count in its header.
- **Pins** ("Use in branch"): an answer or a selected excerpt is pinned to another card (`Thread.pins`) without changing the tree. It is sent in the system text inside a `<pinned from="branch 2 (Title), message 1">` block with the question it answered. An answer pin reads the live answer; a pin whose answer was deleted shows as not sent. A card that already has the turn on its path, or the same pin, cannot take it. A card with pins shows a pin and the count.
- **Goal** (`Conversation.goal`): one short text per conversation, set in the context view. Every request from every branch and Combine receive it. Empty by default.
- **Clean branch from a summary**: from the context view (or a card's long-path note). The dialog first shows the exact summary request and its size; it runs only when the person presses Write summary. The written summary is editable; Start branch creates an empty branch after the card's last turn with `start: { kind: "summary" }`, which replaces everything above it in the context (`contextPath`). That branch is kept while empty, its card shows a summary mark, its Thread tab shows the summary at the top with a link to the summarised card, and the canvas path highlight stops at it.
- **Long path note**: a card whose next message would send at least `LONG_CONTEXT_TOKENS` (32,000) rough tokens shows a quiet note at its bottom with Start clean. The number comes from NoLiMa (Modarressi et al., 2025): most tested models scored under half their short-context score at 32K tokens.
- The flow is the named state `ContextPanel` in `src/store.ts` (`closed`, `context`, `summary_confirm`, `summary_writing`, `summary_editing`, `summary_failed`), and "Use in branch" is `PinPicker` (`closed`, `choosing`); every step is a named function.
- **Move to a new branch** copies the card's left-out turns and pins to the new card, so every turn keeps its context. **Merge into parent** is refused for a card with left-out turns, pins, or a summary start.

### Identity of a branch

Branches are identified by a path number, not a color.
The root thread is `ROOT`. Its branches are `1`, `2`, `3` in the order they are drawn (by the turn they leave from, then by creation time). A branch of branch 1 is `1.1`, and so on.
The numbers are computed from the tree, never stored.

### Models and providers

- Providers: `openai` (OpenAI Responses API), `anthropic` (Claude, Messages API), `compatible` (any OpenAI-compatible Chat Completions endpoint, for example OpenRouter, Ollama, LM Studio, Groq, or Gemini's compatible endpoint), `ollama` (a running Ollama found at startup on its default address or `OLLAMA_HOST`, every installed model offered, skipped when `COMPATIBLE_BASE_URL` already points at it), `opencode` (a local opencode V2 server the person runs with `opencode serve`), `claude-code` (the person's own logged-in `claude` command, see below), and `demo` (recorded and sample answers, see "Demo mode" below).
- A model id is `<provider>:<model name>`, for example `openai:gpt-6-luna` or `anthropic:claude-opus-5-5`.
- `.env` decides what is available: `OPENAI_API_KEY` with optional `OPENAI_MODELS`; `ANTHROPIC_API_KEY` with optional `ANTHROPIC_MODELS`; `COMPATIBLE_BASE_URL` with `COMPATIBLE_MODELS`, optional `COMPATIBLE_API_KEY` and `COMPATIBLE_NAME`. `OPENCODE_URL` and `OPENCODE_PASSWORD` (the opencode server's own password) with optional `OPENCODE_MODELS`; `DEFAULT_MODEL` picks the default.
- The opencode provider never sees a model login (project conversations use opencode differently, see "Project conversations"): opencode holds the person's access (a ChatGPT plan, Copilot, API keys, local models) and prompt-tree only talks to its local server. Each request uses a fresh opencode session with every tool denied, sends the branch's history as one transcript prompt, and deletes the session afterwards. prompt-tree gives opencode a plain chat agent of its own (a file in the work folder it uses for sessions), so opencode's coding instructions are replaced. Sessions are titled `prompt-tree request`, and leftovers with that title are removed at startup.
- The `claude-code` provider (`server/providers/claudecode.ts`) needs no setting: at startup (never in demo mode) `claude auth status` says whether it is logged in, and the `initialize` control request of `claude -p --input-format stream-json` lists the models it offers without a model call (fallback: `opus`, `sonnet`, `haiku`). It comes last in the provider order, so a configured key stays the default. `PROMPT_TREE_CLAUDE_CODE=off` leaves it out. The status is looked for once (`checkClaudeCode`), by the prompt-tree command's start check or at server start; when it was looked for and cannot answer (`not_found`, `logged_out`, `failed`), `Health.claudeCode` carries the reason and the model picker shows it in one line under a Claude Code heading, also in demo mode.
  Each request is one stateless `claude -p --output-format stream-json` run of the unmodified CLI, never the Agent SDK (it bundles its own copy of the program) and never `--bare` (bare mode ignores a claude.ai login): `--tools ""`, `--strict-mcp-config`, `--setting-sources ""` (no settings files, so no hooks), `--disable-slash-commands`, `--permission-mode dontAsk`, `--no-session-persistence`, prompt-tree's plain system prompt with the request's `system` after it (`--system-prompt`), `CLAUDE_CODE_DISABLE_CLAUDE_MDS=1` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, in an empty folder in the temp directory. The request is the opencode transcript prompt on standard input. Text streams from `text_delta` events.
  Cost: Claude Code's `total_cost_usd` is shown only when the login is an API key (`authMethod` `api_key` or `api_key_helper`); for a Claude plan it is an estimate at API prices, so `costUsd` stays null. A run that hits the plan's limit ends with Claude Code's own message.
- The server reports the available models in `GET /api/health`. Every completion request names its model.
- The person picks the model in the composer. The choice is remembered in the browser and applies to the next message, so different branches can use different models.
- Each turn records the model that answered it, and its label is shown on the turn. Retry uses the turn's own model when it is still available, otherwise the current choice.
- Title requests and Combine use the same model as the turn or the current choice.

### Demo mode

- Demo mode (`--demo` or `DEMO_MODE=1`) makes no network calls and needs no key.
  It offers two demo models, `demo-a` and `demo-b`, so the picker can be tried.
- Demo mode stores its conversations in a separate folder (`data/demo`), so demo and test conversations never mix with real ones in `data/conversations`.
- The app ships one conversation recorded from a real model, `server/demo/sample.json`, with `server/demo/script.json` holding the one thing a conversation does not store: the question that was asked with Ask each.
- At server start in demo mode, when `data/demo` has no conversations, the sample is copied in as a normal conversation (same id, `createdAt` and `updatedAt` set to the start time).
  A deleted sample comes back only when the folder is empty at a later start.
- If the sample cannot be read, demo mode still works with the sample answer only, and the server logs one line saying so.
- `GET /api/health` in demo mode carries `demo.suggestedPrompt`, the sample's first question.
  The start screen offers it as a "Try: ..." button.
- Each demo answer streams in small pieces over about two seconds. It is chosen by these rules, first match wins:
  1. Combine: the sample's combined document when every collected item comes from the sample (its text, ignoring whitespace, is found in one of the sample's recorded answers), with its source markers renumbered to the request's pieces.
     Otherwise a demo document that says demo mode does not call a model, then the collected items in order, each under a short heading with its branch and ending with its source marker.
     The split into points: the points in `server/demo/script.json` (`checklist`, written from the sample's four collected answers) when every piece is one of the sample's clips, renumbered to the request's pieces; otherwise the paragraphs of each piece as points, with the piece's branch as the topic.
  2. The Ask each rewrite: a JSON array with one prompt per option.
     When the question says "each" (or "each one", "each option", "each of them"), the first of those words is replaced with the option title ("What does each cost?" becomes "What does Trains cost?"); otherwise the prompt is "For <option>, <question>" with the question's first letter in lower case.
     When the question equals the sample's Ask each question, the sample's recorded prompts instead.
  3. A message equal to a prompt in the sample (trimmed, any case, whitespace collapsed): that turn's recorded answer.
  4. A message that names one of the sample's options (the titles of the branches that leave from the sample's first turn, any case): that branch's first answer.
  5. A summary request ("Clean branch from a summary"): a summary put together from the transcript, each question's first line and each answer's first sentence, that says it was put together this way.
  6. Anything else: a short sample answer that says it is one, with three options under headings, a list and a code block.
     Its options show when the question asked for options, and Ask each shows when a follow-up says "each"; the answer's second sentence tells the visitor so.
- Turns in the sample name the real model that wrote them (for example `openai:gpt-6-luna`).
  Their label shows it, and new messages and retries use a demo model.

### Titles

- The conversation's title and the root thread's title are one title. Renaming either changes both.
- A title cut from a prompt uses the user's own words, not a quoted selection, and is cut at a word boundary.
- A title has a source: `prompt` (cut from the first prompt), `model` (a 2 to 5 word title the model wrote), or `user` (typed by the user).
- In live mode, when the first turn of a thread finishes and its title source is still `prompt`, the app asks the model for a short title and applies it if the source is still `prompt` at that moment.
- A title typed by the user is never replaced. Conversations saved before title sources existed count as `user`.
- The title request is not a turn: it shows nowhere, never blocks the composer, and fails silently (the prompt title stays).
- Demo mode and no-key mode make no title requests.

### Canvas

- Canvas keys (arrows, F, Enter, Escape) act only when no modifier is held and the focus is on the page or the canvas, never while another control is using those keys.
- A revealed card ends up clear of the minimap and the zoom controls. While the selected card grows with a streaming answer, the view follows its bottom edge until the user moves the view.
- The tree grows left to right. Positions always come from the layout function. Cards are not draggable. The canvas pans and zooms.
- A branch card is placed so that its header lines up with the turn it leaves from whenever there is room, so the first branch of a turn connects with a straight line. Later branches stack below without overlap.
- Selecting a card marks it and the path of cards and edges back to the root, or back to the card that starts from a summary. That path is exactly the context the model sees.
- Below about 55% zoom the turn text is unreadable, so each card shows its title in large type instead (same card size, so nothing moves).
- Opening a conversation shows the whole tree from its top left corner, at the largest zoom up to 0.8 that fits it (never below 0.35), so the tree is usable on a narrow canvas without pressing Fit view. After that the view is never refit unless the user presses Fit view.
- The minimap is shown only while some card is outside the view, and never in the compact layout.

### Layout

- Wide layout from 820px window width: sidebar, canvas and panel side by side. The sidebar starts collapsed below 1400px, and the top bar then offers New conversation.
- Compact layout below 820px (phones): the top bar's Tree / Thread switch shows either the canvas or the panel on the whole screen (`CompactView`). Tapping a card, or sending a conversation's first question, shows the thread. The sidebar slides over the screen and closes when a conversation is picked. See `DESIGN.md`, "Compact layout".

### Sending

- The composer has two actions. **Send** (Enter) adds the turn to the selected card. **New branch** (Ctrl+Enter) puts the turn in a new branch card after the last turn. Shift+Enter makes a new line.
- **Another branch from the same message**, on a branch, creates an empty sibling branch from the same turn.
- **New branch** with an empty box creates an empty branch card after the last turn and focuses its composer, so a person can branch first and type second.
- **Branch** on a turn creates an empty branch card after that turn, selects it, and focuses the composer. An empty branch that has no draft and loses selection is discarded. An empty branch that has a draft is kept.
- **Ask each**: when the last answer of the selected thread contains options (see Branch per option below), or when the text being typed asks about each of them ("each", "both", "every", "all the options") and the last answer has headings or a list that would count as options, the composer offers a third action, "Ask each" (Ctrl+Shift+Enter). It sends one question to every option at once: one branch per option, each titled with its option (a user title), each with the question rewritten to ask about only that option, all streaming in parallel. The first new branch is selected.
  - The rewrite is one small request to the current model before the branches start: it gets the answer, the option titles, and the question, and returns one prompt per option. It is not a turn and shows nowhere except as a short "splitting" state in the composer.
  - If the rewrite fails, is cut off, returns the wrong number of prompts, or no model is available, each branch gets the original question with its option quoted above it. The split always happens.
  - Enter never splits. When the text contains a word such as "each", "both", "every" or "all the options", the Ask each button is drawn as the primary action as a hint, and Send as secondary.
  - An option that already has a branch still gets a new one: the question is new.
- **Branch per option**: when an answer contains a set of options (two to eight headings of the same level; or else its first top-level list of two to eight items, but only when that list is numbered or every item starts with a bold name; a plain bulleted list of sentences is not a set of options), the options are listed under the answer. Choosing one creates a branch after that turn, titled with the option (a user title, never replaced automatically), whose draft starts with the option quoted. "Branch all" creates one branch per option and selects the first. An option that already has its branch is shown as a link to it instead.
  Headings or list items count as options only when the message that produced the answer asked for alternatives (`askedForAlternatives`: it names options, alternatives, ways, ideas, approaches and similar words).
  Otherwise they are sections of one answer: no "Branch per option" row and no Ask each from that answer, except when the text being typed asks about each of them (see Ask each).
- Selecting text inside an answer offers "Add to output" (an excerpt clip), "Branch with selection" (a new branch whose prompt box starts with the selection as a quote), and "Use in branch" (pins the excerpt to another card).
- A branch's Thread tab shows the whole conversation it sees, ancestors first, in full.
  Earlier messages from ancestors can only be read, copied and collected; a clip taken from one belongs to the card that owns that message, not to the open branch.
- An excerpt keeps its markdown (bold, lists, code blocks with their language) and never includes interface text such as a code block's language label.
- The same excerpt cannot be added twice. Retrying a turn removes that turn's excerpt clips, because their text came from the old answer.
- Each thread has its own unsent draft. Text typed for one card never moves to another card. A discarded branch takes its draft with it. Drafts are kept in the browser's local storage, so they survive a reload.
- Clearing a title and confirming cancels the rename.

### Several models and comparing

- The model choice is the named state `ModelChoice` (`none`, `chosen`, `several`). The composer's picker can tick several models (`toggleModelTicked`); the choice is remembered in the browser. With several ticked, `ids[0]` is the model that retry fallback, titles, Combine, Ask each and the table use.
- **Send to N** (`sendToModels`): one new branch per ticked model from the selected card's last turn, each titled with its model name (a user title; the provider is added when two ticked models share a name), all streaming at once, the first one selected. From an empty branch the new branches leave from the turn that branch leaves from and replace it (an option title it had is kept in front).
- Ask each and Send to N share one fan-out path: `tree.createOptionBranches` (each item has its own model) and `fanOut` in the store.
- A first question with several models ticked (the start box has the ticking picker too, and its button reads `Start with N`): the first ticked model answers in the root card, and every other model gets a branch of kind `same-message` (`Thread.branchKind`) from the root's first turn, titled with its model. A `same-message` branch answers its parent turn's message again: its first turn repeats that prompt, and its context stops before that turn (`inheritedTurns`), so it never sees the parent's answer. It cannot be merged into its parent. Missing `branchKind` means `after`.
- Ask each is disabled while several models are ticked.
- The Output tab's picker picks the model for Combine only (`CombineModel`: `follow` the composer's first model, or `chosen`), so it never changes the composer's ticks.
- **Compare** (`startCompare`, the view state `CompareState` in `useCompare`) works on one named set of siblings of a turn (`SiblingSet`, `tree.comparableSiblings`), at least two with text: `answers` is the turn itself plus its `same-message` branches (every model's answer to one message); `branches` is the branches that continue after it, compared by their first answers. Tables are kept per turn and set. Marking is done in the browser by `compareAnswers` in `src/compare.ts`: each sentence counts as shared when another answer has a sentence whose content words and neighbouring word pairs are similar enough, otherwise unique. When under 8% or over 85% of the compared text is shared, nothing is marked and the view says why.
- **Comparison table** (`TableFlow`: `idle`, `editing`, `suggesting`, `filling`, `failed`): the person types criteria or asks the model to suggest them (one request, `CRITERIA_SYSTEM`), then fills the table (one request, `TABLE_SYSTEM`); each request is shown in full before it runs. The model gets the question and each branch's own questions and answers (at most 6,000 characters each) and replies with JSON. The table is saved in `Conversation.tables` (one per turn; a new one replaces it). Add to output adds it as one excerpt clip of the turn the branches leave from, as markdown with each row's path number.
- **Tokens**: a provider's final event may carry `usage` (`StreamEvent` done); it is stored on the turn (`Turn.usage`) and summed per card (`tree.cardUsage`). OpenAI (Responses `usage`), Anthropic (final message `usage`, cache reads and writes added to input), compatible (`stream_options.include_usage`; servers that ignore it report nothing) and opencode (each step's `tokens` and `cost`) report it. Only opencode reports a cost; prompt-tree keeps no price list, so no other cost is shown. Demo mode reports estimated counts.
- A `same-message` card works with the rest like any branch: it can be chosen or rejected (and fades), and it is a row of a comparison table.
  Its first turn repeats the question of the turn it leaves from (`tree.repeatsParentQuestion`), so the hand-off, the markdown export and the JSON Canvas write that question once: the copy shows only its answer, and its place line says "Answers message N of ... again" (the canvas edge says "message N again", the MCP outline "answers ... again"). read_branch needs no change: its context already stops before the repeated turn.
- Demo mode: demo-b answers the generic sample answer in other words, so a message sent to both demo models shows marked differences. The two table requests replay recorded criteria and cells for the sample's three options, and otherwise build cells from each option's sentences.
### Decide and deliver

- A branch's state is `BranchDecision` (`shared/api.ts`): `open` (the default, also for threads saved before states existed), `chosen` or `rejected`, the last two with a one-line `reason` ("" when none, at most 200 characters, line breaks become spaces).
  Transitions: `chooseBranch`, `rejectBranch`, `reopenBranch` (drops the reason), `setDecisionReason` (only on chosen or rejected). Choosing or rejecting keeps a reason already typed.
  The root and empty branches have no state (`decisionAllowed`).
- The thread header of a branch with messages has the Open / Chosen / Rejected switch and, while chosen or rejected, the reason box (Enter or leaving saves, Escape puts back the saved reason).
  The card header has a flag button (hover, or always on touch screens) with a menu; choosing a state there in the wide layout selects the card and puts the focus in its reason box.
  A rejected card fades to 45% (its face and overview), and comes back to full strength on hover and while selected.
- Combine numbers what it sends as pieces (`clipPieces`, or `pointPieces` for ticked points) and asks the model to end every part with `<!-- sources: 1, 3 -->`.
  `startOutputFrom` stores `output.sources`: the pieces' branches (`refs`) and a fingerprint of each source branch (`branchVersion`, over its turns' ids, statuses, prompts and answers).
  `documentParts` splits the document at the markers (a marker still arriving is hidden); each part shows links to its branches.
  `changedSources` lists source branches whose fingerprint changed or that were deleted; their parts say "May be out of date" and a note above the document offers Combine again.
  Documents saved before sources existed show no links. Copy, Download and Print use the document without markers (`cleanDocument`).
- Checklist combine: Pick points first sends the numbered pieces with `CHECKLIST_SYSTEM` (`src/deliver.ts`) and expects a JSON array of `{topic, point, pieces}`; `parseChecklist` keeps valid points and drops piece numbers out of range.
  The run is the named state `ChecklistRun` in the store (`idle`, `splitting`, `failed`); the reply is collected silently. The points are stored in `conversation.checklist` with the clip ids they were split from, all ticked.
  While a checklist matches the clips (`checklistOutdated` false) and has a ticked point, Combine writes from the ticked points only (the button says how many). When the clips change, the points are greyed out with a note and Combine uses the clips again.
  Show what will be sent lists the exact system prompt and message of the Combine call and, while there are no usable points, of the split.
- The decision record (`decisionRecord`) is built from the states with no model call: chosen branches, rejected branches, and open questions (open branches with an answer that are not an ancestor of a chosen branch and not inside a rejected one), each with its reason or the last question asked.
  It is shown in the Output tab once a state exists. Add to the output (`output.decisionRecord`, `included` or `left_out`) appends it to Copy clips, the document's Copy, Download and Print.
- Export: the document as Markdown (Download) or PDF (Print or save as PDF opens the browser's print dialog for the rendered document alone, in a hidden frame with a plain print style; no PDF library).
  The whole tree as Markdown (`treeMarkdown`: every card in tree order under `## <path number> <title> (<state>)`, where it branches from, its reason, its turns, then the decision record) and as JSON Canvas 1.0 (`jsonCanvas`: one text node per card, laid out left to right, every card including hidden ones, an edge per branch labelled with the message it leaves after, chosen cards preset color 4 and rejected 1).
  Headings inside answers are moved three levels down (`shiftHeadings`) so they nest under the card's headings.

### Import chats

- `src/importChats.ts` reads ChatGPT (`mapping` of nodes with `parent`; `children` is ignored because newer exports drop it), Claude (`chat_messages` with `parent_message_uuid` since 2026, otherwise one line by time) and Open WebUI (`chat.history.messages` with `parentId`) exports into one message shape, then builds conversations. Every field is optional.
- Hidden messages (system, memory, custom instructions, reasoning, browsing results) are left out; their children hang from the nearest shown ancestor. Code and code output are kept as fenced blocks. Images and files become a placeholder line; a message is never dropped for being only a file.
- A turn is a prompt and the line of answer messages after it. The line the person last looked at (ChatGPT `current_node`, Open WebUI `currentId`, else the newest leaf) continues each card; every other version (an edit or a regenerated answer) is a branch card after the previous turn, ordered by time. A regenerated answer's branch repeats the prompt and is titled `Other answer: <prompt>`.
- A tree has one first card, so other versions of the very first message become separate conversations `<title>, version N` with ids `<id>-vN`.
- A prompt with no answer in the file is a `failed` turn with the reason "This message has no answer in the imported file."
- The conversation id is `<source>-<source id>` (or a hash of the source id), so a second import finds it: such chats show as already imported and the save uses `X-Base-Version: new`, which the server refuses for an existing file.
- Imported conversations have `imported: { source, sourceId, importedAt }`, titles with source `user` (never retitled), and turn models `<source>:<model>`, shown as the model name and never sent (retry and new messages use an available model).
- The file is parsed in a worker (`src/importWorker.ts`), so the page keeps drawing; only picked chats are built and saved, one at a time. The server's list keeps each file's summary until the file changes, so thousands of imported conversations do not slow the sidebar.

### Send to a coding agent

- The top bar's terminal button (wide layout) and Send to coding agent in the Output tab start select mode; from the Output tab the output is included from the start.
- The flow is the named state `HandoffState` in `src/store.ts`: `idle`, `selecting`, `composing` (dialog open), `sending`, `sent`, `failed`, and every step is a named function (`startSelecting`, `togglePickedCard`, `togglePickedBranch`, `openComposer`, `closeComposer`, `sendHandoff`, `retryHandoff`, `cancelHandoff`). A flow belongs to one conversation; another open conversation sees `idle`.
- In select mode a click on a card picks or unpicks it instead of opening it, and the card's row buttons are hidden. Select branch picks the card and every card below it, or unpicks them when all are picked.
- The document is built in the browser by `handoffDocument` in `src/tree.ts`, so the preview is exactly what is sent. In order: a short header with the first question; `## Excerpts` with the output when included (the combined document with each part tagged with its branches, else the clips each tagged with its branch) and the turns of the picked cards: by default every picked card's turns on its path from the root and its own, each shared turn written once; with the dialog's switch "Only the picked cards' own messages" (`cardTurns: "own"`, off by default) only their own turns (cards in tree order, each tagged with its path number and where it branches from, only turns with an answer; turns the person left out of a card's context are still written, because the hand-off is the record; a card that starts from a summary brings its summary text, marked as a summary of the path it replaced, and its path above is not written, as in its context); `## Constraints` (the dialog's constraints box, one per line); `## Decided`, `## Rejected options (do not bring these back)` and `## Open questions (ask the user, do not guess)` from the branch states; `## Task` last (the task box, or a line asking the agent to ask the user). Nothing picked, no output and no states is refused.
- opencode (`POST /api/handoff/opencode`): a new normal session (opencode's default agent, no permission overrides) with `location.directory` set to the project folder, never deleted. Context only posts the document with `resume: false` (it waits in the session inbox, no model call); Send and start posts it as a normal prompt. Demo mode and a missing `OPENCODE_URL` report the target as not configured in `GET /api/health`.
- Claude Code (`POST /api/handoff/file`): the server writes `.prompt-tree/context-<date-time>.md` inside the typed folder (absolute or `~/`, must exist, never created), creates only that folder and file, never overwrites (a taken name gets a number), and appends `.prompt-tree/` to the project's `.gitignore` only when the person ticks the box. The command is in the form of the person's shell (`server/shell.ts`, the one place for per-system command forms): bash or zsh `cd <folder> && claude "$(cat <file>)"`, or, above 100,000 bytes (one shell argument is limited to 128 KiB on Linux), a prompt that asks Claude Code to read the file; on Windows always PowerShell `cd -LiteralPath '<folder>'; if ($?) { claude '<read the file>' }`, because PowerShell 5.1 and npm's `claude.cmd` break a multi-line argument. The opencode and working session commands use the same quoting.
- The project folder is remembered in the browser. Failures show the server's reason (not configured, not reachable, wrong password, folder missing).

### Coding agents ask the tree (MCP)

- `server/mcp.ts` serves MCP over Streamable HTTP at `POST /mcp` with the official SDK (`@modelcontextprotocol/server`, `createMcpHandler`, a fresh `McpServer` per request, 2026-07-28 clients and 2025-era clients both work).
- Security: the server binds to 127.0.0.1 (unchanged). `/mcp` and every `/api` route refuse, with 403, a `Host` that is not localhost (DNS rebinding) and an `Origin` that is not localhost (a page of another site, including a `text/plain` POST the browser sends without a preflight) (`refuseNonLocal` in `server/mcp.ts`). The page works through Vite's proxy (it rewrites Host to the server's) and from the built app; a phone through `vite --host` is refused, because its Origin is a network address, unless the person lists that name in `PROMPT_TREE_ALLOWED_HOSTS` (comma separated, empty by default), which adds it to both checks. `/mcp` answers GET and DELETE with 405.
- Every result is built by the web app's own pure functions in `src/tree.ts`, never a copy: a card reads as the items of `contextPlan` (goal, summary start, pins, path turns, left-out turns named but not written), the outline walks `branchCards` and `pathNumbers`, the output is `handoffOutput`, the `handoff` prompt is `handoffDocument`, and a side question's context is `buildMessages`. The server's tsconfig has the DOM lib for types only, because `src/text.ts` also holds browser helpers.
- Tools: `list_conversations`, `search_tree`, `read_outline`, `read_branch`, `read_output`, `read_decisions` (`decisionRecordMarkdown`), `list_explorations` (read only), `ask_in_branch` and `open_exploration` (the writes to a conversation), and `wait_for_decision` and `end_exploration` (see "The agent brings you in"). The outline and search show a card's state (chosen or rejected, with the reason). Long results are cut at 8000 characters with the offset that reads on. A conversation is named by id, by words of its title when only one title has them, or `latest`; a card by its path number or id.
- Resources `prompt-tree://conversations/<id>/outline` and `prompt-tree://conversations/<id>/cards/<thread id>`; prompt `handoff` (conversation, cards, instruction).
- Every result links to the card: `<page>/?conversation=<id>&card=<thread id>`. The page address is the origin the last tab sent with `GET /api/events?page=<origin>` (through Vite's proxy the Host header is the server's), else `WEB_PORT` (default 5173) in dev or the server's own port when it serves the built app (`server/page.ts`). On load the app opens a linked card, selects it, and removes the query (`openLinkedCard` in `src/store.ts`).
- What the server may write, and why: `ask_in_branch` adds one new branch, holding one answered turn, after a message of an existing card, and nothing else. It is the only way a coding agent can explore a side question in the person's tree without the browser, and adding a branch never changes anything the person wrote.
  - The model call runs first, without any lock. Then `updateConversation` in `server/store.ts` re-reads the stored file under the same lock as saves, checks the message still exists, adds the branch (`sideQuestionBranch` and `answerSideQuestion` in `src/tree.ts`), and writes it with a new `updatedAt`.
  - The branch takes over the card's left-out turns (those on its path) and its pins, and its request is `buildRequest`, so the model gets exactly what the app sends when the question is asked on that card: the goal, a summary start, the pins, and the path without the left-out turns. Nothing is saved when the call fails, is cancelled, or the card was removed meanwhile.
  - The branch is marked `askedBy: { kind: "agent", client, basedOn, savedAt }` (`basedOn` is the stored version it was added to, `savedAt` the version it made). The card shows a robot mark (`AgentMark`) with the agent's name in its tooltip.
  - An open tab never loses edits: the server sends a `TreeEvent` on `GET /api/events`, and the tab adds the branch to its own copy (`adoptAgentBranches`), inside its save chain, when every stored version since the one it is based on is such an addition (`agentBranchesSince` follows `savedAt` back to `basedOn`). The tab's unsaved changes stay and are saved on the new base. A tab that missed the event gets 409 on its next save and adopts the same way before saving again. A version from another tab in between still shows the conflict bar, as before.

### Project conversations

- `Conversation.project` (`{ directory, agent }`, optional; `agent` is the agent of the model chosen when it was tied) ties a conversation to a folder, set with the project dialog (`ProjectDialog` in `src/store.ts`: `closed`, `editing`, `checking`, `failed`; `openProjectDialog`, `setProjectDirectory`, `tieProject`, `untieProject`, `closeProjectDialog`). `POST /api/project/check` checks the folder exactly as the hand-off does (`projectFolder` in `server/handoff.ts`). The folder cannot change once the agent answered in it (`projectChangeAllowed`).
- Several ticked models do not apply to a tied conversation: its picker lists only the agent's models without ticks, and the first prompt and the composer send one message.
- Every turn of a tied conversation goes to `POST /api/agent/answer` (`startAgentTurnStream` in the store, `server/agent.ts`), never to `/api/complete`. The model is the turn's own when an agent offers it, then the current choice, then the first agent model (`agentModel`); the agent is the model's (`claude-code:` models are Claude Code's, every other is opencode's; `agentOfModel`), recorded in `Turn.agent.agent`. `Health.agents.opencode` and `Health.agents["claude-code"]` say whether each agent is `ready`, `demo` or `not_configured`.
- Every planning session is created with the allow-list `READ_ONLY_RULES` (deny `*`, allow `read`, `glob`, `grep`, deny `*.env` and `*.env.*`, and last an explicit deny of `external_directory`, which also refuses opencode's own temp folder `/tmp/opencode` that its build agent allows; checked live with opencode 2.5.1). A glob or grep pattern that names an outside path passes the check but finds nothing: only the search folder is checked, and the pattern is applied to files under it. Never rely on opencode's `plan` agent: its rules allow shell.
- `Turn.agent` records the session and the user message id from that same session (fork message ids are new), how the session came about (`AgentSessionOrigin`) and the tool lines; the answer's tokens and cost are `Turn.usage` like any answer's. `agentRequestParts` in `src/tree.ts` takes `previous` from the last sent turn of `contextPlan`'s path, so move to a new branch, merge into parent, delete and retry need nothing special: each turn knows its own session.
- One rule for both agents, `placeAnswer` in `server/agent.ts`, over a small `Backend` per agent (`pointAfter`, `startNew`, `continueSession`, `forkSession`). A previous turn of the other agent counts as none. The server decides per answer, under a lock per session (`withLock`): no previous session gives a new session (`new`, or `from_transcript` with the path as text when earlier turns exist); a previous session whose message is the session's last user message is continued (`continued`); otherwise it is forked before the next user message (`forked`), which covers a branch from an earlier turn, a second branch from the same turn (also while the first is still answering) and a retry. A session opencode no longer has gives a new session from the path's text (`rebuilt`), and the answer says so. Forks are renamed with `agentSessionTitle` (conversation title and the card's place). Sessions are never deleted.
- Claude Code in a project: every run (resumes and forks too, because the limits are not stored on the session) gets `--tools "Read,Grep,Glob" --permission-mode dontAsk --strict-mcp-config --setting-sources "" --disable-slash-commands` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, in the project folder. `Turn.agent.userMessageId` holds the uuid of the turn's last assistant message (sent on each `session` event, so a stopped answer still knows its end). `pointAfter` reads the transcript `<projects dir>/<folder with non-alphanumerics as ->/<id>.jsonl` (other folders are searched when it is not there): `tip` when the uuid is the last user or assistant entry and no continued run of that session is going (`runningOn`), `inside` when more came after it, `missing` when the file or the uuid is gone. Continue is `--resume <id>`, a fork `--resume <id> --fork-session --resume-session-at <uuid>` (uuids are kept in a fork). The transcript's last `cost-state` line is the session's running cost, which the run's `total_cost_usd` includes (a fork includes the whole parent's), so the answer's cost is the difference, shown only for an API-key login. Tool lines come from `tool_use` blocks and their `tool_result`s. Sessions cannot be renamed (`renameSession` does nothing for them) and are never deleted.
- Tool lines join `session.tool.input.started` (name) and `session.tool.called` (input) by id; paths inside the folder are shown relative. Text of separate model steps is joined with a blank line. Usage is the sum of `session.step.ended` over the answer (`addStepUsage`, shared with the opencode provider), sent with the final `done` event.
- Context: `contextPlan` ignores `Thread.excluded` in a tied conversation (the session cannot forget a turn), and the context view says so instead of offering Leave out. The goal, a summary start and the pins are sent with each message inside `<prompt-tree-context>`.
- Start working session (`POST /api/agent/work`, hand-off target `opencode-work`): forks the chosen card's session at its last answered turn, sends `PATCH {permissions: []}` to the fork only, renames it, and prompts it with `WORK_PREFACE` and the hand-off document. It is the only path that lets an agent change files, and only on the person's button press.
  For a Claude Code card (`WorkSessionRequest.agent`), the fork gets `CLAUDE_WORK_PREFACE` and the document as one run with the read-only limits still on, and the result is `cd <folder> && claude --resume <fork>`: prompt-tree never runs Claude Code with write tools; the person's own terminal session does, under their own settings.
- Demo mode: `server/demo/project-sample.json` is a project conversation recorded from opencode 2.5.1 with `opencode/big-pickle`, seeded with the main sample; `server/demo/agent.ts` replays a recorded question's tool lines and answer and otherwise sends a sample answer. Demo mode never connects to opencode.

### The agent brings you in (explorations)

- A coding agent calls `open_exploration` (question, short context, up to eight options each with its case, optionally a conversation and card to branch from) when a real choice belongs to the person. No model call is made.
- prompt-tree writes a question card (the question and context as its prompt, a numbered list of the option names as its answer) and one branch card per option (`Option N: <title>` and the agent's case), all marked `askedBy` with `exploration: <id>`; the turns name the agent as their model (`agent:<name>`). `addExplorationCards` in `src/tree.ts` builds them. The card's robot mark says "Written by <agent> for your decision".
- With no conversation named, it is a new conversation saved with `X-Base-Version: new` semantics (`saveConversation(id, new)`). Under a card, `updateConversation` adds the question card after the card's last answered message and the option cards in one version, so an open tab adopts them like an `ask_in_branch` branch (`agentBranchesSince` accepts several cards per version).
- What the server may write, and why: the cards above, once, when the exploration opens, and never anything the person wrote. Everything after that (status, sent decisions and their receipts, when the last wait ended) is the exploration's own record in `data/explorations/<id>.json` (`data/demo-explorations` in demo mode), written by `server/explorations.ts` under the store's lock (key `exploration:<id>`), never inside the conversation.
- States (`shared/api.ts`): `ExplorationStatus` (`open`, `ended` with `by` person or agent, time and note), `AgentPresence` (`not_started`, `waiting`, `left`), `SendStatus` (`sent`, `seen`). Transitions, each a named function in `server/explorations.ts`: `openExploration`, `sendDecision` (open -> one more `sent`), `takePending` (every `sent` -> `seen` with a take number), `undoTake` (that take's `seen` -> `sent`), `confirmTake`, `endExploration` (open -> ended; a second end keeps the first).
- `wait_for_decision` blocks. It returns at once when a decision is pending or the exploration ended; otherwise only when the person sends (`POST /api/explorations/:id/send`), when either side ends it, at its time limit, or when its connection closes. Nothing the app notices by itself wakes it. A second wait on the same exploration replaces the first, which is told to stop.
- Time limit: a client that sends a `progressToken` gets a progress notification at once and every 30 seconds and waits up to 4 minutes; any other client waits 50 seconds. Claude Code refuses an HTTP request with no response headers after 60 seconds and a call that sent nothing for 5 minutes (progress counts); opencode allows 12 hours and ignores progress. The result then says "Still waiting" and tells the agent to call again.
- Presence comes from facts only: `waiting` while a call is open, and for `WAIT_GRACE_MS` (15 s) after a call ended at its time limit, because that result tells the agent to call again; `left` after any other end; `not_started` before the first call.
- Delivery: a take is recorded on the HTTP exchange that runs the call (`withDelivery` in `server/mcpExplorations.ts`, AsyncLocalStorage). When the whole reply was read by the connection the take is confirmed and the tabs are told `seen`; when the request closes or the body is cancelled first, `undoTake` puts the decisions back to `sent` for the next waiting call. Tabs are never told `seen` before that.
- The page: `ExplorationBar` (`src/components/Exploration.tsx`) under the top bar when the open conversation holds an exploration: who is waiting, the last receipt, and `End` and `Send back to agent`. Send back is offered on an open exploration with nothing pending when an agent is waiting or nothing was answered yet (`canSendBack`). The dialog (`SendBackFlow`: `closed`, `composing`, `sending`, `failed`) shows exactly what is sent: `explorationSendText` (the exploration's part of the decision record, the note, the own turns of picked cards). A tab keeps the newest view by the server's `seq`, because a reply and an event can cross.
- Ending: `End` on the bar or the agent's `end_exploration`. An ended exploration says who ended it, has no buttons, and a waiting call returns an ended result that tells the agent to stop. A closed tab or a sleeping phone ends nothing.
- Finding them: the sidebar row says `Agent waiting` (accent dot) or `Your decision`; `list_explorations` lists open ones still waiting for a decision. All explorations reach the tab on the one `GET /api/events` stream (`onTreeEvent` in `src/store.ts`), because browsers allow six connections per server across tabs.

### Rules that keep the tree valid

- Several threads may have a turn in flight at once. One thread has at most one.
- Switching to another conversation never stops an answer. It keeps streaming and saving in the background, and the sidebar shows that the conversation is live.
- Branching is offered on `complete` and `truncated` turns, and on `stopped` turns that have text.
- A turn that has branches cannot be removed or retried.
- A `failed` or `stopped` last turn can be retried (the same prompt runs again) or removed.
- The composer is disabled while its thread has a turn in flight, and while the last turn is `failed`.
- If the root thread has no turns left, the start box is shown again and sending re-titles the thread and the conversation.
- On load, any turn still `waiting` or `streaming` becomes `stopped` (if it has text) or `failed` with the reason "Interrupted". The same applies to the output.
- Deleting a thread deletes its whole subtree and the clips that point into it. The root thread cannot be deleted.
- Closing the page mid-answer loses at most the last two seconds of text. The turn is recovered as `stopped`.
- The selected card is always a visible card. Selecting a card inside hidden branches shows those branches first. Hiding branches that contain the selection moves the selection to the card that hides them.

### Saving and two tabs

- Every save says which stored version it is based on (`X-Base-Version`). The server refuses a save based on an old version with 409.
- A 409 caused only by branches a coding agent added is not a conflict: the tab adds them and saves again (see "Coding agents ask the tree").
- A refused save puts the conversation into a named conflict state: saving stops, and a bar offers "Load the other version" or "Keep this tab's version" (or "Keep it" / "Close it" when it was deleted elsewhere). Nothing is ever overwritten silently.
- A save that fails for another reason is retried every 5 seconds until it works. Pending saves are flushed when the page is hidden.
- A tab that only reads a conversation never saves it. Repairs made on load (an interrupted turn shown as stopped) are not written back.
- A conflict or a failed save on a conversation that is not open is shown on its row in the sidebar.
- Leaving the page while a conversation is in conflict, or has a failed save, asks for confirmation first.
