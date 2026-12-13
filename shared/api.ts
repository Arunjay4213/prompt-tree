// The contract between the web app (src/) and the server (server/).
// Both sides import from this file. Change it only together with both sides.

// ---------- Conversation data (owned by the web app, stored by the server as-is) ----------

// A turn is one prompt and the model's answer to it.
// waiting:   request sent, no answer text yet
// streaming: answer text is arriving
// complete:  answer finished normally
// truncated: the model hit its output length limit; the partial text is kept; treated like
//            complete for context and branching. A "done" event with outcome "cut_off" ends a turn here.
// stopped:   the user pressed Stop, or the page closed mid-answer; the partial answer is kept
// failed:    the request failed; `error` holds a readable reason and `answer` is empty
export type TurnStatus = "waiting" | "streaming" | "complete" | "truncated" | "stopped" | "failed";

export type Turn = {
  id: string;
  prompt: string;
  answer: string;
  status: TurnStatus;
  error: string | null;
  createdAt: number;
  model: string | null; // id of the model that answered (ModelInfo.id); null for turns saved before this existed
  agent?: AgentTurn; // present when a coding agent answered (a project conversation); see the end of this file
  usage?: Usage; // tokens the provider reported for this answer; absent when it reported none
};

// How a thread's card is drawn on the canvas.
export type CardView = "open" | "folded";

// Whether the cards that branch off a thread (and everything below them) are drawn.
export type BranchesView = "shown" | "hidden";

// Where a thread's or a conversation's title came from.
// prompt: cut from the first prompt
// model:  a short title the model wrote after the first answer (live mode only)
// user:   typed by the user; never replaced automatically. Conversations saved before this field
//         existed are loaded as "user".
export type TitleSource = "prompt" | "model" | "user";

// A thread is a straight line of turns, drawn as one card.
// Branches are identified by a path number computed from the tree (ROOT, 1, 1.2), never stored.
// `parent` is null for the root thread. Otherwise the thread branches off right after
// `parent.turnId`, which is a turn inside thread `parent.threadId`.
// The model context for a turn is: the context of the parent turn (recursively, up to the root),
// then the earlier turns of this thread. Sibling branches never see each other.
export type Thread = {
  id: string;
  parent: { threadId: string; turnId: string } | null;
  title: string;
  titleSource: TitleSource;
  cardView: CardView;
  branchesView: BranchesView;
  turns: Turn[];
  createdAt: number;
  branchKind?: BranchKind; // how a branch relates to the turn it leaves from; missing means "after"
  askedBy?: AskedBy; // absent: the person asked it in the app (every thread saved before this existed)
  decision?: BranchDecision; // missing means { kind: "open" }; see "Decide and deliver" below
  // Context control (see "Context control" below). Missing means the default: nothing left out,
  // nothing pinned, and the context starts at the first question.
  excluded?: string[];
  pins?: ContextPin[];
  start?: ContextStart;
};

// A thread whose first question came from outside the app (see "Coding agents ask the tree" at the end).
// agent: a coding agent asked it with the MCP tool ask_in_branch. The server saved the branch, with its
//        answer, into the stored conversation as one new version: `basedOn` is the stored `updatedAt`
//        it was added to and `savedAt` the `updatedAt` it was saved as. An open tab uses the two to
//        tell that the versions it missed only added such branches. `client` is the agent's own name
//        (for example "claude-code" or "opencode"), or null when it did not say.
export type AskedBy = { kind: "agent"; client: string | null; basedOn: number; savedAt: number; exploration?: string };
// exploration: set when the agent wrote the card itself to bring the person into a decision (the MCP
// tool open_exploration; see "The agent brings you in" at the end): the id of that exploration.

// A clip is something the user picked for the final output.
// "answer" means the whole answer of a turn (text is read from the turn when shown).
// "excerpt" means a piece of text the user selected inside an answer.
export type Clip =
  | { id: string; kind: "answer"; threadId: string; turnId: string }
  | { id: string; kind: "excerpt"; threadId: string; turnId: string; text: string };

// The combined final document that the model writes from the clips.
// The statuses mean the same as for a turn, plus "empty" (never written).
// truncated: the model hit its output length limit; the partial text is kept; treated like complete.
export type OutputStatus = "empty" | "waiting" | "streaming" | "complete" | "truncated" | "stopped" | "failed";

