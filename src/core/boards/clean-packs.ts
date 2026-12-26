// What can be installed or downloaded again in a board's folder (clean.ts). It
// is told by what its own tool leaves in it and beside it, never by the name of
// the folder: a person's own files may stand in a folder of that name (a
// function's layer, nodejs/node_modules; a project kept inside a Python
// environment), and one copied out of a running container is a record of it.
// - node_modules that an installer finished (each leaves a file of its own
//   there at the end), with the project's package.json beside it and a lock
//   file that says which versions.
// - A Python environment, with the list of what it needs beside it: "Considered
//   as disposable ... You don't place any project code in the environment"
//   (docs.python.org/3/library/venv.html).
// - What package managers keep of their downloads: "The npm cache is strictly a
//   cache" (docs.npmjs.com/cli/v11/commands/npm-cache).
// - What Python compiled, the caches of its test tools, and the providers
//   Terraform downloaded, beside their lock file.
// Of the first, each package goes only when it is as it was installed: a fix
// tried out in one is often the only copy of it. The second goes whole or not at all.
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ask, entries, isDir, lines, LONG, text, within } from './clean-ask';

export interface Pack {
  dir: string;
  // cache: what nobody works in (a download, what a tool keeps for itself).
  kind: 'node' | 'python' | 'cache';
  // Not all of it is as it was installed: what is not stays.
  part?: true;
}

const NODE_DONE = ['.package-lock.json', '.yarn-integrity', '.yarn-state.yml', '.modules.yaml'];
const NODE_LOCK = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'];
const PYTHON_NEEDS = /^(requirements.*\.(txt|in)|pyproject\.toml|uv\.lock|poetry\.lock|Pipfile(\.lock)?|setup\.(py|cfg))$/;
const NPM_CACHE = /^(content-v2|index-v5|tmp)$/;
const PNPM_STORE = /^(files|index|index\.db.*|projects|links|tmp|server)$/;
// The Cache Directory Tagging Specification (bford.info/cachedir). The tag alone
// says too little: a build's folder has it too, and test results are kept there.
const TEST_CACHE = /^\.(pytest|mypy|ruff)_cache$/;
const CACHE_TAG = 'Signature: 8a477f597d28d172789f06886806bc55';

const has = (dir: string, name: string): boolean => fs.existsSync(path.join(dir, name));

// Yarn 1 keeps each download as <name>-<version>-<hash>/node_modules/<package>, with a note of its own on it there.
function yarnDownload(dir: string): boolean {
  const all = entries(dir);
  const at = path.join(dir, 'node_modules');
  const packages = entries(at).flatMap((e) => (e.name.startsWith('@') ? entries(path.join(at, e.name)).map((x) => path.join(at, e.name, x.name)) : [path.join(at, e.name)]));
  return all.length === 1 && packages.length > 0 && packages.every((p) => has(p, '.yarn-metadata.json'));
}

// pnpm's store, and Yarn 1's cache: both are named by a version alone (v10, v6),
// as a person's own folder may be, so what is in them is looked at. The store
// names each file by the hash of what is in it.
function pnpmStore(dir: string, names: string[]): boolean {
  const files = entries(path.join(dir, 'files'));
  return names.every((n) => PNPM_STORE.test(n)) && files.length > 0 && files.every((e) => /^[0-9a-f]{2}$/.test(e.name) && entries(path.join(dir, 'files', e.name)).every((f) => /^[0-9a-f]{60,}(-|$)/.test(f.name)));
}
function yarnCache(dir: string, names: string[]): boolean {
  const kept = names.filter((n) => n !== '.tmp');
  return kept.length > 0 && kept.every((n) => yarnDownload(path.join(dir, n)));
}

