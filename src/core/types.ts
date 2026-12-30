// Shared shapes between the core, the shell and the UI.

export interface Command {
  file: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
}

export interface Install {
  path: string;
  realPath: string;
  version: string;
  source: string;
}

export interface Detection {
  // In search order: the login shell's PATH first, then the usual folders.
  installs: Install[];
  // The first one found.
  selected: Install | null;
  checkedAt: string;
}

export type AuthState = 'loggedIn' | 'loggedOut' | 'unknown';

// Sign-in state only. Account, organization and token fields are never kept.
export interface AuthStatus {
  state: AuthState;
  method?: string;
  expiresAt?: string;
  detail?: string;
  checkedAt: string;
}

export interface SessionOptions {
  cwd: string;
  // Built-in tools the session may use. Undefined means the agent's own default.
  tools?: string[];
}

export interface RoyalRules {
  appendSystemPrompt?: string;
}

export interface RoyalTools {
  mcpConfigPath: string;
}

// An MCP server the agent already has, by name only. Its command, address and
// keys stay with the agent.
export interface FoundTool {
  name: string;
  state: 'ok' | 'auth' | 'failed' | 'pending' | 'off' | 'unknown';
  // The program that serves it, when it is one started on this computer, as the
  // agent has it (a name or a path). Nothing else of its settings is read.
  program?: string;
}

// The two kinds of work the model window sets. Royal sorts its own work into
// them: making lists and summing up content are simple (listing sources,
// describing them); work that needs judgment is important (Iris's decisions,
// the work of a hand's session).
export type WorkKind = 'simple' | 'important';

// What a run is launched with. Left out: the agent's own default.
export interface ModelPick {
  model?: string;
  effort?: string;
}

// A model an agent offers, by the name its launcher takes.
export interface ModelOption {
  id: string;
  label: string;
  note?: string;
  // The effort levels it takes, lowest first.
  efforts: string[];
  // A fixed version (not a name that moves to each new model).
  fixed?: boolean;
}

// What the model window shows for one agent.
export interface ModelMenu {
  models: ModelOption[];
  // The agent's suggestion for each kind of work.
  suggested: Record<WorkKind, ModelPick>;
  // Set on this computer and stronger than a pick made in Royal (for example
  // an environment variable that fixes the effort level).
  overriddenBy: string[];
  // Where the list and the suggestion come from.
  source: string;
}

