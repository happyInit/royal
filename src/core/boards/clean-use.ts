// What is in use in a board's folder, so that it stays (clean.ts). Programs are
// left to run, the board's own too: whom else one serves (a virtual machine, a
// database, what the person started in an editor's terminal) is not seen from here.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { ask, entries, lines, real, within } from './clean-ask';

// Every path in the folder that a program of the person's has in use: a file it
// has open, the folder it runs in, or what it was told to run or to work on
// (node app/server.js: what that needs is read once and closed, or read later).
// The commands of the cleaning itself do not count.
export async function inUse(dir: string, root: string): Promise<string[]> {
  // It is in /usr/sbin on a Mac, which a login shell's PATH may leave out.
  const env = { ...process.env, PATH: `${process.env.PATH ?? ''}:/usr/sbin:/sbin`, LC_ALL: 'en_US.UTF-8' };
  const open = await ask('lsof', ['-nP', '-w', '-u', String(process.getuid?.() ?? ''), '-FpRfn'], { env });
  const ps = await ask('ps', ['-xwwo', 'pid=,ppid=,command='], { env });
  // 1: it could not read all it looked at, as a rule for some program.
  if ((open.code !== 0 && open.code !== 1) || !open.out.includes('\nn') || ps.code) throw new Error('the system did not say what is in use');
  const used = new Set<string>();
  const cwd = new Map<string, string>();
  const files: [string, string][] = [];
  const parents: [id: string, parent: string][] = [];
  let [pid, fd] = ['', ''];
  for (const l of lines(open.out)) {
    if (l.startsWith('p')) pid = l.slice(1);
    else if (l.startsWith('R')) parents.push([pid, l.slice(1)]);
    else if (l.startsWith('f')) fd = l.slice(1);
    else if (l.startsWith('n/')) {
      const name = plain(l.slice(1));
      files.push([pid, name]);
      if (fd === 'cwd') cwd.set(pid, name);
    }
  }
  const programs = lines(ps.out).map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m !== null);
  // (One it ran may be over by the time ps is asked.)
  for (const [, id, parent] of programs) parents.push([id!, parent!]);
  const own = new Set([String(process.pid)]);
  for (let n = 0; n !== own.size; ) {
    n = own.size;
    for (const [id, parent] of parents) if (own.has(parent)) own.add(id);
  }
  for (const [id, name] of files) if (!own.has(id)) used.add(name);
  const told = reader(dir, root);
  for (const [, id, , command] of programs) if (!own.has(id!)) for (const p of told(command!, cwd.get(id!) ?? '')) used.add(p);
  return [...used].filter((p) => within(p, root));
}

// What a Mac's disk takes for the same name: another case, a letter whole or in parts.
const same = (s: string): string => (process.platform === 'darwin' ? s.normalize('NFC').toLowerCase() : s);
// Where a name may begin and end among other words: --dir=r, r:/app, r,ro, "r",
// -Cr, "in r.", in a language that writes on after a name (r에서), and before a
// line break, which ps writes as \012. A letter, a digit, - or _ goes on with a
// name, and so does a point before one of them.
const FIRST = /[a-z0-9_-]*/iy;
const START = /(?<![a-z0-9_.-])(?=\S)|(?<=(?:^|\s)-[a-z])(?=\S)/gi;
const ends = (words: string, i: number): boolean => !/^\.?[a-z0-9_-]/i.test(words.slice(i, i + 2)) || (i > 0 && words[i - 1]! > '\x7f');

// Reads the paths in the folder that a program's words name, each as far as it
// is there. The words are held against the names that are in it, so that a name
// may have spaces, and thousands of words (a task given whole to an agent) cost little.
function reader(dir: string, root: string): (command: string, cwd: string) => Set<string> {
  // The names in a folder, by their first word.
  const known = new Map<string, Map<string, [string, string][]>>();
  const names = (at: string): Map<string, [string, string][]> => {
    let all = known.get(at);
    if (!all) {
      known.set(at, (all = new Map()));
      // No other folder of the person's is opened: the system may ask them about it.
      const here = within(at, path.dirname(root)) ? ['.', '..', ...entries(at).map((e) => e.name)] : [];
      for (const name of here.map((n): [string, string] => [same(n), n]).sort((a, b) => b[0].length - a[0].length)) {
        const word = first(name[0], 0);
        all.set(word, [...(all.get(word) ?? []), name]);
      }
    }
    return all;
  };
  // Each step of it, and where it leads: one may be a link.
  const read = (from: string, words: string, i: number, out: Set<string>): void => {
    for (let p = from; ; ) {
      out.add(p);
      while (words[i] === '/') i++;
      const hit = names(p).get(first(words, i))?.find(([n]) => words.startsWith(n, i) && ends(words, i + n.length));
      if (!hit) return;
      out.add(path.join(p, hit[1]));
      p = real(path.join(p, hit[1]));
      i += hit[0].length;
    }
  };
  return (command, cwd) => {
    const words = same(command);
    const out = new Set<string>();
    // The folder's own path, wherever it stands in them: whole, from the home folder (~/..), or from where the program runs.
    for (const top of new Set([dir, root, path.relative(real(os.homedir()), root), cwd && !within(cwd, root) ? path.relative(cwd, root) : root].map(same)))
      for (let i = words.indexOf(top); i >= 0; i = words.indexOf(top, i + 1)) if (ends(words, i + top.length) && (top.startsWith('/') || !/[a-z0-9_-]/i.test(words[i - 1] ?? ' '))) read(root, words, i + top.length, out);
    if (within(cwd, root)) for (const m of words.matchAll(START)) read(cwd, words, m.index, out);
    return out;
  };
}
const first = (words: string, i: number): string => {
  FIRST.lastIndex = i;
  return FIRST.exec(words)![0];
};

// lsof writes what it does not print as \x.. (each byte of a name in another
// script), \t and the like, or ^A; a backslash as two. What looks like ^A may be the name's own.
const SPELT: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
function plain(s: string): string {
  const name = s.replace(/\\(\\|[bfnrt])|(?:\\x[0-9a-f]{2})+/g, (all, c?: string) => (c ? (SPELT[c] ?? c) : Buffer.from(all.replace(/\\x/g, ''), 'hex').toString('utf8')));
  return name.includes('^') && !fs.existsSync(name) ? name.replace(/\^([@-_])/g, (_, c: string) => String.fromCharCode(c.charCodeAt(0) - 64)) : name;
}
