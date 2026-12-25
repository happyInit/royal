// Checks the program that asks questions again with one thing changed
// (J-124, src/core/rerun) with a stand-in claude.
//   node tools/rerun-check.mjs
// Made-up questions, repos and map in a throwaway home and data folder.
// Nothing goes over the network and no real agent runs.
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const electron = createRequire(import.meta.url)('electron');
// A short name: a socket goes in its temp folder, and socket paths are limited in length.
const root = realpathSync(mkdtempSync(join(tmpdir(), 'rr-')));
const [home, bin, data, rec, repos, tmp] = ['home', 'bin', 'data', 'rec', 'repos', 't'].map((d) => join(root, d));
for (const d of [home, bin, data, rec, repos, tmp]) mkdirSync(d, { recursive: true });

let failed = 0;
let passed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  ok ? passed++ : failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${String(got).slice(0, 300)}${ok ? '' : ` (want ${want})`}`);
};

// ---- The stand-in: what it was started with goes to rec/tries, and what it
// does goes by the question's words. It writes the lines Claude Code writes
// with --output-format stream-json --verbose.
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
writeFileSync(join(home, '.gitconfig'), `[user]\n\tname = t\n\temail = t@example.invalid\n[url "${repos}/"]\n\tinsteadOf = https://example.invalid/\n`);
const fake = join(bin, 'claude');
writeFileSync(
  fake,
  `#!${process.execPath}
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');
const a = process.argv.slice(2);
const rec = ${JSON.stringify(rec)};
if (a[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0); }
const out = (o) => fs.writeSync(1, JSON.stringify(o) + '\\n');
const flag = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : null);
if (a.includes('/usage')) {
  const f = rec + '/usage'; const n = fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 40;
  fs.writeFileSync(f, String(n + 3));
  out({ type: 'result', usage_report: { rate_limits: { limits: [{ kind: 'weekly_all', percent: n, resets_at: '2026-12-31T00:00:00Z' }] } } });
  process.exit(0);
}
const q = fs.readFileSync(0, 'utf8');
const walk = (d, at = '') => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), at + e.name + '/') : [at + e.name]));
const started = Date.now();
const hidden = path.join(process.cwd(), '..', '..', 'private', 'map.db');
let tables = null;
try { const { DatabaseSync } = require('node:sqlite'); const db = new DatabaseSync(hidden, { readOnly: true }); tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name); tables.push('settings:' + db.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'board.%'").get().n); db.close(); } catch (e) { tables = [String(e.message)]; }
let id = 0;
const use = (name, input, result, error) => {
  id++;
  out({ type: 'assistant', message: { id: 'm' + id, content: [{ type: 'text', text: 'looking' }], usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 * id, output_tokens: 9 } } });
  out({ type: 'assistant', message: { id: 'm' + id, content: [{ type: 'tool_use', id: 't' + id, name, input }], usage: { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 * id, output_tokens: 9 } } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't' + id, content: result, is_error: !!error }] } });
};
const mcp = (name, args) => new Promise((resolve) => {
  const cfg = JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')).mcpServers.royal;
  const p = spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env }, stdio: ['pipe', 'pipe', 'ignore'] });
  let buf = '';
  p.stdout.on('data', (d) => { buf += d; for (let n; (n = buf.indexOf('\\n')) >= 0; buf = buf.slice(n + 1)) { const m = JSON.parse(buf.slice(0, n)); if (m.id === 1) p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } }) + '\\n'); if (m.id === 2) { p.kill(); resolve(m.result.content[0].text); } } });
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\\n');
});
(async () => {
  let map = null;
  if (flag('--mcp-config')) { map = await mcp('map_find', { query: 'alpha' }); use('mcp__royal__map_find', { query: 'alpha' }, map); }
  const ask = (/ASKMAP (\\S+)/.exec(q) || [])[1];
  const asked = ask && flag('--mcp-config') ? await mcp('map_find', { query: ask }) : null;
  const own = path.join(require('os').homedir(), '.claude', 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(own, { recursive: true });
  if (q.includes('KEEPS')) fs.writeFileSync(own + '/kept', 'x');
  use('Grep', { pattern: '../../not a place', output_mode: 'content' }, 'x');
  use('Read', { file_path: path.join(process.cwd(), 'alpha', 'app.yaml') }, 'x');
  if (q.includes('TRIED')) use('Read', { file_path: '/etc/hosts' }, 'denied', true);
  if (q.includes('OUTSIDE')) use('Read', { file_path: '/etc/hosts' }, '127.0.0.1');
  if (q.includes('GLOBOUT')) use('Glob', { pattern: '../../**/*.db' }, 'map.db');
  if (q.includes('HOMEOUT')) use('Grep', { pattern: 'x', path: '~/notes', output_mode: 'content' }, 'x');
  if (q.includes('OWNFILE')) use('Read', { file_path: path.join(require('os').homedir(), '.claude', 'projects', process.cwd().replace(/[^A-Za-z0-9]/g, '-'), 's', 'tool-results', 'r.txt') }, 'long');
  if (q.includes('LEAK')) use('Grep', { pattern: 'x', output_mode: 'content' }, 'found ' + fs.readFileSync(rec + '/mark', 'utf8'));
  if (q.includes('SLOW')) { fs.appendFileSync(rec + '/slow', process.pid + '\\n'); await new Promise((r) => setTimeout(r, 60000)); }
  await new Promise((r) => setTimeout(r, 150));
  fs.appendFileSync(rec + '/tries', JSON.stringify({ args: a, cwd: process.cwd(), input: q, files: walk(process.cwd()), map, asked, tables, started, ended: Date.now(), env: Object.keys(process.env).filter((k) => /ROYAL|CLAUDE/.test(k)) }) + '\\n');
  if (q.includes('NOANSWER')) return out({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 0.4, usage: { input_tokens: 1 } });
  const cost = Number((/COST ([0-9.]+)/.exec(q) || [])[1] || 0.1);
  out({ type: 'result', subtype: 'success', is_error: false, result: 'ANSWER ' + (map ? 'with' : 'without') + ' to ' + q.slice(0, 30).trim() + (map ? ' · Royal 지도로만 봄. map_find도 씀. 바꾸지도 않음' : ''), total_cost_usd: cost, usage: { input_tokens: 10, cache_creation_input_tokens: 200, cache_read_input_tokens: 3000, output_tokens: 40 } });
})();
`,
);
chmodSync(fake, 0o755);