export type FinalOutput = {
  status: OutputStatus;
  text: string;
  instruction: string; // the user's optional note on how to combine the clips
  error: string | null;
  model: string | null; // id of the model that wrote the document (ModelInfo.id); null when saved before this existed
  sources?: OutputSources; // missing for documents written before sources existed (no links are shown)
  decisionRecord?: DecisionRecordUse; // missing means "left_out"
};

// Where an imported conversation came from (src/importChats.ts). Conversations made here have none.
export type ImportSource = "chatgpt" | "claude" | "openwebui";
export type ImportInfo = { source: ImportSource; sourceId: string; importedAt: number };

export type Conversation = {
  id: string; // must match CONVERSATION_ID_PATTERN
  title: string;
  titleSource: TitleSource;
  createdAt: number;
  updatedAt: number;
  threads: Thread[]; // threads[0] is the root thread
  clips: Clip[]; // array order is the order in the final output
  output: FinalOutput;
  tables?: ComparisonTable[]; // comparison tables of sibling branches; absent in conversations saved before tables existed
  checklist?: Checklist | null; // missing or null: no points were split out
  goal?: string; // what the person is trying to decide or make; "" or missing: no goal
  imported?: ImportInfo; // set on conversations brought in with Import chats; absent otherwise
  project?: ProjectLink; // set when the conversation is tied to a project folder; see the end of this file
};

// ---------- Decide and deliver ----------

// What the person decided about a branch. open: nothing decided yet (the default). chosen: this is
// the way to go. rejected: this option is ruled out; the card fades on the canvas but stays.
// `reason` is the person's optional one-line reason ("" when none was typed).
export type BranchDecision = { kind: "open" } | { kind: "chosen"; reason: string } | { kind: "rejected"; reason: string };

// A numbered item the model could cite in the combined document (a collected piece, or a ticked
// point), and the branches (thread ids) it came from.
export type SourceRef = { n: number; threadIds: string[] };

// What a combined document was written from. The model ends every part of the document with a
// marker `<!-- sources: 1, 3 -->` naming the numbers of the items it used; `refs` maps those numbers
// to branches. `versions` holds a fingerprint of each source branch at the time of writing, so the
// app can tell when a branch changed later (a new turn, an edit, a retry).
export type OutputSources = { refs: SourceRef[]; versions: { threadId: string; version: string }[] };

// Whether the decision record (built from the branch states, no model call) is added at the end of
// the output: shown under the combined document and included in copies, downloads and hand-offs.
export type DecisionRecordUse = "included" | "left_out";

// One point split out of the collected material by the model (checklist combine).
// `pieces` are the numbers of the collected pieces it came from (SourceRef.n in `refs`).
export type ChecklistPoint = { id: string; topic: string; text: string; pieces: number[]; ticked: boolean };

// The points of a checklist combine, with the clips they were split from (to tell when the
// collection changed since) and the model that split them.
export type Checklist = { clipIds: string[]; refs: SourceRef[]; points: ChecklistPoint[]; model: string | null };

// ---------- Context control ----------
//
// A thread's model context is its path (see Thread), changed only by these optional fields. They
// apply to the messages sent from that one thread, not to its branches.
// excluded: ids of turns on the path that are left out of the context.
// pins:     answers or excerpts from other branches, sent as extra context marked with where they
//           came from. The tree does not change. An answer pin reads its text from the turn.
// start:    path:    the context starts at the first question (the default).
//           summary: the context starts with this summary instead of the path above the thread.
//                    The thread branches from the last turn of the path it summarises.
// The conversation's goal is sent with every branch's messages and with Combine.
export type ContextPin =
  | { id: string; kind: "answer"; threadId: string; turnId: string }
  | { id: string; kind: "excerpt"; threadId: string; turnId: string; text: string };

export type ContextStart = { kind: "path" } | { kind: "summary"; text: string };

// imported: the app the conversation was imported from, when it was imported.
export type ConversationSummary = { id: string; title: string; updatedAt: number; imported?: ImportSource };

