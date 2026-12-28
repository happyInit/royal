// Whether a tool the agent reaches through an MCP server is signed in, by the
// tool's own command (J-148, 12-28, the person: these tools belong with the
// other sign-ins, and 모두 로그인 opens them too). MCP's own sign-in is for
// servers reached over HTTP; one started as a program takes its credentials
// from what surrounds it (modelcontextprotocol.io/specification/2025-06-18/basic/authorization).
// Such a server starts and lists its tools while the tool is signed out, so
// the agent calls it connected; only the tool's own command can tell.
//
// The person writes two lines for a tool: one that tells by its exit code
// whether it is signed in (0: it is), and one that signs it in. They stay in
// this computer's app data. What the first prints goes nowhere: Royal reads
// its exit code and nothing else. The second runs in a terminal tab.
import { spawn } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { keyIn } from './ai/net';
import { quietLine } from './loginshell';

type Env = Record<string, string>;

export interface ToolCommands {
  check: string;
  login: string;
}

// What a tool's check said, and when. unknown: it gave no answer (why).
export interface ToolSaid {
  state: 'ok' | 'out' | 'unknown';
  why?: string;
  at: number;
}

const KEPT = 'logins.commands';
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

  commands(name: string): ToolCommands {
    const all = this.all();
    return Object.hasOwn(all, name) ? all[name]! : { check: '', login: '' };
  }

  // The person's two lines for a tool; both empty: it has none, as before.
  // What the line before said, or is about to say, counts no more.
  set(name: string, c: { check: unknown; login: unknown }): void {
    if (!this.chosen().includes(name)) throw new Error('고른 도구가 아닙니다');
    const next = { check: oneLine(c.check), login: oneLine(c.login) };
    const all = this.all();
    if (next.check || next.login) all[name] = next;
    else delete all[name];
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEPT, JSON.stringify(all));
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
  }

  private all(): Record<string, ToolCommands> {
    try {
      const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(KEPT) as unknown as { value: string } | undefined;
      return JSON.parse(r?.value ?? '{}') as Record<string, ToolCommands>;
    } catch {
      return {}; // unreadable: as if none were kept
    }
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
