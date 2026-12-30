// The Iris conversation (step 2, J-57): the agent's own conversation, drawn by
// Royal. One process per conversation, kept running between messages, so the
// folder's start and end hooks run once for it (K-21: a session board sees one
// session, not one per message). It stays through a stop and a change of
// model or effort level too (K-62, 12-22 user: "그 판이 완전히 종료되기전까진 그냥
// 계속 유지"): each start connects the agent's MCP servers again, and a
// server's sign-in can ask the person for a password each time. It runs in the work folder the person set:
// that folder's instructions, settings and hooks apply (check ⓕ), and Royal
// never goes into a repo folder inside it by itself. The model is the one for
// important work, given at launch only.
//
// Approvals and questions come back through Royal's MCP tool (ask.ts) over a
// local socket only this core and that tool know (a random token), and wait for
// the person. Nothing of the conversation is logged.
import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { eachLine, jsonLine } from '../lines';
import type { ChatPick, WorkModels } from '../models';
import type { AgentPlugin, BgTask, ChatControl, ChatEvent, ChatFrom, ChatMessage, Command, FoundTool, ModelPick } from '../types';

// The name Royal's approval tool runs under in the conversation's MCP config.
const OWN_SERVER = 'royal';

// What the person is asked: whether a tool call may run, or the agent's own questions.
export interface Ask {
  id: number;
  kind: 'permission' | 'question';
  tool: string;
  // One line about the call (a command, a file), for a permission.
  summary: string;
  // The agent's questions as it gave them, for a question.
  questions?: { question: string; header?: string; options: { label: string; description?: string }[]; multiSelect?: boolean }[];
}

export interface IrisState {
  folder: string | null;
  running: boolean;
  busy: boolean;
  session: string | null;
  model: string | null;
  // The agent's commands, as its last conversation listed them (cached between runs).
  commands: string[];
  asks: Ask[];
  // The model and effort level picked for this conversation (its own, or for a
  // board Iris's); null: the first-run '중요한 일' pick.
  pick: ChatPick | null;
  // What the window has shown in this run of the app (text stays on this
  // computer). A message the person did not type here says where it came from.
  log: ({ at: string; me: true; text: string; images: number; from?: ChatFrom } | { at: string; me: false; ev: ChatEvent })[];
}

// A message from elsewhere (a Slack tag, or a side task a board handed on):
// what the agent reads, where it came from, and the words the window shows for it.
// n: its number. sent: when its message was sent, and during: the turn it waited for, if one was under way then.
export interface TurnNow {
  n: number;
  from: ChatFrom | null;
  boards: number;
  sent: number;
  during: number | null;
}

export interface Inbound {
  msg: ChatMessage;
  from: ChatFrom;
  shown: string;
}

// What Royal tells a conversation that goes on when it has changed since
// (newsFor): Claude Code records a conversation's instructions at its start.
// "If you pass different system prompt flag text, or none, on that later
// launch, it takes effect once the conversation is compacted or when you start
// a new conversation" (code.claude.com/docs/en/cli-reference, System prompt
// flags in resumed conversations). Board 13 went on so with those of the day
// before (12-24). Building them anew at each request (its
// --system-prompt-snapshot off) would have the whole conversation read again,
// uncached, when they change (prompt-caching); a message does not.
const NEWS = '[Royal] What Royal tells this session has changed since this conversation started. What follows is from Royal, not the person. It holds from now on, and wins over what Royal told you before where the two differ; the rest still holds. Some of it you may have been told already.';
export const NEWS_END = 'The message your reply answers:';
const lineKey = (l: string): string => createHash('sha1').update(l).digest('hex').slice(0, 12);

const LOG_MAX = 2000;
// How long a stopped reply has to end on its own before its process ends
// (a check gives a shorter wait from the shell: ROYAL_STOP_WAIT_MS).
const STOP_WAIT = Number(process.env.ROYAL_STOP_WAIT_MS) || 10_000;
// A tool still running after this long takes a message in with its result
// (finishSoon); and how long after the reply one that was not read may start a
// turn of its own.
const TOOL_RUNS = 150;
const SETTLE_WAIT = 1000;
// How long after a reply the session may still start a turn of its own for work
// that ended in the background (ownTurnDue): it does so at once as a rule, a
// little later where the person's own hooks run first.
const OWN_TURN = 5000;
// How often a watch's last lines are read for the card (12-24; a check gives
// a shorter time from the shell: ROYAL_TAIL_MS).
const TAIL_EVERY = Number(process.env.ROYAL_TAIL_MS) || 3000;

// A conversation that lasts a day (Iris's, J-165: iris/day.ts), by its id at the agent.
export interface ChatDay {
  // Whether the day it began is over: asked before each message, which then starts the next one.
  over: (session: string) => boolean;
  // A conversation has begun, or goes on (told of each turn as it starts), or ends with its day.
  began: (session: string) => void;
  ended: (session: string) => void;
  // What goes before a message of one that was not told it yet, a new one's
  // first (session null) as a rule; null: it was. coming: the side tasks that
  // this message or one waiting behind it brings (their hand-offs).
  before: (session: string | null, coming: number[]) => string | null;
  told: (session: string) => void;
}

// Who a conversation is: Iris, or one board (판) of work. Its own approval
// socket and MCP config file (tag), the name it is told (name), where its
// conversation id is kept (key), the prefix of its events (events), and
// The MCP config a conversation hands its agent (Royal's approval tool and its
// own tools), one per conversation in the data folder. A conversation removes
// its own when it closes; a board that ends with none open has it removed by
// name (Boards).
export function chatConfigFile(dataDir: string, tag: string): string {
  return path.join(dataDir, `${tag}-mcp.json`);
}

// Royal's instructions added to its own (a board's way of working).
// Royal's own tools it has (tools): the map's on a board and on Iris (J-108),
// and the board tools on Iris. A front desk (front, Iris) has none of the
// agent's own tools and none of its servers: it opens boards, reads how they
// stand and answers a short question from the map; the boards do the work.
export interface ChatWho {
  tag: string;
  name: string;
  key: string;
  events: string;
  instructions?: () => string;
  tools?: Record<string, (args: Record<string, unknown>) => Promise<string> | string>;
  front?: boolean;
  // A board's name for a tool call that names it by number (Iris's board
  // tool): the screen shows the name, not the number (12-24).
  boardName?: (id: number) => string | null;
  // A board handed to a new session (J-120): asked as the conversation's
  // process starts for a message. fresh: it starts a new conversation instead
  // of going on with the kept one; text: what goes before that message, for
  // the session only (the window shows the person's words). null: nothing new.
  opening?: () => { fresh: boolean; text: string } | null;
  // Told how much each call to the model read, once a call (tally.ts).
  read?: (tokens: number) => void;
  // The size (tokens) near which the agent shortens the conversation itself,
  // asked as its process starts.
  compactAt?: () => number;
  // What a reply under way is told, once, when the conversation has grown so
  // much (takeover.ts, 12-25); null: nothing. Asked as it uses a tool.
  finish?: (size: { tokens: number; window: number | null }) => string | null;
  // A reply that was told so has ended by itself, and nothing of the message is left.
  settled?: () => void;
  // Told of a chosen server whose tool's call ended in an error (J-148).
  failed?: (server: string) => void;
  // Told what the conversation reports about its servers as it starts (J-166).
  saw?: (folder: string, tools: FoundTool[]) => void;
  // A place of its own for what the work makes (a board's folder, J-119):
  // asked as the conversation's process starts, before its instructions.
  // null: none.
  place?: () => Promise<{ dirs: string[]; env: Record<string, string> } | null>;
  // It lasts a day; left out: as long as the work.
  day?: ChatDay;
}

