// The two commands of a tool, from the words of its own program (J-166, 12-29,
// the person: Royal finds out by itself what is signed out, and one press on
// 모두 로그인 signs it in, with nothing to write down first). The program is the
// one the agent starts for the tool in every conversation, so nothing new is
// trusted. It is asked for its help, and one that lists both `login` and
// `whoami` among its commands is checked and signed in with those. The help of
// a command is not asked for: a program that takes `login --help` for `login`
// would sign in.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

type Env = Record<string, string>;

// Programs that run others: their commands are not the tool's.
const LAUNCHERS = new Set([
  'node', 'nodejs', 'npx', 'npm', 'pnpm', 'pnpx', 'yarn', 'bun', 'bunx', 'deno', 'tsx', 'ts-node',
  'python', 'python3', 'uv', 'uvx', 'pip', 'pipx', 'conda', 'docker', 'podman', 'nerdctl',
  'sh', 'bash', 'zsh', 'fish', 'env', 'sudo', 'ssh', 'java', 'ruby', 'php', 'perl', 'go', 'cargo', 'dotnet', 'osascript', 'cmd', 'pwsh', 'powershell',
]);
// Help that has not come by then is not waited for (a check gives a shorter time
// from the shell). A program run for the first time since it was put here can
// take seconds: the system looks it over first.
const LIMIT = Number(process.env.ROYAL_HELP_MS) || 10_000;
const MOST = 200_000;

export interface Found {
  check: string;
  login: string;
}

// The program's file, and what tells that it was changed since; null: it is not
// here, or it runs others.
export function programFile(program: string, env: Env, folder: string): { file: string; stamp: string } | null {
  if (LAUNCHERS.has(path.basename(program).toLowerCase().replace(/\.(exe|cmd)$/, ''))) return null;
  const places = program.includes('/') ? [path.resolve(folder, program)] : (env.PATH ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, program));
  for (const file of places) {
    try {
      fs.accessSync(file, fs.constants.X_OK);
      const s = fs.statSync(file);
      if (s.isFile()) return { file, stamp: `${fs.realpathSync(file)} ${s.size} ${Math.round(s.mtimeMs)}` };
    } catch {
      // Not in this one.
    }
  }
  return null;
}

// Asks the program for its help and reads its two commands from it; null: it
// has not both; 'late': it gave none in time, or could not be started.
export async function findCommands(program: string, file: string, env: Env, folder: string): Promise<Found | null | 'late'> {
  const said = await helpOf(file, env, folder);
  if (!said) return 'late';
  const help = said.text.replace(/\x1b\[[0-9;]*m/g, '');
  const name = path.basename(program).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // A line of its own for the command: set in, or after the program's name.
  const lists = (word: string): boolean => new RegExp(String.raw`^(?:[ \t]+|[ \t]*(?:\$[ \t]+)?${name}[ \t]+)${word}(?=[ \t,:|]|\r?$)`, 'm').test(help);
  // One that failed (it is being put in place, say) has not said that it has none.
  if (!lists('login') || !lists('whoami')) return said.code === 0 ? null : 'late';
  const line = /^[\w@%+=:,./-]+$/.test(program) ? program : `'${program.replace(/'/g, `'\\''`)}'`;
  return { check: `${line} whoami`, login: `${line} login` };
}

// With no terminal, in a group of its own: one that waits, or serves instead of
// answering, is ended with all it started.
const asking = new Set<number>();
function helpOf(file: string, env: Env, cwd: string): Promise<{ text: string; code: number | null } | null> {
  return new Promise((resolve) => {
    let out = '';
    let over = false;
    const end = (said: { text: string; code: number | null } | null): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      if (p.pid) asking.delete(p.pid);
      resolve(said);
    };
    const p = spawn(file, ['--help'], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    if (p.pid) asking.add(p.pid);
    const timer = setTimeout(() => {
      if (p.pid) stop(p.pid);
      end(null);
    }, LIMIT);
    for (const s of [p.stdout, p.stderr]) s.setEncoding('utf8').on('data', (c: string) => (out.length < MOST ? (out += c) : 0));
    p.on('error', () => end(null));
    p.on('close', (code) => end({ text: out, code }));
  });
}

function stop(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // It ended meanwhile.
  }
}

// Royal closes: a program asked for its help and not answered yet goes with it.
export function endHelp(): void {
  for (const pid of asking) stop(pid);
}
