// Starts the built core the same way the Electron shell does and checks the
// step 1 promises for every agent: find it, read sign-in state, run it in a
// terminal. The install step runs with ROYAL_FAKE_INSTALL=1, so it only shows
// the official command and installs nothing.
// Usage: node tools/core-check.mjs [--cwd <folder>]
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electron = require('electron'); // path to the Electron binary
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const cwd = opt('--cwd') ?? process.cwd();

const core = spawn(electron, ['dist/core/main.js'], {
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_FAKE_INSTALL: '1' },
  stdio: ['pipe', 'pipe', 'inherit'],
});
const pending = new Map();
const output = new Map();
const exits = new Map();
let nextId = 1;
createInterface({ input: core.stdout }).on('line', (line) => {
  const msg = JSON.parse(line);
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
    if (fn()) return true;
    await wait(100);
  }
  return false;
};
// Strip terminal escape codes so the screen text can be read.
const plain = (s) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07]*\x07/g, '').replace(/\x1b[()][0-9A-Za-z]/g, '');
const lines = (id) => plain(output.get(id) ?? '').split(/\r?\n/).map((l) => l.trimEnd()).filter(Boolean);

try {
  const list = await call('plugins.list');
  console.log('plugins:', JSON.stringify(list.map((p) => `${p.id}:${p.attached ? 'registered' : 'not registered'}`)));
  for (const { id } of list) {
    console.log(`\n== ${id}`);
    try {
      await call('agent.authStatus', { plugin: id });
      console.log('auth before registering: answered (should have been refused)');
      process.exitCode = 1;
    } catch (e) {
      console.log(`auth before registering: refused (${e.message})`);
    }
    const det = await call('agent.detect', { plugin: id });
    console.log(`installs: ${det.installs.length}`);
    for (const i of det.installs) console.log(`  ${i.version}  ${i.source}  ${i.path}`);
    console.log(`selected: ${det.selected ? `${det.selected.version} ${det.selected.path}` : 'none'}`);
    console.log('register:', JSON.stringify((await call('plugins.attach', { plugin: id })).attached));
    console.log('auth:', JSON.stringify(await call('agent.authStatus', { plugin: id })));

    const inst = randomUUID();
    await call('terminal.open', { id: inst, kind: 'install', plugin: id, cwd, cols: 120, rows: 10 });
    await until(() => exits.has(inst), 5000);
    console.log(`install step (fake): exit ${exits.get(inst)} · ${lines(inst).join(' | ')}`);

    if (det.selected) {
      const term = randomUUID();
      await call('terminal.open', { id: term, kind: 'session', plugin: id, cwd, cols: 120, rows: 36 });
      await until(() => plain(output.get(term) ?? '').trim().length > 200 || exits.has(term), 15000);
      console.log(`session: ${plain(output.get(term) ?? '').length} chars, exited: ${exits.has(term) ? exits.get(term) : 'no'}`);
      console.log(lines(term).slice(0, 12).join('\n'));
      await call('terminal.close', { id: term });
    } else {
      try {
        await call('terminal.open', { id: randomUUID(), kind: 'session', plugin: id, cwd, cols: 120, rows: 36 });
        console.log('session without an install: opened (should have failed)');
        process.exitCode = 1;
      } catch (e) {
        console.log(`session without an install: refused (${e.message})`);
      }
    }
    if (id === 'claude') {
      // MCP servers Claude Code already has for this folder: names and states only.
      const found = await call('agent.listMcp', { plugin: id, cwd });
      console.log(`mcp found: ${found.length} · states ${JSON.stringify(found.map((t) => t.state))}`);
    }
    console.log('unregister:', JSON.stringify((await call('plugins.detach', { plugin: id })).attached));
  }
} catch (e) {
  console.error('check failed:', e.message);
  process.exitCode = 1;
} finally {
  core.stdin.end();
}
