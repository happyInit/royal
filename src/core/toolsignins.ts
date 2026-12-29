// Whether a tool the agent reaches through an MCP server is signed in, by the
// tool's own command (J-148, 12-28, the person: these tools belong with the
// other sign-ins, and 모두 로그인 opens them too). MCP's own sign-in is for
// servers reached over HTTP; one started as a program takes its credentials
// from what surrounds it (modelcontextprotocol.io/specification/2025-06-18/basic/authorization).
// Such a server starts and lists its tools while the tool is signed out, so
// the agent calls it connected; only the tool's own command can tell.
//
// A tool has two lines: one that tells by its exit code whether it is signed in
// (0: it is), and one that signs it in. Royal finds them in the words of the
// tool's own program where it can (J-166, toolprogram.ts), and those the person
// writes come first. They stay in this computer's app data. What the first
// prints goes nowhere: Royal reads its exit code and nothing else. The second
// runs in a terminal tab, and only when the person presses for it.
//
// A tool with no such line (one reached over HTTP, whose key is kept elsewhere)
// is as the last conversation said it was (J-167): each says so as it starts,
// and that is kept, with when.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { keyIn } from './ai/net';
import { quietLine } from './loginshell';
import { endHelp, type Found, findCommands, programFile } from './toolprogram';
import type { FoundTool, ToolCommands } from './types';

type Env = Record<string, string>;
type Lines = Pick<ToolCommands, 'check' | 'login'>;

// What the last conversation in the work folder said of a tool, and when.
export interface ToolSeen {
  state: FoundTool['state'];
  at: string;
}
interface SeenTools {
  at: string;
  tools: Record<string, ToolSeen & { program?: string }>;
}
// What the tool's program had, as it was then (stamp); no lines: it has not
// both. late: how many times its help did not come; it is asked again until
// LATE (one that takes no --help starts as the server it is, each time).
type FoundLines = Partial<Found> & { program: string; stamp: string; late?: number };
const LATE = 2;

// What a tool's check said, and when. unknown: it gave no answer (why).
export interface ToolSaid {
  state: 'ok' | 'out' | 'unknown';
  why?: string;
  at: number;
}

const KEPT = 'logins.commands';
// By the work folder: the agent's tools are the folder's.
const SEEN = 'logins.seen';
const FOUND = 'logins.found';
const LONGEST = 1000;
// A check that has not ended by then gives no answer (a check of this gives a
// shorter time from the shell: ROYAL_CHECK_MS).
const LIMIT = Number(process.env.ROYAL_CHECK_MS) || 15_000;
// Opening the list again soon does not ask again, but for a tool that is out:
// the person may have signed it in meanwhile. A check that has the computer
// ask for its password would do so each time, one that hangs would hold the
// list each time. (ROYAL_FRESH_MS: a shorter moment, for a check of this.)
const FRESH = Number(process.env.ROYAL_FRESH_MS) || 60_000;
// Whatever it said this moment is not asked twice for one thing that happened.
const JUST_NOW = 1000;
// The shell's own exit codes for a command it did not run.
const NOT_RUN: Record<number, string> = { 126: '명령을 실행할 수 없음', 127: '명령을 찾지 못함' };
const CUT = '명령이 도중에 멈춤';

// A check under way: from says when it began among all that was asked, stop
// ends it with all it started.
interface Asking {
  from: number;
  said: Promise<ToolSaid>;
  stop: () => void;
}

export class ToolSignIns {
  private readonly said = new Map<string, ToolSaid>();
  private readonly asking = new Map<string, Asking>();
  // When a call that failed last had a tool asked.
  private readonly failedAt = new Map<string, number>();
  private readonly finding = new Map<string, Promise<void>>();
  private turn = 0;

  constructor(
    private readonly db: DatabaseSync,
    private readonly env: () => Promise<Env>,
    // Where both lines run: a tool may be set up for one folder only.
    private readonly folder: () => string,
    private readonly chosen: () => string[],
    // A tool turned out signed in or out with nobody looking: the screen reads its row again.
    private readonly changed: (name: string) => void,
  ) {}

  // The two lines used for a tool: the person's, else those Royal found.
  commands(name: string): ToolCommands {
    const own = this.all();
    const found = this.foundOf(name);
    if (Object.hasOwn(own, name)) return { ...own[name]!, by: 'person', ...(found ? { found } : {}) };
    return found ? { ...found, by: 'royal', found } : { check: '', login: '' };
  }

  // The person's two lines for a tool. Those Royal found, saved as they are, stay
  // Royal's (they follow the tool's program); both empty: none is used, and with
  // none found it is as if nothing was ever written.
  // What the line before said, or is about to say, counts no more.
  set(name: string, c: { check: unknown; login: unknown }): void {
    if (!this.chosen().includes(name)) throw new Error('고른 도구가 아닙니다');
    const next = { check: oneLine(c.check), login: oneLine(c.login) };
    const found = this.foundOf(name);
    const all = this.all();
    if (found ? next.check !== found.check || next.login !== found.login : next.check || next.login) all[name] = next;
    else delete all[name];
    this.keep(KEPT, all);
    this.forget(name);
  }

