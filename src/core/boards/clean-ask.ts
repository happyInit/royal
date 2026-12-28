// The commands the cleaning of a board's folder (clean.ts) asks, and its few
// words for files and paths.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

// How long one question may take; no answer keeps the thing. LONG: what goes through all the files of a big folder.
const ASK_WAIT = 60_000;
export const LONG = 30 * 60_000;
const AT_ONCE = 6;

export interface Answer {
  code: number;
  out: string;
  // What it said besides its answer.
  says: string;
}
// So many commands run at a time, whoever asks: the person's work goes on beside them.
let running = 0;
const waiting: (() => void)[] = [];
export async function ask(file: string, args: string[], o: { env?: NodeJS.ProcessEnv; cwd?: string; wait?: number; input?: string } = {}): Promise<Answer> {
  if (running < AT_ONCE) running++;
  else await new Promise<void>((r) => waiting.push(r));
  return new Promise((resolve) => {
    const end = (a: Answer): void => {
      const next = waiting.shift();
      if (next) next();
      else running--;
      resolve(a);
    };
    try {
      const p = execFile(file, args, { env: o.env ?? process.env, cwd: o.cwd, timeout: o.wait ?? ASK_WAIT, maxBuffer: 256 << 20, encoding: 'utf8' }, (err, out, says) => end({ code: !err ? 0 : typeof err.code === 'number' && !err.killed ? err.code : -1, out, says }));
      p.stdin?.on('error', () => undefined);
      p.stdin?.end(o.input ?? '');
    } catch (e) {
      // It could not be started (more words than a command takes).
      end({ code: -1, out: '', says: (e as Error).message });
    }
  });
}

// What git is asked with: no variable that points it at another repository
// (GIT_DIR and its like), and no question to the person.
export const gitEnv = (keep = /^$/): NodeJS.ProcessEnv => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') || keep.test(k))), GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' });

// git, reading only: it writes no index, starts no watcher, goes to no remote,
// and takes no commit for another (git replace). What it knows of a file's
// time and size it compares in full, whatever the copy's settings say.
const READING = { ...gitEnv(), GIT_OPTIONAL_LOCKS: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_ALLOW_PROTOCOL: '' };
export const git = (dir: string, args: string[], o: { input?: string; wait?: number } = {}): Promise<Answer> => ask('git', ['-c', 'core.fsmonitor=false', '-c', 'core.trustctime=true', '-c', 'core.checkStat=default', '-C', dir, ...args], { ...o, env: READING });

export const lines = (s: string): string[] => s.split('\n').filter(Boolean);
export const within = (p: string, dir: string): boolean => p === dir || p.startsWith(dir + path.sep);
// A path as the disk has it: no links, and each name in its own letters (a Mac
// takes another case, or a letter written in parts, for the same name).
export const real = (p: string): string => {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};
export const isDir = (p: string): boolean => {
  try {
    return fs.lstatSync(p).isDirectory();
  } catch {
    return false;
  }
};
export const entries = (dir: string): fs.Dirent[] => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};
export const text = (file: string): string => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
};

export async function each<T>(list: T[], work: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, list.length) }, async () => {
      while (i < list.length) await work(list[i++]!);
    }),
  );
}