// An agent plugin keeps five promises. Step 1 fills the first two.
export interface AgentPlugin {
  readonly id: string;
  readonly name: string;
  readonly publisher: string;
  // 1. Find the agent on this computer, install it with its maker's official
  //    installer when it is missing, and start a session with it.
  detect(): Promise<Detection>;
  installCommand(): Promise<Command>;
  sessionCommand(opts: SessionOptions): Promise<Command>;
  // 2. Report sign-in state and open the agent's own sign-in flow.
  authStatus(): Promise<AuthStatus>;
  loginCommand(): Promise<Command>;
  // 3. Apply Royal rules to a session (step 2).
  ruleArgs?(rules: RoyalRules): string[];
  // 4. Attach Royal tools to a session (step 2), and list the MCP servers the
  //    agent already has for a folder, so a hand can pick which ones to load.
  toolArgs?(tools: RoyalTools): string[];
  listMcp?(cwd: string): Promise<FoundTool[]>;
  // Which of these servers a tool it used belongs to, by the agent's own name
  // for the tool (J-148); null: none of them.
  serverOf?(tool: string, servers: string[]): string | null;
  // 5. Offer its models and effort levels (the model window), and turn a pick
  //    into launch arguments. A pick is given at launch only: nothing is
  //    changed inside a running session.
  modelMenu?(): Promise<ModelMenu>;
  modelArgs?(pick: ModelPick): string[];
  // 6. Run one piece of Royal's own work without a screen, and read the plan's
  //    usage. Royal hands the run everything as text: the run gets no tools and
  //    no MCP servers, so it cannot open a file or reach anything itself, and
  //    it is not kept in the agent's own session list.
  workCommand?(opts: WorkOptions): Promise<Command>;
  // The same kind of run that may also read the folder it starts in (the
  // map): the agent's own file tools that only read, and no others, kept
  // inside that folder; none of the folder's own settings or hooks apply; room
  // for several turns. The plugin picks the tools, since only it knows which
  // of its tools only read. Its answer is read with readWork.
  readCommand?(opts: ReadOptions): Promise<Command>;
  // A try of a question (src/core/rerun), and what came of it: cwd as it was given, marks that must not come up.
  trialCommand?(opts: TrialOptions): Promise<Command>;
  readTrial?(stdout: string, cwd: string, marks: string[]): TrialResult;
  // The tries in this folder are over: what the agent left empty for it goes.
  trialDone?(cwd: string): void;
  readWork?(stdout: string): WorkResult;
  usageCommand?(cwd: string): Promise<Command>;
  readUsage?(stdout: string): PlanUsage;
  // 7. A conversation without the agent's own screen, drawn by Royal (the
  //    Iris window). One process per conversation: messages go in on stdin,
  //    events come out on stdout, line by line. Approvals reach Royal through
  //    a small MCP tool Royal runs, so a person answers them on Royal's screen.
  chatCommand?(opts: ChatOptions): Promise<Command>;
  chatInput?(msg: ChatMessage): string;
  readChat?(line: string): ChatEvent[];
  // The line that asks a running conversation which MCP servers it has. The
  // answer comes back through readChat as a 'tools' event (names and state only).
  chatToolsRequest?(): string;
  // The agent's own MCP servers that a board's conversation has, by the names
  // that answer gives (the browser): not the work folder's, so not chosen on
  // the SSOT screen, never left out, and never taken for one that turned up
  // unchosen. A front desk goes without them.
  readonly boardServers?: readonly string[];
  // A line that changes a running conversation without starting it again
  // (12-22 user: "그 판이 완전히 종료되기전까진 그냥 계속 유지"): stop the reply
  // under way, or change the model or the effort level. The answer comes back
  // through readChat as a 'control' event with the same id. No such line for
  // a change the agent cannot make while it runs (null).
  chatControl?(change: ChatControl, id: string): string | null;
  // The last lines a background task of the conversation has written (12-24,
  // user: "vscode 여기서 일할때도 머지기다리면 watch 돌려놓고 있다가 머지되면 이제
  // 알아서 그 뒤에 확인할거하고"): the card shows what a watch sees now. Only
  // the file the agent itself writes for that task of that conversation is
  // read (null for any other); the lines go to the screen, never the record.
  taskTail?(t: { task: string; file: string; session: string | null; env: Record<string, string | undefined> }): string[] | null;
}

export type ChatControl = { kind: 'stop' } | { kind: 'stopTask'; task: string } | { kind: 'model'; model: string | null } | { kind: 'effort'; effort: string | null };

// One piece of work a session left running in the background (a shell
// command, an agent, a Monitor), as the agent lists it: its id, its kind, what
// it is in the agent's words, and when it started (ms since 1970).
export interface BgTask {
  id: string;
  kind: string;
  what: string;
  since: number | null;
  // What it has written last, its last lines (taskTail), when the agent tells where.
  tail?: string[];
}

// What a conversation loads. Everything the person chose on the first-run
// screen is used; the agent's tools that were not chosen are left out. The
// plugin turns this into launch arguments, and also keeps the session inside
// Royal: no messages from other sessions, and none of the agent's own tools
// that reach other sessions, the cloud or a schedule (Royal holds those).
export interface ChatTools {
  // The MCP servers the person chose, by the names listMcp gives.
  chosen: string[];
  // The MCP servers the agent was last seen to have in the work folder.
  known: string[];
}

export interface ChatOptions {
  // The work folder the person set (its rules and hooks apply to the conversation).
  cwd: string;
  modelArgs: string[];
  // The conversation to go on with, if any.
  resume?: string;
  // Royal's approval tool: an MCP config file and the tool's full name.
  ask?: { mcpConfig: string; tool: string };
  tools: ChatTools;
  // What Royal calls the session (Iris, a board's name), told to it at start.
  name: string;
  // Royal's instructions added to the agent's own (a board's way of working).
  instructions?: string;
  // A front desk (Iris), which does no work itself: none of the agent's own
  // tools and none of its MCP servers, only Royal's.
  front?: boolean;
  // Royal's own tools the conversation has (full names), which run without
  // asking: a front desk's board tools, and the map's two read-only tools on
  // a board and on Iris (J-108).
  royalTools?: string[];
  // The size (tokens) near which the agent shortens the conversation by itself,
  // for this conversation only (J-120: the net under a board's takeover). An
  // agent that cannot be told keeps its own.
  compactAt?: number;
  // Folders beside the work folder the conversation may read and write (a
  // board's own, J-119). An agent that cannot be given more is only told of them.
  dirs?: string[];
  // How calls are approved: 'auto' lets the agent's own safety check decide
  // (risky calls blocked, the rest run without asking), 'manual' asks the
  // person each time a rule does not allow the call.
  permissionMode?: PermissionMode;
}

