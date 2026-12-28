// The person's own shell, in one place (12-23, the person: the values that pick
// and start the shell sit together, so another platform changes this file only):
// which shell, how it starts, the environment it starts with, and how to tell
// that a command runs in it. The plain terminal tab (K-84) and the reading of
// the login environment for the agents (env.ts) both take them from here.
import * as os from 'node:os';
import * as path from 'node:path';
import type { Command } from './types';

type Env = Record<string, string>;

// Variables a fresh login would also have. Everything else from the parent
// process (for example a host app's session tokens) is left out.
const PASS_EXACT = new Set([
  'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'SSH_AUTH_SOCK',
  '__CF_USER_TEXT_ENCODING', 'DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS',
]);
const PASS_PREFIX = ['LC_', 'XDG_'];
// The system's own folders, before the shell's profile files add the person's.
const SYSTEM_PATH = '/usr/bin:/bin:/usr/sbin:/sbin';

// Taken out of the process's environment only when the login shell cannot be
// read: what a host app (an editor, an agent session) put there for itself.
const DROP_PREFIX = ['ELECTRON_', 'CLAUDECODE', 'CLAUDE_CODE_', 'CLAUDE_AGENT_SDK', 'VSCODE_'];
const DROP_EXACT = new Set(['CLAUDE_PID', 'CLAUDE_EFFORT']);

// The shell a new login gets: the one in the person's account, as a terminal's
// "default login shell" is. Windows has no login shell of this kind; its
// terminal tab is not made yet.
export function loginShell(): string {
  if (process.platform === 'win32') throw new Error('a shell tab is not made for Windows yet');
  let account = '';
  try {
    account = os.userInfo().shell ?? '';
  } catch {
    // No account entry for this user: the environment's word, then the system's.
  }
  return account || process.env.SHELL || (process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh');
}

// A fresh login's environment: the variables above from this process and the
// system's PATH. The shell's own profile files add the rest.
export function freshEnv(): Env {
  const env: Env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (PASS_EXACT.has(k) || PASS_PREFIX.some((p) => k.startsWith(p))) env[k] = v;
  }
  env.HOME ??= os.homedir();
  env.PATH = SYSTEM_PATH;
  return env;
}

// This process's environment without what a host app put there, for when the
// login shell cannot be read.
export function filteredProcessEnv(): Env {
  const env: Env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined || DROP_EXACT.has(k) || DROP_PREFIX.some((p) => k.startsWith(p))) continue;
    env[k] = v;
  }
  return env;
}

// What a terminal sets for the programs in it.
export function terminalEnv(env: Env): Env {
  delete env.ELECTRON_RUN_AS_NODE;
  env.TERM = 'xterm-256color';
  env.COLORTERM = 'truecolor';
  env.TERM_PROGRAM = 'Royal';
  return env;
}

// The terminal shows UTF-8 only. LANG is kept when it names a UTF or EUC
// encoding and set otherwise, as VS Code's terminal does by default
// (terminal.integrated.detectLocale 'auto', code.visualstudio.com/docs/terminal/advanced).
// The shell's profile files may set it again.
function utf8Lang(env: Env): Env {
  if (!/utf-?8|euc/i.test(env.LANG ?? '')) env.LANG = 'en_US.UTF-8';
  return env;
}

// The arguments that read the login environment once: the same shell, as a
// login shell and interactive (its profile files run), printing its environment.
export function envReadArgs(script: string): string[] {
  return ['-l', '-i', '-c', script];
}

// The plain terminal tab (K-84): the login shell started as a login shell, as
// terminals on macOS do ("standalone macOS terminals all run as login shells by
// default", code.visualstudio.com/docs/terminal/profiles). It reads its own
// profile files, so the person gets what a new window of their terminal has.
export function shellCommand(cwd: string): Command {
  return { file: loginShell(), args: ['-l'], cwd, env: utf8Lang(terminalEnv(freshEnv())) };
}

// One line (the person's own, or a maker's install line), run by the system's
// shell in the login environment read once (env.ts), so no profile file runs
// again for it. In a terminal tab the line is printed first, so the person sees
// exactly what runs; a tool's check (J-148) runs with no terminal.
const LINE_SHELL = '/bin/bash';

export function shownLine(line: string, cwd: string, env: Env): Command {
  return { file: LINE_SHELL, args: ['-c', `set -o pipefail; printf '\\033[2m$ %s\\033[0m\\n' "$1"; eval "$1"`, 'line', line], cwd, env };
}

export function quietLine(line: string): { file: string; args: string[] } {
  return { file: LINE_SHELL, args: ['-c', line] };
}

// A command runs in a shell tab when the program in front of its terminal (its
// foreground process, read by node-pty) is not the shell itself. Jobs left
// behind with & do not count: a prompt's own helpers run that way too, and the
// tab would ask every time.
export function commandInFront(front: string, shellFile: string): string | null {
  const name = front.replace(/^-/, '');
  return name && name !== path.basename(shellFile) ? name : null;
}
