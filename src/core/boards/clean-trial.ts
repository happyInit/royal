// The folder for trials in a board's folder (J-152 · J-160, 12-28 user via
// planning: "이게 일이 끝나면 무조건 그 해당 내용은 다 삭제하긴해야겠는데"). Copies
// made to try a thing out never pass for something that can be had again: they
// have changes, commits and remotes of their own, so what clean.ts deletes only
// when it is sure, it kept, and a board of many trials left all of them.
// So trials have a folder of their own, and when the board ends it goes whole:
// nothing in it is judged. Two things hold all the same.
// - What stands outside it stays as it was. What such a thing leans on in there
//   (the repository of a worktree, the objects a copy borrows, a remote, a
//   package's file) is not deleted: of a repository its git folder stays, and
//   the card says so. The first plan let go of what leaned on it, by writing to
//   the other copy, and a review lost work in four ways with it (12-28).
// - Commits in it that are on no remote are written to small files (git
//   bundle) first: a real change made in the wrong place. A file counts only
//   when what it builds on can be had, and what could not be saved is said.
// Which folder it is, Royal's own record says (folders.ts), and no mark in it:
// a session that empties the folder would take such a mark along.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type Answer, ask, each, entries, git, isDir, lines, real, text, within } from './clean-ask';
import { type Asker, bareUrl, gitFolders, leansOn, pathOf, ROYALS, ssh } from './clean-copies';
import { packAt } from './clean-packs';
import type { Cleaned } from './clean-said';

export interface Trial {
  // Its name in the board's folder.
  name: string;
  // It goes although something in it is in use: that was waited for long enough (boards.ts).
  force: boolean;
  // Where the files with its commits go.
  keep: string;
}

// (A word that is no path at all, or one through a file, is none.)
const there = (p: string): boolean => {
  try {
    return !!fs.lstatSync(p, { throwIfNoEntry: false });
  } catch {
    return false;
  }
};
const foldersOf = (dir: string): ReturnType<typeof gitFolders> => {
  try {
    return gitFolders(dir);
  } catch {
    // Not the person's to read.
    return null;
  }
};
// (A submodule's settings name its folder, and git stops where that is gone: here it is asked for commits alone.)
const inGit = (gitDir: string, args: string[], input?: string): Promise<Answer> => git('/', ['--git-dir', gitDir, '--work-tree', '/', ...args], { input });

// Lets a folder that goes be read and gone into.
export function openUp(dir: string): void {
  try {
    fs.accessSync(dir, fs.constants.R_OK | fs.constants.W_OK | fs.constants.X_OK);
  } catch {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // Gone, or not the person's.
    }
  }
}

// The folder itself, as the disk has its name: in the board's folder, real, and not a link. null: there is none.
export function trialAt(root: string, name: string): string | null {
  if (!name || path.basename(name) !== name || name === '.' || name === '..' || !isDir(path.join(root, name))) return null;
  const dir = real(path.join(root, name));
  return path.dirname(dir) === root ? dir : null;
}

// ---- What is in it

interface Inside {
  // The git folders in it: of copies, of those without a work tree, of submodules.
  gits: string[];
  // Worktrees in it of a repository that stands outside it.
  trees: { dir: string; own: string; common: string }[];
}
const PARTS = new Set(['objects', 'refs', 'logs', 'hooks', 'info', 'rr-cache', 'lfs', 'branches', 'reftable']);
// (By its parts alone: one git cannot read any more is one all the same.)
const isGit = (names: string[]): boolean => ['HEAD', 'objects', 'refs'].every((n) => names.includes(n));

// Goes through all of it, packages too: a repository may stand anywhere. A
// folder of the trial that is shut is opened, since it goes. Not into a disk mounted in it.
async function survey(top: string, trial: string, disks: string[] = []): Promise<Inside> {
  const out: Inside = { gits: [], trees: [] };
  const stack = [top];
  for (let n = 1; stack.length; n++) {
    // Now and then it listens: Royal may be gone (cleaner.ts).
    if (n % 1000 === 0) await new Promise(setImmediate);
    const dir = stack.pop()!;
    if (disks.includes(dir)) continue;
    if (within(dir, trial)) openUp(dir);
    const all = entries(dir);
    const own = isGit(all.map((e) => e.name));
    if (own) out.gits.push(dir);
    if (all.some((e) => e.name === '.git' && e.isFile())) {
      const g = foldersOf(dir);
      if (g && g.own !== g.common && !within(g.common, trial)) out.trees.push({ dir, ...g });
    }
    for (const e of all) if (e.isDirectory() && !(own && PARTS.has(e.name))) stack.push(path.join(dir, e.name));
  }
  return out;
}