export type PermissionMode = 'auto' | 'manual';

export interface ChatMessage {
  text: string;
  images: { mediaType: string; data: string }[];
}

// Where a message to a conversation came from when the person did not type it
// there: their tag in a Slack thread (J-112, 12-23), whose window line shows
// the person's own words with it, the thread being a material Royal keeps (its
// id); or a side task a board handed to Iris (12-24), whose line shows what the
// new board would do, as the board wrote it, with the person's two buttons.
export type ChatFrom = SlackFrom | BoardFrom;

export interface SlackFrom {
  kind: 'slack';
  channel: string;
  link: string | null;
  material: number | null;
  messages: number;
  error: string | null;
}

export interface BoardFrom {
  kind: 'board';
  // The board that handed it, as it was called then, and the hand-off's number.
  board: number;
  name: string | null;
  title: string;
  handoff: number;
  why: string;
}

// What Royal draws of a conversation. Text stays on this computer: it is shown,
// never logged.
export type ChatEvent =
  | { type: 'started'; session: string; model: string | null; commands: string[] }
  | { type: 'delta'; text: string }
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  // edits: the tool changes files (the agent's own file tools, as its plugin
  // knows them); a board counts the ones that went through.
  // board: the board a call of Royal's names by its number, which the core
  // turns into the board's name for the screen (12-24: no numbers there).
  | { type: 'tool'; id: string; name: string; summary: string; edits?: boolean; board?: number }
  // bg: a command the call left running in the background, and the file the
  // agent writes its output to (12-24: the card shows its last line).
  | { type: 'toolResult'; id: string; error: boolean; text: string; bg?: { task: string; file: string } }
  // A subagent's call (its messages are left out otherwise): its tool as it
  // starts, whether it failed as it ends (J-148). For the core only; the
  // window never gets it.
  | { type: 'subCall'; id: string; name: string }
  | { type: 'subResult'; id: string; error: boolean }
  | { type: 'done'; ok: boolean; costUsd: number | null; error?: string }
  // The work the session has running in the background now, the whole list
  // each time. For the core only; the window never gets it.
  | { type: 'tasks'; tasks: BgTask[] }
  // How much of the conversation the model read in its last call (tokens), and
  // the model; or, as a turn ends, each model's whole window (J-120). For the
  // core only; the window never gets it.
  // call: that call's own id; an agent may say one call's size more than once.
  | { type: 'context'; tokens?: number; call?: string; model?: string; windows?: Record<string, number> }
  | { type: 'notice'; text: string }
  // Iris's conversation of another day begins here (J-165): what stands above it
  // is not in it. Royal writes it; the agent never sees it. ahead: how many of
  // the person's last lines on the window go to the new one (they show as they are sent).
  | { type: 'day'; ahead?: number }
  // The plan's usage (/usage): its limits as numbers, and the agent's own text.
  | { type: 'usage'; rows: UsageRow[]; text: string }
  // The answer to chatToolsRequest. For the core only; the window never gets it.
  | { type: 'tools'; tools: FoundTool[] }
  // The answer to a chatControl line. For the core only; the window never gets it.
  | { type: 'control'; id: string; ok: boolean; error?: string }
  // News of a board on Iris's screen (the live board). Royal writes it; the agent never sees it.
  // name: what it is called (none before 12-24, or before it got one); rename:
  // only its name changed, so its row changes in place and says nothing new.
  | { type: 'board'; id: number; name?: string | null; title: string; text: string; rename?: boolean }
  // A schedule (J-182, schedules.ts), said by Royal with no turn of the agent's:
  // one Iris wrote down, for the person to set (asking) and their answer to it
  // (set, dropped), or what came of a time.
  | { type: 'schedule'; id: number; name: string; what: 'asking' | 'set' | 'dropped' | 'opened' | 'skipped' | 'waits' | 'failed'; board?: number | null; why?: string };

