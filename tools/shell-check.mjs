// The shell tab (K-84) through the core alone: no agent, no network, a
// throwaway home and data folder. The core starts with variables a host app
// (an editor, an agent session) would leave around it; none may reach the shell.
// Usage: node build.mjs && node tools/shell-check.mjs
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const require = createRequire(import.meta.url);
const electron = require('electron');
const root = mkdtempSync(join(tmpdir(), 'royal-shellcheck-'));
const home = join(root, 'home');
const data = join(root, 'data');
const work = join(root, 'work');
for (const d of [home, data, work]) mkdirSync(d, { recursive: true });
// An empty profile: the check reads what Royal gives the shell, not the person's own files.
writeFileSync(join(home, '.zshrc'), '');
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, ROYAL_AI_WORK: 'off', HOME: home, CLAUDECODE: '1', VSCODE_PID: '1', HOST_TOKEN_FOR_CHECK: 'x' };
delete env.LANG;
const core = spawn(electron, ['dist/core/main.js'], { env, stdio: ['pipe', 'pipe', 'inherit'] });

const pending = new Map();
const output = new Map();
const exits = new Map();
let nextId = 1;
createInterface({ input: core.stdout }).on('line', (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.event === 'terminal.data') output.set(msg.params.id, (output.get(msg.params.id) ?? '') + msg.params.data);
  else if (msg.event === 'terminal.exit') exits.set(msg.params.id, msg.params.exitCode);
  else if (pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  }
});
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    core.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await wait(100);
  }
  return false;
};
// eslint-disable-next-line no-control-regex
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\r/g, '');
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `: ${detail}` : ''}`);
};
const sleeping = (n) => {
  try {
    return execFileSync('/usr/bin/pgrep', ['-f', `^sleep ${n}$`]).toString().trim() !== '';
  } catch {
    return false;
  }
};

try {
  const folder = await call('terminal.folder');
  check('with no work folder set, tabs open in the home folder', folder === home, folder);

  // A shell in the folder given, the line typed runs, and the environment is a fresh login's.
  const a = randomUUID();
  await call('terminal.open', { id: a, kind: 'shell', plugin: '', cwd: work, cols: 120, rows: 20 });
  await wait(400);
  await call('terminal.write', { id: a, data: 'echo "out:$((6*7)):${CLAUDECODE-none}:${VSCODE_PID-none}:${HOST_TOKEN_FOR_CHECK-none}:$LANG:$TERM_PROGRAM"; pwd -P\r' });
  const ran = await until(() => plain(output.get(a) ?? '').includes('out:42:'), 5000);
  const screen = plain(output.get(a) ?? '');
  const said = (/out:42:[^\n]*/.exec(screen) ?? [''])[0].trim();
  check('a shell tab opens without any agent and runs the line typed', ran);
  check("none of the app's own environment reaches the shell (CLAUDECODE, VSCODE_*, others)", said.startsWith('out:42:none:none:none:'), said);
  check('LANG is UTF-8 when the app had none, TERM_PROGRAM says Royal', said.endsWith(':en_US.UTF-8:Royal'), said);
  check('the shell runs in the folder given', screen.includes(realpathSync(work)));

  // A command in front is told apart from the shell alone, and closing ends both.
  const idle = await call('terminal.busy', { id: a });
  await call('terminal.write', { id: a, data: 'sleep 33\r' });
  const busy = await until(async () => (await call('terminal.busy', {})).some((b) => b.id === a && b.command === 'sleep'), 5000);
  check('no command in front: not busy; sleep in front: busy, named', idle.length === 0 && busy, JSON.stringify(await call('terminal.busy', { id: a })));
  await call('terminal.close', { id: a });
  const ended = await until(() => exits.has(a) && !sleeping(33), 5000);
  check('closing the tab ends the shell and the command in it', ended);

  // No folder given: where the sessions run (here the home folder).
  const b = randomUUID();
  await call('terminal.open', { id: b, kind: 'shell', plugin: '', cols: 120, rows: 20 });
  await wait(400);
  await call('terminal.write', { id: b, data: 'echo "at:$(pwd -P)"\r' });
  const homeRan = await until(() => plain(output.get(b) ?? '').includes(`at:${realpathSync(home)}`), 5000);
  check('a shell tab without a folder opens where the sessions run', homeRan);
  await call('terminal.close', { id: b });
} catch (e) {
  check('the check ran to the end', false, e.message);
} finally {
  core.stdin.end();
  await wait(500);
  rmSync(root, { recursive: true, force: true });
  const failed = results.filter((r) => !r).length;
  console.log(`shell-check: ${results.length - failed} ok, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
