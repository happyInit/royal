// A tool's own sign-in in the login list (J-148): the built core with a
// stand-in tool and a stand-in claude.
//   node build.mjs && node tools/logins-check.mjs
// Nothing goes over the network, no real agent and no real tool runs. Three
// cores run side by side, each with a home and a data folder of its own.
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

// Its message is a script: [["call", tool, went wrong?, a subagent's?], …];
// then it reports.
function writeAgent(bin) {
  writeFileSync(
    join(bin, 'claude'),
    `#!${process.execPath}
const a = process.argv.slice(2);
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
      const servers = [['tracker', 'connected'], ['claude.ai Example Docs', 'connected'], ['broken', 'failed'], ['asks', 'needs-auth']].map(([name, status]) => ({ name, status }));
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
  const look = (r) => `${r.state}${r.note ? ` (${r.note})` : ''}${r.login ? ` ${r.login.kind}${r.login.kind === 'tool-login' ? `:${r.login.arg}` : ''}` : ''}`;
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
    changes: () => events.filter((e) => e.event === 'logins.changed').map((e) => e.params.name).join(),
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
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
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
  expect('a refusal changes nothing', JSON.stringify(await h.call('logins.commands', { name: 'tracker' })), '{"check":"signer whoami b","login":"signer login b"}');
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
  expect('kept over a restart', JSON.stringify((await h.call('logins.state')).find((r) => r.name === 'tracker').commands), '{"check":"signer whoami a","login":"signer login a"}');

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
  expect('no command: the board’s word alone', `${await row('broken')} | ${await row('asks')}`, 'unknown (연결 안 됨) session | out (로그인 필요) session');
  expect('in, but its server did not start on the board', await set('broken', 'signer whoami a'), 'ok (판에서 연결 안 됨)');
  expect('a sign-in alone, connected on the board: not known all the same', await set('tracker', '', 'signer login a'), 'unknown (판에서 연결됨) tool-login:tracker');
  expect('a sign-in alone, the server asked for one on the board: not known now', await set('asks', '', 'signer login a'), 'unknown (판에서 로그인 필요) tool-login:asks');
}

// ---- A minute later (made short here).
async function later(h) {
  await h.call('iris.folder', { folder: h.work });
  h.is('a', 'in');
  await h.set('tracker', 'signer whoami a');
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

const cores = [];
try {
  cores.push(...(await Promise.all([start(), start(), start({ ROYAL_FRESH_MS: '2500' })])));
  const over = await Promise.allSettled([list(cores[0]), boards(cores[1]), later(cores[2])]);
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
