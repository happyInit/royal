// What every command-line agent shares: run a program, find its installs,
// and run its maker's install script in a terminal.
import { execFile } from 'node:child_process';
import { promises as fs, constants as fsc } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { userEnv } from '../env';
import { shownLine } from '../loginshell';
import type { Command, Detection, Install } from '../types';

type Env = Record<string, string>;

export const VERSION_RE = /(\d+)\.(\d+)\.(\d+)/;

export interface RunResult {
  code: number | string | null;
  stdout: string;
  stderr: string;
}

export function run(file: string, args: string[], env: Env, timeoutMs: number, cwd?: string): Promise<RunResult> {
  return new Promise((resolve) => {
    execFile(file, args, { env, cwd, timeout: timeoutMs, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      const code = err ? ((err as NodeJS.ErrnoException).code ?? null) : 0;
      resolve({ code: code as number | string | null, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

async function isExecutable(p: string): Promise<boolean> {
  try {
    const st = await fs.stat(p);
    if (!st.isFile()) return false;
    await fs.access(p, fsc.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface Candidate {
  p: string;
  source: string;
}

// The login shell's PATH first (what the user's terminal finds by name), then
// the folders installers usually use.
export function usualPlaces(bin: string, env: Env): Candidate[] {
  const list: Candidate[] = [];
  for (const dir of (env.PATH ?? '').split(path.delimiter)) if (dir) list.push({ p: path.join(dir, bin), source: 'PATH' });
  list.push({ p: path.join(os.homedir(), '.local', 'bin', bin), source: 'official installer' });
  list.push({ p: path.join('/opt/homebrew/bin', bin), source: 'Homebrew' });
  list.push({ p: path.join('/usr/local/bin', bin), source: 'system' });
  return list;
}

// Runs a maker's install script in a terminal, its line shown first.
export async function installScript(line: string): Promise<Command> {
  return shownLine(line, os.homedir(), await userEnv());
}

// An agent that is one command-line program.
export abstract class CliAgent {
  abstract readonly name: string;
  private installs: Install[] = [];
  private detected = false;

  // Where to look, in order.
  protected abstract places(env: Env): Promise<Candidate[]>;

  async detect(): Promise<Detection> {
    const env = await userEnv();
    const seen = new Set<string>();
    const installs: Install[] = [];
    for (const c of await this.places(env)) {
      if (!(await isExecutable(c.p))) continue;
      const realPath = await fs.realpath(c.p).catch(() => c.p);
      if (seen.has(realPath)) continue;
      seen.add(realPath);
      const r = await run(c.p, ['--version'], env, 8000);
      const m = VERSION_RE.exec(r.stdout);
      if (r.code === 0 && m) installs.push({ path: c.p, realPath, version: m[0], source: c.source });
      else if (r.code === null) {
        // It gave no answer in time (the computer was busy): one that was here
        // before is still here. Taken for gone, it would hide every board.
        const before = this.installs.find((i) => i.realPath === realPath);
        if (before) installs.push(before);
      }
    }
    this.installs = installs;
    this.detected = true;
    return { installs, selected: installs[0] ?? null, checkedAt: new Date().toISOString() };
  }

  protected async current(): Promise<Install> {
    if (!this.detected) await this.detect();
    const inst = this.installs[0];
    if (!inst) throw new Error(`${this.name} is not installed`);
    return inst;
  }
}
