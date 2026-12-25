// The second source part: a repo on another computer, by its address (https,
// ssh, git or user@host:path). Royal keeps its own copy of the latest commit
// of the default branch (a shallow clone, files not checked out) in its data
// folder, and fetches before each read. git signs in with the person's own
// setup (for example a credential helper); Royal never sees the credentials.
// The copy is read like a repo folder.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { userEnv } from '../env';
import { looksRemote, parseRemote, repoIdentity } from './address';
import type { RepoSource } from './repo';
import type { Changes, ItemRules, SourceList, SourcePlugin, Written } from './types';

function git(args: string[], env: Record<string, string>, timeout: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { env, timeout, maxBuffer: 16 << 20 }, (err, _out, stderr) => {
      if (!err) return resolve();
      const lines = String(stderr).split('\n').map((l) => l.trim()).filter(Boolean);
      reject(new Error(`cannot download: ${lines.find((l) => /^(fatal|error|remote):/i.test(l)) ?? lines[0] ?? err.message}`));
    });
  });
}

export class RemoteRepoSource implements SourcePlugin {
  readonly kind = 'remote';
  readonly label = '레포 주소';
  readonly partLabel = '파일';
  readonly selfKind = 'Repository';

  constructor(
    private readonly root: string,
    private readonly folder: RepoSource,
  ) {}

  claims(address: string): boolean {
    return looksRemote(address);
  }

  // Where the copy of a repo lives: <root>/<host>/<path on the host>.
  private dir(location: string): string {
    const r = parseRemote(location);
    return path.join(this.root, r.host.replace(/[^\w.-]/g, '_'), ...r.repoPath.split('/'));
  }

  // Checks the address only; the copy is taken by the first read.
  async open(address: string): Promise<{ location: string; name: string }> {
    const r = parseRemote(address);
    return { location: r.url, name: r.name };
  }

  async identity(location: string): Promise<string | null> {
    return repoIdentity(location);
  }

  // Takes the copy the first time, then fetches the newest commit. git never
  // asks for a password here: without a working sign-in it fails at once.
  async refresh(location: string): Promise<void> {
    const r = parseRemote(location);
    const dir = this.dir(location);
    const env = { ...(await userEnv()), GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' };
    if (fs.existsSync(path.join(dir, '.git'))) {
      await git(['-C', dir, 'fetch', '--depth', '1', '--no-tags', '--prune', 'origin'], env, 5 * 60_000);
      return;
    }
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    const part = `${dir}.part`;
    fs.rmSync(part, { recursive: true, force: true });
    try {
      await git(['clone', '--depth', '1', '--single-branch', '--no-tags', '--no-checkout', '--', r.url, part], env, 10 * 60_000);
      fs.renameSync(part, dir);
    } finally {
      fs.rmSync(part, { recursive: true, force: true });
    }
  }

  // The copy goes when the source is taken out.
  async forget(location: string): Promise<void> {
    const dir = this.dir(location);
    if (path.relative(this.root, dir).startsWith('..')) return;
    fs.rmSync(dir, { recursive: true, force: true });
  }

  list(location: string, rules: ItemRules, only?: string[], at?: string): Promise<SourceList> {
    return this.folder.list(this.dir(location), rules, only, at);
  }

  changes(location: string, since: string): Promise<Changes | null> {
    return this.folder.changes(this.dir(location), since);
  }

  readFiles(location: string, files: string[], at: string): Promise<Map<string, Buffer>> {
    return this.folder.readFiles(this.dir(location), files, at);
  }

  findText(location: string, word: string, at: string, stop: AbortSignal): Promise<Map<string, Written>> {
    return this.folder.findText(this.dir(location), word, at, stop);
  }
}
