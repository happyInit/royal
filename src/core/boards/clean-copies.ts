// The copies of repositories in a board's folder (clean.ts): which of them hold
// nothing that is not elsewhere too. One goes only when all of this is seen:
// 1. each file in it is as git keeps it, or is a package (clean-packs.ts);
// 2. its git folder holds only what git itself puts in a copy;
// 3. every commit and tag it has a name for, or made, is had again from its
//    remote just before it is deleted (askRemotes).
// What is not accounted for keeps it. The first plan was the other way round,
// a list of reasons to stay, and each reason not thought of was work lost: a
// commit left on no branch, a remote that was a folder of the same trial, a
// rebase under way (12-26, a review that tried to lose work).
import * as dns from 'node:dns/promises';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { ask, each, entries, git, gitEnv, isDir, lines, real, text, within } from './clean-ask';
import { type Pack, packAt, touched } from './clean-packs';
import { ASIDE, GONE, TRIAL_GONE, type Why } from './clean-said';

export interface Copy {
  dir: string;
  why: Why | null;
  packs: Pack[];
  // The git folder it shares with its worktrees; own is false for a worktree of another one.
  git: string;
  own: boolean;
  // Repositories it needs while it stays: a path in each.
  leans: string[];
  // Where git last knew its worktrees.
  trees: string[];
  // Every commit and tag its remote has to have, by git's names for them: a hash of all that is in them.
  names: string[];
  // For the list of what went: where it stood, its branches and the commits no
  // name leads to, each with its hash. And who has it all: an address, or the
  // repository it is a worktree of.
  at: string;
  from: string;
  // It has gone (clean.ts).
  gone?: true;
}

export interface Found {
  packs: Pack[];
  repos: string[];
  // Repositories without a work tree.
  bare: string[];
}

export const ROYALS = [ASIDE, GONE, TRIAL_GONE];
// What the Finder leaves in a folder it has shown.
export const FINDER = '.DS_Store';

// Walks a folder once: where its packages are, and where its repositories
// begin. It goes into neither, and follows no link. asIs: the folder itself is
// no package, though it looks like one. trial: the folder for trials, by its
// name at the top, which goes whole (clean-trial.ts).
async function look(top: string, root: string, asIs: boolean, found: Found, trial: string | null): Promise<void> {
  const stack = [top];
  for (let n = 1; stack.length; n++) {
    // Now and then it listens: Royal may be gone (cleaner.ts).
    if (n % 1000 === 0) await new Promise(setImmediate);
    const dir = stack.pop()!;
    const list = entries(dir);
    const names = list.map((e) => e.name);
    if (names.includes('.git')) found.repos.push(dir);
    else if (['HEAD', 'objects', 'refs'].every((n) => names.includes(n))) found.bare.push(dir);
    else {
      const p = dir === root || (asIs && dir === top) ? null : packAt(dir, names, root);
      if (p) found.packs.push(p);
      else for (const e of list) if (e.isDirectory() && !(dir === root && (ROYALS.includes(e.name) || e.name === trial))) stack.push(path.join(dir, e.name));
    }
  }
}

// Finds in a folder what it holds, and hands over each folder of packages as
// soon as it is seen what in it is as it was installed (touched). What someone
// worked in stays, and is walked too: a repository in it may need another one.
export async function find(top: string, root: string, goes: (p: Pack) => Promise<void>, trial: string | null = null): Promise<Omit<Found, 'packs'>> {
  const found: Found = { packs: [], repos: [], bare: [] };
  for (let tops = [top], asIs = false; tops.length; asIs = true) {
    const packs: Pack[] = [];
    for (const t of tops) await look(t, root, asIs, { ...found, packs }, trial);
    tops = [];
    await each(packs, async (p) => {
      const stays = await touched(p);
      if (stays) await goes(stays.length ? { ...p, part: true } : p);
      tops.push(...(stays ?? ['.']).map((x) => path.join(p.dir, x)));
    });
  }
  return found;
}