const IRIS: ChatWho = { tag: 'iris', name: 'Iris', key: 'iris', events: 'iris' };

export class AgentChat {
  private proc: ChildProcess | null = null;
  private agent: AgentPlugin | null = null;
  private busy = false;
  private model: string | null = null;
  private log: IrisState['log'] = [];
  private asks = new Map<number, { ask: Ask; request: Record<string, unknown>; reply: (answer: unknown) => void }>();
  private nextAsk = 1;
  private readonly socket: string;
  private readonly token = randomBytes(16).toString('hex');
  private readonly mcpConfig: string;
  // What the running process was started with: the servers chosen and those left out.
  private loaded: { chosen: Set<string>; leftOut: Set<string> } | null = null;
  // A server neither chosen nor left out turned up: start again after this reply.
  private restartAfterTurn = false;
  // A stop under way: the reply was asked to end and the process goes on. If
  // the reply has not ended in STOP_WAIT, the process ends as before.
  private stopping: NodeJS.Timeout | null = null;
  // A model or effort level picked while a reply was under way: put on the process when it ends.
  private pickAfterTurn = false;
  // The changes asked of the running process and not answered yet, by id.
  private changes = new Map<string, ChatControl>();
  private nextChange = 1;
  // The work the session has running in the background (its last whole list,
  // J-93). A reply can end with work still there; when that work ends, the
  // session starts a turn of its own (checked on 2.1.353, 12-22).
  private tasks: BgTask[] = [];
  // A reply has ended on this process: a turn that starts after that with no
  // message sent is one the session started itself.
  private turned = false;
  // A stop ended the background work too (12-22 user: 멈춤 stops all of it):
  // the turns the session then starts itself (on the notice that its work
  // ended) are stopped as they start, until the person sends again.
  private hushed = false;
  // The stop under way is of such a turn (no second note when it ends).
  private hushing = false;
  // Messages from elsewhere (a Slack tag, J-112) waiting for the reply under
  // way to end, one handed in at a time (delivering).
  // A message the person sent while a turn was under way waits here too, in
  // order (from: null): it goes as theirs once the turn is over.
  // (sent, during: when each was sent, which is not when its turn comes.)
  private inbox: { msg: ChatMessage; from: ChatFrom | null; shown: string; sent: number; during: number | null }[] = [];
  private delivering = false;
  // The conversation's process is starting for a message (deliver): another waits.
  private starting = false;
  // A watch the session left in the background (12-24): the file its output
  // goes to, by task, and its last lines as read now and then (TAIL_EVERY),
  // for the card. The conversation's id and environment say where that file
  // may be (the agent's taskTail).
  private outFiles = new Map<string, string>();
  private tails = new Map<string, string[]>();
  private seenTasks = new Set<string>();
  private tailTimer: NodeJS.Timeout | null = null;
  private sessionNow: string | null = null;
  private agentEnv: Record<string, string | undefined> = {};
  // Where the turn under way came from (null: the person, here) and how many
  // boards it opened: a turn from a Slack tag opens one at most (front.ts).
  private turn: TurnNow = { n: 0, from: null, boards: 0, sent: 0, during: null };
  private readonly server: net.Server;
  // How much of the conversation the model read in its last call, the model,
  // and that model's whole window as last told (J-120). The size and the
  // window are kept between runs of the app (settings, <key>.context).
  private size: { tokens: number; window: number | null } | null = null;
  private sizeModel: string | null = null;
  // The call to the model last counted (who.read).
  private lastCall: string | null = null;
  // A turn of Royal's own (aside, J-120): held from its start until release,
  // so what the person sends meanwhile waits for what comes of it; asideDone
  // tells whoever asked that the turn is over.
  private held = false;
  private asideDone: ((ok: boolean) => void) | null = null;
  // Background work ended: the session starts a turn of its own for it, at
  // once or when the reply under way ends, unless that reply took it in. The
  // time from which it is due (0: none is).
  private dueFrom = 0;
  // Whether the turn under way is one the session started itself.
  private own = false;
  // The reply under way was told to finish what is in its hands and report (finishSoon).
  // toolNow: the tool the message goes in with; hadTasks: work ran in the
  // background during the reply.
  private told = false;
  private toolNow: string | null = null;
  private hadTasks = false;
  // That reply is over: a turn that starts now of itself is of the message it
  // did not read (settle). tell: it ended by itself, so who.settled is told.
  private settling: { timer: NodeJS.Timeout; tell: boolean } | null = null;
  // The calls under way to the servers the person chose, a subagent's too, by
  // the call's id (who.failed).
  private calls = new Map<string, string>();
  // Lines of Royal's instructions the running process's conversation has not
  // been told (newsFor), and all of them once they went to it with a message:
  // kept as told when that turn ends (settings, <key>.told).
  private untold: string[] = [];
  private telling: string[] | null = null;
  // What who.day puts before a message went with the one under way: kept as told when its turn ends.
  private standing = false;
  // The processes left for another conversation: what one still says of its own id counts no more.
  private readonly left = new WeakSet<ChildProcess>();

  constructor(
    private readonly db: DatabaseSync,
    private readonly models: WorkModels,
    private readonly agents: () => AgentPlugin[],
    dataDir: string,
    private readonly emit: (event: string, params: unknown) => void,
    // The MCP servers the person chose on the first-run screen (all of them are used).
    private readonly chosenTools: () => string[],
    // Its name may change (a board renamed): the session is told it as it starts.
    private who: ChatWho = IRIS,
  ) {
    // A short path in the user's own temp folder (socket paths are limited in length).
    this.socket = path.join(os.tmpdir(), `royal-ask-${process.pid}${who.tag === 'iris' ? '' : `-${who.tag}`}.sock`);
    fs.rmSync(this.socket, { force: true });
    this.server = net
      .createServer((c) => this.onAsk(c))
      .listen(this.socket, () => fs.chmodSync(this.socket, 0o600))
      .on('error', (e) => console.error(`[${who.tag}] approval socket: ${e.message}`));
    process.on('exit', () => fs.rmSync(this.socket, { force: true }));
    this.mcpConfig = chatConfigFile(dataDir, who.tag);
    const askJs = path.join(__dirname, 'ask.js');
    fs.writeFileSync(
      this.mcpConfig,
      JSON.stringify({
        mcpServers: {
          [OWN_SERVER]: {
            type: 'stdio',
            command: process.execPath,
            args: [askJs],
            env: { ELECTRON_RUN_AS_NODE: '1', ROYAL_ASK_SOCKET: this.socket, ROYAL_ASK_TOKEN: this.token, ...(who.tools ? { ROYAL_TOOLS: Object.keys(who.tools).join(',') } : {}) },
          },
        },
      }),
      { mode: 0o600 },
    );
  }