// The disks mounted in it.
async function mounted(trial: string): Promise<string[]> {
  const says = await ask(fs.existsSync('/sbin/mount') ? '/sbin/mount' : 'mount', []);
  return lines(says.out).map((l) => / on (\/.*?)(?: type \S+)? \([^()]*\)$/.exec(l)?.[1] ?? '').filter((p) => p && within(p, trial));
}

// ---- What outside it leans on it

// What a project installs from a file or a folder there ("file:../trial/x.tgz").
const LISTS = /^(package(-lock)?\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-(lock|workspace)\.yaml|pyproject\.toml|uv\.lock|poetry\.lock|Pipfile(\.lock)?|[\w.-]*requirements[\w.-]*\.(txt|in)|go\.(mod|work)|Cargo\.toml)$/;
function sources(file: string, trial: string): string[] {
  const words = text(file);
  const name = `${path.basename(trial)}/`;
  if (!words.includes(name)) return [];
  // Between its quotes, where a name may have a space, or a word by itself.
  const named = [...words.matchAll(/"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'|[^\s"'`,;()<>]+/g)].map((m) => m[1] ?? m[2] ?? m[0]).filter((w) => w.includes(name));
  const paths = [...new Set(named)].flatMap((w) => {
    const p = w.replace(/^.*?(?:file|link|portal):(?:\/\/)?/i, '').replace(/#.*$/, '');
    try {
      return [p, decodeURI(p)];
    } catch {
      return [p];
    }
  });
  return [...new Set(paths.map((p) => real(path.resolve(path.dirname(file), p))))].filter((p) => p !== trial && within(p, trial) && there(p));
}

// What stands beside it in the board's folder leans on in it: by git, and by such lists.
// records: the git folders that are led to from there, a worktree's own too.
async function beside(root: string, trial: string): Promise<{ gits: string[]; whole: string[]; records: Set<string> }> {
  const out = { gits: [] as string[], whole: [] as string[], records: new Set<string>() };
  const copies: [string, string][] = [];
  // Among packages too: one may be a copy someone put there. The lists of packages are their own.
  const stack: [string, boolean][] = [[root, false]];
  for (let n = 1; stack.length; n++) {
    if (n % 1000 === 0) await new Promise(setImmediate);
    const [dir, inPack] = stack.pop()!;
    const list = entries(dir);
    const names = list.map((e) => e.name);
    const bare = !names.includes('.git') && isGit(names);
    const pack = inPack || (dir !== root && !names.includes('.git') && !bare && !!packAt(dir, names, root));
    const g = names.includes('.git') ? foldersOf(dir) : null;
    if (g || bare) copies.push([dir, g ? g.common : dir]);
    if (g) out.records.add(g.own);
    if (!pack) for (const name of names) if (LISTS.test(name)) out.whole.push(...sources(path.join(dir, name), trial));
    for (const e of list) if (e.isDirectory() && e.name !== '.git' && !(bare && PARTS.has(e.name)) && !(dir === root && (e.name === path.basename(trial) || ROYALS.includes(e.name)))) stack.push([path.join(dir, e.name), pack]);
  }
  await each(copies, async ([dir, common]) => void out.gits.push(...(await leansOn(dir, common)).filter((p) => within(p, trial))));
  return out;
}

// The repositories in it that one elsewhere is a worktree of, or whose git folder alone is in it.
async function elsewhere(gits: string[], trial: string): Promise<string[]> {
  const out: string[] = [];
  for (const g of gits) {
    const trees = path.join(g, 'worktrees');
    const at = entries(trees).map((e) => path.dirname(path.resolve(trees, e.name, text(path.join(trees, e.name, 'gitdir')).trim())));
    if (/^\s*worktree\s*=/im.test(text(path.join(g, 'config')))) at.push(path.resolve(g, (await inGit(g, ['config', 'core.worktree'])).out.trim()));
    if (at.some((p) => isDir(p) && !within(real(p), trial) && foldersOf(p)?.common === g)) out.push(g);
  }
  return out;
}

// What of it has to stay for these, and for what those lean on, and so on: of a repository its git folder.
async function needed(first: string[], gits: string[], trial: string): Promise<string[]> {
  const out = new Set<string>();
  for (const todo = [...new Set(first)]; todo.length; ) {
    const p = todo.pop()!;
    const own = isDir(p) ? foldersOf(p)?.common : undefined;
    // (By the path of a worktree in there: with the file that leads on.)
    if (own && fs.lstatSync(path.join(p, '.git')).isFile()) out.add(path.join(p, '.git'));
    const k = gits.find((g) => within(p, g)) ?? (own && within(own, trial) ? own : p);
    if (k === trial || out.has(k) || !there(k)) continue;
    out.add(k);
    if (gits.includes(k)) todo.push(...(await leansOn(path.basename(k) === '.git' ? path.dirname(k) : k, k)).filter((x) => within(x, trial)));
  }
  return [...out];
}

// ---- Commits that are nowhere else

// A remote as git has it, and where a push to it goes.
interface Remote {
  name: string;
  url: string;
  push: string;
}
// One that is no stand-in: an address, or a repository on this computer (its
// path). split: pushes go elsewhere, so what git last saw there may be of that place.
interface Far {
  name: string;
  url: string;
  path: string | null;
  split: boolean;
}
interface Own {
  // The git folder that is asked, and how the copy is called in the list.
  at: string;
  of: string;
  from: string;
  // How many commits, under which names (each with the commit it leads to), and
  // those that have none (a stash before the last, a worktree's).
  n: number;
  refs: [string, string][];
  loose: string[];
  // What its remote has.
  not: string[];
  // Its remote did not say so: it is as git last saw it.
  unsure: boolean;
}

// A trial's own stand-in for a remote: one without a work tree in there, or
// served by a program on this computer. A name that ssh leads elsewhere, a
// private network and a repository of the person's are none.
const HOST = /^[a-z0-9+-]+:\/\/(?:[^@/]*@)?(\[[^\]]*\]|[^:/]+)/i;
const LOCAL = /^(localhost|.*\.localhost|127(\.\d+){3}|0\.0\.0\.0|\[?::1?\]?)$/i;

const placeOf = (gitDir: string): string => (path.basename(gitDir) === '.git' ? path.dirname(gitDir) : gitDir);
async function remotesOf(gitDir: string): Promise<Remote[] | null> {
  const says = await inGit(gitDir, ['remote', '-v']);
  if (says.code) return null;
  const out = new Map<string, Remote>();
  for (const l of lines(says.out)) {
    const [, name = '', url = '', what = ''] = /^(\S+)\t(.+) \((fetch|push)\)/.exec(l) ?? [];
    if (what === 'fetch') out.set(name, { name, url, push: url });
    else if (what && out.has(name)) out.get(name)!.push = url;
  }
  return [...out.values()];
}
// One without a work tree of its own is worked in all the same, when it has worktrees.
const worked = (bare: string): boolean => entries(path.join(bare, 'worktrees')).length > 0;
// Those of a repository in there that are no stand-in. One that is a copy in
// there with a work tree leads on to its own.
function farOf(gitDir: string, trial: string, all: Map<string, Remote[] | null>, met = new Set<string>()): Far[] {
  const out: Far[] = [];
  met.add(gitDir);
  for (const { name, url, push } of all.get(gitDir) ?? []) {
    const p = pathOf(url, placeOf(gitDir));
    const split = push !== url;
    if (p === null) {
      if (!LOCAL.test(HOST.exec(url)?.[1] ?? ssh(url) ?? '')) out.push({ name, url, path: null, split });
    } else if (!within(p, trial)) out.push({ name, url: p, path: p, split });
    else {
      const at = placeOf(p);
      const g = isDir(at) ? (foldersOf(at)?.common ?? (all.has(p) && worked(p) ? p : undefined)) : undefined;
      if (g && !met.has(g)) out.push(...farOf(g, trial, all, met).map((f) => ({ ...f, name, split: f.split || split })));
    }
  }
  return out;
}

// Which of these commits and tags a remote has: asked all at once, and where
// the answer is no, by halves; each once in a run. null: it does not say.
type Had = (r: Far, names: string[]) => Promise<Set<string> | null>;
function had(has: Asker): Had {
  const known = new Map<string, Map<string, boolean>>();
  return async (r, names) => {
    const of = known.get(r.url) ?? new Map<string, boolean>();
    known.set(r.url, of);
    const halves = async (list: string[]): Promise<boolean> => {
      if (!list.length) return true;
      if (r.path !== null) {
        const says = await git(r.path, ['cat-file', '--batch-check'], { input: `${list.join('\n')}\n` });
        if (says.code) return false;
        lines(says.out).forEach((l, i) => of.set(list[i]!, !l.endsWith(' missing')));
        return true;
      }
      const said = await has(r.url, list);
      if (said === 'yes' || (said === 'no' && list.length === 1)) {
        for (const n of list) of.set(n, said === 'yes');
        return true;
      }
      const half = list.length >> 1;
      return said === 'no' && (await Promise.all([halves(list.slice(0, half)), halves(list.slice(half))])).every(Boolean);
    };
    const all = [...new Set(names)];
    return (await halves(all.filter((n) => !of.has(n)))) ? new Set(all.filter((n) => of.get(n))) : null;
  };
}

const HASH = /^[0-9a-f]{40,64}$/;
// The commit each of these leads to, where there is one. null: git does not say.
async function commits(gitDir: string, names: string[]): Promise<Map<string, string> | null> {
  const all = [...new Set(names)];
  if (!all.length) return new Map();
  const a = await inGit(gitDir, ['cat-file', '--batch-check=%(objectname)'], `${all.map((h) => `${h}^{commit}`).join('\n')}\n`);
  return a.code ? null : new Map(lines(a.out).map((l, i) => [all[i]!, l] as const).filter(([, l]) => HASH.test(l)));
}
const revs = (tips: string[], not: Iterable<string>): string => `${[...tips, ...[...not].map((n) => `^${n}`)].join('\n')}\n`;
// What these lead to that the others do not. null: git could not go through it.
async function beyond(gitDir: string, tips: string[], not: Iterable<string>, how: string[] = []): Promise<string[] | null> {
  if (!tips.length) return [];
  const a = await inGit(gitDir, ['rev-list', ...how, '--stdin'], revs(tips, not));
  return a.code ? null : lines(a.out);
}

// Where a name stood before, the last first: a stash before the last, a commit
// left without a branch or put right since.
// (Where git keeps its names in tables, it says so itself.)
const WAS_MAX = 5000;
const inTables = (gitDir: string): boolean => isDir(path.join(gitDir, 'reftable'));
async function was(gitDir: string, name: string): Promise<string[]> {
  const all = inTables(gitDir) ? lines((await inGit(gitDir, ['reflog', 'show', '--format=%H', name])).out) : lines(text(path.join(gitDir, 'logs', name))).map((l) => l.split(' ', 2)[1] ?? '').reverse();
  return [...new Set(all.filter((h) => HASH.test(h)))].slice(0, WAS_MAX);
}
// What HEAD stands on when it is on no branch.
async function loneHead(gitDir: string): Promise<string> {
  const says = !inTables(gitDir) ? text(path.join(gitDir, 'HEAD')).trim() : (await inGit(gitDir, ['symbolic-ref', '-q', 'HEAD'])).code ? (await inGit(gitDir, ['rev-parse', '-q', '--verify', 'HEAD'])).out.trim() : '';
  return HASH.test(says) ? says : '';
}

interface Read {
  at: string;
  of: string;
  far: Far[];
  // Its names, each with the commit it leads to.
  names: [string, string][];
  // What git last saw on each remote.
  seen: Map<string, string[]>;
  loose: string[];
  broken: boolean;
}
// What a repository in there has names for. null: nothing to save, for it is the trial's own.
async function readOne(at: string, of: string, far: Far[]): Promise<Read | string | null> {
  // Without a remote, or with a stand-in only: what is in it was made for the trial.
  if (!far.length) return null;
  const refs = await inGit(at, ['for-each-ref', '--format=%(refname) %(objectname)']);
  if (refs.code) return 'git could not read it';
  const all = lines(refs.out).map((l) => l.split(' ', 2) as [string, string]);
  const trees = entries(path.join(at, 'worktrees')).map((e) => path.join(at, 'worktrees', e.name));
  const stood = await was(at, 'refs/stash');
  for (const d of [at, ...trees]) stood.push(...(await was(d, 'HEAD')));
  for (const d of trees) stood.push(...[await loneHead(d)].filter(Boolean));
  const head = await loneHead(at);
  if (head) all.push(['HEAD', head]);
  const commit = await commits(at, [...all.map(([, h]) => h), ...stood]);
  if (!commit) return 'git could not read it';
  const leads = (h: string): string => commit.get(h) ?? '';
  const seen = new Map(far.map((r) => [r.name, all.filter(([n]) => n.startsWith(`refs/remotes/${r.name}/`)).map(([, h]) => leads(h)).filter(Boolean)]));
  const mine = all.filter(([n]) => !/^refs\/(remotes|prefetch|royal)\//.test(n));
  const names = mine.map(([n, h]) => [n, leads(h)] as [string, string]).filter(([, h]) => h);
  return { at, of, far, names, seen, loose: [...new Set(stood.map(leads))].filter((h) => h && !names.some(([, x]) => x === h)), broken: mine.some(([n, h]) => n.startsWith('refs/heads/') && !commit.has(h)) };
}

// The newest commit of a line of work a remote has: what it has, it has with all before it.
async function newest(at: string, tip: string, not: Set<string>, r: Far, ask1: Had): Promise<string | null> {
  const line = (await beyond(at, [tip], not, ['--first-parent'])) ?? [];
  let [low, high] = [0, line.length];
  while (low < high) {
    const m = (low + high) >> 1;
    const yes = await ask1(r, [line[m]!]);
    if (!yes) return null;
    if (yes.size) high = m;
    else low = m + 1;
  }
  return line[low] ?? null;
}
const TIPS_MAX = 20;

// What of a repository is on no remote of it. What git last saw there may have
// come from a stand-in (a push goes by another address), so it is asked for.
async function ownOf(x: Read, ask1: Had): Promise<Own | string | null> {
  const not = new Set<string>();
  const odd: Far[] = [];
  let unsure = false;
  for (const r of x.far) {
    const seen = x.seen.get(r.name)!;
    const yes = await ask1(r, seen);
    unsure ||= !yes;
    for (const h of yes ?? (r.split ? [] : seen)) not.add(h);
    if (yes && (!seen.length || yes.size < new Set(seen).size)) odd.push(r);
  }
  const tips = [...new Set([...x.names.map(([, h]) => h), ...x.loose])];
  const more = async (): Promise<Set<string> | null> => {
    const list = await beyond(x.at, tips, not);
    return list && new Set(list);
  };
  let mine = await more();
  if (!mine) return 'git could not go through its commits';
  // A tag may be the remote's own, and so may all of it when git keeps nothing it saw there.
  for (const r of x.far) {
    const asks = x.names.filter(([n, h]) => mine!.has(h) && (odd.includes(r) || !/^(refs\/(heads\/|stash$)|HEAD$)/.test(n))).map(([, h]) => h);
    for (const h of (await ask1(r, asks)) ?? []) not.add(h);
  }
  for (const r of odd) {
    for (const h of tips.filter((h) => mine!.has(h) && !not.has(h)).slice(0, TIPS_MAX)) {
      const at = await newest(x.at, h, not, r, ask1);
      if (at) not.add(at);
    }
  }
  mine = await more();
  if (!mine) return 'git could not go through its commits';
  return mine.size ? { at: x.at, of: x.of, from: bareUrl(x.far[0]!.url), n: mine.size, refs: x.names.filter(([, h]) => mine!.has(h)), loose: x.loose.filter((h) => mine!.has(h)), not: [...not], unsure } : null;
}

// Files of commits are small, or they are no change made by hand.
const KEEP_MAX = 20 << 20;
const KEEP_ALL = 200 << 20;
const LOST = 'not-kept.txt';
const FILE = '.bundle';
const files = (keep: string): string[] => entries(keep).map((e) => e.name).filter((n) => n.endsWith(FILE));
// How many files there are, and how many repositories could not be saved, over
// all runs. now: those of this one, which say so themselves where no file could be written.
export function keptIn(keep: string, now: Map<string, string>): { kept?: number; lost?: number; keep?: string; unnamed?: string[] } {
  const named = new Set(lines(text(path.join(keep, LOST))).map((l) => l.split('\t')[0]!));
  const unnamed = [...now].filter(([n]) => !named.has(n)).map(([n, why]) => `${n}: ${why}`);
  const [kept, lost] = [files(keep).length, named.size + unnamed.length];
  return kept || lost ? { kept, lost, keep, ...(unnamed.length ? { unnamed: unnamed.slice(0, 50) } : {}) } : {};
}

// Where names can be given to commits that have none, without a word written to
// a repository outside: one made for it, that borrows its objects.
async function forNames(x: Own, desk: string): Promise<string> {
  const must = async (a: Promise<Answer>): Promise<void> => {
    const { code, says } = await a;
    if (code) throw new Error(says);
  };
  fs.mkdirSync(desk, { recursive: true, mode: 0o700 });
  const at = fs.mkdtempSync(path.join(desk, 'names-'));
  await must(git('/', ['init', '-q', '--bare', '--template=', `--object-format=${(x.refs[0]?.[1] ?? x.loose[0]!).length > 40 ? 'sha256' : 'sha1'}`, at]));
  fs.mkdirSync(path.join(at, 'objects', 'info'), { recursive: true });
  fs.writeFileSync(path.join(at, 'objects', 'info', 'alternates'), `${path.join(x.at, 'objects')}\n`);
  if (there(path.join(x.at, 'shallow'))) fs.copyFileSync(path.join(x.at, 'shallow'), path.join(at, 'shallow'));
  for (const [name, h] of x.refs) await must(inGit(at, ['update-ref', '--no-deref', name, h]));
  return at;
}

// Writes one down. Says why not, or gives the name of its file (had: it was
// there; part: what of it is not in it). later: it could not be written now,
// and may be once there is room.
async function save(x: Own, trial: string, keep: string, desk: string): Promise<{ file: string; had?: true; part?: string } | { why: string; later?: true }> {
  // The same commits in another copy, on the same ground, or saved by a run that was cut off.
  const key = createHash('sha256').update([...x.loose, ...x.refs.map((r) => r.join(' ')), ...x.not.map((n) => `^${n}`)].sort().join('\n')).digest('hex').slice(0, 10);
  const same = files(keep).find((n) => n.endsWith(`-${key}${FILE}`));
  if (same) return { file: same, had: true };
  const later = { why: 'the file could not be written', later: true } as const;
  const now = path.join(keep, '.new');
  // In the copy itself, when it goes and all of it is its own.
  const itself = within(x.at, trial) && !['refs', 'packed-refs', 'objects', 'logs'].some((n) => fs.lstatSync(path.join(x.at, n), { throwIfNoEntry: false })?.isSymbolicLink());
  let at = x.at;
  try {
    if (!itself && (x.loose.length || !within(x.at, trial))) at = await forNames(x, desk);
    if (x.loose.length && (await inGit(at, ['update-ref', '--stdin'], x.loose.map((h, i) => `update refs/royal/${i + 1} ${h}\n`).join(''))).code) return later;
    let names = [...x.refs.map(([n]) => n), ...x.loose.map((_, i) => `refs/royal/${i + 1}`)];
    const sizeOf = async (): Promise<number> => {
      const a = await inGit(at, ['rev-list', '--disk-usage', '--objects', '--stdin'], revs(names, x.not));
      return a.code ? NaN : Number(a.out);
    };
    let size = await sizeOf();
    let part: string | undefined;
    // The tags may be the remote's own, when it does not say: without them, then.
    if (size > KEEP_MAX && x.unsure && names.some((n) => n.startsWith('refs/tags/')) && names.some((n) => !n.startsWith('refs/tags/'))) {
      names = names.filter((n) => !n.startsWith('refs/tags/'));
      size = await sizeOf();
      part = 'its tags are too big';
    }
    if (Number.isNaN(size)) return { why: 'git could not go through its commits' };
    if (size > KEEP_MAX) return { why: 'too big' };
    if (size + files(keep).reduce((n, f) => n + (fs.lstatSync(path.join(keep, f), { throwIfNoEntry: false })?.size ?? 0), 0) > KEEP_ALL) return { why: 'too many' };
    // What git-lfs keeps beside the commits is in no file of them.
    if (within(x.at, trial) && entries(path.join(x.at, 'lfs', 'objects')).length) part ??= 'its large files (git-lfs) are not in it';
    fs.mkdirSync(keep, { recursive: true, mode: 0o700 });
    for (const f of [now, `${now}.lock`]) fs.rmSync(f, { force: true });
    if ((await inGit(at, ['bundle', 'create', '-q', now, '--stdin'], revs(names, x.not))).code) return later;
    // All of its names are in it. (git bundle verify goes by the copy itself: what the file builds on is there, whoever else has it.)
    const heads = new Set(lines((await inGit(at, ['bundle', 'list-heads', now])).out).map((l) => l.slice(l.indexOf(' ') + 1)));
    if (!heads.size || names.some((n) => !heads.has(n))) return later;
    const file = `${path.basename(x.of).replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 60)}-${key}${FILE}`;
    fs.renameSync(now, path.join(keep, file));
    return { file, part };
  } catch {
    return later;
  } finally {
    try {
      fs.rmSync(now, { force: true });
    } catch {
      // Its folder may not be written to.
    }
    if (at !== x.at) fs.rmSync(at, { recursive: true, force: true });
  }
}

// ---- The run

// What clean.ts does for it.
export interface Hands {
  // Whether something in there is in use, by a look that new.
  busy: (p: string) => Promise<boolean>;
  // Takes one away for good, and deletes what was taken: whether all is gone.
  take: (p: string) => void;
  empty: () => Promise<boolean>;
  // A folder elsewhere for what it needs meanwhile.
  desk: string;
}

// What a run did: what stays and why (repositories, and how many things in
// all), whether all else is gone, and what could not be saved. waits: nothing
// of it went, or not all, and it is to be tried again.
export interface Did {
  left: Cleaned['left'];
  stays: number;
  whole: boolean;
  lost: Map<string, string>;
  waits?: NonNullable<Cleaned['trial']>['why'];
}

// Takes all out of a folder but what stays, which is not touched.
function allBut(dir: string, stays: string[], take: (p: string) => void): void {
  // (Something else may have come in its place.)
  if (!isDir(dir) || real(dir) !== dir) return;
  for (const e of entries(dir)) {
    const p = path.join(dir, e.name);
    if (stays.some((s) => within(p, s))) continue;
    if (stays.some((s) => within(s, p))) allBut(p, stays, take);
    else take(p);
  }
}

// A repository outside keeps a word of each worktree it had in there, and takes
// its branch for in use by it. git takes that word away itself after a while
// ("eventually be removed automatically", git-worktree), and is asked to now
// when nothing is in it that was not saved (holds), and it is not one that
// another worktree was made to share since (git worktree repair writes its place anew).
const alike = (a: string, b: string): boolean => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();
async function forget(trees: Inside['trees'], holds: Set<string>): Promise<void> {
  const wrote = (p: string): number => fs.statSync(p, { throwIfNoEntry: false })?.mtimeMs ?? NaN;
  for (const t of trees) {
    const place = path.dirname(path.resolve(t.own, text(path.join(t.own, 'gitdir')).trim()));
    const asMade = Math.abs(wrote(path.join(t.own, 'gitdir')) - wrote(path.join(t.own, 'commondir'))) < 100;
    if (!asMade || holds.has(t.dir) || !alike(place, t.dir) || there(place) || there(t.dir)) continue;
    await git('/', ['--git-dir', t.common, 'worktree', 'remove', '--force', '--force', place]);
  }
}

// Empties the folder for trials. While something in it is in use nothing goes.
// Its commits are written down first; where there is no room for that, after
// all else in it has gone: a full disk is what it is emptied for. Where they
// cannot be written even then, their repositories wait, but for a day (force).
export async function clearTrial(trial: string, root: string, o: Trial, has: Asker, hands: Hands, list?: string): Promise<Did> {
  const lost = new Map<string, string>();
  const waits = (why: Did['waits']): Did => ({ left: [], stays: 0, whole: true, lost: new Map(), waits: why });
  const disks = await mounted(trial);
  if (!o.force && disks.length) return waits('disk');
  if (!o.force && (await hands.busy(trial))) return waits('use');
  const inside = await survey(trial, trial, disks);
  const by = await beside(root, trial);
  const afar = await elsewhere(inside.gits, trial);
  const near = await needed(by.gits, inside.gits, trial);
  const repos = [...new Set([...near, ...(await needed(afar, inside.gits, trial))])];
  const stays = [...new Set([...repos, ...by.whole, ...disks])];

  // Its commits, by what git and the remotes say of them. What stays keeps its own.
  const name = (p: string): string => path.relative(root, placeOf(p));
  // The submodules of a worktree of another repository are in that one's record of it, and go with the record.
  const under = new Map<string, Inside['trees'][number]>();
  for (const t of inside.trees) for (const g of (await survey(path.join(t.own, 'modules'), trial)).gits) under.set(g, t);
  const called = (g: string): string => (under.has(g) ? path.join(name(under.get(g)!.dir), path.relative(path.join(under.get(g)!.own, 'modules'), g)) : name(g));
  const all = new Map<string, Remote[] | null>();
  await each([...inside.gits, ...under.keys()], async (g) => void all.set(g, await remotesOf(g)));
  const stands = new Set([...all].flatMap(([g, rs]) => (rs ?? []).flatMap((r) => [r.url, r.push].map((u) => pathOf(u, placeOf(g))))));
  // A worktree's record stays while something in it is not saved.
  const holds = new Set<string>(inside.trees.filter((t) => by.records.has(t.own)).map((t) => t.dir));
  const loses = (g: string, why: string): void => {
    lost.set(called(g), why);
    if (under.has(g)) holds.add(under.get(g)!.dir);
  };
  const reads: Read[] = [];
  await each([...all.keys()].filter((g) => !stays.some((s) => within(g, s))), async (g) => {
    // One without a work tree that another has for its remote: a stand-in, and what is in it was pushed there.
    if (placeOf(g) === g && stands.has(g) && !worked(g)) return;
    const x = all.get(g) ? await readOne(g, called(g), farOf(g, trial, all)) : 'git could not read it';
    if (typeof x === 'string') loses(g, x);
    else if (x) reads.push(x);
    if (x && typeof x !== 'string' && x.broken) loses(g, 'a branch of it leads nowhere');
  });
  const ask1 = had(has);
  // One question an address for all its copies.
  const by1 = new Map<string, { r: Far; names: string[] }>();
  for (const x of reads) for (const r of x.far) by1.set(r.url, { r, names: [...(by1.get(r.url)?.names ?? []), ...x.seen.get(r.name)!] });
  await each([...by1.values()], async ({ r, names }) => void (await ask1(r, names)));
  const own: Own[] = [];
  await each(reads, async (x) => {
    const mine = await ownOf(x, ask1);
    if (typeof mine === 'string') loses(x.at, mine);
    else if (mine) own.push(mine);
  });
  // Of a worktree of another repository only what it stands on, or stood on, by
  // itself: a branch, and a branch's past, are that repository's.
  const ofTree = new Map<Own, string>();
  await each(inside.trees, async (t) => {
    const kept = await commits(t.common, lines((await inGit(t.common, ['for-each-ref', '--format=%(objectname)'])).out));
    const head = await loneHead(t.own);
    // (Some names are a worktree's own: refs/worktree, refs/bisect.)
    const named = lines((await inGit(t.own, ['for-each-ref', '--format=%(objectname)', 'refs/worktree', 'refs/bisect', 'refs/rewritten'])).out);
    const stood = kept && (await commits(t.common, [...(head ? [head] : []), ...named, ...(await was(t.own, 'HEAD'))]));
    const only = stood?.size ? await inGit(t.common, ['rev-list', '--single-worktree', ...stood.values(), '--not', '--all', '--reflog']) : null;
    if (!stood || only?.code) {
      lost.set(name(t.dir), 'git could not go through its commits');
      holds.add(t.dir);
      return;
    }
    const mine = new Set(lines(only?.out ?? ''));
    if (!mine.size) return;
    const x: Own = { at: t.common, of: name(t.dir), from: t.common, n: mine.size, refs: mine.has(head) ? [['HEAD', head]] : [], loose: [...stood.values()].filter((h) => h !== head && mine.has(h)), not: [...kept!.values()], unsure: false };
    own.push(x);
    ofTree.set(x, t.dir);
  });
  const treeOf = (x: Own): string | undefined => ofTree.get(x) ?? under.get(x.at)?.dir;

  const said = (x: Own, word: string): void => {
    try {
      if (list) fs.appendFileSync(list, `${[x.of, x.from, `${x.n} commits of its own, ${word}`].join('\t')}\n`);
    } catch {
      // No room for a line: the files say it too.
    }
  };
  let late: Own[] = [];
  const made = new Map<string, string | undefined>();
  // What an earlier run could not save, or not all of.
  const told = new Map(lines(text(path.join(o.keep, LOST))).map((l) => l.split('\t', 2) as [string, string]));
  const saves = async (these: Own[], last: boolean): Promise<void> => {
    late = [];
    for (const x of these) {
      let s = await save(x, trial, o.keep, hands.desk);
      // A name git takes for another one: by its commits alone, then.
      if ('why' in s && s.later && x.refs.length) {
        const again = await save({ ...x, refs: [], loose: [...new Set([...x.loose, ...x.refs.map(([, h]) => h)])] }, trial, o.keep, hands.desk);
        if ('file' in again) s = again;
      }
      if ('file' in s) {
        // One that was there has what it had when it was written, by this run or by one that waited or was cut off.
        if (s.had) s.part = made.get(s.file) ?? /^saved, but (.*)$/.exec(told.get(x.of) ?? '')?.[1];
        // (Of an earlier run, it is in the list.)
        if (!s.had || made.has(s.file)) said(x, `kept in ${s.file}${s.part ? `, but ${s.part}` : ''}${x.unsure ? ' (its remote did not say whether it has what they build on)' : ''}`);
        if (!s.had) made.set(s.file, s.part);
        if (s.part) lost.set(x.of, `saved, but ${s.part}`);
      } else if (s.later && !last) late.push(x);
      else {
        lost.set(x.of, s.why);
        if (treeOf(x)) holds.add(treeOf(x)!);
        said(x, `not kept: ${s.why}`);
      }
    }
  };
  // Those that could not be saved, by name: before they go, or as soon as there
  // is room. What an earlier run said of one that was here still is said anew.
  const here = new Set([...[...all.keys()].map(called), ...inside.trees.map((t) => name(t.dir))]);
  const names = (): void => {
    const file = path.join(o.keep, LOST);
    const had = text(file);
    const now = [...lines(had).filter((l) => !here.has(l.split('\t')[0]!)), ...[...lost].map((l) => l.join('\t'))].map((l) => `${l}\n`).join('');
    if (now === had) return;
    try {
      fs.mkdirSync(o.keep, { recursive: true, mode: 0o700 });
      fs.writeFileSync(`${file}.new`, now);
      fs.renameSync(`${file}.new`, file);
    } catch {
      // Not there: the run says it (clean.ts).
    }
  };
  await saves(own.sort((a, b) => a.of.localeCompare(b.of)), false);
  names();
  // The last moment: someone may have come to it meanwhile.
  if (!o.force && (await hands.busy(trial))) return waits('use');
  // Takes away all but these, and then what git keeps of the worktrees that went: at once, for the deleting may take long and be cut off.
  const but = async (keeps: string[]): Promise<boolean> => {
    if (keeps.length) allBut(trial, keeps, hands.take);
    else hands.take(trial);
    const wait = new Set([...holds, ...late.map(treeOf).filter((d) => d !== undefined)]);
    await forget(inside.trees, wait);
    const gone = await hands.empty();
    await forget(inside.trees, wait);
    return gone;
  };
  // (Of a worktree the file that leads to its repository: should this end here, the next run finds it by that.)
  const reading = async (): Promise<string[]> => [...(await needed(late.map((x) => x.at).filter((p) => within(p, trial)), inside.gits, trial)), ...late.map(treeOf).filter((d) => d !== undefined).map((d) => path.join(d, '.git'))];
  let whole = await but([...stays, ...(await reading())]);
  if (late.length) {
    const those = late;
    await saves(those, o.force);
    names();
    whole = await but([...stays, ...(await reading())]);
    if (late.length) return { ...waits('room'), whole, lost };
  }
  const why = (p: string): Cleaned['left'][number]['why'] => (near.includes(p) ? 'leaned' : 'worktrees');
  return { left: repos.filter(there).map((p) => ({ path: name(p), why: why(p) })), stays: stays.filter(there).length, whole, lost };
}

// What the disk that holds a folder has free, in bytes.
export const freeAt = (dir: string): number => {
  const s = fs.statfsSync(dir);
  return s.bavail * s.bsize;
};
