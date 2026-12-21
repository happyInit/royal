import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import * as os from 'node:os';

// Variables a fresh login would also have. Everything else from the parent
// process (for example a host app's session tokens) is left out.
const PASS_EXACT = new Set([
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'SSH_AUTH_SOCK',
  '__CF_USER_TEXT_ENCODING', 'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS',
]);
const PASS_PREFIX = ['LC_', 'XDG_'];

// Used only when the login shell cannot be read.
const DROP_PREFIX = ['ELECTRON_', 'CLAUDECODE', 'CLAUDE_CODE_', 'CLAUDE_AGENT_SDK', 'VSCODE_'];
const DROP_EXACT = new Set(['CLAUDE_PID', 'CLAUDE_EFFORT']);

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

function baseEnv(): Env {
  const env: Env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (PASS_EXACT.has(k) || PASS_PREFIX.some((p) => k.startsWith(p))) env[k] = v;
  }
  env.HOME ??= os.homedir();
  env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin';
  return env;
}

function finish(env: Env): Env {
  delete env.ELECTRON_RUN_AS_NODE;
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'Royal';
  return env;
}

async function resolveEnv(): Promise<Env> {
  const shell = process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
  try {
    return finish(await readLoginShellEnv(shell, baseEnv()));
  } catch (e) {
    console.error(`[env] login shell env failed, using filtered process env: ${(e as Error).message}`);
    const env: Env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v === undefined || DROP_EXACT.has(k) || DROP_PREFIX.some((p) => k.startsWith(p))) continue;
      env[k] = v;
    }
    return finish(env);
  }
}

function readLoginShellEnv(shell: string, base: Env): Promise<Env> {
  const mark = `__ROYAL_ENV_${randomBytes(6).toString('hex')}__`;
  const script = `printf '%s' '${mark}'; /usr/bin/env -0; printf '%s' '${mark}'`;
  return new Promise((resolve, reject) => {
    const child = spawn(shell, ['-l', '-i', '-c', script], { env: base, stdio: ['ignore', 'pipe', 'pipe'] });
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