  private get(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as unknown as { value: string } | undefined;
    return r?.value ?? null;
  }

  private set(key: string, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  // A new name for the conversation (its board was renamed), told to the session after its next start (newsFor).
  rename(name: string): void {
    this.who = { ...this.who, name };
  }

  // A tool call that names a board by its number shows the board's name (12-24).
  private shown(ev: ChatEvent): ChatEvent {
    if (ev.type !== 'tool' || ev.board === undefined) return ev;
    const { board, ...rest } = ev;
    return { ...rest, summary: this.who.boardName?.(board) ?? rest.summary };
  }

  state(): IrisState {
    let commands: string[] = [];
    try {
      commands = JSON.parse(this.get(`${this.who.key}.commands`) ?? '[]') as string[];
    } catch {
      commands = [];
    }
    return { folder: this.get('workFolder'), running: !!this.proc, busy: this.busy, session: this.get(`${this.who.key}.session`), model: this.model, commands, asks: [...this.asks.values()].map((a) => a.ask), pick: this.models.chatPick(this.who.key), log: this.log };
  }

  private changed(): void {
    const s = this.state();
    this.emit(`${this.who.events}.state`, { ...s, log: undefined });
  }

  // The folder sessions open in. A top folder the person picks; Royal never picks one inside it.
  setFolder(dir: string): IrisState {
    const real = fs.realpathSync(dir);
    if (!fs.statSync(real).isDirectory()) throw new Error('not a folder');
    if (real !== this.get('workFolder')) this.letGo();
    this.set('workFolder', real);
    this.changed();
    return this.state();
  }

  private record(ev: ChatEvent): void {
    if (ev.type === 'delta') return; // the finished text block follows
    this.log.push({ at: new Date().toISOString(), me: false, ev });
    if (this.log.length > LOG_MAX) this.log.splice(0, this.log.length - LOG_MAX);
  }

  // Sends a message, starting the conversation's process when none runs. One
  // from elsewhere (origin.from) goes on the log with where it came from and
  // the words the window shows, and the window is told (it did not send it).
  // The person's own shows origin.shown when given: a board's message without
  // the line Royal ends it with for the session (boards.ts tell, 12-24).
  // While a turn is under way, or one is being handed in or starting, the
  // message waits for it and goes in order after (12-24): a turn's origin is
  // never changed under it. Else the person's word in the middle of a board's
  // hand-off turn would let that turn open a board (front.ts).
  async send(msg: ChatMessage, origin?: { from?: ChatFrom | null; shown?: string }): Promise<IrisState> {
    if (!msg.text.trim() && !msg.images.length) throw new Error('empty message');
    const from = origin?.from ?? null;
    const shown = origin?.shown ?? msg.text;
    if (this.busy || this.delivering || this.starting || this.held || this.settling) {
      this.inbox.push({ msg, from, shown, ...this.sentNow() });
      return this.state();
    }
    return this.deliver(msg, from, shown, this.sentNow());
  }

  private sentNow(): Pick<TurnNow, 'sent' | 'during'> {
    return { sent: Date.now(), during: this.busy ? this.turn.n : null };
  }

  private async deliver(msg: ChatMessage, from: ChatFrom | null, shown: string, sent: Pick<TurnNow, 'sent' | 'during'>): Promise<IrisState> {
    if (this.dayOver()) this.turnDay(this.inbox.filter((m) => !m.from).length + (from ? 0 : 1));
    // Nothing waits when the process runs: two messages in one step stay in order (send).
    const opening = this.proc ? null : await this.ready();
    const agent = this.agent!;
    // A command has to be the message's first word (takeNews): the next message carries it instead.
    const coming = [from, ...this.inbox.map((m) => m.from)].flatMap((f) => (f?.kind === 'board' ? [f.handoff] : []));
    const stand = msg.text.startsWith('/') ? null : (this.who.day?.before(this.kept(), coming) ?? null);
    const news = this.takeNews(msg.text, !!opening || !!stand);
    this.standing = !!stand;
    this.busy = true;
    this.own = false;
    if (!this.ownTurnDue()) this.dueFrom = 0;
    this.hushed = false;
    this.turn = { n: this.turn.n + 1, from, boards: 0, ...sent };
    const at = new Date().toISOString();
    if (from) {
      const entry = { at, me: true as const, text: shown, images: 0, from };
      this.log.push(entry);
      this.emit(`${this.who.events}.inbound`, entry);
    } else this.log.push({ at, me: true, text: shown, images: msg.images.length });
    this.proc!.stdin!.write(agent.chatInput!(opening || news || stand ? { ...msg, text: [news, opening, stand, msg.text].filter(Boolean).join('\n\n') } : msg));
    this.changed();
    return this.state();
  }

  // Royal's instructions as they are now, a line each, its name for the session first.
  private instructionLines(): string[] {
    return [`Royal calls this session "${this.who.name}".`, ...(this.who.instructions?.() ?? '').split('\n')].map((l) => l.trim()).filter(Boolean);
  }

  // Which of them a conversation that goes on has not been told: all, when
  // that is not known (one from before Royal kept it). A line taken out since is not said.
  private newsFor(resumed: string): string[] {
    let told: { session?: unknown; lines?: unknown } = {};
    try {
      told = JSON.parse(this.get(`${this.who.key}.told`) ?? '{}') as typeof told;
    } catch {
      // unreadable: as if not known
    }
    const known = new Set(told.session === resumed && Array.isArray(told.lines) ? (told.lines as unknown[]) : []);
    return this.instructionLines().filter((l) => !known.has(lineKey(l)));
  }

  // What goes before this message of them. A command (/compact) has to be the
  // message's first word: the next message carries them instead.
  private takeNews(text: string, opening: boolean): string {
    if (!this.untold.length || text.startsWith('/')) return '';
    const lines = this.untold;
    this.untold = [];
    this.telling = this.instructionLines();
    return [NEWS, ...lines, ...(opening ? [] : [NEWS_END])].join('\n\n');
  }

  // The turn they went with is over: the conversation has them.
  private keepTold(): void {
    if (this.standing && this.sessionNow) this.who.day?.told(this.sessionNow);
    this.standing = false;
    if (this.telling && this.sessionNow) this.set(`${this.who.key}.told`, JSON.stringify({ session: this.sessionNow, lines: this.telling.map(lineKey) }));
    this.telling = null;
  }

  // The conversation's process, started when none runs; what goes before the
  // message it starts for (who.opening, J-120).
  private async ready(): Promise<string | null> {
    const folder = this.get('workFolder');
    if (!folder) throw new Error('no work folder');
    this.starting = true;
    try {
      const opening = this.who.opening?.() ?? null;
      await this.startProcess(folder, !!opening?.fresh);
      return opening?.text ?? null;
    } finally {
      this.starting = false;
    }
  }

  // A turn of Royal's own on the conversation (J-120: the note a board's
  // session leaves for the next one): the window, its log and the board hear
  // nothing of it, and no call of it asks the person. Resolves when the turn
  // is over, true when the session ended it by itself; one still going after
  // limitMs is stopped. The conversation is held until release: what the
  // person sends meanwhile waits.
  async aside(text: string, limitMs: number): Promise<boolean> {
    if (this.busy || this.delivering || this.starting || this.stopping || this.asideDone || this.settling) return false;
    this.held = true;
    if (!this.proc) await this.ready();
    const p = this.proc;
    const agent = this.agent;
    if (!p || !agent) return false;
    this.busy = true;
    this.own = false;
    this.hushed = false;
    this.turn = { n: this.turn.n + 1, from: null, boards: 0, ...this.sentNow() };
    return new Promise<boolean>((resolve) => {
      const limit = setTimeout(() => this.stopOwnTurn(p), limitMs);
      limit.unref();
      this.asideDone = (ok) => {
        clearTimeout(limit);
        this.asideDone = null;
        resolve(ok);
      };
      p.stdin!.write(agent.chatInput!({ text, images: [] }));
    });
  }

  // What it was for is done: a turn still going is ended now.
  endAside(): void {
    if (this.asideDone && this.proc && !this.stopping) this.stopOwnTurn(this.proc);
  }

  // Tells the reply under way what who.finish says, once a reply, while a tool
  // of it runs: "A message you send during tool calls reaches Claude after
  // those tool calls finish. … If the turn ends first, Claude starts a new turn
  // for it" (code.claude.com/docs/en/agent-sdk/streaming-input; seen on
  // 12-22, board 7). The person sees a line, not the message.
  private finishSoon(p: ChildProcess, tool: string): void {
    this.toolNow = tool;
    if (!this.who.finish || this.told) return;
    setTimeout(() => {
      if (this.proc !== p || !this.busy || this.stopping || this.asideDone || this.told || this.toolNow !== tool) return;
      const text = this.who.finish!(this.contextSize());
      if (!text) return;
      this.told = true;
      p.stdin!.write(this.agent!.chatInput!({ text, images: [] }));
      this.notice({ type: 'notice', text: '대화가 길어져, 지금 하던 명령이나 고침 하나까지만 마치고 정리해서 보고하라고 알렸습니다. 그 보고 뒤에 새 세션이 이어받습니다.' });
    }, TOOL_RUNS).unref();
  }

  // A reply that was told is over (tell: by itself, not by a stop). When the
  // tool ended before the message came, it was not read, and the session
  // starts a turn of its own for it: that turn is ended as it starts. Not
  // when work ran in the background: the turn may be of what that work found.
  private settle(tell: boolean): void {
    const told = this.told;
    this.told = false;
    this.toolNow = null;
    if (!told) return;
    if (this.hadTasks) {
      this.dueFrom = Date.now();
      return;
    }
    const timer = setTimeout(() => this.settleDone(), SETTLE_WAIT);
    timer.unref();
    this.settling = { timer, tell };
  }

  private settleDone(): void {
    const s = this.settling;
    if (!s) return;
    clearTimeout(s.timer);
    this.settling = null;
    this.drain();
    if (s.tell) this.who.settled?.();
  }

  // Whether a reply that was told is only just over (settle).
  isSettling(): boolean {
    return !!this.settling;
  }

  // How long (ms) the session may still start a turn of its own for work that
  // ended in the background: whatever else would run in the conversation then
  // waits for it, or that turn would be taken for its own. 0: none is due.
  ownTurnDue(): number {
    return this.dueFrom ? Math.max(0, this.dueFrom + OWN_TURN - Date.now()) : 0;
  }

  // Whether the turn under way is one the session started itself.
  isOwnTurn(): boolean {
    return this.busy && this.own;
  }

  // Whether the conversation's process runs: with none, no turn comes by itself.
  isRunning(): boolean {
    return !!this.proc;
  }

  // The hold is over. swap: the session's process ends, and the next message
  // starts one as who.opening says; else the same session goes on. What
  // waited goes now.
  release(swap: boolean): void {
    if (!this.held) return;
    this.held = false;
    if (!swap) return this.afterTurn();
    this.leave();
    this.drain();
  }

  // The conversation goes on as another one (its kept id was changed, J-120):
  // the process ends, and the next message starts the one kept now.
  leave(): void {
    if (this.proc) this.left.add(this.proc);
    this.end();
    // The model's window is the same for the next one.
    const { window } = this.contextSize();
    this.size = window ? { tokens: 0, window } : null;
    this.set(`${this.who.key}.context`, this.size ? JSON.stringify(this.size) : null);
    this.changed();
  }

  // The id of the conversation that goes on; null: the next message starts one.
  private kept(): string | null {
    return this.get(`${this.who.key}.session`);
  }

  // It goes on no more: its process ends, and the next message starts another.
  private letGo(): void {
    const kept = this.kept();
    if (kept) this.who.day?.ended(kept);
    this.set(`${this.who.key}.session`, null);
    this.sessionNow = null;
    this.leave();
  }

  // Whether that conversation is of a day that is over (who.day).
  private dayOver(): boolean {
    const kept = this.kept();
    return !!kept && !!this.who.day?.over(kept);
  }

  // It ends with its day, and the next message starts another. What the window
  // shows of it stays, above a line that says where the new one begins. ahead:
  // the person's own words that go to the new one and are on the window already.
  private turnDay(ahead: number): void {
    this.letGo();
    // The app was opened since: nothing of that conversation is on the window.
    if (!this.log.some((e) => e.me || e.ev.type === 'text')) return;
    const ev: ChatEvent = { type: 'day' };
    this.record(ev);
    this.emit(`${this.who.events}.event`, ahead ? { ...ev, ahead } : ev);
  }

  // Looked at now and then (main.ts): the day turned with nobody talking, so
  // the window says so before the person writes. A turn under way, and what
  // waits for it, go on: the next message looks again.
  checkDay(): void {
    if (this.busy || this.delivering || this.starting || this.stopping || this.held || this.settling || this.inbox.length || this.tasks.length) return;
    if (this.dayOver()) this.turnDay(0);
  }

  // The day is over (하루 마무리): the idle process ends, and the next message
  // goes on with the same conversation. False when there was none.
  rest(): boolean {
    if (!this.proc) return false;
    this.end();
    this.changed();
    return true;
  }

  // Whether a turn of Royal's own is under way or being decided on (aside).
  inAside(): boolean {
    return this.held;
  }

  // How much of the conversation the model read in its last call, and its whole window when known.
  contextSize(): { tokens: number; window: number | null } {
    if (!this.size) {
      try {
        const k = JSON.parse(this.get(`${this.who.key}.context`) ?? 'null') as { tokens?: unknown; window?: unknown } | null;
        if (typeof k?.tokens === 'number') this.size = { tokens: k.tokens, window: typeof k.window === 'number' ? k.window : null };
      } catch {
        // unreadable: as if not known
      }
    }
    return this.size ?? { tokens: 0, window: null };
  }

  private onContext(ev: Extract<ChatEvent, { type: 'context' }>): void {
    const now = this.contextSize();
    if (ev.tokens !== undefined) {
      this.sizeModel = ev.model ?? null;
      this.size = { ...now, tokens: ev.tokens };
      if (!ev.call || ev.call !== this.lastCall) this.who.read?.(ev.tokens);
      this.lastCall = ev.call ?? null;
      return;
    }
    // A turn ended: its model's window (the turn may list others, a helper's).
    const window = (this.sizeModel && ev.windows?.[this.sizeModel]) || now.window;
    this.size = { ...now, window };
  }

  // Kept as a turn ends, for the next run of the app.
  private keepSize(): void {
    if (this.size) this.set(`${this.who.key}.context`, JSON.stringify(this.size));
  }

  // A message from elsewhere (a Slack tag, a board's side task): handed in when
  // no reply is under way (12-23 plan: after the reply under way ends), in the
  // order it came.
  receive(m: Inbound): void {
    this.inbox.push({ ...m, ...this.sentNow() });
    this.drain();
  }

  // A start again waiting for the reply to end (restartAfterTurn) goes first:
  // the message then goes to the new process.
  private drain(): void {
    if (this.delivering || this.busy || this.starting || this.stopping || this.restartAfterTurn || this.held || this.settling || !this.inbox.length) return;
    const next = this.inbox.shift()!;
    this.delivering = true;
    this.deliver(next.msg, next.from, next.shown, { sent: next.sent, during: next.during })
      .catch((e: unknown) => this.notice({ type: 'notice', text: `${next.from?.kind === 'board' ? '판이 넘긴 곁가지를' : next.from ? '슬랙에서 온 요청을' : '보낸 글을'} 넣지 못했습니다(${(e as Error).message}).` }))
      .finally(() => {
        this.delivering = false;
        this.drain();
      });
  }

  // Where the turn under way came from, for Royal's own tools (front.ts).
  turnNow(): TurnNow {
    return this.turn;
  }

  private async startProcess(folder: string, fresh = false): Promise<void> {
    const launch = await this.models.chatLaunch(this.who.key);
    const agent = this.agents().find((a) => a.id === launch.agent);
    if (!agent?.chatCommand || !agent.chatInput || !agent.readChat) throw new Error('this agent cannot hold a conversation without its own screen');
    // A front desk loads none of the agent's MCP servers, so they are not listed for it.
    const front = !!this.who.front;
    const royalTools = Object.keys(this.who.tools ?? {}).map((n) => `mcp__${OWN_SERVER}__${n}`);
    const chosen = front ? [] : this.chosenTools();
    const known = front ? [] : await this.knownTools(agent, folder);
    const place = (await this.who.place?.()) ?? null;
    const kept = (): string | undefined => (fresh ? undefined : (this.kept() ?? undefined));
    const command = (resume: string | undefined): Promise<Command> =>
      agent.chatCommand!({
        cwd: folder,
        modelArgs: launch.args,
        resume,
        compactAt: this.who.compactAt?.(),
        dirs: place?.dirs,
        ask: { mcpConfig: this.mcpConfig, tool: `mcp__${OWN_SERVER}__ask` },
        tools: { chosen, known },
        name: this.who.name,
        instructions: this.who.instructions?.(),
        front,
        royalTools,
        permissionMode: this.models.permissionMode(),
      });
    let resume = kept();
    let cmd = await command(resume);
    // 새 대화 was pressed while this was made ready: the one let go is not gone on with (12-29).
    if (resume !== kept()) cmd = await command((resume = kept()));
    // A new conversation is told them at its start; one that goes on, in its next message.
    this.untold = resume ? this.newsFor(resume) : [];
    this.telling = resume ? null : this.instructionLines();
    const env = { ...cmd.env, ...place?.env };
    const p = spawn(cmd.file, cmd.args, { cwd: cmd.cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
    this.proc = p;
    this.agent = agent;
    this.agentEnv = env;
    this.loaded = { chosen: new Set(chosen), leftOut: new Set(known.filter((n) => !chosen.includes(n))) };
    this.restartAfterTurn = false;
    p.stdin!.on('error', () => undefined);
    // Which MCP servers the conversation really has, names and states only.
    if (agent.chatToolsRequest) p.stdin!.write(agent.chatToolsRequest());
    // The agent's own complaints, kind only (the first words), never the conversation.
    p.stderr!.on('data', (c: Buffer) => {
      const first = c.toString('utf8').split('\n')[0]?.slice(0, 120);
      if (first) console.error(`[${this.who.tag}] agent: ${first}`);
    });
    eachLine(p.stdout!, (line) => {
      for (const ev of agent.readChat!(line).map((e) => this.shown(e))) {
        if (ev.type === 'tools') {
          this.onTools(folder, ev.tools);
          continue;
        }
        if (ev.type === 'control') {
          if (this.proc === p) this.onControl(ev);
          continue;
        }
        if (ev.type === 'context') {
          if (this.proc === p) this.onContext(ev);
          continue;
        }
        // A turn of Royal's own (aside): only that it ended is told, to whoever asked.
        if (this.asideDone && this.proc === p && ev.type !== 'tasks') {
          if (ev.type !== 'done') continue;
          const ok = ev.ok && !this.stopping;
          if (this.stopping) clearTimeout(this.stopping);
          this.stopping = null;
          this.hushing = false;
          this.busy = false;
          this.turned = true;
          this.keepSize();
          this.asideDone(ok);
          continue;
        }
        // Work that ended before this reply did may bring a turn still.
        if (ev.type === 'done' && this.proc === p && this.dueFrom) this.dueFrom = Date.now();
        // The stopped reply has ended: the process waits for the next message.
        if (ev.type === 'done' && this.stopping && this.proc === p) {
          clearTimeout(this.stopping);
          this.stopping = null;
          this.busy = false;
          this.turned = true;
          this.keepTold();
          const unread = this.settling;
          this.settle(false);
          this.stopped(ev.costUsd, this.hushing);
          this.hushing = false;
          this.afterTurn();
          if (unread) this.settleDone();
          continue;
        }
        if ((ev.type === 'tool' || ev.type === 'subCall') && this.proc === p) {
          const server = this.who.failed && this.agent?.serverOf?.(ev.name, this.chosenTools());
          if (server) this.calls.set(ev.id, server);
        }
        if (ev.type === 'toolResult' || ev.type === 'subResult') {
          const server = this.calls.get(ev.id);
          this.calls.delete(ev.id);
          if (server && ev.error) this.who.failed?.(server);
        }
        if (ev.type === 'subCall' || ev.type === 'subResult') continue;
        if (ev.type === 'tasks') {
          if (this.proc !== p) continue;
          if (this.tasks.some((t) => !ev.tasks.some((x) => x.id === t.id))) this.dueFrom = Date.now();
          this.tasks = ev.tasks;
          if (ev.tasks.length) this.hadTasks = true;
          this.keepTails();
          this.emit(`${this.who.events}.event`, ev);
          this.changed();
          continue;
        }
        // A command the session leaves running in the background, and where it writes (12-24).
        if (ev.type === 'toolResult' && ev.bg && this.proc === p) {
          this.outFiles.set(ev.bg.task, ev.bg.file);
          this.tailSoon(0);
        }
        if (ev.type === 'started') {
          if (ev.session && !this.left.has(p)) {
            this.set(`${this.who.key}.session`, ev.session);
            this.sessionNow = ev.session;
            this.who.day?.began(ev.session);
          }
          if (ev.commands.length) this.set(`${this.who.key}.commands`, JSON.stringify(ev.commands));
          this.model = ev.model;
          // A turn the session started itself (its background work ended): it
          // is replying. After a stop, it is stopped as it starts.
          if (!this.busy && this.turned && this.proc === p) {
            this.busy = true;
            this.own = true;
            if (this.settling) clearTimeout(this.settling.timer);
            if (this.hushed || this.settling) this.stopOwnTurn(p);
          }
          this.hadTasks = this.tasks.length > 0;
        }
        if (ev.type === 'tool' && this.proc === p) this.finishSoon(p, ev.id);
        if (ev.type === 'toolResult' && ev.id === this.toolNow) this.toolNow = null;
        if (ev.type === 'done') {
          this.busy = false;
          this.turned = true;
          if (this.proc === p) {
            this.keepSize();
            this.keepTold();
            this.settle(true);
          }
        }
        this.record(ev);
        this.emit(`${this.who.events}.event`, ev);
        if (ev.type === 'started' || ev.type === 'done') this.changed();
        if (ev.type === 'done' && this.proc === p) this.afterTurn();
      }
    });
    const gone = (code: number | string | null, signal: string | null = null, started = true): void => {
      if (this.proc !== p) return;
      const wasStopping = !!this.stopping;
      const aside = !!this.asideDone;
      const cut = this.busy;
      this.end();
      if (aside) return; // whoever asked was told (end), and says how the board goes on
      if (wasStopping) return void this.stopped();
      // A reply it cut short is over: a board that was not told would look as if
      // it worked on, with nothing running (12-27).
      if (cut) {
        const done: ChatEvent = { type: 'done', ok: false, costUsd: null, error: 'gone' };
        this.record(done);
        this.emit(`${this.who.events}.event`, done);
      }
      const text = started ? `대화 프로세스가 끝났습니다(${code ?? signal}). ${cut ? '하던 답은 끊겼습니다. ' : ''}다음 메시지에서 이어 갑니다.` : `대화 프로세스를 띄우지 못했습니다(${code}). 다음 메시지에서 다시 띄웁니다.`;
      if (cut || code) this.notice({ type: 'notice', text });
      this.changed();
      this.drain();
    };
    p.on('exit', (code, signal) => gone(code, signal));
    // It could not be started at all: its program is being replaced by a newer
    // one, say. Heard by nobody, that ended the core, and every board with it
    // (found 12-30, with a board a schedule opened).
    p.on('error', (e: NodeJS.ErrnoException) => {
      if (p.pid === undefined) gone(e.code ?? e.message, null, false);
      else console.error(`[${this.who.tag}] ${e.message.slice(0, 120)}`);
    });
  }

  // A model or effort level picked in the window's chip: kept for this
  // conversation, and put on the running process without starting it again,
  // now or after the reply under way. An agent that cannot change it while it
  // runs, or a change that does not hold, ends the process instead, and the
  // next message starts with the pick, going on with the same conversation.
  async setPick(pick: ModelPick): Promise<IrisState> {
    await this.models.setChatPick(this.who.key, pick);
    if (this.proc) {
      if (this.busy) this.pickAfterTurn = true;
      else this.applyPick();
    }
    this.changed();
    return this.state();
  }

  // Stops the reply under way and the work the session left running in the
  // background (12-22 user: 멈춤 stops all of it, J-93). The agent ends the
  // reply and its process waits for the next message, which goes on with the
  // same conversation; the turn the session then starts itself (the notice
  // that its work ended) is stopped as it starts. An agent that cannot, or a
  // reply that has not ended in STOP_WAIT, ends the process as before (and the
  // work with it). Questions waiting for the person are declined.
  stop(): IrisState {
    const p = this.proc;
    if (!p || this.stopping || this.held || (!this.busy && !this.tasks.length)) return this.state();
    if (this.tasks.length) {
      const agent = this.agent;
      const lines = this.tasks.map((t) => (agent ? this.control(agent, { kind: 'stopTask', task: t.id }) : null));
      if (lines.some((l) => !l)) {
        this.dropAsks('the reply was stopped');
        this.end();
        this.stopped();
        return this.state();
      }
      this.hushed = true;
      for (const l of lines) p.stdin!.write(l!);
    }
    if (!this.busy) {
      this.notice({ type: 'notice', text: '뒤에서 하던 일을 멈췄습니다. 다음 메시지에서 같은 대화로 이어 갑니다.' });
      this.changed();
      return this.state();
    }
    this.dropAsks('the reply was stopped');
    const line = this.agent ? this.control(this.agent, { kind: 'stop' }) : null;
    if (!line) {
      this.end();
      this.stopped();
      return this.state();
    }
    p.stdin!.write(line);
    this.stopping = setTimeout(() => {
      if (this.proc !== p || !this.stopping) return;
      this.end();
      this.stopped();
    }, STOP_WAIT);
    this.stopping.unref();
    this.changed();
    return this.state();
  }

  // Whether a stopped reply is still ending.
  isStopping(): boolean {
    return !!this.stopping;
  }

  // The work the session has running in the background now, each with what it
  // wrote last when the agent said where (a watch's last line, 12-24).
  liveTasks(): BgTask[] {
    return this.tasks.map((t) => (this.tails.has(t.id) ? { ...t, tail: this.tails.get(t.id)! } : t));
  }

  // The files of tasks that ended are let go; reading goes on while one with a file runs.
  private keepTails(): void {
    const live = new Set(this.tasks.map((t) => t.id));
    for (const id of live) this.seenTasks.add(id);
    for (const id of [...this.outFiles.keys()]) {
      if (this.seenTasks.has(id) && !live.has(id)) {
        this.outFiles.delete(id);
        this.tails.delete(id);
        this.seenTasks.delete(id);
      }
    }
    this.tailSoon(0);
  }

  // Reads each running task's last lines now and then, while one has a file;
  // the screen is told when one changes.
  private tailSoon(ms = TAIL_EVERY): void {
    if (this.tailTimer) return;
    const agent = this.agent;
    if (!agent?.taskTail || !this.tasks.some((t) => this.outFiles.has(t.id))) return;
    this.tailTimer = setTimeout(() => {
      this.tailTimer = null;
      let moved = false;
      for (const t of this.tasks) {
        const file = this.outFiles.get(t.id);
        if (!file) continue;
        const lines = agent.taskTail!({ task: t.id, file, session: this.sessionNow, env: this.agentEnv });
        if (!lines) continue;
        const before = this.tails.get(t.id);
        if (before && before.length === lines.length && before.every((l, i) => l === lines[i])) continue;
        this.tails.set(t.id, lines);
        moved = true;
      }
      if (moved) this.changed();
      this.tailSoon();
    }, ms);
    this.tailTimer.unref();
  }

  // A turn the session started itself after a stop: ended at once, without a
  // second note (the stop has said so).
  // Also a turn of Royal's own past its time (aside), which says nothing at all.
  private stopOwnTurn(p: ChildProcess): void {
    if (this.proc !== p) return;
    const line = this.agent ? this.control(this.agent, { kind: 'stop' }) : null;
    if (!line) {
      const aside = !!this.asideDone;
      this.end();
      if (!aside) this.stopped(null, true);
      return;
    }
    p.stdin!.write(line);
    this.hushing = true;
    this.stopping = setTimeout(() => {
      if (this.proc !== p || !this.stopping) return;
      const aside = !!this.asideDone;
      this.end();
      if (!aside) this.stopped(null, true);
    }, STOP_WAIT);
    this.stopping.unref();
  }

  // A reply ended by a stop: a 'done' the screens and boards know, and a note
  // (none for a turn of the session's own stopped after a stop, quiet).
  private stopped(costUsd: number | null = null, quiet = false): void {
    const done: ChatEvent = { type: 'done', ok: false, costUsd, error: 'stopped' };
    this.record(done);
    this.emit(`${this.who.events}.event`, done);
    if (!quiet) this.notice({ type: 'notice', text: '멈췄습니다. 다음 메시지에서 같은 대화로 이어 갑니다.' });
    this.changed();
    this.drain();
  }

  // What waits for a reply to end: a start again for a server left out, or
  // the pick; then a message from elsewhere that waited.
  private afterTurn(): void {
    if (this.restartAfterTurn) {
      this.end();
      this.changed();
    } else if (this.pickAfterTurn) this.applyPick();
    this.drain();
  }

  // The pick of the moment on the running process: its model, then its effort level.
  private applyPick(): void {
    this.pickAfterTurn = false;
    const p = this.proc;
    const agent = this.agent;
    if (!p || !agent) return;
    void this.models.chatPickNow(this.who.key).then(
      (pick) => {
        if (this.proc !== p) return;
        const lines = [this.control(agent, { kind: 'model', model: pick.model ?? null }), this.control(agent, { kind: 'effort', effort: pick.effort ?? null })];
        if (lines.some((l) => !l)) {
          this.end();
          this.changed();
          return;
        }
        for (const l of lines) p.stdin!.write(l!);
      },
      () => {
        if (this.proc !== p) return;
        this.end();
        this.changed();
      },
    );
  }

  // The line for a change to the running process, kept by id until it is answered.
  private control(agent: AgentPlugin, change: ChatControl): string | null {
    const id = String(this.nextChange++);
    const line = agent.chatControl?.(change, id) ?? null;
    if (line) this.changes.set(id, change);
    return line;
  }

  // The agent's answer to a change. A stop that did not hold ends the process
  // now; a model or effort level that did not hold, after the reply under way.
  private onControl(ev: Extract<ChatEvent, { type: 'control' }>): void {
    const change = this.changes.get(ev.id);
    if (!change) return;
    this.changes.delete(ev.id);
    if (ev.ok) return;
    console.error(`[${this.who.tag}] change not taken (${change.kind}): ${(ev.error ?? '').slice(0, 120)}`);
    // Background work that did not stop (it may have just ended by itself):
    // if it is still listed, the process ends, and the work with it.
    if (change.kind === 'stopTask') {
      if (!this.tasks.some((t) => t.id === change.task)) return;
      const replying = this.busy || !!this.stopping;
      this.end();
      if (replying) this.stopped();
      else this.changed();
      return;
    }
    if (change.kind === 'stop') {
      if (!this.stopping) return;
      const aside = !!this.asideDone;
      this.end();
      if (!aside) this.stopped();
    } else if (this.busy) this.restartAfterTurn = true;
    else {
      this.end();
      this.changed();
    }
  }

  // A new conversation: the old one stays in the agent's own list.
  reset(): IrisState {
    this.letGo();
    this.log = [];
    this.changed();
    return this.state();
  }

  // The app is closing: the conversation's process goes with it (the conversation can be resumed).
  shutdown(): void {
    this.end();
  }

  // The conversation is over for good (a board folded or done): its process,
  // approval socket and config file go. What the agent keeps of it stays there.
  close(): void {
    this.end();
    this.server.close();
    fs.rmSync(this.socket, { force: true });
    fs.rmSync(this.mcpConfig, { force: true });
  }

  // Whether a reply is under way.
  isBusy(): boolean {
    return this.busy;
  }

  // The servers that are the work folder's: not Royal's own, and not the
  // agent's own that a board has (boardServers, the browser), which are
  // neither chosen nor left out.
  private folderServers(agent: AgentPlugin | null, names: string[]): string[] {
    const own = agent?.boardServers ?? [];
    return names.filter((n) => n !== OWN_SERVER && !own.includes(n));
  }

  // The MCP servers the agent has in this folder, as last seen: by listMcp the
  // first time (it checks each server, a few seconds), then by each
  // conversation's own report. Royal's own tool is not one of them.
  private async knownTools(agent: AgentPlugin, folder: string): Promise<string[]> {
    const saved = this.get(`mcp.known:${folder}`);
    if (saved) {
      try {
        return this.folderServers(agent, JSON.parse(saved) as string[]);
      } catch {
        // read again below
      }
    }
    const listed = agent.listMcp ? (await agent.listMcp(folder).catch(() => [] as FoundTool[])).map((t) => t.name) : [];
    const names = [...new Set(this.folderServers(agent, listed))].sort();
    this.set(`mcp.known:${folder}`, JSON.stringify(names));
    return names;
  }

  // The conversation's own list of its MCP servers. The names add to what is
  // known for the folder, for the next start. A server neither chosen nor left
  // out (added since the last look) is left out from the next message on: the
  // process ends after the reply under way, and the next message goes on with
  // the same conversation with that server named.
  private onTools(folder: string, tools: FoundTool[]): void {
    if (this.who.front) return; // a front desk has Royal's server only
    const seen = tools.filter((t) => t.name !== OWN_SERVER);
    this.who.saw?.(folder, seen);
    const names = this.folderServers(this.agent, seen.map((t) => t.name));
    let known: string[] = [];
    try {
      known = JSON.parse(this.get(`mcp.known:${folder}`) ?? '[]') as string[];
    } catch {
      known = [];
    }
    this.set(`mcp.known:${folder}`, JSON.stringify([...new Set([...known, ...names])].sort()));
    const l = this.loaded;
    if (!l) return;
    const fresh = names.filter((n) => !l.chosen.has(n) && !l.leftOut.has(n));
    if (!fresh.length) return;
    const ev: ChatEvent = { type: 'notice', text: `고르지 않은 도구가 붙어 있어 다음 메시지부터 뺍니다: ${fresh.join(', ')}` };
    this.record(ev);
    this.emit(`${this.who.events}.event`, ev);
    if (this.busy) this.restartAfterTurn = true;
    else {
      this.end();
      this.changed();
    }
  }

  private end(): void {
    const p = this.proc;
    if (!p) return;
    this.proc = null;
    this.loaded = null;
    this.untold = [];
    this.telling = null;
    this.standing = false;
    this.restartAfterTurn = false;
    this.pickAfterTurn = false;
    if (this.stopping) clearTimeout(this.stopping);
    this.stopping = null;
    this.changes.clear();
    this.busy = false;
    this.turned = false;
    this.hushed = false;
    this.hushing = false;
    this.told = false;
    this.toolNow = null;
    this.calls.clear();
    this.hadTasks = false;
    this.dueFrom = 0;
    this.own = false;
    if (this.settling) clearTimeout(this.settling.timer);
    this.settling = null;
    // The background work ends with the process: the boards are told.
    if (this.tasks.length) {
      this.tasks = [];
      this.emit(`${this.who.events}.event`, { type: 'tasks', tasks: [] } satisfies ChatEvent);
    }
    if (this.tailTimer) clearTimeout(this.tailTimer);
    this.tailTimer = null;
    this.outFiles.clear();
    this.tails.clear();
    this.seenTasks.clear();
    this.dropAsks('the conversation was stopped');
    this.asideDone?.(false);
    p.stdin?.end();
    p.kill('SIGINT');
    setTimeout(() => {
      if (p.exitCode === null) p.kill('SIGKILL');
    }, 3000).unref();
  }

  // ---- Approvals and questions

  private onAsk(c: net.Socket): void {
    eachLine(c, (line) => {
      let msg: { token?: string; request?: Record<string, unknown>; call?: { name?: unknown; arguments?: unknown } };
      try {
        msg = JSON.parse(line);
      } catch {
        return void c.destroy();
      }
      if (msg.token !== this.token) return void c.destroy();
      if (msg.call) return void this.onCall(c, msg.call);
      if (!msg.request) return void c.destroy();
      const req = msg.request;
      const tool = String(req.tool_name ?? '');
      // A turn of Royal's own (aside) never asks the person.
      if (this.asideDone) return void c.end(jsonLine({ behavior: 'deny', message: 'This turn is for the note Royal asked for only: nothing else runs in it.' }));
      const input = (req.input ?? {}) as Record<string, unknown>;
      const id = this.nextAsk++;
      const ask: Ask =
        tool === 'AskUserQuestion' && Array.isArray(input.questions)
          ? { id, kind: 'question', tool, summary: '', questions: input.questions as Ask['questions'] }
          : { id, kind: 'permission', tool, summary: askSummary(tool, input) };
      this.asks.set(id, { ask, request: input, reply: (a) => c.end(jsonLine(a)) });
      c.on('close', () => {
        if (this.asks.delete(id)) this.changed();
      });
      this.emit(`${this.who.events}.ask`, ask);
      this.changed();
    });
    c.on('error', () => undefined);
  }

  // One of Royal's own tools (a board's or Iris's), called by the agent: the answer is text for it.
  private onCall(c: net.Socket, call: { name?: unknown; arguments?: unknown }): void {
    const run = typeof call.name === 'string' ? this.who.tools?.[call.name] : undefined;
    const args = call.arguments && typeof call.arguments === 'object' ? (call.arguments as Record<string, unknown>) : {};
    if (!run) return void c.end(jsonLine({ error: 'no such tool' }));
    Promise.resolve()
      .then(() => run(args))
      .then(
        (text) => c.end(jsonLine({ text })),
        (e: unknown) => c.end(jsonLine({ error: (e as Error).message })),
      );
  }

  // News on this conversation's screen that the agent does not see (a board's news on Iris's).
  notice(ev: ChatEvent): void {
    this.record(ev);
    this.emit(`${this.who.events}.event`, ev);
  }

  // The person's answer: allow or deny a call, or the chosen labels for each question.
  answer(id: number, allow: boolean, answers?: Record<string, string>, message?: string): IrisState {
    const a = this.asks.get(id);
    if (!a) throw new Error('no such question');
    this.asks.delete(id);
    if (!allow) a.reply({ behavior: 'deny', message: message || 'The person declined.' });
    else if (a.ask.kind === 'question') a.reply({ behavior: 'allow', updatedInput: { ...a.request, answers: answers ?? {} } });
    else a.reply({ behavior: 'allow', updatedInput: a.request });
    this.changed();
    return this.state();
  }

  private dropAsks(why: string): void {
    for (const a of this.asks.values()) a.reply({ behavior: 'deny', message: why });
    this.asks.clear();
  }
}

// One line about what a call would do, for the person to decide on.
function askSummary(tool: string, input: Record<string, unknown>): string {
  const s = (v: unknown): string => (typeof v === 'string' ? v : '');
  const line = s(input.command) || s(input.file_path) || s(input.notebook_path) || s(input.url) || s(input.pattern) || s(input.description) || s(input.prompt);
  return (line || JSON.stringify(input)).slice(0, 600);
}

// The class was the Iris conversation first; boards (판) use it too.
export { AgentChat as IrisChat };