// ---- One copy

interface GitFolders {
  // Its own git folder, and the one it shares with its worktrees: the same but for a worktree.
  own: string;
  common: string;
}
// Read from the files themselves: what a copy leans on has to be known when git does not answer too.
export function gitFolders(dir: string): GitFolders | null {
  const at = path.join(dir, '.git');
  const to = fs.lstatSync(at, { throwIfNoEntry: false })?.isFile() ? /^gitdir: (.+)$/m.exec(text(at))?.[1] : '.git';
  const own = to && real(path.resolve(dir, to));
  if (!own || !isDir(own)) return null;
  const common = text(path.join(own, 'commondir')).trim();
  return { own, common: common ? real(path.resolve(own, common)) : own };
}

// The repositories whose objects one borrows (a copy made with --shared or
// --reference), and those its submodules borrow.
function borrows(gitDir: string): string[] {
  const objects = path.join(gitDir, 'objects');
  const inside = (dir: string): string[] => entries(dir).filter((e) => e.isDirectory()).flatMap((e) => (isDir(path.join(dir, e.name, 'objects')) ? borrows(path.join(dir, e.name)) : inside(path.join(dir, e.name))));
  return [...lines(text(path.join(objects, 'info', 'alternates'))).map((l) => real(path.resolve(objects, l))), ...inside(path.join(gitDir, 'modules'))];
}

// What a copy needs while it stays: a git folder that is not in it (or the
// parts of one, by links), the objects it borrows, and its remotes on this computer.
export const leansOn = async (dir: string, common: string): Promise<string[]> => [
  ...(within(common, dir) ? entries(common).filter((e) => e.isSymbolicLink()).map((e) => real(path.join(common, e.name))) : [common]),
  ...borrows(common),
  ...(await remotes(dir)).map((u) => pathOf(u, dir)).filter((p) => p !== null),
];

// What git itself puts in the git folder of a copy at rest. Anything else (a
// rebase or a merge under way, patches, what git-lfs or a key keeps there) is
// in this copy alone, and so is a hook that is no sample, or words written for
// a branch (git branch --edit-description, in its settings).
const GITS = /^(HEAD|ORIG_HEAD|FETCH_HEAD|COMMIT_EDITMSG|config|config\.worktree|description|index|packed-refs|shallow|gc\.log|objects|refs|logs|info|hooks|branches|modules|worktrees|reftable|commondir|gitdir|fsmonitor--daemon(\.ipc)?|\.DS_Store)$/;
const more = (dir: string, known: RegExp): boolean => entries(dir).some((e) => !known.test(e.name));
const onlyHere = (g: GitFolders): boolean =>
  more(g.own, GITS) || more(path.join(g.own, 'info'), /^(exclude|attributes|sparse-checkout|refs|\.DS_Store)$/) || more(path.join(g.own, 'hooks'), /\.sample$|^\.DS_Store$/) || /^\s*description\s*=/im.test(text(path.join(g.own, 'config'))) || (g.own !== g.common && entries(path.join(g.own, 'refs')).length > 0);

// Whether a file is in it that neither git keeps nor was told of (the packages):
// git says nothing of another repository in a folder it keeps, nor of a folder
// no one may read, which throws here.
function strays(dir: string, files: string[], told: string[]): boolean {
  // git and the disk may write one name in two ways (a letter whole, or in parts).
  const as = (name: string): string => name.normalize('NFC');
  const known = new Set(files.map(as));
  const seen = new Set(['.git', ...told.map(as)]);
  const stack = [''];
  while (stack.length) {
    const at = stack.pop()!;
    for (const e of fs.readdirSync(path.join(dir, at), { withFileTypes: true })) {
      const p = as(at + e.name);
      if (seen.has(p)) continue;
      if (e.name === '.git' || (!e.isDirectory() && !known.has(p) && e.name !== FINDER)) return true;
      if (e.isDirectory()) stack.push(`${at}${e.name}/`);
    }
  }
  return false;
}