// The lock file of a project: beside it, or that of the workspace it is in.
function lockOf(project: string, top: string): string | null {
  for (let d = project; within(d, top); d = path.dirname(d)) {
    const lock = NODE_LOCK.find((l) => has(d, l));
    if (lock) return d === project || has(d, 'pnpm-workspace.yaml') || /"workspaces"/.test(text(path.join(d, 'package.json'))) ? path.join(d, lock) : null;
  }
  return null;
}
// Whether a lock file names what is to be had from this computer alone: a
// registry of its own, or a packed file or a folder that is not there any more.
// How such a path ends is another matter in each of them.
function onlyHere(lock: string, from = path.dirname(lock)): boolean {
  const words = text(lock);
  const there = (p: string): boolean => fs.existsSync(path.resolve(from, p)) || fs.existsSync(path.resolve(from, p.replaceAll('%20', ' ')));
  return /https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/.test(words) || [...words.matchAll(/\bfile:([^"'\n]+)/g)].some(([, p]) => !there(p!) && !there(p!.split(/[#,:(){}?]/)[0]!.trimEnd()));
}

// Whether a folder with these names in it is one of them, by its marks alone. top: how far up a lock file may stand.
export function packAt(dir: string, names: string[], top: string): Pack | null {
  if (!names.length) return null;
  const name = path.basename(dir);
  const up = path.dirname(dir);
  const only = (known: RegExp): boolean => names.every((n) => known.test(n));

  if (name === 'node_modules') {
    const lock = NODE_DONE.some((m) => names.includes(m)) && has(up, 'package.json') ? lockOf(up, top) : null;
    return lock && !onlyHere(lock) && !onlyHere(path.join(dir, '.package-lock.json'), up) ? { dir, kind: 'node' } : null;
  }
  if (names.includes('pyvenv.cfg')) return entries(up).some((e) => PYTHON_NEEDS.test(e.name)) ? { dir, kind: 'python' } : null;
  const cache =
    (/^v\d+$/.test(name) && (pnpmStore(dir, names) || yarnCache(dir, names))) ||
    (name === '_cacache' && names.includes('index-v5') && only(NPM_CACHE)) ||
    (name === 'cache' && path.basename(up) === '.yarn' && only(/\.zip$|^\.gitignore$/) && has(path.dirname(up), 'yarn.lock')) ||
    (name === '__pycache__' && names.every((n) => /\.py[co]$/.test(n) && has(up, `${n.split('.')[0]}.py`))) ||
    (TEST_CACHE.test(name) && text(path.join(dir, 'CACHEDIR.TAG')).startsWith(CACHE_TAG)) ||
    (name === 'providers' && path.basename(up) === '.terraform' && has(path.dirname(up), '.terraform.lock.hcl'));
  return cache ? { dir, kind: 'cache' } : null;
}

// What in one is not as it was installed, by its path in it. null: none of it is
// known to be. All its files are gone through, so a program of its own does it
// (cleaner.ts): several at a time.
export async function touched(p: Pack): Promise<string[] | null> {
  if (p.kind === 'cache') return [];
  const a = await ask(process.execPath, [process.argv[1]!, '--as-installed', p.kind, p.dir], { wait: LONG });
  return a.code ? null : (JSON.parse(a.out) as string[] | null);
}

// ---- As it was installed. What cannot be read throws, and is not.

const list = (dir: string): fs.Dirent[] => fs.readdirSync(dir, { withFileTypes: true });
// Made by Python as it runs, and by the Finder.
const BY_THE_WAY = /\.pyc$|^\.DS_Store$/;

// An installer at work writes one file after another, so a silence as long as
// PAUSE says that it was done. LATER: how long after that it may still make
// programs ones that can be run.
const PAUSE = 2000;
const LATER = 30_000;
// When the stretch of work was over that a time is in: that time itself, when it is in none.
function workOver(times: number[]): (t: number) => number {
  const stretches: [number, number][] = [];
  for (const t of times.sort((a, b) => a - b)) {
    const s = stretches.at(-1);
    if (s && t <= s[1] + PAUSE) s[1] = t;
    else stretches.push([t, t]);
  }
  return (t) => stretches.find(([from, to]) => from <= t + PAUSE && t <= to + PAUSE)?.[1] ?? t;
}

// What an installer says in the folder itself of what it put there: whether a
// package of this name and version is at this place (npm, Yarn), or anywhere
// (Yarn 1, pnpm). An address of a repository says no version.
function listed(top: string): (place: string, name?: string, version?: string) => boolean {
  const nameAt = (place: string): string => /(?:@[^/]+\/)?[^/]+$/.exec(place)![0];
  const says = new Map<string, string[]>();
  const add = (key: string, what: string): void => void says.set(key, [...(says.get(key) ?? []), what]);
  const versionless = (what: string): boolean => /^git|\.git(#|$)|^https:\/\/(codeload\.)?github\.com\//.test(what);
  if (has(top, '.package-lock.json')) {
    const all = (JSON.parse(text(path.join(top, '.package-lock.json'))) as { packages?: Record<string, { version?: string }> }).packages ?? {};
    return (place, _, version) => !!all[`node_modules/${place}`] && all[`node_modules/${place}`]!.version === version;
  }
  if (has(top, '.yarn-integrity')) {
    // "name@range": the address of what was downloaded, name-1.0.0.tgz or name/1.0.0/..
    const all = (JSON.parse(text(path.join(top, '.yarn-integrity'))) as { lockfileEntries?: Record<string, string> }).lockfileEntries ?? {};
    for (const [key, from] of Object.entries(all)) add(key.slice(0, key.indexOf('@', 1)), from);
    return (place, _, version) => !!says.get(nameAt(place))?.some((from) => versionless(from) || from.includes(`-${version}.t`) || from.includes(`/${version}/`));
  }
  if (has(top, '.yarn-state.yml')) {
    // "name@npm:1.0.0": and under it the places it is at.
    for (const [, key, at] of text(path.join(top, '.yarn-state.yml')).matchAll(/^"(.+)":\n {2}locations:\n((?: {4}- .+\n?)+)/gm)) for (const [, place] of at!.matchAll(/- "?([^"\n]+)/g)) add(place!, key!);
    return (place, _, version) => !!says.get(`node_modules/${place}`)?.some((key) => (/(?:npm:|version=)([^:&]+)(?!.*(?:npm:|version=))/.exec(key)?.[1]!.replace(/^.*@/, '') ?? version) === version);
  }
  // name@1.0.0, before its peers in brackets; in older ones /name@1.0.0 or /name/1.0.0_peers.
  for (const [, name, what] of text(path.join(top, '.pnpm', 'lock.yaml')).matchAll(/^ {2}['"]?\/?((?:@[^/\s]+\/)?[^@/\s'"]+)[@/]([^'"\s(_]+)/gm)) add(name!, what!.replace(/:$/, ''));
  // (One put in under another name is listed by its own.)
  return (place, name, version) => [nameAt(place), name ?? ''].some((n) => says.get(n)?.some((what) => what === version || !/^\d/.test(what)));
}

// Goes through node_modules package by package. What is not on the installer's
// own list was put in by hand. Of what is, everything was done in one stretch of
// work, and one that someone changed since shows it, whatever was installed
// later: a file was written after that, or the system noted a change of one, or
// of the folder, after it (a file or a whole package that took the place of
// another, with the times it had). pnpm has each file once for all packages that
// have it, so one may be older by months: there the folder says when it was put in.
// Nothing is from after the work in which that list was last written. npm writes
// it last of all, so there nothing is later than the list itself; it tells a
// changed tree by that too: "The modified time of the file is at least as recent
// as all of the package folders it references" (docs.npmjs.com/cli/v11/
// configuring-npm/package-lock-json).
// What this does not see: a change made in the same breath as the install; one's
// own version of a package, put in whole under the same number; and one made
// before all of it was copied, with new times, from a place that is gone since.
// What an install script made after a silence is taken for a change: it stays,
// and that package alone.
function nodeTouched(top: string): string[] | null {
  const npm = has(top, '.package-lock.json');
  const pnpm = has(top, '.modules.yaml');
  const known = listed(top);
  const said = fs.lstatSync(path.join(top, npm ? '.package-lock.json' : pnpm ? '.pnpm/lock.yaml' : has(top, '.yarn-integrity') ? '.yarn-integrity' : '.yarn-state.yml')).mtimeMs;
  // When each file was written, and when the system last noted a change of one.
  const wrote: number[] = [said];
  const noted: number[] = [];
  // Of a package and those it has for itself: when it was put in and its last file
  // written; the first and the last change noted, and that of its programs.
  type Times = { put: number; newest: number; first: number; last: number; run: number }[];
  let times: Times = [];
  const one = (dir: string, bundled = false): boolean => {
    const about = JSON.parse(text(path.join(dir, 'package.json')).replace(/^\uFEFF/, '')) as { name?: string; version?: string; bin?: string | Record<string, string>; bundleDependencies?: unknown; bundledDependencies?: unknown };
    if (!bundled && !known(path.relative(top, dir), about.name, about.version?.replace(/^[v=]/, ''))) return false;
    const programs = new Set((typeof about.bin === 'string' ? [about.bin] : Object.values(about.bin ?? {})).map((p) => path.join(dir, p)));
    const itself = fs.lstatSync(dir);
    let [first, last, run, oldest, newest, nested, linked, single] = [Infinity, 0, 0, Infinity, 0, false, false, false];
    const file = (f: string): boolean => {
      const s = fs.lstatSync(f);
      wrote.push(s.mtimeMs);
      oldest = Math.min(oldest, s.mtimeMs);
      newest = Math.max(newest, s.mtimeMs);
      // The same file as in pnpm's store (a hard link): what the system notes of it is of all its names.
      if (s.nlink > 1) return (linked = true);
      single = true;
      if (programs.has(f)) run = Math.max(run, s.ctimeMs);
      else {
        first = Math.min(first, s.ctimeMs);
        last = Math.max(last, s.ctimeMs);
        noted.push(s.ctimeMs);
      }
      return true;
    };
    const files = (d: string): boolean =>
      list(d).every((e) => {
        const f = path.join(d, e.name);
        if (e.name === '.git') return false;
        // The packages it has for itself. In any other folder of that name are files of its own (its tests).
        if (d === dir && e.name === 'node_modules' && e.isDirectory()) return (nested = true) && [...things(f)].every((x) => (has(x, 'package.json') ? one(x, bundled || !!(about.bundleDependencies ?? about.bundledDependencies)) : path.basename(x).startsWith('.') ? tools(x) : isDir(x) ? files(x) : file(x)));
        return e.isDirectory() ? files(f) : !e.isFile() || BY_THE_WAY.test(e.name) || file(f);
      });
    // Of one that is linked no file stands alone: that one took another's place.
    if (!files(dir) || (linked && single)) return false;
    // A folder with packages of its own changes with them.
    if (single && !nested) last = Math.max(last, itself.ctimeMs);
    times.push({ put: pnpm ? itself.birthtimeMs : oldest, newest, first: Math.min(first, run || Infinity), last, run });
    return !npm || Math.max(newest, last, run) <= said;
  };
  // What tools keep there for themselves begins with a dot, which no package's
  // name does. Not so what was taken out to be changed (pnpm patch).
  const tools = (p: string): boolean => /^\.(?!git$)/.test(path.basename(p)) && !(path.basename(p) === '.pnpm_patches' && list(p).length);

  const seen: { dir: string; times: Times; is: boolean }[] = [];
  const stays: string[] = [];
  for (const dir of things(top)) {
    const is = has(dir, 'package.json');
    times = [];
    try {
      if (is ? one(dir) : tools(dir)) seen.push({ dir, times, is });
      else stays.push(dir);
    } catch {
      // Something in it could not be read.
      stays.push(dir);
    }
  }
  const [written, changed] = [workOver(wrote), workOver(noted)];
  const as = seen.filter((p) => p.times.every((t) => t.newest <= Math.min(written(t.put), written(said)) + PAUSE && t.last <= changed(t.first) + PAUSE && t.run <= changed(t.first) + LATER) || !stays.push(p.dir));
  return as.some((p) => p.is) ? stays.map((p) => path.relative(top, p)) : null;
}
// What stands in a folder of packages: each package, and whatever else is there,
// but the links. The packages of a scope (@..) are a folder deeper, and so are
// those pnpm and Yarn keep apart for each version: in .pnpm/<it>/node_modules,
// .store/<it>/package.
function* things(dir: string): Generator<string> {
  for (const e of list(dir)) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (!e.isDirectory() || !/^(@.*|\.pnpm|\.store)$/.test(e.name)) yield p;
    else if (e.name.startsWith('@')) yield* things(p);
    else
      for (const x of list(p)) {
        const at = path.join(p, x.name);
        if (isDir(path.join(at, 'node_modules'))) yield* things(path.join(at, 'node_modules'));
        if (has(at, 'package')) yield path.join(at, 'package');
        if (x.isFile() && x.name !== 'lock.yaml') yield at;
      }
  }
}

// Goes through a Python environment by the lists its installer keeps in it: each
// package has one (RECORD) of its files, with the hash of what was in each
// (packaging.python.org/en/latest/specifications/recording-installed-packages).
// Besides those only what the environment itself is made of is in it: known by
// name, and written in one go with the scripts that switch it on.
const PYTHON_OWN = /^(pyvenv\.cfg|\.gitignore|CACHEDIR\.TAG|_virtualenv\.(py|pth)|(activate(_this)?|deactivate|pydoc)(\.\w+)?|(python|pip|wheel)[-\d.]*)$/i;
function pythonAsInstalled(top: string): boolean {
  const bin = path.join(top, 'bin');
  const made = Math.min(...entries(bin).filter((e) => /^activate/i.test(e.name)).map((e) => fs.lstatSync(path.join(bin, e.name)).mtimeMs)) + 1000;
  const known = new Map<string, string>();
  for (const py of entries(path.join(top, 'lib'))) {
    const site = path.join(top, 'lib', py.name, 'site-packages');
    for (const d of entries(site)) {
      if (!d.name.endsWith('.dist-info')) continue;
      for (const l of lines(text(path.join(site, d.name, 'RECORD')))) {
        const m = /^"?(.+?)"?,([^,]*),[^,]*$/.exec(l.trim());
        if (m) known.set(path.resolve(site, m[1]!), m[2]!);
      }
    }
  }
  const files = (dir: string): boolean =>
    list(dir).every((e) => {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) return files(f);
      if (!e.isFile() || BY_THE_WAY.test(e.name)) return true;
      const [how = '', hash] = known.get(f)?.split('=') ?? [];
      if (hash) return createHash(how).update(fs.readFileSync(f)).digest('base64url') === hash;
      const s = fs.lstatSync(f);
      // The list itself has no hash; in an empty file is nothing of anyone's.
      return !s.size || (known.has(f) && dir.endsWith('.dist-info')) || (PYTHON_OWN.test(e.name) && Number.isFinite(made) && s.mtimeMs <= made);
    });
  return files(top);
}

export const touchedIn = (kind: string, dir: string): string[] | null => (kind === 'node' ? nodeTouched(dir) : kind === 'python' && pythonAsInstalled(dir) ? [] : null);