export const CONVERSATION_ID_PATTERN = /^[a-z0-9-]{8,64}$/;

// ---------- Many models and comparing ----------

// How a branch relates to the turn it leaves from (`parent.turnId`).
// after:        it continues after that turn: its context includes that turn's question and answer.
// same-message: it answers that turn's message again, with another model (a first question sent to
//               several models). Its context stops before that turn, and its first turn repeats
//               that turn's prompt. It never sees the parent's answer.
export type BranchKind = "after" | "same-message";

// Which siblings of a turn are compared.
// answers:  the answers to that turn's message: the turn itself and its same-message branches.
// branches: the branches that continue after it (Ask each, a message sent to several models, by hand).
export type SiblingSet = "answers" | "branches";

// Tokens one answer used, as the provider reported them. inputTokens counts everything sent,
// cached or not. costUsd is set only when the provider itself reported a price (opencode does);
// prompt-tree keeps no price list, so it is null for every other provider.
export type Usage = { inputTokens: number; outputTokens: number; costUsd: number | null };

// A comparison table filled by the model from one set of siblings of `turnId` (`set`): each card is
// a row (in `rows` order), `criteria` are the columns. Each cell is short text taken from that row's
// card. One table per turn and set; a new one replaces the old one.
export type ComparisonTable = {
  id: string;
  turnId: string;
  set?: SiblingSet; // missing means "branches"
  criteria: string[];
  rows: { threadId: string; cells: string[] }[];
  model: string | null;
  createdAt: number;
};

// ---------- HTTP API (all under /api) ----------
//
// GET    /api/health                 -> Health (mode, available models, default model)
// GET    /api/conversations          -> ConversationSummary[]   (newest first)
// GET    /api/conversations/:id      -> Conversation            (404 if missing)
// PUT    /api/conversations/:id      body: Conversation, header X-Base-Version -> 204  (create or replace)
// DELETE /api/conversations/:id      -> 204
// POST   /api/complete               body: CompleteRequest -> text/event-stream of StreamEvent
// POST   /api/handoff/opencode       body: OpencodeHandoffRequest -> OpencodeHandoffResult
// POST   /api/handoff/file           body: FileHandoffRequest -> FileHandoffResult
// GET    /api/events                 -> text/event-stream of TreeEvent (see the end of this file)
// POST   /mcp                        the MCP endpoint for coding agents (see the end of this file)
//
// Errors on the JSON routes: non-2xx status with body { error: string }.
//
// Models: the server lists the models it can use in Health.models. Every CompleteRequest names
// one of them by id. A missing model, or an id that is not in the list, is a 400 before any stream starts.
//
// Save conflicts (two tabs or windows saving the same conversation):
// PUT requires the header X-Base-Version. Its value is the decimal `updatedAt` of the stored
// version this save is based on, or the literal `new` when this client has never loaded or saved
// this conversation. A missing or malformed header is a 400.
// The save is written (204) only when the stored file exists and the header equals
// String(stored.updatedAt), or when no file exists and the header is `new`.
// Anything else is a 409 with body SaveConflict. `currentUpdatedAt` is the stored `updatedAt`,
// or null when no file exists (the conversation was deleted elsewhere).

// live:   at least one model provider is configured, answers come from real models
// demo:   --demo or DEMO_MODE=1, only the demo models, answers are replayed from a recorded sample conversation
//         or are a fixed sample answer, no key needed, no money spent
// no_key: no provider is configured and demo mode is off; `models` is empty and
//         /api/complete answers with an error event
export type ServerMode = "live" | "demo" | "no_key";

// One model the server can use.
// id:           `<provider>:<model name>`, for example `openai:gpt-6-luna`; this is what requests name
// name:         the model name alone, for example `gpt-6-luna`
// provider:     one of `openai`, `anthropic`, `compatible`, `ollama`, `opencode`, `claude-code`, `demo`
// providerName: the label to show: `OpenAI`, `Anthropic`, the configured name of the compatible
//               endpoint, `Claude Code` (the person's own logged-in claude command), or `Demo`
// For `claude-code`, `name` is what Claude Code's --model takes: an alias (`opus`, `sonnet`, `haiku`)
// or a full model name, as Claude Code lists them for the person's login.
export type ModelInfo = { id: string; name: string; provider: string; providerName: string };

