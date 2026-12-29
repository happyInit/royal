// A tool's own sign-in in the login list (J-148): the built core with a
// stand-in tool and a stand-in claude.
//   node build.mjs && node tools/logins-check.mjs
// Nothing goes over the network, no real agent and no real tool runs. The parts
// run side by side, each on a core with a home and a data folder of its own.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const electron = createRequire(import.meta.url)('electron');
let failed = 0;
let passed = 0;
const lines = [];
const expect = (label, got, want) => {
  const ok = got === want;
  ok ? passed++ : failed++;
  lines.push(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${String(got).slice(0, 300)}${ok ? '' : ` (want ${want})`}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// Printed by the stand-in's check: Royal may not have it anywhere.
const PRINTED = 'printed-by-the-check-7f3a';

// signer whoami <who>: 0 when <who>'s file says in, 1 when not. The file is
// read first, then it takes a moment (lag). signer login <who>: signs in.
function writeTool(bin, rec) {
  writeFileSync(
    join(bin, 'signer'),
    `#!/bin/bash
echo "$1 $2 $(pwd -P)" >> '${rec}/calls'
case "$1" in
  whoami)
    echo '${PRINTED}'; echo '${PRINTED}' >&2
    said=$(cat '${rec}/'"$2" 2>/dev/null)
    [ -f '${rec}/lag' ] && sleep "$(cat '${rec}/lag')"
    [ "$said" = in ] ;;
  login) sleep "\${3:-0}"; echo in > '${rec}/'"$2"; echo "$2 is in" ;;
  alone) [ ! -t 0 ] && ! read -r x && ! { : < /dev/tty; } 2>/dev/null ;;
  stay) sleep 41 & echo "$! $$" > '${rec}/stay'; wait ;;
  exit) exit "$2" ;;
  die) kill -9 $$ ;;
esac
`,
  );
  chmodSync(join(bin, 'signer'), 0o755);
  writeFileSync(join(bin, 'plain-file'), 'no program\n');
}

// A program that serves a tool and signs it in too, with help of its own: the
// words it is given. It notes each way it was called. more: its size changes.
const HELP = `acme 1.0, the tracker\n\nUsage: acme <command>\n\n  \x1b[1mlogin\x1b[0m      Sign in (opens the browser)\n  logout     Sign out\n  whoami     Who is signed in\n  mcp        Serve the tools\n`;
function writeProgram(file, rec, help = HELP, more = '') {
  writeFileSync(
    file,
    `#!/bin/bash
# ${more}
echo "$(basename "$0") $*" >> '${rec}/calls'
case "$1" in
  --help) ${help === null ? `sleep 43 & echo "$! $$" > '${rec}/helping'; wait` : `cat <<'END'\n${help}END`}
    ;;
  whoami) echo '${PRINTED}'; [ "$(cat '${rec}/acme' 2>/dev/null)" = in ] ;;
  login) echo in > '${rec}/acme'; echo signed in ;;
esac
`,
  );
  chmodSync(file, 0o755);
}
// A key in a server's settings: Royal may not have it anywhere either.
const KEY = 'a-key-in-the-settings-91c2';

// Its message is a script: [["call", tool, went wrong?, a subagent's?], …];
// then it reports.
function writeAgent(bin) {
  writeFileSync(
    join(bin, 'claude'),
    `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === '--version' && require('fs').existsSync(process.env.HOME + '/../rec/busy')) return void setTimeout(() => undefined, 20000);
if (a[0] === '--version') { console.log('2.1.300 (Claude Code)'); process.exit(0); }
if (a[0] === 'auth') { console.log('{"loggedIn": true, "authMethod": "claude.ai"}'); process.exit(0); }
if (a[0] === 'mcp') { console.log(''); process.exit(0); }
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const says = (content, more) => out({ ...more, type: 'assistant', message: { model: 'test-model', usage: { input_tokens: 1, output_tokens: 1 }, content } });
let n = 0;
let buf = '';
process.stdin.setEncoding('utf8').on('data', (d) => {
  buf += d;
  for (let nl; (nl = buf.indexOf('\\n')) >= 0; ) {
    const m = JSON.parse(buf.slice(0, nl));
    buf = buf.slice(nl + 1);
    if (m.type === 'control_request') {
      const s = m.request.subtype;
      const kept = process.env.HOME + '/../rec/servers';
      const servers = require('fs').existsSync(kept) ? JSON.parse(require('fs').readFileSync(kept, 'utf8')) : [['tracker', 'connected'], ['claude.ai Example Docs', 'connected'], ['broken', 'failed'], ['asks', 'needs-auth']].map(([name, status]) => ({ name, status }));
      const response = s === 'mcp_status' ? { mcpServers: servers } : s === 'initialize' ? { models: [{ value: 'opus', resolvedModel: 'x', displayName: 'Opus', supportsEffort: true, supportedEffortLevels: ['high'] }] } : {};
      out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response } });
      continue;
    }
    const text = (m.message.content.find((x) => x.type === 'text') || {}).text || '';
    out({ type: 'system', subtype: 'init', session_id: 'sess-1', model: 'test-model', slash_commands: [] });
    // The script alone: Royal's own lines may stand before and after it.
    const at = text.lastIndexOf('[["call"');
    for (const [, tool, bad, sub] of at < 0 ? [] : JSON.parse(text.slice(at, text.indexOf(']]', at) + 2))) {
      const id = 't' + ++n;
      const from = sub ? { parent_tool_use_id: 'agent-1' } : {};
      says([{ type: 'tool_use', id, name: tool, input: {} }], from);
      out({ ...from, type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: bad, content: bad ? 'you are not signed in' : 'fine' }] } });
    }
    says([{ type: 'text', text: '[Turn · High Card] words' }]);
    out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0 });
  }
});
process.stdin.on('end', () => process.exit(0));
`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
}

async function start(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'royal-logins-'));
  const [home, bin, data, work, rec] = ['home', 'bin', 'data', 'work', 'rec'].map((d) => join(root, d));
  for (const d of [home, bin, data, work, rec]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
  writeTool(bin, rec);
  writeAgent(bin);
  let core;
  let n = 1;
  // All the core wrote, to look for what it may not have.
  let all = '';
  const pending = new Map();
  const events = [];
  const boot = () => {
    core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, ROYAL_AI_WORK: 'off', ROYAL_CHECK_MS: '4000', HOME: home, ...extra }, stdio: ['pipe', 'pipe', 'pipe'] });
    core.stderr.on('data', (d) => (all += d));
    let buf = '';
    core.stdout.setEncoding('utf8').on('data', (d) => {
      all += d;
      buf += d;
      for (let nl; (nl = buf.indexOf('\n')) >= 0; ) {
        const m = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (m.event) events.push(m);
        const p = m.event ? undefined : pending.get(m.id);
        pending.delete(m.id);
        if (p) (m.error ? p.no(new Error(m.error.message)) : p.yes(m.result));
      }
    });
  };
  const call = (method, params = {}) =>
    new Promise((yes, no) => {
      const id = n++;
      // One never answered fails the check instead of holding it.
      const late = setTimeout(() => no(new Error(`${method} did not answer`)), 20_000);
      const over = (end) => (v) => (clearTimeout(late), end(v));
      pending.set(id, { yes: over(yes), no: over(no) });
      core.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  const gone = async () => {
    const over = new Promise((r) => core.on('exit', r));
    core.stdin.end();
    await over;
  };
  const until = async (what, cond, ms = 15_000) => {
    for (const t = Date.now(); !(await cond()); await wait(20)) if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
  };
  boot();
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  for (const name of ['tracker', 'claude.ai Example Docs', 'broken', 'asks']) await call('ssot.choose', { kind: 'mcp', name, on: true });
  // A time in it as HH:MM, whatever it is.
  const look = (r) => `${r.state}${r.says ? `/${r.says}` : ''}${r.note ? ` (${r.note.replace(/\b\d\d:\d\d\b/g, 'HH:MM')})` : ''}${r.login ? ` ${r.login.kind}${r.login.kind === 'tool-login' ? `:${r.login.arg}` : ''}` : ''}`;
  const h = {
    root, data, work, rec, call, until, events,
    all: () => all,
    is: (who, state) => writeFileSync(join(rec, who), state),
    // How often the tool was called so, and where.
    calls: (what) => (existsSync(join(rec, 'calls')) ? readFileSync(join(rec, 'calls'), 'utf8').trim().split('\n') : []).filter((l) => l.startsWith(what)),
    set: async (name, check, login = '') => look(await call('logins.setCommands', { name, check, login })),
    row: async (name, again) => look((await call('logins.state', { again })).find((r) => r.name === name)),
    // The same row asked for by itself.
    one: async (name, again) => look(await call('logins.tool', { name, again })),
    refused: (method, params) => call(method, params).then(() => 'taken', (e) => e.message),
    // Runs a terminal to its end: its exit code and what it showed.
    terminal: async (login) => {
      const id = `t${n}`;
      await call('terminal.open', { id, kind: 'tool-login', plugin: '', login, cols: 200, rows: 24 });
      await until('the terminal to end', () => events.some((e) => e.event === 'terminal.exit' && e.params.id === id));
      const shown = events.filter((e) => e.event === 'terminal.data' && e.params.id === id).map((e) => e.params.data).join('');
      return `${events.find((e) => e.event === 'terminal.exit' && e.params.id === id).params.exitCode} ${shown.replace(/\x1b\[[0-9;?]*[a-z]/gi, '').replace(/\s+/g, ' ').trim()}`;
    },
    // A board whose session makes these calls, until it has reported.
    board: async (...calls) => {
      const b = await call('boards.open', { task: JSON.stringify(calls.map((c) => ['call', ...c])) });
      await until('the report', async () => (await call('boards.view', { id: b.id })).records.some((r) => r.kind === 'report'));
      return b.id;
    },
    // What the screen was told to read again, since the last mark.
    changes: () => events.slice(h.from).filter((e) => e.event === 'logins.changed').map((e) => e.params.name).sort().join(),
    from: 0,
    mark: () => (h.from = events.length),
    commands: async (name) => (await call('logins.commands', { name })),
    restart: async () => {
      await gone();
      boot();
    },
    gone,
    end: async () => {
      if (core.exitCode === null) await gone();
      await wait(100);
      rmSync(root, { recursive: true, force: true });
    },
  };
  return h;
}

// ---- The list and the two commands, before any board.
async function list(h) {
  const { is, set, row, one, calls, refused } = h;
  expect('no commands: as the agent says it', await row('tracker'), 'unknown (Iris 작업 폴더를 정하면 봅니다)');
  await h.call('iris.folder', { folder: h.work });
  expect('no commands, a work folder set', await row('tracker'), 'unknown (판을 열면 봅니다)');
  expect('the row carries its commands, empty', JSON.stringify((await h.call('logins.state')).find((r) => r.name === 'tracker').commands), '{"check":"","login":""}');

  is('a', 'out');
  expect('saved: asked at once, signed out, its sign-in to press', await set('tracker', 'signer whoami a', 'signer login a'), 'out tool-login:tracker');
  await row('tracker');
  expect('the list read right after a save does not ask again', calls('whoami a').length, 1);
  is('a', 'in');
  await wait(1100);
  expect('one that is out is asked again each time the list opens', await row('tracker'), 'ok');
  const asked = calls('whoami a').length;
  await row('tracker');
  await row('tracker');
  expect('one that is in is not asked again a moment later', calls('whoami a').length - asked, 0);
  is('a', 'out');
  expect('…but is when all are to be', await row('tracker', true), 'out tool-login:tracker');
  is('a', 'in');
  expect('…or it is itself', await one('tracker', true), 'ok');
  is('a', 'out');
  await one('broken', true);
  expect('…and not when another one is', await row('tracker'), 'ok');
  expect('run in the work folder', calls('whoami a').every((l) => l === `whoami a ${realpathSync(h.work)}`), true);

  // Its sign-in, in a terminal: the line first, then what it does.
  expect('the sign-in runs in a terminal tab, its line shown first', await h.terminal('tracker'), '0 $ signer login a a is in');
  expect('signed in after it', await one('tracker', true), 'ok');
  expect('the screen names the tool only: a command it sends is not run', await refused('terminal.open', { id: 'x', kind: 'tool-login', plugin: '', login: 'signer login a', cols: 80, rows: 24 }), '이 도구에는 로그인 명령이 없습니다');

  // What a check can answer.
  expect('any other exit code: signed out', await set('tracker', 'signer exit 3', 'signer login a'), 'out tool-login:tracker');
  expect('a command that is not there says nothing about it', await set('tracker', 'signerr whoami a', 'signer login a'), 'unknown (명령을 찾지 못함) tool-login:tracker');
  expect('nor one that is no program', await set('tracker', `'${join(h.root, 'bin', 'plain-file')}'`), 'unknown (명령을 실행할 수 없음) session');
  for (const line of ['exec signer die', 'signer die', 'signer die 2>/dev/null', 'true && signer die'])
    expect(`nor one cut off: ${line}`, await set('tracker', line), 'unknown (명령이 도중에 멈춤) session');
  await set('tracker', 'signer exit 127');
  await wait(1100);
  await row('tracker');
  expect('one that gave no answer is not asked again a moment later either', calls('exit 127').length, 1);
  expect('nor one that does not end', await set('tracker', 'signer stay'), 'unknown (4초 안에 답이 없음) session');
  const [left, self] = readFileSync(join(h.rec, 'stay'), 'utf8').trim().split(' ').map(Number);
  await wait(100);
  expect('…which ends with what it started', `${alive(left)} ${alive(self)}`, 'false false');
  expect('it has no terminal and nothing to read', await set('tracker', 'signer alone'), 'ok');
  expect('a line of the shell works as in a terminal', await set('tracker', 'signer whoami a | grep -q printed && test "$HOME" = ~'), 'ok');
  expect('…and one that looks for the tool’s own words (README)', `${await set('tracker', "! signer whoami a 2>&1 | grep -q 'printed'")} | ${await set('tracker', "! signer whoami a 2>&1 | grep -q 'not signed in'")}`, 'out session | ok');

  // The work folder is out of reach just now, itself or by the one it is in:
  // said, and asked again once it can be reached.
  const outer = join(h.root, 'outer');
  const inner = join(outer, 'inner');
  mkdirSync(inner, { recursive: true });
  await h.call('iris.folder', { folder: inner });
  for (const [what, dir] of [['the folder', inner], ['the one it is in', outer]]) {
    chmodSync(dir, 0o000);
    const shut = await set('tracker', 'signer whoami a').catch((e) => e.message);
    chmodSync(dir, 0o755);
    expect(`${what} cannot be entered: said, and asked again after`, `${shut} | ${await row('tracker', true)}`, 'unknown (명령을 실행할 수 없음) session | ok');
  }
  await h.call('iris.folder', { folder: h.work });

  // A check alone, a sign-in alone, neither.
  // A slow check holds neither another tool nor its own correction.
  void h.set('broken', 'signer stay').catch(() => undefined);
  await h.until('the slow check to start', () => calls('stay').length > 1);
  const t0 = Date.now();
  const quick = `${await set('tracker', 'signer exit 0')} ${await one('tracker', true)}`;
  await wait(50);
  const slowPids = readFileSync(join(h.rec, 'stay'), 'utf8').trim().split(' ').map(Number);
  const right = await set('broken', 'signer exit 0');
  expect('another tool’s slow check holds nothing, and a new line ends the old one', `${quick} ${right} ${Date.now() - t0 < 2500}`, 'ok ok ok true');
  await wait(100);
  expect('…with what it started', slowPids.map(alive).join(' '), 'false false');
  await set('broken', '', '');

  is('b', 'out');
  expect('a check with no sign-in: the agent’s own screen, as before', await set('tracker', 'signer whoami b'), 'out session');
  expect('a sign-in with no check: not known, its button always there', await set('tracker', '', 'signer login b'), 'unknown (판을 열면 봅니다) tool-login:tracker');
  expect('neither: as before', await set('tracker', '  ', ''), 'unknown (판을 열면 봅니다)');

  // What is not kept: a key in the line itself, however it is given.
  const token = ['gh', 'p_', 'A1b2C3d4E5'.repeat(3)].join('');
  const hex = 'deadbeef'.repeat(5);
  const NO_KEY = '키나 토큰은 적지 않습니다. 그 도구가 가진 것을 쓰게 하세요';
  await set('tracker', 'signer whoami b', 'signer login b');
  for (const [what, check, want] of [
    ['two lines', 'signer whoami a\nsigner login a', '명령은 한 줄로 적습니다'],
    ['a line too long', `signer ${'x '.repeat(600)}`, '명령이 너무 깁니다'],
    ['a token', `signer whoami --with ${token}`, NO_KEY],
    ['a token in an address', `git ls-remote https://x:${token}@example.invalid/a/b`, NO_KEY],
    ['a password in an address', 'curl -sf https://bob:hunter2hunter2@example.invalid/me', NO_KEY],
    ['a token in an address’s query', `curl -sf 'https://example.invalid/me?access_token=${hex}'`, NO_KEY],
    ['a password after =', 'signer whoami --password=hunter22', NO_KEY],
    ['a password after a space', 'signer whoami --password hunter22', NO_KEY],
    ['a token after a space', `signer --token "${hex}" whoami`, NO_KEY],
    ['a token in a variable', `SIGNER_TOKEN=${hex} signer whoami`, NO_KEY],
    ['a token in a header', `curl -H 'Authorization: Bearer ${hex}' https://example.invalid/me`, NO_KEY],
    ['a user and password', 'curl -u bob:pw https://example.invalid/me', NO_KEY],
  ])
    expect(`refused: ${what}`, await refused('logins.setCommands', { name: 'tracker', check, login: '' }), want);
  expect('refused in the sign-in too', await refused('logins.setCommands', { name: 'tracker', check: '', login: `signer login --password ${hex}` }), NO_KEY);
  expect('refused: a tool that was not chosen', await refused('logins.setCommands', { name: 'other', check: 'signer whoami a', login: '' }), '고른 도구가 아닙니다');
  expect('a refusal changes nothing', JSON.stringify(await h.call('logins.commands', { name: 'tracker' })), '{"check":"signer whoami b","login":"signer login b","by":"person"}');
  for (const fine of [
    'find-password -s some-item',
    'signer whoami --token-file ~/Library/Some2/Place3/of/a/long/name/token',
    'signer --token-file=/etc/signer/token whoami',
    'signer --credentials=$HOME/.signer/creds whoami',
    'SIGNER_CREDENTIALS=~/keys/robot.json signer whoami',
    'TOKEN=$(cat /etc/x) signer whoami a',
    'signer --token "$SIGNER_TOKEN" whoami',
    'curl -sf -u "$USER:$PASS" "https://$USER:$PASS@example.invalid/me?token=$T"',
    'curl -H "Authorization: Bearer $(cat ~/.token)" https://example.invalid/me',
    'signer login --token-store=keychain',
    'signer login --with-token < ~/.signer/token',
    'signer status | grep -q "Token: valid"',
    'signer assume example:role/Some-Long-Role-Name-For-Reading-Everything2',
    '/opt/Tools2/Signer3/Current/bin/signer-with-a-long-name whoami',
  ])
    expect(`taken: ${fine}`, await refused('logins.setCommands', { name: 'broken', check: '', login: fine }), 'taken');
  await set('broken', '', '');

  // Asked by many at once.
  is('a', 'in');
  writeFileSync(join(h.rec, 'lag'), '0.3');
  await set('tracker', 'signer whoami a', 'signer login a');
  is('a', 'out');
  await row('tracker', true);
  await wait(1100);
  const before = calls('whoami a').length;
  await Promise.all([row('tracker'), row('tracker'), row('tracker')]);
  expect('asked by three at once: once', calls('whoami a').length - before, 1);
  // One under way read the tool before the sign-in ended: what came after is asked anew.
  const old = row('tracker', true);
  await wait(120);
  is('a', 'in');
  const fresh = await one('tracker', true);
  expect('a sign-in that ends while the list is being read shows', `${await old} | ${fresh}`, 'out tool-login:tracker | ok');
  rmSync(join(h.rec, 'lag'));

  await h.restart();
  await h.until('the core', () => h.call('iris.state').then(() => true));
  expect('kept over a restart', JSON.stringify((await h.call('logins.state')).find((r) => r.name === 'tracker').commands), '{"check":"signer whoami a","login":"signer login a","by":"person"}');

  // Closing Royal ends a check under way.
  rmSync(join(h.rec, 'stay'));
  void h.set('tracker', 'signer stay').catch(() => undefined);
  await h.until('the check to start', () => existsSync(join(h.rec, 'stay')) && readFileSync(join(h.rec, 'stay'), 'utf8').includes(' '));
  const kids = readFileSync(join(h.rec, 'stay'), 'utf8').trim().split(' ').map(Number);
  await h.gone();
  await wait(150);
  expect('a check under way ends with Royal', kids.map(alive).join(' '), 'false false');
  // Nothing it printed is in what the core wrote or keeps.
  const kept = readdirSync(h.data, { recursive: true }).map(String).filter((f) => /\.(db|db-wal|json|log|txt)$/.test(f));
  expect('what a check prints is nowhere', `${h.all().includes(PRINTED)} ${kept.some((f) => readFileSync(join(h.data, f)).includes(PRINTED))} ${kept.length > 0}`, 'false false true');
}

// ---- With a board: what its session says of the servers, and its calls.
async function boards(h) {
  const { is, set, row, one, calls } = h;
  await h.call('iris.folder', { folder: h.work });
  is('a', 'in');
  is('d', 'in');
  await set('tracker', 'signer whoami a', 'signer login a');
  await set('claude.ai Example Docs', 'signer whoami d');
  // The first board says how each tool is: the screen is told of all of them, once.
  await h.board(['Bash', false]);
  await h.until('the screen to be told', () => h.changes());
  expect('the first board says how the tools are', h.changes(), 'asks,broken,claude.ai Example Docs,tracker');
  h.mark();
  let asked = calls('whoami').length;
  await h.board(['mcp__tracker__list', false], ['Bash', true], ['mcp__broken__list', true], ['mcp__trackers__list', true]);
  await wait(150);
  expect('calls that went well, and other tools’ that did not: nothing asked', `${calls('whoami').length - asked} ${h.changes()}`, '0 ');

  is('a', 'out');
  asked = calls('whoami a').length;
  await h.board(['mcp__tracker__list', true], ['mcp__tracker__list', true]);
  await h.until('the list to be told', () => h.changes());
  expect('a call that failed: the screen is told which, and reads that row', `${h.changes()} ${await one('tracker')}`, 'tracker out tool-login:tracker');
  await h.board(['mcp__tracker__get', true]);
  await wait(150);
  expect('asked once in all: not by that reading, nor for each call after it', `${calls('whoami a').length - asked} ${h.changes()}`, '1 tracker');
  asked = calls('whoami d').length;
  await h.board(['mcp__claude_ai_Example_Docs__read', false, true], ['mcp__claude_ai_Example_Docs__read', true, true]);
  await h.until('the other tool to be asked', () => calls('whoami d').length > asked);
  await wait(150);
  expect('a subagent’s call, to a tool by the name its agent calls it, still in: the screen is not told', h.changes(), 'tracker');

  // The board's word beside the check's.
  is('a', 'in');
  expect('no command: the board’s word alone, with when', `${await row('broken')} | ${await row('asks')}`, 'unknown/연결 안 됨 (HH:MM 판에서 봄) session | out (HH:MM 판에서 봄) session');
  expect('in, but its server did not start on the board', await set('broken', 'signer whoami a'), 'ok (HH:MM 판에서 연결 안 됨)');
  expect('a sign-in alone, connected on the board: not known all the same', await set('tracker', '', 'signer login a'), 'unknown (HH:MM 판에서 연결됨) tool-login:tracker');
  expect('a sign-in alone, the server asked for one on the board: not known now', await set('asks', '', 'signer login a'), 'unknown (HH:MM 판에서 로그인 필요) tool-login:asks');

  // What the last board said is kept (J-167): the next start knows it, until a board says otherwise.
  await set('tracker', '', '');
  await set('broken', '', '');
  await set('asks', '', '');
  await h.restart();
  await h.until('the core', () => h.call('iris.state').then(() => true));
  expect('kept over a restart: in as the last board saw it, with when', `${await row('tracker')} | ${await row('broken')} | ${await row('asks')}`, 'ok (HH:MM 판에서 봄) | unknown/연결 안 됨 (HH:MM 판에서 봄) session | out (HH:MM 판에서 봄) session');
  const says = (list) => writeFileSync(join(h.rec, 'servers'), JSON.stringify(list.map(([name, status]) => ({ name, status }))));
  says([['tracker', 'needs-auth'], ['broken', 'connected'], ['asks', 'pending']]);
  h.mark();
  await h.board(['Bash', false]);
  await h.until('the screen to be told', () => h.changes().split(',').length === 3);
  expect('a board that says otherwise: only what changed is told', h.changes(), 'broken,claude.ai Example Docs,tracker');
  expect('signed out on the board, on again, still connecting, no longer there', `${await row('tracker')} | ${await row('broken')} | ${await row('asks')} | ${await row('claude.ai Example Docs')}`, 'out (HH:MM 판에서 봄) session | ok (HH:MM 판에서 봄) | out (HH:MM 판에서 봄) session | ok');
  // (That last one has a check of its own, which is what counts; without it the folder has no such tool.)
  expect('without its check: not in the folder any more', await set('claude.ai Example Docs', '', ''), 'unknown (작업 폴더에 없음)');
  says([['tracker', 'disabled']]);
  await h.board(['Bash', false]);
  await h.until('it off', async () => (await row('tracker')).startsWith('unknown'));
  expect('turned off in the agent', await row('tracker'), 'unknown/꺼짐 (HH:MM 판에서 봄) session');
  // Another folder has tools of its own.
  const other = join(h.root, 'other');
  mkdirSync(other);
  await h.call('iris.folder', { folder: other });
  expect('another work folder: nothing known of its tools yet', await row('tracker'), 'unknown (판을 열면 봅니다)');
  await h.call('iris.folder', { folder: h.work });
  expect('back in the first: as it was', await row('tracker'), 'unknown/꺼짐 (HH:MM 판에서 봄) session');
}

// ---- The two commands found in the words of the tool's own program (J-166).
async function found(h) {
  const { row, one, set, calls, commands } = h;
  await h.call('iris.folder', { folder: h.work });
  const bin = join(h.root, 'bin');
  const acme = join(bin, 'acme');
  writeProgram(acme, h.rec);
  writeProgram(join(bin, 'npx'), h.rec);
  writeProgram(join(bin, 'spare'), h.rec, HELP.replaceAll('acme', 'spare'));
  writeProgram(join(bin, 'half'), h.rec, 'Usage: half\n\n  login      Sign in\nwhoami is not a command of it, and login is said here too\n');
  mkdirSync(join(h.root, 'my tools'));
  writeProgram(join(h.root, 'my tools', "it's acme"), h.rec);
  const served = (name, command, status = 'connected') => ({ name, status, config: { type: 'stdio', command, args: ['mcp', KEY], env: { TOKEN: KEY } } });
  const all = [served('tracker', 'acme'), served('broken', 'npx'), served('asks', 'half'), served('extra', 'spare'), { name: 'claude.ai Example Docs', status: 'connected', config: { type: 'http', url: `https://example.invalid/?key=${KEY}`, headers: { Authorization: KEY } } }];
  const servers = (list) => writeFileSync(join(h.rec, 'servers'), JSON.stringify(list));
  servers(all);
  h.is('acme', 'out');
  expect('before any board: nothing is known of its program', `${await row('tracker')} ${calls('acme').length}`, 'unknown (판을 열면 봅니다) 0');
  await h.board(['Bash', false]);
  await h.until('the commands to be found', async () => (await commands('tracker')).by === 'royal');
  expect('found in its program’s help, and used', JSON.stringify(await commands('tracker')), JSON.stringify({ check: 'acme whoami', login: 'acme login', by: 'royal', found: { check: 'acme whoami', login: 'acme login' } }));
  expect('so the row says signed out, its sign-in to press, with nobody writing anything', await row('tracker'), 'out tool-login:tracker');
  await h.until('the others to be looked into', () => calls('half --help').length === 1);
  await wait(200);
  expect('a program that runs others is not asked, one with only one of the two gives none, one reached over HTTP has none', `${calls('npx').length} ${JSON.stringify(await commands('broken'))} ${JSON.stringify(await commands('asks'))} ${JSON.stringify(await commands('claude.ai Example Docs'))}`, `0 ${'{"check":"","login":""} '.repeat(3).trim()}`);
  expect('by itself Royal asks for the help once and runs the check: never the sign-in, nor a command’s help', [...new Set(calls('acme'))].sort().join(' | '), 'acme --help | acme whoami');
  expect('the help is asked for once', calls('acme --help').length, 1);
  // One nobody chose is let be; chosen later, it is looked into at once, with no other board.
  expect('a tool not chosen: nothing of it is run', calls('spare').length, 0);
  await h.call('ssot.choose', { kind: 'mcp', name: 'extra', on: true });
  await h.until('it to be looked into', async () => (await commands('extra')).by === 'royal', 6000);
  expect('chosen later: found then', (await commands('extra')).login, 'spare login');
  await h.call('ssot.choose', { kind: 'mcp', name: 'extra', on: false });

  // The person's press: the sign-in runs, and the row follows.
  const shown = await h.terminal('tracker');
  expect('its sign-in runs when pressed', `${shown.includes('acme login')} ${calls('acme login').length} ${await one('tracker', true)}`, 'true 1 ok');

  // The person's own come first, can be put back, and nothing at all can be used.
  h.is('a', 'out');
  expect('the person’s own come first', `${await set('tracker', 'signer whoami a', 'signer login a')} ${(await commands('tracker')).by} ${JSON.stringify((await commands('tracker')).found)}`, 'out tool-login:tracker person {"check":"acme whoami","login":"acme login"}');
  expect('those found, saved as they are, are Royal’s again', `${await set('tracker', 'acme whoami', 'acme login')} ${(await commands('tracker')).by}`, 'ok royal');
  const asked = calls('acme whoami').length;
  expect('both emptied: none is used, and the board’s word counts', `${await set('tracker', '', '')} ${JSON.stringify(await commands('tracker'))}`, 'ok (HH:MM 판에서 봄) {"check":"","login":"","by":"person","found":{"check":"acme whoami","login":"acme login"}}');
  await row('tracker', true);
  expect('and its check is not run', calls('acme whoami').length - asked, 0);
  await set('tracker', 'acme whoami', 'acme login');

  // Kept: a start asks for the help again only when the program was changed.
  await h.restart();
  await h.until('the core', () => h.call('iris.state').then(() => true));
  await wait(400);
  expect('after a restart: known at once, the help not asked for again', `${await row('tracker')} ${calls('acme --help').length}`, 'ok 1');
  writeProgram(acme, h.rec, 'Usage: acme <command>\n\n  acme login      Sign in\n  acme whoami     Who\n', 'an update');
  await h.restart();
  await h.until('the help of the new one', () => calls('acme --help').length === 2);
  await wait(200);
  expect('an updated program is asked again; a line may begin with its name', (await commands('tracker')).check, 'acme whoami');
  writeProgram(acme, h.rec, 'Usage: acme\n\n  serve\n', 'another update');
  h.mark();
  await h.board(['Bash', false]);
  await h.until('its commands to go', async () => !(await commands('tracker')).by);
  expect('one that has them no more: gone, and the screen is told', `${h.changes()} ${await row('tracker')}`, 'tracker ok (HH:MM 판에서 봄)');

  // Its help fails while it is being put in place: it has not said that it has none, so it is asked again.
  writeProgram(join(bin, 'fresh'), h.rec, 'fresh: not ready\n', 'exit');
  writeFileSync(join(bin, 'fresh'), readFileSync(join(bin, 'fresh'), 'utf8').replace(/END\n\s*;;/, 'END\n    exit 127 ;;'));
  servers([served('tracker', 'fresh')]);
  await h.board(['Bash', false]);
  await h.until('its help to fail', () => calls('fresh --help').length === 1);
  await wait(300);
  await h.board(['Bash', false]);
  await h.until('it to be asked again', () => calls('fresh --help').length === 2);
  writeProgram(join(bin, 'fresh'), h.rec, HELP.replaceAll('acme', 'fresh'), 'whole');
  await h.board(['Bash', false]);
  await h.until('its commands', async () => (await commands('tracker')).login === 'fresh login');
  expect('help that failed is asked for again, and what it says once whole counts', (await commands('tracker')).check, 'fresh whoami');
  // Served by another program now, which gives no help: what the one before had is not its own.
  writeProgram(join(bin, 'mute'), h.rec, '');
  writeFileSync(join(bin, 'mute'), readFileSync(join(bin, 'mute'), 'utf8').replace(/END\n\s*;;/, 'END\n    exit 1 ;;'));
  servers([served('tracker', 'mute')]);
  await h.board(['Bash', false]);
  await h.until('the other one to be asked', () => calls('mute --help').length === 1);
  await wait(300);
  expect('served by another program: the commands of the one before go', JSON.stringify(await commands('tracker')), '{"check":"","login":""}');
  // Turned off in the agent: neither its help nor its check.
  writeProgram(join(bin, 'quiet'), h.rec, HELP.replaceAll('acme', 'quiet'));
  servers([served('tracker', 'quiet', 'disabled')]);
  await h.board(['Bash', false]);
  await h.until('it off', async () => (await row('tracker', true)).startsWith('unknown/꺼짐'));
  await wait(400);
  expect('a tool turned off in the agent: nothing of it is run', calls('quiet').length, 0);
  servers([served('tracker', 'quiet')]);
  await h.board(['Bash', false]);
  await h.until('it on again', async () => (await commands('tracker')).by === 'royal');
  servers([served('tracker', 'quiet', 'disabled')]);
  await h.board(['Bash', false]);
  await h.until('it off again', async () => (await row('tracker', true)).startsWith('unknown/꺼짐'));
  const runs = calls('quiet').length;
  await row('tracker', true);
  expect('off again after: its check is not run', `${calls('quiet').length - runs} ${(await commands('tracker')).by ?? 'none'}`, '0 none');
  // A whole line written where the program's name goes, with a key in it.
  servers([served('tracker', `TOKEN=${KEY} acme`), served('asks', `/usr/bin/env ${KEY}`)]);
  await h.board(['Bash', false]);
  await wait(300);
  expect('a line where the program goes: no program', `${(await commands('tracker')).by ?? 'none'} ${(await commands('asks')).by ?? 'none'}`, 'none none');

  // A path with a space and a quote; one that is not there.
  servers([served('tracker', join(h.root, 'my tools', "it's acme")), served('asks', 'no-such-program')]);
  await h.board(['Bash', false]);
  await h.until('the one at a path', async () => (await commands('tracker')).by === 'royal');
  h.is('acme', 'in');
  expect('a program at a path with a space and a quote', `${(await commands('tracker')).check.replace(h.root, '')} ${await one('tracker', true)}`, `'/my tools/it'\\''s acme' whoami ok`);
  expect('a program that is not there: nothing found', (await commands('asks')).by ?? 'none', 'none');
  // A tool nobody chose is not looked into.
  expect('a tool not chosen: nothing of it', (await h.call('logins.state')).some((r) => r.name === 'extra'), false);

  await h.gone();
  const kept = readdirSync(h.data, { recursive: true }).map(String).filter((f) => /\.(db|db-wal|json|log|txt)$/.test(f));
  expect('a key in a server’s settings is nowhere, nor what the check prints', `${[KEY, PRINTED].some((x) => h.all().includes(x))} ${kept.some((f) => [KEY, PRINTED].some((x) => readFileSync(join(h.data, f)).includes(x)))}`, 'false false');
}

// ---- A minute later (made short here).
async function later(h) {
  await h.call('iris.folder', { folder: h.work });
  h.is('a', 'in');
  await h.set('tracker', 'signer whoami a');
  await h.board(['Bash', false]);
  h.mark();
  h.is('a', 'out');
  const soon = await h.row('tracker');
  await wait(2600);
  expect('in when asked last: taken for a minute, then asked again', `${soon} | ${await h.row('tracker')}`, 'ok | out session');
  await h.board(['mcp__tracker__list', true]);
  await wait(2600);
  const asked = h.calls('whoami a').length;
  await h.board(['mcp__tracker__list', true]);
  await h.until('the tool to be asked again', () => h.calls('whoami a').length > asked);
  await wait(150);
  expect('still out: the screen is not told again', h.changes(), '');
}

// ---- Help that does not come in time (J-166): a program that serves instead of answering, and one slow the first time.
async function late(h) {
  const { calls, commands } = h;
  await h.call('iris.folder', { folder: h.work });
  const bin = join(h.root, 'bin');
  writeProgram(join(bin, 'idle'), h.rec, null);
  const served = (name, command) => ({ name, status: 'connected', config: { type: 'stdio', command } });
  writeFileSync(join(h.rec, 'servers'), JSON.stringify([served('tracker', 'idle')]));
  await h.board(['Bash', false]);
  await h.until('the help that never comes', () => existsSync(join(h.rec, 'helping')) && readFileSync(join(h.rec, 'helping'), 'utf8').includes(' '), 20_000);
  const kids = readFileSync(join(h.rec, 'helping'), 'utf8').trim().split(' ').map(Number);
  await h.until('it to be ended', () => !kids.some(alive), 8000);
  await wait(200);
  expect('help that never comes: ended with all it started, and nothing found', `${kids.map(alive).join(' ')} ${(await commands('tracker')).by ?? 'none'}`, 'false false none');
  for (let i = 0; i < 4; i++) {
    await h.board(['Bash', false]);
    await wait(2600);
  }
  expect('asked once more as a board opens, and no more', calls('idle --help').length, 2);
  // It answers after all (looked over by the system at first, or updated): found then.
  writeProgram(join(bin, 'idle'), h.rec, HELP.replaceAll('acme', 'idle'));
  await h.board(['Bash', false]);
  for (let i = 0; i < 3 && (await commands('tracker')).by !== 'royal'; i++) {
    await wait(1000);
    await h.board(['Bash', false]);
  }
  await h.until('it to be found', async () => (await commands('tracker')).by === 'royal');
  expect('one that answers later is found then', (await commands('tracker')).login, 'idle login');
  // Royal closes while it waits for the help: the program goes with it.
  writeProgram(join(bin, 'idle'), h.rec, null, 'serves again');
  rmSync(join(h.rec, 'helping'));
  await h.board(['Bash', false]);
  await h.until('the help awaited again', () => existsSync(join(h.rec, 'helping')) && readFileSync(join(h.rec, 'helping'), 'utf8').includes(' '), 8000);
  const last = readFileSync(join(h.rec, 'helping'), 'utf8').trim().split(' ').map(Number);
  await h.gone();
  await wait(150);
  expect('a program asked for its help ends with Royal', last.map(alive).join(' '), 'false false');
}

// ---- The agent's own program slow for once: it is not taken for gone.
async function agent(h) {
  const at = async () => (await h.call('agent.detect', { plugin: 'claude' })).selected?.version ?? 'none';
  const first = await at();
  writeFileSync(join(h.rec, 'busy'), '');
  expect('the agent gives no answer in time: still here, as before', `${first} ${await at()}`, '2.1.300 2.1.300');
  rmSync(join(h.rec, 'busy'));
  rmSync(join(h.root, 'bin', 'claude'));
  expect('taken away: gone', await at(), 'none');
}

const cores = [];
// The parts side by side, each on a core of its own; all, or those named (node tools/logins-check.mjs found).
const parts = { list: [list, {}], boards: [boards, {}], later: [later, { ROYAL_FRESH_MS: '2500' }], found: [found, {}], late: [late, { ROYAL_HELP_MS: '2500' }], agent: [agent, {}] };
const asked = process.argv.slice(2).filter((x) => x in parts);
try {
  const run = (asked.length ? asked : Object.keys(parts)).map((x) => parts[x]);
  cores.push(...(await Promise.all(run.map(([, extra]) => start(extra)))));
  const over = await Promise.allSettled(run.map(([part], i) => part(cores[i])));
  for (const o of over) if (o.status === 'rejected') throw o.reason;
} catch (e) {
  console.error('check failed:', e.message);
  failed++;
} finally {
  await Promise.all(cores.map((h) => h.end().catch(() => undefined)));
  console.log(lines.join('\n'));
  console.log(failed ? `logins-check: ${failed} failed (${passed} passed)` : `logins-check: ok (${passed})`);
  process.exitCode = failed ? 1 : 0;
}