const HASH = /^[0-9a-f]{40,64}/gm;
const ZERO = /^0+$/;
// Where a copy stood before its last great move, and what it fetched last.
const lastSeen = (gitDir: string): string[] => ['ORIG_HEAD', 'FETCH_HEAD'].flatMap((f) => text(path.join(gitDir, f)).match(HASH) ?? []);

// Every commit and tag of a copy that its remote has to have, or null: git did
// not say all. Those its names lead to come with the one that is named. alone:
// those that no name leads to.
async function namesIn(dir: string, common: string): Promise<{ names: string[]; alone: string[] } | null> {
  // What it calls by a name, whatever kind (branches, tags, what it saw of its
  // remotes, notes), and where it ever stood, in its worktrees too.
  const refs = await git(dir, ['for-each-ref', '--format=%(objectname)']);
  const stood = await git(dir, ['rev-list', '--no-walk=unsorted', '--all', '--reflog']);
  // What those lead to, and all it holds. A commit made in a worktree that was
  // removed, or before it was put right, is in no name's past; how git has
  // packed it away since says nothing of it.
  const led = await git(dir, ['rev-list', '--all', '--reflog']);
  const all = await git(dir, ['cat-file', '--batch-all-objects', '--unordered', '--batch-check=%(objecttype) %(objectname)']);
  if ([refs, stood, led].some((a) => a.code || a.says) || all.code) return null;
  const names = new Set([...lines(refs.out), ...lines(stood.out)]);
  const trees = path.join(common, 'worktrees');
  for (const d of [common, ...entries(trees).map((e) => path.join(trees, e.name))]) for (const n of lastSeen(d)) names.add(n);
  const past = new Set(lines(led.out));
  const alone = [...all.out.matchAll(/^(?:commit|tag) (.+)$/gm)].map((m) => m[1]!).filter((n) => !past.has(n) && !names.has(n));
  return { names: [...names, ...alone], alone };
}