// defaultModel is an id from `models`, or null when `models` is empty.
// demo is present only in demo mode when the sample conversation loaded: suggestedPrompt is the
// sample's first question, offered on the start screen; sending it replays the recorded answer.
// handoff: which targets "Send to coding agent" can use (see the handoff section at the end).
export type Health = {
  mode: ServerMode;
  models: ModelInfo[];
  defaultModel: string | null;
  demo?: { suggestedPrompt: string };
  handoff: { opencode: OpencodeTarget };
  mcp?: { url: string }; // the MCP endpoint coding agents connect to; absent from servers older than it
  agents?: { opencode: ProjectAgentTarget; "claude-code"?: ProjectAgentTarget }; // project conversations; absent from servers older than them
  claudeCode?: ClaudeCodeNote; // only when Claude Code was looked for and cannot answer; the model picker shows the reason
  folderExample?: string; // an example project folder in this system's form, for the folder boxes' placeholder
};

// Why the person's Claude Code cannot answer, in one line that says what to do.
// not_found: no claude command. logged_out: installed, not logged in. failed: found but cannot be started.
export type ClaudeCodeNote = { kind: "not_found" | "logged_out" | "failed"; reason: string };

export type SaveConflict = { error: string; currentUpdatedAt: number | null };

export type ChatMessage = { role: "user" | "assistant"; content: string };

export type CompleteRequest = {
  model: string; // a ModelInfo.id from Health.models
  system?: string;
  messages: ChatMessage[]; // must be non-empty and end with a user message
};

// POST /api/complete streams Server-Sent Events. Every event is one line `data: <JSON StreamEvent>`.
// The stream is zero or more "text" events followed by exactly one "done" or "error" event.
// If the browser closes the request, the server cancels the model call.
export type StreamEvent =
  | { type: "text"; text: string } // append to the answer
  | { type: "done"; outcome: "complete" | "cut_off"; usage?: Usage } // cut_off: the model hit its output length limit; usage when the provider reported it
  | { type: "error"; message: string }; // readable reason, safe to show to the user

// ---------- Send to a coding agent (handoff) ----------
//
// POST /api/handoff/opencode  body: OpencodeHandoffRequest -> OpencodeHandoffResult
// POST /api/handoff/file      body: FileHandoffRequest     -> FileHandoffResult
//
// The web app builds the document (src/tree.ts, handoffDocument) from the cards the person picked,
// so what is previewed is exactly what is sent. The server only checks the folder and writes the
// file or creates the opencode session. Errors: non-2xx with { error: string }, safe to show.
//
// `directory` is the project folder the person typed: an absolute path (a leading `~/` means the
// home folder) to a folder that exists. The server never creates it.

// Whether the opencode target can be used.
// ready:          OPENCODE_URL is set (the person's own `opencode serve`); `url` is shown in the open command,
//                 `password` says whether OPENCODE_PASSWORD is set (the terminal then needs it too).
// not_configured: no OPENCODE_URL, or demo mode (which never connects to anything); `reason` says how to set it up.
export type OpencodeTarget = { kind: "ready"; url: string; password: boolean } | { kind: "not_configured"; reason: string };

// context: the document is queued in the new session without starting the agent (no model call).
//          opencode delivers it with the person's first message in that session.
// start:   the document is sent as a normal prompt and the agent starts working at once.
export type OpencodeHandoffMode = "context" | "start";

export type OpencodeHandoffRequest = { directory: string; text: string; mode: OpencodeHandoffMode; title: string };
export type OpencodeHandoffResult = { sessionId: string; title: string; directory: string; mode: OpencodeHandoffMode; command: string };

export type FileHandoffRequest = { directory: string; text: string; addToGitignore: boolean };
// gitignore: whether the project's .gitignore ignores `.prompt-tree/` after this request.
// added:   it did not, and the person asked to add it, so the line was appended.
// present: it already did.
// missing: it does not (the person did not ask to add it).
export type FileHandoffResult = { path: string; relativePath: string; directory: string; command: string; gitignore: "added" | "present" | "missing" };