  // ---- What the conversations say of the tools (J-167), and their programs (J-166)

  // A conversation in this folder says, as it starts, how each of its tools is.
  // One still connecting stays as it was seen before.
  saw(folder: string, tools: FoundTool[]): void {
    const at = new Date().toISOString();
    const had = this.seenIn(folder)?.tools ?? {};
    const now: SeenTools = { at, tools: {} };
    for (const t of tools) now.tools[t.name] = { ...(t.state === 'pending' && had[t.name] ? { state: had[t.name]!.state, at: had[t.name]!.at } : { state: t.state, at }), ...(t.program && plain(t.program, folder) ? { program: t.program } : {}) };
    this.keep(`${SEEN}:${folder}`, now);
    for (const name of this.chosen()) if (now.tools[name]?.state !== had[name]?.state) this.changed(name);
    this.look();
  }

  // null: no conversation in the work folder has said anything yet; 'gone': the last one had no such tool.
  seen(name: string): ToolSeen | 'gone' | null {
    const s = this.seenIn(this.where());
    return s && (Object.hasOwn(s.tools, name) ? s.tools[name]! : 'gone');
  }

  // The work folder; null: it cannot be read now (what is kept of it is not known then).
  private where(): string | null {
    try {
      return this.folder();
    } catch {
      return null;
    }
  }

  // Looks for the two lines of the chosen tools in their programs' words: once
  // for each, and again when the program was changed since.
  look(): void {
    for (const name of this.chosen()) {
      if (this.finding.has(name)) continue;
      const f = this.find(name)
        .catch((e: unknown) => console.error(`[tools] ${(e as Error).message.slice(0, 120)}`))
        .finally(() => this.finding.delete(name));
      this.finding.set(name, f);
    }
  }

  private async find(name: string): Promise<void> {
    const folder = this.where();
    if (!folder) return;
    const tool = this.seenIn(folder)?.tools[name];
    // Turned off in the agent: nothing of it is started.
    if (tool?.state === 'off') return;
    const program = tool?.program;
    const env = program ? await this.env() : {};
    const at = program ? programFile(program, env, folder) : null;
    const had = this.foundIn(folder)[name];
    if (had?.stamp === at?.stamp && !(had?.late && had.late < LATE)) return;
    const lines = at && (await findCommands(program!, at.file, env, folder));
    const before = JSON.stringify(this.commands(name));
    const all = this.foundIn(folder);
    if (!at) delete all[name];
    // What an earlier one of the same program had is used meanwhile.
    else if (lines === 'late') all[name] = { ...(had?.program === program ? had : {}), program: program!, stamp: at.stamp, late: (had?.stamp === at.stamp ? (had.late ?? 0) : 0) + 1 };
    else all[name] = { program: program!, stamp: at.stamp, ...(lines ?? {}) };
    this.keep(`${FOUND}:${folder}`, all);
    if (JSON.stringify(this.commands(name)) === before) return;
    this.forget(name);
    this.changed(name);
  }

  private foundOf(name: string): Found | null {
    const at = this.where();
    const f = this.foundIn(at)[name];
    return f?.check && f.login && this.seenIn(at)?.tools[name]?.state !== 'off' ? { check: f.check, login: f.login } : null;
  }

  private foundIn(folder: string | null): Record<string, FoundLines> {
    return (folder && this.read<Record<string, FoundLines>>(`${FOUND}:${folder}`)) || {};
  }

  private seenIn(folder: string | null): SeenTools | null {
    const s = folder ? this.read<SeenTools>(`${SEEN}:${folder}`) : null;
    return s?.tools ? s : null;
  }

  // What a check said, or is about to say, counts no more.
  private forget(name: string): void {
    this.asking.get(name)?.stop();
    this.asking.delete(name);
    this.said.delete(name);
  }

  // Whether the tool is signed in; null: it has no check. again: something
  // happened that may have changed it, so an answer from before is not taken.
  async check(name: string, again = false): Promise<ToolSaid | null> {
    if (!this.commands(name).check) return null;
    const had = this.said.get(name);
    if (!again && had && Date.now() - had.at < (had.state === 'out' ? JUST_NOW : FRESH)) return had;
    const from = ++this.turn;
    for (let u = this.asking.get(name); u; u = this.asking.get(name)) {
      if (!again || u.from > from) return u.said;
      await u.said;
    }
    const line = this.commands(name).check;
    return line ? this.ask(name, line) : null;
  }

  // A board's call to this tool ended in an error: it may be signed out. Asked
  // once a minute at most, so a tool that fails call after call is not.
  async failed(name: string): Promise<void> {
    if (!this.commands(name).check || Date.now() - (this.failedAt.get(name) ?? 0) < FRESH) return;
    this.failedAt.set(name, Date.now());
    const had = this.said.get(name)?.state;
    if ((await this.check(name, true))?.state !== had) this.changed(name);
  }

  shutdown(): void {
    for (const u of this.asking.values()) u.stop();
    endHelp();
  }