// ---- Two repos with history: one a folder, one by its address.
const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' };
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env }).toString().trim();
const commit = (dir, files, message) => {
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, f, '..'), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', message);
  return git(dir, 'rev-parse', 'HEAD');
};
const alpha = join(repos, 'alpha');
const beta = join(repos, 'beta');
for (const d of [alpha, beta]) {
  mkdirSync(d);
  git(d, 'init', '-q', '-b', 'main');
}
commit(alpha, { 'app.yaml': 'kind: Deployment\nmetadata:\n  name: alpha\n' }, 'first');
const fixed = commit(
  alpha,
  { 'why.md': 'why\n', '.claude/settings.json': '{"permissions":{}}', 'secret.yaml': 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: s\nstringData:\n  password: hunter2-not-real\n', 'prod.tfvars': 'token = "not-real-token"\n' },
  'move alpha by hand\n\nA merge does not change the cluster: a person applies it.\n\nCo-authored-by: x <x@example.invalid>',
);
rmSync(join(alpha, 'why.md'));
const late = commit(alpha, { 'late.md': 'after the fixed commit\n' }, 'late\n\nThis came after the fixed commit.');
const b1 = commit(beta, { 'main.go': 'package main\n' }, 'beta\n\nbeta says why');

// ---- The app's data: made by the core itself, then a small map and a board's record.
const boot = async () => {
  const core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, HOME: home, ROYAL_AI_WORK: 'off' }, stdio: ['pipe', 'pipe', 'ignore'] });
  const ready = new Promise((r) => core.stdout.once('data', r));
  core.stdin.write('{"id":1,"method":"boards.list","params":{}}\n');
  await ready;
  const gone = new Promise((r) => core.once('exit', r));
  core.stdin.end();
  await gone;
};
const mark = `ROYAL-MARK-${'c'.repeat(8)}-check`;
writeFileSync(join(rec, 'mark'), mark);
const problems = join(data, 'problems', 'problems.json');
const q = (id, question, more = {}) => ({ id, question, answer: `정답 ${id}`, grade: [`채점 ${id}`], repos: [{ name: 'alpha', from: alpha, commit: fixed.slice(0, 10) }], ...more });
const write = (d) => {
  mkdirSync(join(data, 'problems'), { recursive: true });
  writeFileSync(problems, typeof d === 'string' ? d : JSON.stringify(d), { mode: 0o600 });
  chmodSync(problems, 0o600);
};
const start = (args, more = {}) => spawn(electron, ['dist/core/rerun.js', '--data', data, ...args], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', HOME: home, TMPDIR: `${tmp}/`, ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
const run = (args, more) =>
  new Promise((resolve) => {
    const p = start(args, more);
    let out = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, out }));
  });