// ---------- Coding agents ask the tree (MCP) ----------
//
// POST /mcp is an MCP server (Streamable HTTP) for coding agents such as Claude Code, opencode,
// Codex CLI and Gemini CLI (server/mcp.ts). It reads conversations, and it has one write:
// ask_in_branch adds a new branch with one answered turn to a stored conversation. A request whose
// Host is not localhost, or that carries an Origin that is not localhost, is refused with 403.
//
// GET /api/events streams Server-Sent Events, one `data: <JSON TreeEvent>` line each, so an open tab
// learns at once that a coding agent added a branch. A tab that missed an event (asleep, or not yet
// connected) learns it from the 409 of its next save.
export type TreeEvent =
  | { type: "agent_branch"; conversationId: string; updatedAt: number; threadId: string; title: string; client: string | null }
  | { type: "exploration"; exploration: Exploration };

// ---------- The agent brings you in (explorations) ----------
//
// A coding agent opens an exploration with the MCP tool open_exploration when a decision belongs to
// the person: prompt-tree writes a card with the question and one branch card per option, then the
// agent waits (wait_for_decision) until the person sends their decision back from the tree.
// The exploration's own record (who is waiting, what was sent and taken, who ended it) lives on the
// server next to the conversations, never inside the conversation, because the tab owns the conversation.
//
// GET  /api/explorations                 -> Exploration[]   (newest first)
// POST /api/explorations/:id/send        body: ExplorationSendRequest -> Exploration   (409 when ended)
// POST /api/explorations/:id/end         -> Exploration
// Every change is also sent to open tabs on GET /api/events as { type: "exploration", exploration }.

// open:  the agent can still get a decision.
// ended: either side ended it; nothing more is sent or taken. `note` is the ender's optional last word.
export type ExplorationStatus = { kind: "open" } | { kind: "ended"; by: "person" | "agent"; at: number; note: string };

// Whether an agent is waiting for the decision, from facts the server records:
// not_started: no wait_for_decision call has come in yet.
// waiting:     a wait_for_decision call is open right now (or ended at its time limit less than
//              WAIT_GRACE_MS ago, because that result tells the agent to call again at once).
// left:        the last wait_for_decision call ended at `at` (it took a decision, timed out, or its
//              connection closed) and no call is open now.
export type AgentPresence = { kind: "not_started" } | { kind: "waiting"; since: number } | { kind: "left"; at: number };

// What happened to one decision the person sent:
// sent: the server holds it for the next wait_for_decision call.
// seen: a waiting call took it at `at` and delivered it to the agent. A take whose connection closed
//       before the answer was written is undone, so `seen` is never shown for a decision not delivered.
export type SendStatus = { kind: "sent" } | { kind: "seen"; at: number };

// `text` is exactly what the agent receives (built in the tab by tree.explorationSendText and shown
// to the person before sending).
export type DecisionSend = { id: string; sentAt: number; text: string; status: SendStatus };

export type Exploration = {
  id: string;
  conversationId: string;
  cardId: string; // the card that holds the question; the options branch from it
  question: string;
  client: string | null; // the agent's own name, when it said
  createdAt: number;
  status: ExplorationStatus;
  presence: AgentPresence;
  sends: DecisionSend[]; // oldest first
  seq: number; // grows with every view the server builds, so a tab keeps the newest when replies and events cross
};

export type ExplorationSendRequest = { text: string };

export const WAIT_GRACE_MS = 15_000;

// ---------- Project conversations ----------
//
// POST /api/project/check   body: ProjectCheckRequest -> ProjectCheckResult
// POST /api/agent/answer    body: AgentAnswerRequest  -> text/event-stream of AgentStreamEvent
// POST /api/agent/work      body: WorkSessionRequest  -> WorkSessionResult
// POST /api/agent/rename    body: AgentRenameRequest  -> { ok: true }
//
// A conversation can be tied to a project folder. Its turns are then answered by a coding agent
// (opencode, or Claude Code: the agent of the turn's model) that works in that folder with read-only
// tools: read, glob and grep are allowed, everything else is denied (opencode also refuses .env
// files; Claude Code gets only the Read, Grep and Glob tools). Each branch is a session of the agent:
// continuing a card prompts the session of its last answer with only the new message; a branch from
// an earlier turn forks that session before the next message. Sessions are kept (they show in the
// person's opencode session list), titled with the conversation title and the card's place.