// The commits only a worktree has a name for: the branches and tags are the
// other repository's, which has them still when the worktree is gone. goes:
// that one is in the folder for trials and goes too, so what the worktree
// stands on has to be on its remote.
async function namesOfTree(dir: string, g: GitFolders, goes: boolean): Promise<{ names: string[]; alone: string[] } | null> {
  const stood = lines(text(path.join(g.own, 'logs', 'HEAD'))).flatMap((l) => l.split(' ', 2)).filter((n) => !ZERO.test(n));
  const only = await git(dir, ['rev-list', '--ignore-missing', 'HEAD', ...new Set([...stood, ...lastSeen(g.own)]), '--not', '--branches', '--remotes', '--tags']);
  const head = goes ? await git(dir, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']) : null;
  if (only.code || only.says || head?.code) return null;
  return { names: [...new Set([...lines(head?.out ?? ''), ...lines(only.out)])], alone: lines(only.out) };
}

// Looks at one copy. inside: what is found in folders git does not keep, to be looked at too.
// trial: the folder for trials, which goes whole: nothing in it is taken for what has a thing still.
export async function judge(dir: string, root: string, inside: Omit<Found, 'packs'>, trial: string | null = null): Promise<Copy> {
  const c: Copy = { dir, why: 'unknown', packs: [], git: '', own: true, leans: [], trees: [], names: [], at: '', from: '' };
  try {
    const g = gitFolders(dir);
    if (g) {
      Object.assign(c, { git: g.common, own: g.own === g.common, leans: await leansOn(dir, g.common) });
      c.why = await reason(c, g, root, inside, trial);
    }
  } catch {
    // Something in it could not be read.
    c.why = 'unknown';
  }
  // The board's folder itself made a repository: Royal's mark and the board's notes are in it, and it never goes whole.
  if (dir === root) c.why = 'new';
  return c;
}

// Why it stays, or null: all in it is accounted for but its commits, which are in names.
async function reason(c: Copy, g: GitFolders, root: string, inside: Omit<Found, 'packs'>, trial: string | null): Promise<Why | null> {
  const dir = c.dir;
  // git looks at this folder, not at another one its settings name.
  const top = await git(dir, ['rev-parse', '--show-toplevel']);
  if (top.code || real(top.out.replace(/\n$/, '')) !== dir) return 'unknown';

  // What git sees in it: changes, new files, what it ignores. Submodules are
  // asked about too, whatever its settings leave out. A copy whose files were
  // never put in place (clone --no-checkout) has none to look at: git would
  // call each of them deleted.
  const unopened = c.own && !fs.existsSync(path.join(g.own, 'index')) && entries(dir).every((e) => e.name === '.git');
  if (!unopened) {
    const st = await git(dir, ['status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=normal', '--ignored=traditional', '--ignore-submodules=none']);
    // A word besides its answer: there is something it could not look at.
    if (st.code || st.says) return 'unknown';
    const told: string[] = [];
    let why: Why | null = null;
    let ignored = false;
    for (const line of st.out.split('\0').filter(Boolean)) {
      const [what, name] = [line.slice(0, 2), line.slice(3).replace(/\/$/, '')];
      const at = path.join(dir, name);
      if (what !== '??' && what !== '!!') {
        why = 'changed';
        continue;
      }
      if (line.endsWith('/')) {
        // A folder git keeps nothing of: packages, or what may hold some.
        const n = c.packs.length;
        const f = await find(at, root, async (p) => void c.packs.push(p));
        inside.repos.push(...f.repos);
        inside.bare.push(...f.bare);
        if (c.packs[n]?.dir === at && !c.packs[n].part) {
          told.push(name);
          continue;
        }
      } else if (path.basename(name) === FINDER || (path.basename(name) === 'node_modules' && fs.lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink())) {
        // Nothing of anyone's: the Finder's own, or a link to another copy's packages.
        told.push(name);
        continue;
      }
      if (what === '??') why ??= 'new';
      else ignored = true;
    }
    const index = await git(dir, ['ls-files', '-v', '-s', '-z']);
    if (index.code) return 'unknown';
    // Another repository kept at a place in it (a submodule), with commits of its own: what that one needs, this one does.
    for (const l of index.out.split('\0').filter((l) => l.slice(2, 8) === '160000')) {
      const at = path.join(dir, l.slice(l.indexOf('\t') + 1));
      const inner = gitFolders(at);
      if (inner) c.leans.push(...(await leansOn(at, inner.common)));
    }
    if (why || ignored) return why ?? 'ignored';
    const files: string[] = [];
    for (const l of index.out.split('\0').filter(Boolean)) {
      const name = l.slice(l.indexOf('\t') + 1);
      // A small letter: taken as unchanged. S: skipped in the work tree (a sparse one has no such file).
      if (/^[a-z]/.test(l) || (l.startsWith('S') && fs.existsSync(path.join(dir, name)))) return 'hidden';
      files.push(name);
    }
    if (files.length) {
      // Files git keeps in another form (git-lfs, a notebook without its results): that they are unchanged says only that the form is.
      const form = await git(dir, ['check-attr', '-z', '--stdin', 'filter'], { input: `${files.join('\0')}\0` });
      if (form.code || form.out.split('\0').some((v, i) => i % 3 === 2 && v !== 'unspecified' && v !== 'unset')) return form.code ? 'unknown' : 'hidden';
    }
    if (strays(dir, files, told)) return 'unknown';
  }

  // Locked: git was told to keep it (git worktree lock).
  if (!c.own && fs.existsSync(path.join(g.own, 'locked'))) return 'cannot';
  if (onlyHere(g)) return 'gitonly';
  if (c.own) {
    if (entries(path.join(g.common, 'modules')).length) return 'unknown';
    if ((await git(dir, ['rev-parse', '-q', '--verify', 'refs/stash'])).code === 0) return 'stash';
    const trees = path.join(g.common, 'worktrees');
    c.trees = entries(trees).map((e) => real(path.dirname(path.resolve(trees, e.name, text(path.join(trees, e.name, 'gitdir')).trim()))));
  }
  const has = c.own ? await namesIn(dir, g.common) : await namesOfTree(dir, g, !!trial && within(g.common, trial));
  if (!has || (c.own && !has.names.length)) return 'unknown';
  c.names = has.names;
  const branches = c.own ? lines((await git(dir, ['for-each-ref', '--format=%(refname:short) %(objectname)', 'refs/heads'])).out) : [];
  c.at = [`${(await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim()} ${(await git(dir, ['rev-parse', 'HEAD'])).out.trim()}`, ...branches, ...has.alone].filter((x, i, all) => all.indexOf(x) === i).join(', ');
  if (!c.own) c.from = g.common;
  return null;
}

// One without a work tree: it stays, and what it leans on with it.
export const bare = async (dir: string): Promise<Copy> => ({ dir, why: 'bare', packs: [], git: dir, own: true, leans: await leansOn(dir, dir), trees: [], names: [], at: '', from: '' });

// One that stays keeps what it leans on, and so on down. One whose worktree is
// not among those that go stays too: outside the folder, or moved by hand, it
// is of no use without it.
export function settle(copies: Copy[]): void {
  for (const c of copies) if (!c.why && c.trees.some((t) => !copies.some((x) => !x.own && x.git === c.git && x.dir === t))) c.why = 'worktrees';
  const stay = copies.filter((c) => c.why);
  for (let c = stay.pop(); c; c = stay.pop())
    for (const need of c.leans)
      for (const x of copies)
        if (!x.why && !x.gone && within(need, x.dir)) {
          x.why = 'leaned';
          stay.push(x);
        }
}

// ---- Its remotes

// The addresses of its remotes, origin first, as git would go to them (its settings may send one elsewhere: insteadOf).
export async function remotes(dir: string): Promise<string[]> {
  const all = lines((await git(dir, ['remote', '-v'])).out).map((l) => /^(\S+)\t(.+) \(fetch\)/.exec(l)).filter((m) => m !== null);
  return all.sort((a, b) => Number(b[1] === 'origin') - Number(a[1] === 'origin')).map((m) => m[2]!);
}

export const ssh = (url: string): string | undefined => /^ssh:\/\/(?:[^@/]*@)?(\[[^\]]*\]|[^:/]+)/i.exec(url)?.[1] ?? /^(?:[^@/:]*@)?([^:/]+):(?!:|\/\/)/.exec(url)?.[1];
// Without the name and password that may be written in it.
export const bareUrl = (url: string): string => url.replace(/^(https?:\/\/)[^@/]*@/i, '$1');
export const http = (url: string): string | undefined => /^https?:\/\/(?:[^@/]*@)?(\[[^\]]*\]|[^:/]+)/i.exec(url)?.[1];