const tries = () => (existsSync(join(rec, 'tries')) ? readFileSync(join(rec, 'tries'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const fresh = () => rmSync(join(rec, 'tries'), { force: true });
const runsDir = join(data, 'problems', 'runs');
const last = () => join(runsDir, readdirSync(runsDir).sort().at(-1));
const file = (f) => readFileSync(join(last(), f), 'utf8');
const rows = () => file('runs.jsonl').trim().split('\n').map((l) => JSON.parse(l));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const flagOf = (t, f) => (t.args.includes(f) ? t.args[t.args.indexOf(f) + 1] : null);

try {
  await boot();
  const db = new DatabaseSync(join(data, 'royal.db'));
  const now = new Date().toISOString();
  db.exec(`INSERT INTO sources (id, kind, location, name, added_at, read_at, version) VALUES (1, 'remote', 'https://example.invalid/alpha', 'alpha', '${now}', '${now}', '${'0'.repeat(40)}'), (2, 'remote', 'https://example.invalid/beta', 'beta', '${now}', '${now}', '${b1}');
    INSERT INTO map_runs (source_id, step, version, started_at, ended_at, state) VALUES (1, 'sort', '${'1'.repeat(40)}', '${now}', '2026-01-02T12:00:00Z', 'done'), (1, 'sort', '${fixed}', '${now}', '2026-01-03T12:00:00Z', 'done'), (1, 'sort', '${'3'.repeat(40)}', '${now}', NULL, 'failed'), (2, 'sort', '${'2'.repeat(40)}', '${now}', '2026-01-02T12:00:00Z', 'done');
    INSERT INTO items (id, source_id, part, kind, name, checked_at) VALUES (10, 1, '', 'Repository', 'alpha', '${now}');
    INSERT INTO boards (id, title, task, state, created_at, updated_at) VALUES (1, 't', 'BOARD-SECRET', 'done', '${now}', '${now}');
    INSERT INTO board_log (board_id, at, kind, text) VALUES (1, '${now}', 'report', 'BOARD-SECRET');
    INSERT INTO settings (key, value) VALUES ('board.1.session', 'x'), ('iris.pick', '{"agent":"claude","model":"opus","effort":"high"}');`);
  db.close();
  const sum = () => createHash('sha256').update(readFileSync(join(data, 'royal.db'))).digest('hex');
  const dump = sum();

  // 1. What is refused before anything runs.
  const refused = async (label, d, args, says) => {
    if (d !== null) write(d);
    const r = await run(args);
    expect(`refused: ${label}`, `${r.code} ${r.out.includes(says)}`, '1 true');
  };
  const one = { mark, problems: [q('s1', '첫 물음')] };
  write(one);
  await refused('nothing to change', null, [], '--change는 하나만');
  await refused('two things changed at once', null, ['--change', 'map', '--change', 'model=opus,sonnet'], '--change는 하나만');
  await refused('an unknown thing', null, ['--change', 'weather'], '바꿀 것은');
  await refused('the same model twice', null, ['--change', 'model=opus,opus'], '서로 다른 둘');
  await refused('an instruction line that is not there', null, ['--change', 'without=No such line'], '지시문 줄이 없습니다');
  await refused('a question that is not there', null, ['--change', 'map', '--only', 's9'], '그런 문제가 없습니다: s9');
  chmodSync(problems, 0o644);
  await refused('a file others may read', null, ['--change', 'map'], '다른 사용자도 읽을 수 있습니다');
  await refused('no mark', { problems: one.problems }, ['--change', 'map'], '"mark": "ROYAL-MARK-');
  await refused('the mark in a question', { mark, problems: [q('s1', `x ${mark}`)] }, ['--change', 'map'], 'mark가 들어');
  await refused('a branch for a commit', { mark, problems: [q('s1', 'x', { repos: [{ name: 'alpha', from: alpha, commit: 'main' }] })] }, ['--change', 'map'], '고정한 커밋');
  await refused('a repo name that leads out', { mark, problems: [q('s1', 'x', { repos: [{ name: '..', from: alpha, commit: fixed }] })] }, ['--change', 'map'], 'name이 맞지');
  await refused('no line to grade by', { mark, problems: [q('s1', 'x', { grade: [] })] }, ['--change', 'map'], '채점 줄');
  await refused('a commit the repo does not have', { mark, problems: [q('s1', 'x', { repos: [{ name: 'alpha', from: alpha, commit: 'abcdef1234' }] })] }, ['--change', 'map', '--go'], '커밋 abcdef1234이 없습니다');
  expect('none of them asked the agent', tries().length, 0);

  // 2. Without --go it says what it would run, and runs nothing.
  write({ mark, problems: [q('s1', '첫 물음 TRIED OWNFILE'), q('s2', '둘째 물음', { repos: [{ name: 'alpha', from: alpha, commit: fixed }, { name: 'beta', from: 'https://example.invalid/beta', commit: b1 }] })] });
  let r = await run(['--change', 'map', '--times', '2']);
  expect('without --go: what it would run, and the most it may cost', `${r.code} ${r.out.includes('문제 2개 × 지도 있이 / 지도 없이 × 2번 = 8번')} ${r.out.includes('모두 $16까지')} ${r.out.includes('opus · high')} ${r.out.includes('--go를 더하세요')}`, '0 true true true true');
  expect('and nothing runs, nothing is written', `${tries().length} ${existsSync(runsDir)} ${existsSync(join(data, 'problems', 'repos'))}`, '0 false false');

  // 3. A run: the map with and without.
  r = await run(['--change', 'map', '--times', '2', '--at-once', '2', '--go']);
  let t = tries();
  if (r.code) console.log(r.out);
  expect('it ran them all', `${r.code} ${t.length}`, '0 8');
  const withMap = t.filter((x) => x.args.includes('--mcp-config'));
  const without = t.filter((x) => !x.args.includes('--mcp-config'));
  expect('half with the map, half without', `${withMap.length} ${without.length}`, '4 4');
  expect('the map answers in the tries that have it', withMap.every((x) => x.map.includes('#10 Repository alpha')), true);
  expect('only reading tools, held in the folder, no other server, no kept session', t.every((x) => x.args.includes('--restricted') && flagOf(x, '--tools') === 'Read,Grep,Glob' && x.args.includes('--strict-mcp-config') && x.args.includes('--no-session-persistence') && flagOf(x, '--permission-prompts') === 'none'), true);
  expect('the map’s two tools allowed, the approval tool away', withMap.every((x) => flagOf(x, '--allowedTools') === 'mcp__royal__map_find,mcp__royal__map_item' && flagOf(x, '--disallowedTools') === 'mcp__royal__ask'), true);
  expect('each has its limit in dollars and turns', t.every((x) => flagOf(x, '--max-budget-usd') === '2' && flagOf(x, '--max-turns') === '50'), true);
  expect('the model a new board would have', t.every((x) => flagOf(x, '--model') === 'opus' && flagOf(x, '--effort') === 'high'), true);
  const told = (x) => flagOf(x, '--append-system-prompt');
  expect('with the map: a board’s lines on it; without: none', `${withMap.every((x) => told(x).includes('map_find'))} ${without.some((x) => /map_find|map_item/.test(told(x)))}`, 'true false');
  expect('no line on a tool a try does not have', t.some((x) => /name_board|hand_to_iris|take_over_note|board_record/.test(told(x))), false);
  expect('the sides differ in the map’s lines only', (() => {
    const [a, b] = [told(withMap[0]).split('\n'), told(without[0]).split('\n')];
    return `${b.every((l) => a.includes(l))} ${a.filter((l) => !b.includes(l)).every((l) => /map_find|map_item/.test(l))}`;
  })(), 'true true');
  const all = JSON.stringify(t);
  expect('the answer, the grade and the mark are never given', /정답 s|채점 s|ROYAL-MARK/.test(all), false);
  const s1 = t.find((x) => x.input.includes('첫 물음')).files;
  expect('the repo at its fixed commit, with the commit messages', `${s1.includes('alpha/app.yaml')} ${s1.includes('alpha/why.md')} ${s1.includes('alpha/late.md')} ${s1.includes('alpha/COMMIT-MESSAGES.txt')}`, 'true true false true');
  expect('no value file, no settings of an agent, no git', s1.filter((f) => /tfvars|\.claude|\.git\//.test(f)).join(' '), '');
  const s2 = t.find((x) => x.input.includes('둘째 물음')).files;
  expect('two repos side by side, one by its address', `${s2.includes('alpha/app.yaml')} ${s2.includes('beta/main.go')}`, 'true true');
  expect('the boards’ records are not in the copy of the data', `${t.every((x) => !x.tables.some((n) => ['boards', 'board_log', 'materials', 'handoffs'].includes(n)))} ${t[0].tables.includes('sources')} ${t[0].tables.includes('settings:0')}`, 'true true true');
  expect('two at once, no more', Math.max(...t.map((x) => t.filter((y) => y.started <= x.started && y.ended > x.started).length)), 2);
  const rr = rows();
  expect('which side goes first changes', rr.sort((x, y) => x.n - y.n).map((x) => (x.side === '지도 있이' ? 'A' : 'B')).join(''), 'BAABABBA');
  expect('a try out of the folder that was refused, and the agent’s own long answer, do not count against it', rr.every((x) => x.thrownOut === null && x.outside.length === 0), true);
  expect('what was read: all calls together, and the last one', `${rr[0].read} ${rr.find((x) => x.problem === 's2' && x.side === '지도 없이').lastRead} ${rr.find((x) => x.problem === 's2' && x.side === '지도 없이').calls}`, '3210 2105 2');
  const sheet = file('grade.md');
  const key = JSON.parse(file('key.json'));
  expect('the sheet has every answer beside its grade, and no side named', `${(sheet.match(/^### 답 /gm) ?? []).length} ${sheet.includes('- 채점 s1')} ${/지도 (있이|없이)/.test(sheet)}`, '8 true false');
  expect('the key tells which was which', (() => {
    const parts = sheet.split(/^### 답 /m).slice(1);
    return parts.every((x) => (key[x.split('\n')[0].trim()] === '지도 있이') === x.includes('ANSWER with to'));
  })(), true);
  expect('the sheet says that an answer may tell its side by naming the map', `${sheet.includes('쪽이 드러날 수 있습니다')} ${(sheet.match(/Royal 지도로만 봄/g) ?? []).length}`, 'true 4');
  const summary = file('summary.md');
  expect('the summary: both sides, the week, the commit the map read beside the question’s, not the list’s', `${summary.includes('| 지도 있이 | 4/4 |')} ${summary.includes('40% → 43%')} ${new RegExp(`alpha: 문제의 커밋 .* 지도가 읽은 커밋 ${fixed.slice(0, 10)}\\(2026-01-0[34]에 읽음, 같음\\)`).test(summary)} ${/beta: .* 지도가 읽은 커밋 2222222222\(.*다름/.test(summary)}`, 'true true true true');
  const mode = (p) => (statSync(p).mode & 0o777).toString(8);
  expect('the results are this person’s only', `${mode(last())} ${['runs.jsonl', 'grade.md', 'key.json', 'summary.md'].map((f) => mode(join(last(), f))).join(' ')}`, '700 600 600 600 600');
  expect('the app’s data is as it was', sum() === dump, true);
  expect('nor an empty folder in the agent’s own place', readdirSync(join(home, '.claude', 'projects')).join(' '), '');
  expect('nothing is left in the temp folder', readdirSync(tmp).filter((f) => f.startsWith('royal-rerun')).join(' '), '');
  expect('the person’s repo is as it was', `${git(alpha, 'status', '--porcelain')}|${git(alpha, 'rev-list', '--count', 'HEAD')}`, '|3');

  // The commit messages: those that say something past the first line, up to the fixed commit.
  fresh();
  write({ mark, problems: [q('s1', 'KEEP')] });
  const p = start(['--change', 'map', '--times', '1', '--go']);
  let seen = '';
  for (let i = 0; i < 400 && !seen; i++) {
    await wait(20);
    const d = readdirSync(tmp).find((f) => f.startsWith('royal-rerun-') && !f.endsWith('.sock'));
    const f = d && join(tmp, d, 'read', 'q1', 'alpha', 'COMMIT-MESSAGES.txt');
    if (f && existsSync(f) && statSync(f).size) seen = `${readFileSync(f, 'utf8')}\n${readFileSync(join(tmp, d, 'read', 'q1', 'alpha', 'secret.yaml'), 'utf8')}`;
  }
  await new Promise((r2) => p.on('close', r2));
  expect('the messages say why, and stop at the fixed commit', `${seen.includes('a person applies it')} ${seen.includes('This came after')} ${/^first$/m.test(seen)}`, 'true false false');
  expect('a secret’s value is not in the folder', `${seen.includes('hunter2')} ${seen.includes('Secret s')}`, 'false true');

  // 4. What is thrown out.
  fresh();
  write({ mark, problems: [q('o1', 'OUTSIDE'), q('o2', 'GLOBOUT'), q('o3', 'HOMEOUT'), q('o4', 'LEAK'), q('o5', 'NOANSWER'), q('o6', '멀쩡한 물음 KEEPS')] });
  r = await run(['--change', 'map', '--times', '1', '--go']);
  const why = (id) => [...new Set(rows().filter((x) => x.problem === id).map((x) => x.thrownOut))].join(',');
  expect('thrown out: a file read outside', why('o1'), '폴더 밖을 읽음');
  expect('thrown out: a pattern that leads outside', why('o2'), '폴더 밖을 읽음');
  expect('thrown out: a search in the home folder', why('o3'), '폴더 밖을 읽음');
  expect('thrown out: the mark came up', why('o4'), '정답 파일의 표시가 나옴');
  expect('thrown out: no answer', why('o5'), '답을 못 받음(error_max_budget_usd)');
  expect('and one with nothing wrong stays', why('o6'), '');
  const kept = readdirSync(join(home, '.claude', 'projects'));
  expect('the agent’s own folder stays when there is something in it', `${kept.length} ${kept.map((d) => readdirSync(join(home, '.claude', 'projects', d)).join()).join()}`, '1 kept');
  expect('what was thrown out is not on the sheet, and the summary says why', `${(file('grade.md').match(/^### 답 /gm) ?? []).length} ${file('summary.md').includes('| 지도 있이 | 1/6 |')} ${(file('summary.md').match(/폴더 밖을 읽음/g) ?? []).length}`, '2 true 6');

  // 5. The money: it stops before the total could be passed.
  fresh();
  write({ mark, problems: [q('c1', 'COST 0.5')] });
  r = await run(['--change', 'map', '--times', '5', '--at-once', '4', '--usd', '0.5', '--total-usd', '2', '--go']);
  expect('it stops at the total', `${tries().length} ${file('summary.md').includes('상한 $2에 닿아 6번을 돌리지 않음')}`, '4 true');

  // 6. The other things that may change.
  fresh();
  write(one);
  await run(['--change', 'model=opus:high,haiku', '--times', '1', '--go']);
  t = tries();
  expect('two models, the map with both', `${t.map((x) => `${flagOf(x, '--model')}:${flagOf(x, '--effort')}`).sort().join(' ')} ${t.every((x) => x.args.includes('--mcp-config'))}`, 'haiku:null opus:high true');
  fresh();
  await run(['--change', 'without=When the work changes something', '--times', '1', '--go']);
  t = tries();
  const [l1, l2] = t.map((x) => told(x).split('\n')).sort((x, y) => y.length - x.length);
  expect('one line of the instructions left out, the rest the same', `${l1.length - l2.length} ${l1.filter((l) => !l2.includes(l)).map((l) => l.slice(0, 31)).join('|')}`, '1 When the work changes something');

  // The map's search of the files reads each question's own commits, and no file the folder leaves out.
  fresh();
  const at = (id, words, c) => q(id, words, { repos: [{ name: 'alpha', from: alpha, commit: c }] });
  write({ mark, problems: [at('w1', 'ASKMAP after', fixed), at('w2', 'ASKMAP after', late), at('w3', 'ASKMAP not-real-token', fixed)] });
  await run(['--change', 'map', '--times', '1', '--go']);
  t = tries();
  const asked = (words, c) => t.filter((x) => x.asked && x.input.includes(words) && x.files.includes('alpha/late.md') === c).map((x) => x.asked);
  expect('a word written after the fixed commit is not found at it', asked('ASKMAP after', false).map((a) => a.includes("No file's text has it either (1 repo searched).")).join(), 'true');
  expect('and is at a later one, in the same run', asked('ASKMAP after', true).map((a) => a.includes('- alpha: late.md:1')).join(), 'true');
  expect('a value file is not searched', asked('not-real-token', false).map((a) => a.includes("No file's text has it either (1 repo searched).")).join(), 'true');
  expect('no day the files were taken: they are at fixed commits', t.filter((x) => x.asked).every((x) => !x.asked.includes('last took them')), true);
  expect('no socket is left behind', readdirSync(tmp).filter((f) => f.endsWith('.sock')).join(), '');
  write(one);

  // The app holds its data for a moment: a run waits for it.
  const hold = new DatabaseSync(join(data, 'royal.db'));
  hold.exec('PRAGMA locking_mode = EXCLUSIVE');
  hold.exec("BEGIN IMMEDIATE; UPDATE settings SET value = value WHERE key = 'iris.pick'");
  const held = run(['--change', 'map', '--times', '1']);
  await wait(1500);
  hold.exec('COMMIT');
  hold.close();
  const waited = await held;
  expect('data held for a moment: the run waits, and goes on', `${waited.code} ${waited.out.includes('locked')}`, '0 false');

  // Runs that start in the same second keep their results apart.
  const had = new Set(readdirSync(runsDir));
  await Promise.all([1, 2, 3].map(() => run(['--change', 'map', '--times', '1', '--go'])));
  const own = readdirSync(runsDir).filter((d) => !had.has(d));
  expect('three runs at once: a folder each, with its own results only', `${own.length} ${own.map((d) => readFileSync(join(runsDir, d, 'runs.jsonl'), 'utf8').trim().split('\n').length).join(' ')}`, '3 2 2 2');

  // 7. Stopped by hand, or out of time: no agent is left going.
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const slow = () => (existsSync(join(rec, 'slow')) ? readFileSync(join(rec, 'slow'), 'utf8').trim().split('\n').map(Number) : []);
  write({ mark, problems: [q('w1', 'SLOW')] });
  const s = start(['--change', 'map', '--times', '1', '--go']);
  for (let i = 0; i < 400 && slow().length < 2; i++) await wait(25);
  s.kill('SIGTERM');
  await new Promise((r2) => s.on('close', r2));
  await wait(200);
  expect('stopped: the tries under way end with it', `${slow().length} ${slow().some(alive)}`, '2 false');
  expect('stopped: nothing is left in the temp folder', readdirSync(tmp).filter((f) => f.startsWith('royal-rerun')).join(' '), '');
  rmSync(join(rec, 'slow'));
  r = await run(['--change', 'map', '--times', '1', '--go'], { ROYAL_RERUN_MS: '1500' });
  expect('out of time: ended, thrown out, counted at its most', `${slow().some(alive)} ${why('w1')} ${rows().every((x) => x.costUsd === null)}`, 'false 답을 못 받음(시간이 다 됨) true');
} catch (err) {
  console.error('check failed:', err.stack);
  failed++;
} finally {
  rmSync(root, { recursive: true, force: true });
  console.log(failed ? `rerun-check: ${failed} failed (${passed} passed)` : `rerun-check: ok (${passed})`);
  process.exitCode = failed ? 1 : 0;
}