export type ProjectAgent = "opencode" | "claude-code";

// `directory` is the real absolute path the server checked when the conversation was tied.
export type ProjectLink = { directory: string; agent: ProjectAgent };

// Whether project conversations can be answered.
// ready:          the agent can answer; `models` are its ModelInfo ids, `url` the opencode server's address
//                 (none for Claude Code, which runs as a command).
// demo:           demo mode: recorded agent answers, never a connection to an agent.
// not_configured: the agent is not set up; `reason` says how to set it up.
export type ProjectAgentTarget =
  | { kind: "ready"; url?: string; models: string[] }
  | { kind: "demo" }
  | { kind: "not_configured"; reason: string };

// One tool call of the agent, as one short line ("read src/tide.js", "searched for RETRY_LIMIT").
// running: called, no result yet. done: it returned. failed: it was refused or failed (`text` says so).
export type AgentToolStatus = "running" | "done" | "failed";
export type AgentToolLine = { id: string; text: string; status: AgentToolStatus };

// How the session that answered a turn came about.
// new:             the first turn of the conversation: a new session.
// continued:       the session of the previous turn on the path, prompted with only the new message.
// forked:          a fork of that session before its next message (a branch from an earlier turn, a
//                  second branch from the same turn, or a retry).
// from_transcript: there was no session to continue (the earlier turns were answered before the
//                  conversation was tied, or the card starts from a summary): a new session that got
//                  the path as text first.
// rebuilt:         the previous turn's session no longer exists in opencode: a new session that got
//                  the path as text first; the files the agent read before are not in it.
export type AgentSessionOrigin = "new" | "continued" | "forked" | "from_transcript" | "rebuilt";

// What the agent did for one turn. `sessionId` and `userMessageId` are from the same session; both
// are null until the session is known. `userMessageId` marks where the turn ends in that session:
// for opencode the turn's user message id (a fork has new message ids), for Claude Code the uuid of
// the turn's last assistant message (uuids are kept across forks; a fork starts at it with
// --resume-session-at). `agent` is missing on turns saved before Claude Code existed: opencode.
export type AgentTurn = {
  agent: ProjectAgent;
  access: "read_only";
  sessionId: string | null;
  userMessageId: string | null;
  origin: AgentSessionOrigin | null;
  tools: AgentToolLine[];
};

export type ProjectCheckRequest = { directory: string };
export type ProjectCheckResult = { directory: string };

// `previous`: the session and user message of the previous answered turn on the path, or null.
// `context`: the goal, a summary start and pins of the card, sent with this message, clearly marked.
// `transcript`: the path as messages, used only when a new session has to start from text.
export type AgentAnswerRequest = {
  directory: string;
  model: string;
  title: string;
  prompt: string;
  context?: string;
  previous: { sessionId: string; userMessageId: string; agent?: ProjectAgent } | null;
  transcript: ChatMessage[];
};

// The stream is StreamEvent plus these, in any order before the final "done" or "error". The answer's
// tokens and cost, summed over the agent's model calls for it, come with "done" as Turn.usage.
export type AgentStreamEvent =
  | StreamEvent
  | { type: "session"; sessionId: string; userMessageId: string; origin: AgentSessionOrigin }
  | { type: "tool"; line: AgentToolLine };

// Start working session: fork the session of the given turn, lift the read-only rules on the fork
// only, and send it `text` (the hand-off document). The planning sessions keep their rules.
// `agent` is the agent of that turn (missing: opencode), `model` its model. For Claude Code the fork gets the document as
// one read-only message, and `command` resumes the fork in a terminal with the person's normal tools.
export type WorkSessionRequest = { directory: string; sessionId: string; userMessageId: string; title: string; text: string; agent?: ProjectAgent; model?: string | null };
export type WorkSessionResult = { sessionId: string; title: string; directory: string; command: string; agent?: ProjectAgent };

// POST /api/agent/rename body: AgentRenameRequest -> { ok: true }. After a card moved (split off,
// merge into its parent), the session of its last answered turn gets the card's new title.
export type AgentRenameRequest = { sessionId: string; title: string };