// A remote on this computer, by its path. null: an address.
export function pathOf(url: string, dir: string): string | null {
  if (ssh(url) || http(url) || /^[a-z0-9+-]+:(:|\/\/)/i.test(url.replace(/^file:\/\//i, ''))) return null;
  const p = path.resolve(dir, url.replace(/^file:\/\/(localhost(?=\/))?/i, ''));
  // (git takes one without its ".git" too.)
  if (!fs.existsSync(p) && fs.existsSync(`${p}.git`)) return real(`${p}.git`);
  try {
    return real(fs.existsSync(p) ? p : decodeURI(p));
  } catch {
    return p;
  }
}

// The addresses a copy's commits may be had from: of its own remotes, and of
// those of the repositories on this computer that are its remotes, and so on.
async function addresses(dir: string, seen = new Set<string>()): Promise<string[]> {
  const out: string[] = [];
  for (const url of await remotes(dir)) {
    const p = pathOf(url, dir);
    if (p === null) out.push(url);
    else if (!seen.has(p) && isDir(p)) out.push(...(await addresses(p, seen.add(p))));
  }
  return [...new Set(out)];
}

// This computer's own addresses, those of the networks it is in and of the
// virtual machines on it: what is there may be a trial's, gone with it.
const HERE = new net.BlockList();
for (const [at, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['198.19.0.0', 16]] as const) HERE.addSubnet(at, bits, 'ipv4');
for (const [at, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]] as const) HERE.addSubnet(at, bits, 'ipv6');
for (const a of Object.values(os.networkInterfaces()).flat()) if (a) HERE.addAddress(a.address, a.family === 'IPv4' ? 'ipv4' : 'ipv6');
const isHere = (ip: string): boolean => HERE.check(ip.replace(/^::ffff:(?=\d+\.)/i, ''), net.isIPv4(ip.replace(/^::ffff:(?=\d+\.)/i, '')) ? 'ipv4' : 'ipv6');

// Whether an address is somewhere else than here. null: not known now. Where
// its name leads says it, not the name: any name may be given to this computer.
async function isAway(url: string): Promise<boolean | null> {
  let host = (http(url) ?? ssh(url) ?? '').replace(/^\[|\]$/g, '');
  // ssh may know the host by another name (Host in the person's settings).
  if (host && !http(url) && !host.startsWith('-')) host = /^hostname (.+)$/m.exec((await ask('ssh', ['-G', host])).out)?.[1] ?? host;
  if (!host || host.startsWith('-')) return false;
  if (net.isIP(host)) return !isHere(host);
  try {
    return (await dns.lookup(host, { all: true })).every((a) => !isHere(a.address));
  } catch {
    // Behind a proxy a name may be known to the proxy alone.
    const e = process.env;
    const proxy = /^https:/i.test(url) ? (e.https_proxy ?? e.HTTPS_PROXY) : e.http_proxy;
    return http(url) && (proxy ?? e.all_proxy ?? e.ALL_PROXY) ? true : null;
  }
}

// yes: it gave all of them. no: it says it has not. shut: it has no repository
// of that name for this person. login: it wants one. silent: it did not answer.
export type Said = 'yes' | 'no' | 'shut' | 'login' | 'silent';

// Asks a remote for commits and tags by git's names for them ("Wants can be
// anything and are not limited to advertised objects", gitprotocol-v2), into a
// repository made for the question: it sends each alone, without its files or
// what came before. What bears such a name is the same to the last letter,
// files and history too, so a remote that has it has all of it. git goes there
// as it does for the person; login: with the person's own, as git's helper has
// it. A password written in an address is left out, and nothing is asked in a window.
// The helper is only read from. By itself git would have it save a login that
// was taken, and forget one that was not (it may be good for another repository there).
const NO_LOGIN = ['-c', 'credential.helper='];
const LOGIN = [...NO_LOGIN, '-c', 'credential.helper=!f() { test "$1" = get && env -u GIT_CONFIG_PARAMETERS git -c credential.interactive=false credential fill; }; f'];
async function askOne(url: string, names: string[], desk: string, login: boolean): Promise<Said> {
  let at = '';
  try {
    fs.mkdirSync(desk, { recursive: true, mode: 0o700 });
    at = fs.mkdtempSync(path.join(desk, 'had-'));
  } catch {
    // The disk is full: it cannot be asked now.
    return 'silent';
  }
  const env = { ...gitEnv(/^GIT_(SSH|SSL|PROXY|HTTP)/), GIT_ALLOW_PROTOCOL: 'https:http:ssh', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', GCM_INTERACTIVE: 'never' };
  const input = `${names.join('\n')}\n`;
  const to = ['--git-dir', at, '-c', 'core.hooksPath=/dev/null', '-c', 'protocol.version=2', ...(login ? LOGIN : NO_LOGIN)];
  try {
    if ((await ask('git', ['init', '-q', '--bare', '--template=', `--object-format=${names[0]!.length > 40 ? 'sha256' : 'sha1'}`, at], { env })).code) return 'silent';
    const a = await ask('git', [...to, 'fetch', '-q', '--no-tags', '--no-write-fetch-head', '--no-auto-maintenance', '--no-recurse-submodules', '--depth=1', '--filter=tree:0', '--stdin', bareUrl(url)], { env, input });
    if (a.code) {
      if (/not our ref|unadvertised object/.test(a.says)) return 'no';
      if (http(url) && /could not read (Username|Password)|unable to get password|Authentication failed|returned error: 40[13]/i.test(a.says)) return 'login';
      return a.code > 0 && /not found|returned error/i.test(a.says) ? 'shut' : 'silent';
    }
    // Each is there now: git has read it and found its name right.
    const had = await ask('git', [...to, 'cat-file', '--batch-check'], { env, input });
    return had.code === 0 && lines(had.out).length === names.length && !/ missing$/m.test(had.out) ? 'yes' : 'no';
  } finally {
    fs.rmSync(at, { recursive: true, force: true });
  }
}

// How often a host may leave a question unanswered, or not take the login, before it is asked no more.
const ENOUGH = 3;

// Who asks the remotes in one run, each question once: whether an address has
// all these commits and tags now.
export type Asker = (url: string, names: string[]) => Promise<Said>;
export function asker(desk: string): Asker {
  const failed = new Map<string, number>();
  const taken = new Set<string>();
  const trying = new Map<string, Promise<Said>>();
  const asked = new Map<string, Promise<Said>>();
  return (url, names) => {
    const key = [url, ...[...names].sort()].join(' ');
    // Without a login first, as anyone may. What wants one is asked with it, one
    // at a time until the host took it once: a helper may put a window before the
    // person each time (a locked keychain).
    const once = async (login: boolean): Promise<Said> => {
      const host = `${http(url) ?? ssh(url) ?? ''} ${login}`;
      while (login && trying.has(host)) await trying.get(host);
      if ((failed.get(host) ?? 0) >= ENOUGH) return 'silent';
      const answer = askOne(url, names, desk, login);
      if (login && !taken.has(host)) trying.set(host, answer);
      const said = await answer;
      trying.delete(host);
      const no = said === 'silent' || (login && said === 'login');
      if (!no) taken.add(host);
      failed.set(host, no ? (failed.get(host) ?? 0) + 1 : 0);
      return said === 'login' && !login ? once(true) : said;
    };
    if (!asked.has(key)) asked.set(key, once(false));
    return asked.get(key)!;
  };
}

// Asks the remotes of these copies whether all their commits and tags can be
// had again now, and says why of each that stays: one of its remotes has to
// have them all.
export async function askRemotes(copies: Copy[], has: Asker): Promise<void> {
  const at = new Map<Copy, string[]>();
  const away = new Map<string, Promise<boolean | null>>();
  await each(copies.filter((c) => c.names.length), async (c) => {
    const urls = await addresses(c.dir);
    for (const u of urls) if (!away.has(u)) away.set(u, isAway(u));
    const is = await Promise.all(urls.map((u) => away.get(u)!));
    const far = urls.filter((_, i) => is[i]);
    if (far.length) at.set(c, far);
    else c.why = is.includes(null) ? 'silent' : 'noremote';
  });
  // One question an address for all its copies; where the answer is no, each by itself.
  const by = new Map<string, Copy[]>();
  for (const [c, [url]] of at) by.set(url!, [...(by.get(url!) ?? []), c]);
  await each([...by], async ([url, list]) => {
    if ((await has(url, [...new Set(list.flatMap((c) => c.names))])) !== 'yes') return;
    for (const c of list) {
      c.from = bareUrl(url);
      at.delete(c);
    }
  });
  await each([...at], async ([c, urls]) => {
    const said: Said[] = [];
    for (const u of urls) if (said.push(await has(u, c.names)) && said.at(-1) === 'yes') return void (c.from = bareUrl(u));
    c.why = said.every((s) => s === 'no') ? 'unpushed' : 'silent';
  });
}
