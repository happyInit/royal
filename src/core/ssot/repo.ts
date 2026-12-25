// The first source part: a git repo folder on this computer. It reads what is
// committed on the remote's default branch as last fetched (origin/HEAD), or
// on HEAD when there is no remote, through git itself. Files that are not
// committed are never seen. Files whose format holds secret values (tfvars,
// .env, keys and the like) and places the rules name as holding values are
// listed but never opened. What a file holds is told apart inside it
// (formats.ts), not by words in its name.
import { execFile, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { userEnv } from '../env';
import { localPath, looksRemote, repoIdentity } from './address';
import { READABLE, readItems } from './formats';
import type { Changes, ItemRules, SourceItem, SourceList, SourcePart, SourcePlugin, Written } from './types';

type Env = Record<string, string>;

const MAX_BYTES = 2 * 1024 * 1024;

// Formats that hold secret values themselves, by the file's own name: never
// opened, whatever the bundle says.
const VALUE_FILES = [
  '*.tfvars', '*.tfvars.json', '*.tfstate', '*.tfstate.*', '.env', '.env.*', '*.env',
  '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', 'id_rsa*', 'id_ecdsa*', 'id_ed25519*',
  '.npmrc', '.netrc', '.pgpass', 'kubeconfig', '*.kubeconfig',
];

// A glob on one name (case ignored).
function globRe(glob: string): RegExp {
  const body = glob.toLowerCase().replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${body}$`);
}

// A glob on the path from the top: * within one folder, ** across folders,
// and a trailing "/" for everything in a folder.
function pathRe(glob: string): RegExp {
  const g = glob.replace(/^\/+/, '').replace(/\/$/, '/**');
  let out = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === '*' && g[i + 1] === '*') {
      out += g[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += g[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

function git(dir: string, args: string[], env: Env): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile('git', ['-C', dir, ...args], { env, encoding: 'buffer', maxBuffer: 256 << 20 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`git ${args[0]}: ${String(stderr).trim().split('\n')[0] || err.message}`));
      else resolve(stdout);
    });
  });
}

const text = async (dir: string, args: string[], env: Env): Promise<string> => (await git(dir, args, env)).toString('utf8').trim();

// Reads many blobs with one git process.
function readBlobs(dir: string, oids: string[], env: Env): Promise<Map<string, Buffer>> {
  return new Promise((resolve, reject) => {
    const found = new Map<string, Buffer>();
    if (oids.length === 0) return resolve(found);
    const p = spawn('git', ['-C', dir, 'cat-file', '--batch'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    p.stdout.on('data', (c: Buffer) => chunks.push(c));
    p.on('error', reject);
    p.on('close', (code) => {
      if (code !== 0) return reject(new Error(`git cat-file ended with ${code}`));
      const all = Buffer.concat(chunks);
      let i = 0;
      while (i < all.length) {
        const nl = all.indexOf(10, i);
        if (nl === -1) break;
        const [oid, type, size] = all.subarray(i, nl).toString().split(' ');
        if (type === 'missing' || !oid || !size) {
          i = nl + 1;
          continue;
        }
        const len = Number(size);
        found.set(oid, all.subarray(nl + 1, nl + 1 + len));
        i = nl + 1 + len + 1;
      }
      resolve(found);
    });
    p.stdin.end(`${oids.join('\n')}\n`);
  });
}

// Where a word is written at a version, by git itself. -o has git print the
// word it found, not the line it is on, so what else the line says never
// reaches Royal. The person's own git settings for grep are put aside, and a
// copy that lacks a file fails here rather than fetch it. Two threads: many
// repos are searched side by side, and more were no faster.
function grep(dir: string, word: string, at: string, env: Env, stop: AbortSignal): Promise<Map<string, Written>> {
  return new Promise((resolve, reject) => {
    const args = ['-C', dir, '-c', 'submodule.recurse=false', '-c', 'grep.fullName=true', '-c', 'grep.threads=2', 'grep', '-n', '-o', '-z', '-I', '-i', '-F', '--no-color', '--no-column', '--no-textconv', '-e', word, at, '--'];
    const p = spawn('git', args, { env: { ...env, GIT_NO_LAZY_FETCH: '1' }, stdio: ['ignore', 'pipe', 'ignore'], signal: stop });
    const found = new Map<string, Written>();
    const head = `${at}:`;
    let rest: Buffer = Buffer.alloc(0);
    let file = '';
    let last = 0;
    // One record: <version>:<file> NUL <line> NUL <the word> newline. A line with the word twice is two records.
    p.stdout.on('data', (d: Buffer) => {
      const buf = rest.length ? Buffer.concat([rest, d]) : d;
      let i = 0;
      for (;;) {
        const a = buf.indexOf(0, i);
        const b = a === -1 ? -1 : buf.indexOf(0, a + 1);
        const c = b === -1 ? -1 : buf.indexOf(10, b + 1);
        if (c === -1) break;
        const name = buf.toString('utf8', i, a);
        const part = name.startsWith(head) ? name.slice(head.length) : name;
        const line = Number(buf.toString('latin1', a + 1, b));
        const w = found.get(part);
        if (!w) found.set(part, { lines: 1, first: line });
        else if (part !== file || line !== last) w.lines++;
        file = part;
        last = line;
        i = c + 1;
      }
      rest = buf.subarray(i);
    });
    p.on('error', reject);
    // 1: the word is nowhere.
    p.on('close', (code) => (code === 0 || code === 1 ? resolve(found) : reject(new Error(`git grep ended with ${code}`))));
  });
}

export class RepoSource implements SourcePlugin {
  readonly kind = 'repo';
  readonly label = '레포 폴더';
  readonly partLabel = '파일';
  readonly selfKind = 'Repository';

  // The committed content of a few files at a version, by one git process.
  async readFiles(location: string, files: string[], at: string): Promise<Map<string, Buffer>> {
    const env = await userEnv();
    const want = new Set(files);
    const oids = new Map<string, string>();
    for (const rec of (await git(location, ['ls-tree', '-r', '-z', '--full-tree', at, '--', ...files], env)).toString('utf8').split('\0')) {
      const tab = rec.indexOf('\t');
      if (tab === -1) continue;
      const [, type, oid] = rec.slice(0, tab).trim().split(/\s+/);
      const file = rec.slice(tab + 1);
      if (type === 'blob' && oid && want.has(file)) oids.set(file, oid);
    }
    const blobs = await readBlobs(location, [...new Set(oids.values())], env);
    const out = new Map<string, Buffer>();
    for (const [file, oid] of oids) {
      const b = blobs.get(oid);
      if (b) out.set(file, b);
    }
    return out;
  }

  async findText(location: string, word: string, at: string, stop: AbortSignal): Promise<Map<string, Written>> {
    return grep(location, word, at, await userEnv(), stop);
  }

  claims(address: string): boolean {
    return !looksRemote(address);
  }

  async open(address: string): Promise<{ location: string; name: string }> {
    const location = localPath(address);
    if (!fs.statSync(location, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`not a folder: ${location}`);
    const env = await userEnv();
    let top: string;
    try {
      top = await text(location, ['rev-parse', '--show-toplevel'], env);
    } catch {
      throw new Error('not a git repo');
    }
    const real = fs.realpathSync(location);
    if (fs.realpathSync(top) !== real) throw new Error(`pick the top folder of the repo: ${top}`);
    await this.ref(real, env);
    return { location: real, name: path.basename(real) };
  }

  // The repo its origin points to, so the same repo is not added twice.
  async identity(location: string): Promise<string | null> {
    const url = await text(location, ['config', '--get', 'remote.origin.url'], await userEnv()).catch(() => '');
    return url ? repoIdentity(url) : null;
  }

  // origin/HEAD when the remote's default branch is known, else HEAD.
  private async ref(dir: string, env: Env): Promise<{ ref: string; label: string; commit: string }> {
    let ref = 'HEAD';
    let label: string;
    try {
      label = await text(dir, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], env);
      ref = 'refs/remotes/origin/HEAD';
    } catch {
      label = await text(dir, ['rev-parse', '--abbrev-ref', 'HEAD'], env).catch(() => 'HEAD');
    }
    let commit: string;
    try {
      commit = await text(dir, ['rev-parse', '--verify', `${ref}^{commit}`], env);
    } catch {
      throw new Error('the repo has no commits');
    }
    return { ref, label, commit };
  }

  async list(location: string, rules: ItemRules, only?: string[], at?: string): Promise<SourceList> {
    const env = await userEnv();
    const head = await this.ref(location, env);
    const commit = at ?? head.commit;
    const versionAt = await text(location, ['show', '-s', '--format=%cI', commit], env);
    const keep = only ? new Set(only) : null;
    const valueFiles = VALUE_FILES.map(globRe);
    const valueFile = (p: string): boolean => valueFiles.some((re) => re.test(p.toLowerCase().split('/').pop() ?? ''));
    const places = rules.valuePaths.map(pathRe);
    const valuePlace = (p: string): boolean => places.some((re) => re.test(p));
    const unreadNames = rules.unreadNames.map(globRe);
    const leftUnread = (p: string): boolean => p.toLowerCase().split('/').some((seg) => unreadNames.some((re) => re.test(seg)));
    const made = rules.generatedPaths.map((g) => globRe(g.replace(/\/+$/, '')));
    const machine = (p: string): boolean => p.toLowerCase().split('/').slice(0, -1).some((seg) => made.some((re) => re.test(seg)));

    const parts: SourcePart[] = [];
    const toRead: { path: string; oid: string }[] = [];
    for (const rec of (await git(location, ['ls-tree', '-r', '-z', '-l', '--full-tree', commit], env)).toString('utf8').split('\0')) {
      const tab = rec.indexOf('\t');
      if (tab === -1) continue;
      const [mode, type, oid, size] = rec.slice(0, tab).trim().split(/\s+/);
      const file = rec.slice(tab + 1);
      if (keep && !keep.has(file)) continue;
      if (type === 'commit') parts.push({ part: file, state: 'listed', reason: 'submodule' });
      else if (type !== 'blob' || !oid) continue;
      else if (mode === '120000') parts.push({ part: file, state: 'listed', reason: 'link' });
      else if (valueFile(file)) parts.push({ part: file, state: 'unread', reason: 'value file' });
      else if (valuePlace(file)) parts.push({ part: file, state: 'unread', reason: 'value place' });
      else if (leftUnread(file)) parts.push({ part: file, state: 'unread', reason: 'unread by the rules' });
      else if (!READABLE.test(file)) parts.push({ part: file, state: 'listed' });
      else if (Number(size) > MAX_BYTES) parts.push({ part: file, state: 'failed', reason: 'too large' });
      else toRead.push({ path: file, oid });
    }

    const blobs = await readBlobs(location, [...new Set(toRead.map((t) => t.oid))], env);
    const items: SourceItem[] = [];
    let n = 0;
    for (const t of toRead) {
      const buf = blobs.get(t.oid);
      const r = buf ? readItems(t.path, buf, rules) : { state: 'failed' as const, reason: 'missing', items: [] };
      const generated = machine(t.path);
      parts.push({ part: t.path, state: r.state, reason: r.reason, generated });
      for (const it of r.items) items.push({ part: t.path, ...it, generated });
      // Let other messages (terminal output) through on big repos.
      if (++n % 100 === 0) await new Promise((res) => setImmediate(res));
    }
    for (const p of parts) p.generated ??= machine(p.part);
    return { version: commit, versionAt, how: `git ${head.label}`, parts, items };
  }

  async changes(location: string, since: string): Promise<Changes | null> {
    const env = await userEnv();
    const { commit } = await this.ref(location, env);
    if (commit === since) return { version: commit, changed: [], removed: [] };
    try {
      await git(location, ['cat-file', '-e', `${since}^{commit}`], env);
    } catch {
      return null; // history was rewritten: list everything again
    }
    const out = (await git(location, ['diff', '--name-status', '-z', '--no-renames', since, commit], env)).toString('utf8').split('\0');
    const changed: string[] = [];
    const removed: string[] = [];
    for (let k = 0; k + 1 < out.length; k += 2) {
      const status = out[k];
      const file = out[k + 1];
      if (!status || !file) continue;
      (status.startsWith('D') ? removed : changed).push(file);
    }
    return { version: commit, changed, removed };
  }
}
