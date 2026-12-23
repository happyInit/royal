import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { envReadArgs, filteredProcessEnv, freshEnv, loginShell, terminalEnv } from './loginshell';

// The environment the agents run with: what a fresh login of the person has,
// read once from their login shell. Which shell, the variables it starts with
// and what a terminal adds are in loginshell.ts.

type Env = Record<string, string>;

let cached: Promise<Env> | undefined;

export function userEnv(): Promise<Env> {
  cached ??= resolveEnv();
  return cached;
}

// An installer may add a folder to the login shell's PATH: read it afresh next time.
export function resetUserEnv(): void {
  cached = undefined;
}

async function resolveEnv(): Promise<Env> {
  try {
    return terminalEnv(await readLoginShellEnv(loginShell(), freshEnv()));
  } catch (e) {
    console.error(`[env] login shell env failed, using filtered process env: ${(e as Error).message}`);
    return terminalEnv(filteredProcessEnv());
  }
}

function readLoginShellEnv(shell: string, base: Env): Promise<Env> {
  const mark = `__ROYAL_ENV_${randomBytes(6).toString('hex')}__`;
  const script = `printf '%s' '${mark}'; /usr/bin/env -0; printf '%s' '${mark}'`;
  return new Promise((resolve, reject) => {
    const child = spawn(shell, envReadArgs(script), { env: base, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error('timed out after 10 s'));
    }, 10_000);
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const text = Buffer.concat(chunks).toString('utf8');
      const start = text.indexOf(mark);
      const end = text.lastIndexOf(mark);
      if (start < 0 || end <= start) return reject(new Error('no env markers in shell output'));
      const env: Env = {};
      for (const entry of text.slice(start + mark.length, end).split('\0')) {
        const i = entry.indexOf('=');
        if (i > 0) env[entry.slice(0, i)] = entry.slice(i + 1);
      }
      if (!env.PATH) return reject(new Error('no PATH in shell env'));
      resolve(env);
    });
  });
}