// One limit of the plan's usage, from the agent's report (not from its text).
export interface UsageRow {
  label: string;
  percent: number;
  resetsAt: string | null;
  // The agent marks it as near or past its limit.
  warn: boolean;
}

export interface WorkOptions {
  // An empty folder of Royal's: no project settings, hooks or instructions of
  // the person's folders apply, and no session board sees the run.
  cwd: string;
  // From modelArgs: the model and effort level for this kind of work.
  modelArgs: string[];
  // Royal's instructions for the run, added to the agent's own.
  instructions: string;
}

// A reading run (readCommand). Here cwd is the folder the run may read: a copy
// Royal made of what it may see (secret values blanked), never the person's
// own folder.
export interface ReadOptions extends WorkOptions {
  // How many turns it may take to look around before it answers (1 to 50).
  maxTurns: number;
}

// One try of a question whose answer is known (src/core/rerun): a reading run
// that may have Royal's map tools, and whose every step is kept, to see what
// it opened. maxUsd: the most one try may cost, by the agent's own count.
export interface TrialOptions extends ReadOptions {
  mcp?: { config: string; allow: string[]; hide: string[] };
  maxUsd?: number;
}

export interface TrialResult {
  ok: boolean;
  text: string;
  error?: string;
  costUsd: number | null;
  // Calls to the model, and what they read (new, put in the cache, from the cache) and wrote.
  calls: number;
  // What the last call read: how big the conversation had grown.
  lastRead: number;
  tokens: { fresh: number; cacheWrite: number; cacheRead: number; out: number };
  // The tools it used, by name, and the files or folders outside its own that a tool gave it.
  tools: Record<string, number>;
  outside: string[];
  // Whether a mark (one kept beside the answers) came up in anything it read or wrote.
  marked: boolean;
}

export interface WorkResult {
  ok: boolean;
  text: string;
  // The agent's own count: a local estimate in dollars, and all tokens.
  costUsd: number | null;
  tokens: number | null;
  error?: string;
}

// The plan's weekly usage as the agent reports it (whole percents). null: none
// given (for example with an API key, which has no weekly limit).
export interface PlanUsage {
  weekPercent: number | null;
  resetsAt: string | null;
}

export interface PluginInfo {
  id: string;
  name: string;
  publisher: string;
  // Registered: the user pressed the agent's button. Sign-in state is read and
  // terminals are opened only for registered agents.
  attached: boolean;
}

// 'aws-login' is the aws tool's own sign-in for one IAM Identity Center
// session (named in `login`), 'gh-login' the gh tool's own sign-in for one
// host (named in `login`), 'tool-login' the sign-in command the person wrote
// for a tool (named in `login`, never the command itself); 'shell' is the
// person's own login shell (K-84), in the folder given or else the work
// folder; the others belong to an agent plugin.
export type TerminalKind = 'session' | 'login' | 'install' | 'aws-login' | 'gh-login' | 'tool-login' | 'shell';

// A sign-in of something the person chose on the first-run screen, for the
// login list (12-21, the person: the list shows the state, and a signed-out
// one is signed in again by pressing). State only: no account, no token.
export interface LoginRow {
  id: string;
  group: 'github' | 'aws' | 'mcp';
  name: string;
  state: 'ok' | 'out' | 'unknown';
  // The word for the state when it is not the usual one ('연결 안 됨').
  says?: string;
  note?: string;
  // How to sign in again from Royal: the gh or aws tool's own sign-in, the
  // tool's sign-in command, or the agent's own screen in the work folder (its
  // MCP menu signs a tool in).
  login?: { kind: 'gh-login' | 'aws-login' | 'tool-login' | 'session'; arg: string };
  // The two commands used for this tool (toolsignins.ts), empty when none;
  // left out where there can be none.
  commands?: ToolCommands;
}

// A tool's two commands: one that tells by its exit code whether it is signed
// in, one that signs it in. by: whose they are; found: what Royal found in the
// words of the tool's own program (J-166), also when the person's are used.
export interface ToolCommands {
  check: string;
  login: string;
  by?: 'person' | 'royal';
  found?: { check: string; login: string };
}

export interface TerminalOpenParams {
  id: string;
  kind: TerminalKind;
  plugin: string;
  cwd?: string;
  login?: string;
  cols: number;
  rows: number;
}