  private all(): Record<string, Lines> {
    return this.read<Record<string, Lines>>(KEPT) ?? {};
  }

  // null: nothing kept there, or nothing that can be read.
  private read<T>(key: string): T | null {
    try {
      const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as unknown as { value: string } | undefined;
      return JSON.parse(r?.value ?? 'null') as T | null;
    } catch {
      return null;
    }
  }

  private keep(key: string, value: unknown): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  private ask(name: string, line: string): Promise<ToolSaid> {
    const { said, stop } = runCheck(line, this.folder, this.env);
    const u: Asking = {
      from: ++this.turn,
      stop,
      said: said.then((s) => {
        // One whose line was changed meanwhile has nothing to say about the tool.
        if (this.asking.get(name) === u) {
          this.asking.delete(name);
          this.said.set(name, s);
        }
        return s;
      }),
    };
    this.asking.set(name, u);
    return u.said;
  }
}

// A program's name, or a path where there is one: a line with more in it (which
// may hold a key) is none, and is not kept.
function plain(program: string, folder: string): boolean {
  if (/^[\w@.+-]+$/.test(program)) return true;
  return program.includes('/') && !/[\p{Cc}]/u.test(program) && fs.existsSync(path.resolve(folder, program));
}

// Runs a check once. It always gives an answer: one that cannot start, is cut
// off or takes too long says so, whether or not its program can be stopped.
function runCheck(line: string, folder: () => string, env: () => Promise<Env>): { said: Promise<ToolSaid>; stop: () => void } {
  let group = 0;
  let over = false;
  let timer: NodeJS.Timeout | undefined;
  let answer: (s: ToolSaid) => void = () => undefined;
  const said = new Promise<ToolSaid>((r) => (answer = r));
  const end = (state: ToolSaid['state'], why?: string): void => {
    over = true;
    clearTimeout(timer);
    answer({ state, why, at: Date.now() });
  };
  const cut = (why: string): void => {
    if (group) stopGroup(group);
    end('unknown', why);
  };
  void (async () => {
    try {
      const vars = await env();
      if (over) return;
      const { file, args } = quietLine(line);
      // In a group of its own, with no terminal: it cannot wait for something to
      // be typed, and one that takes too long ends with all it started.
      const p = spawn(file, args, { cwd: folder(), env: vars, stdio: 'ignore', detached: true });
      group = p.pid ?? 0;
      timer = setTimeout(() => cut(`${Math.round(LIMIT / 1000)}초 안에 답이 없음`), LIMIT);
      p.on('error', () => end('unknown', NOT_RUN[126]));
      p.on('exit', (code) => {
        group = 0;
        // A shell gives 128 and the signal's number for a command a signal ended.
        if (code === null || (code > 128 && code < 160)) end('unknown', CUT);
        else if (NOT_RUN[code]) end('unknown', NOT_RUN[code]);
        else end(code === 0 ? 'ok' : 'out');
      });
    } catch {
      end('unknown', NOT_RUN[126]); // the folder cannot be read
    }
  })();
  return { said, stop: () => cut(CUT) };
}

function stopGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // It ended meanwhile, or is not ours to stop.
  }
}

// A key given in the line itself: to an option, a variable or a header whose
// name ends in what it is. One that only says where a key is kept
// (--token-file, a file's place, $TOKEN) is no key.
const SECRET = String.raw`(?:pass(?:word|wd|phrase)|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)`;
const GIVEN = [
  new RegExp(String.raw`(?:^|\s)--?[\w-]*${SECRET}(?:=|\s+)["']?([^\s"']+)`, 'gi'),
  new RegExp(String.raw`(?:^|[\s;&|("'])\w*${SECRET}=["']?([^\s"';&|)]+)`, 'gi'),
  /\bauthorization:\s*(?:\w+\s+)?([^\s"']+)/gi,
];
const CURL_USER = /\bcurl\b[^|;&]*\s(?:-u|--user)[=\s]*["']?[^\s:"']+:([^\s"']+)/gi;
const ELSEWHERE = /^(?:[$`<>|&~./-]|(?:true|false|none|prompt|stdin|keychain)$)/i;
// What a variable or another command gives is not in the line.
const HELD = /\$(?:\w+|\{\w+\}|\([^)]*\))/g;

function holdsKey(line: string): boolean {
  const written = (re: RegExp, least: number): boolean => [...line.matchAll(re)].some((m) => m[1]!.length >= least && !ELSEWHERE.test(m[1]!));
  // A short word after such a name is as likely a setting as a key.
  return keyIn(line.replace(HELD, '')) || GIVEN.some((re) => written(re, 6)) || written(CURL_USER, 1);
}

// A command as the person wrote it: one line, and no key in it (Royal keeps none).
function oneLine(v: unknown): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length > LONGEST) throw new Error('명령이 너무 깁니다');
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s)) throw new Error('명령은 한 줄로 적습니다');
  if (holdsKey(s)) throw new Error('키나 토큰은 적지 않습니다. 그 도구가 가진 것을 쓰게 하세요');
  return s;
}
