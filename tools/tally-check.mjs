// Checks the week's numbers and the day's end (12-25, src/core/boards/tally.ts
// and endDay) with the built core and a stand-in claude.
//   node tools/tally-check.mjs
// Made-up boards in a throwaway home and data folder, on a clock set to
// Asia/Seoul. Nothing goes over the network and no real agent runs.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { writeFakeClaude } from './fake-claude.mjs';

const electron = createRequire(import.meta.url)('electron');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'royal-tally-')));
const [home, bin, data, work, rec] = ['home', 'bin', 'data', 'work', 'rec'].map((d) => join(root, d));
for (const d of [home, bin, data, work, rec]) mkdirSync(d, { recursive: true });
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
writeFakeClaude(bin, rec);

let failed = 0;
let passed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  ok ? passed++ : failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${String(got).slice(0, 300)}${ok ? '' : ` (want ${want})`}`);
};

let core;
let log = '';
let nextId = 1;
const pending = new Map();
const boot = () => {
  core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, TZ: 'Asia/Seoul', ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, HOME: home, ROYAL_STOP_WAIT_MS: '800', ROYAL_TAKEOVER_AT: '' }, stdio: ['pipe', 'pipe', 'pipe'] });
  core.stderr.on('data', (d) => (log += d));
  createInterface({ input: core.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.event || !pending.has(m.id)) return;
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(m.error.message)) : resolve(m.result);
  });
};
const quit = async () => {
  const gone = new Promise((r) => core.on('exit', r));
  core.stdin.end();
  await gone;
};
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    core.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, cond, ms = 12000) => {
  const t = Date.now();
  while (!(await cond())) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
    await wait(30);
  }
};
const refused = (method, params) => call(method, params).then(() => 'accepted', (e) => e.message);
const lines = (f) => (existsSync(join(rec, f)) ? readFileSync(join(rec, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const starts = () => lines('starts').filter((s) => !s.args.join(' ').includes('disableAllHooks') && s.args.includes('--input-format'));
const view = (id) => call('boards.view', { id });
const reports = async (id) => (await view(id)).records.filter((r) => r.kind === 'report').length;
const open = async (task) => {
  const b = await call('boards.open', { task });
  await until(`the first report of ${task}`, async () => (await reports(b.id)) === 1);
  return b.id;
};
const then = async (method, params) => {
  const n = await reports(params.id);
  await call(method, params);
  await until(`the report after ${JSON.stringify(params).slice(0, 60)}`, async () => (await reports(params.id)) === n + 1);
};
const db = (fn) => {
  const d = new DatabaseSync(join(data, 'royal.db'));
  try {
    return fn(d);
  } finally {
    d.close();
  }
};
const count = (sql, ...a) => db((d) => Object.values(d.prepare(sql).get(...a))[0]);
const said = (m) => (m ? `${m.on ? 'on' : 'off'} ${m.by} ${m.text}`.trim() : 'none');
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

try {
  boot();
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  await call('iris.folder', { folder: work });
  await quit();

  // ---- 1. Counting days, on boards written straight into the record.
  // Times in Seoul. d(2, '10:00'): two days ago (never today: the check's own boards are there).
  const kst = new Date(Date.now() + 9 * 3600_000 - 4 * 3600_000); // the day changes at four
  const base = Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate());
  const d = (ago, hm, s = 0) => new Date(base - ago * 86_400_000 + (Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3))) * 60_000 + s * 1000 - 9 * 3600_000).toISOString();
  const key = (ago) => new Date(base - ago * 86_400_000).toISOString().slice(0, 10);
  db((x) => {
    const b = x.prepare("INSERT INTO boards (id, title, task, state, stage, created_at, updated_at, ended_at, name) VALUES (?, 't', 't', ?, 'Showdown', ?, ?, ?, ?)");
    const l = x.prepare("INSERT INTO board_log (board_id, at, kind, text) VALUES (?, ?, ?, ?)");
    b.run(901, 'done', d(3, '10:00'), d(3, '12:00'), d(3, '12:00'), 'a901');
    for (const [at, k, t] of [
      [d(3, '10:00'), 'task', 't'], [d(3, '10:02'), 'report', 'r'],
      [d(3, '10:05'), 'raise', 'w'], [d(3, '10:06'), 'report', 'r'], [d(3, '10:09'), 'report', 'the end of the same reply'],
      [d(3, '11:00'), 'button', 'Call: 1. x'], // stopped: no report
      [d(3, '11:10'), 'raise', 'w'], [d(3, '11:10', 30), 'report', 'r'],
      [d(3, '12:00'), 'button', 'Call'],
    ]) l.run(901, at, k, t);
    // Past midnight, and folded.
    b.run(902, 'folded', d(3, '23:50'), d(2, '05:00'), d(2, '05:00'), 'a902');
    for (const [at, k, t] of [
      [d(3, '23:50'), 'task', 't'], [d(2, '00:20'), 'report', 'r'],
      [d(2, '03:30'), 'raise', 'w'], [d(2, '03:31'), 'report', 'r'],
      [d(2, '03:40'), 'button', 'Check'], [d(2, '03:50'), 'report', 'no one asked'],
      [d(2, '05:00'), 'button', 'Fold'],
    ]) l.run(902, at, k, t);
    b.run(903, 'done', d(3, '09:00'), d(2, '09:00'), d(2, '09:00'), 'a903');
    l.run(903, d(3, '09:00'), 'task', 't');
    l.run(903, d(2, '09:00'), 'button', 'Call');
    const c = x.prepare('INSERT INTO board_calls (board_id, at, tokens) VALUES (?, ?, ?)');
    for (const n of [150000, 100000, 130000]) c.run(903, d(2, '08:00'), n);
    c.run(903, d(9, '08:00'), 1);
    const m = x.prepare('INSERT INTO board_marks (board_id, at, kind, by, word, off) VALUES (?, ?, ?, ?, ?, ?)');
    m.run(901, d(3, '11:30'), 'answer', 'person', null, 0);
    m.run(901, d(3, '11:31'), 'answer', 'person', null, 0);
    m.run(903, d(2, '08:30'), 'fixed', 'session', 1, 0);
    m.run(903, d(2, '08:31'), 'fixed', 'person', 2, 1);
    m.run(903, d(2, '08:32'), 'undone', 'person', 0, 0);
    x.prepare("UPDATE settings SET value = ? WHERE key = 'tally.since'").run(d(2, '07:00'));
  });
  boot();
  const week = await call('boards.days', { n: 7 });
  expect('seven days, today first', `${week.length} ${week[0].day} ${week[6].day}`, `7 ${key(0)} ${key(6)}`);
  const three = week.find((w) => w.day === key(3));
  const two = week.find((w) => w.day === key(2));
  expect('replies: to the last report before the next word; not one stopped, not one no one asked for; before four in the morning is the day before', `${three.replies} ${three.replyMs} ${two.replies} ${two.replyMs}`, '5 120000 0 null');
  expect('Raises', `${three.raises} ${two.raises}`, '3 0');
  expect('a board that went through: its hours, the time it worked, the person’s answers (approvals too)', `${three.boards} ${three.boardMs} ${three.workMs} ${three.answers}`, '1 7200000 390000 6');
  expect('a folded board is not one of them', `${two.boards} ${two.boardMs} ${two.workMs} ${two.answers}`, '1 86400000 0 1');
  expect('calls: how many, and the middle one', `${two.calls} ${two.read} ${three.calls} ${three.read}`, '3 130000 0 null');
  expect('marks: the ones on; before the counting began, not zero', `${two.fixed} ${two.undone} ${three.fixed} ${three.undone}`, '1 1 null null');
  expect('a day with nothing', JSON.stringify(week[4]), JSON.stringify({ day: key(4), raises: 0, fixed: null, undone: null, replies: 0, replyMs: null, boards: 0, boardMs: null, workMs: null, answers: null, calls: 0, read: null }));

  // ---- 2. What Royal writes down as boards work.
  const a = await open('첫 판 BOARD');
  const before = count('SELECT count(*) FROM board_calls WHERE board_id = ?', a);
  await then('boards.raise', { id: a, text: 'CALLS 90000,130000,150000 봐 줘' });
  expect('each call once, though said twice', db((x) => x.prepare('SELECT tokens FROM board_calls WHERE board_id = ? ORDER BY id').all(a).map((r) => r.tokens).slice(before).join(',')), '90000,130000,150000,60000');
  expect('the window is told nothing of it', (await view(a)).log.some((x) => x.ev?.type === 'context'), false);
  expect('no mark yet, and the Raise may have one', `${said((await view(a)).marks.fixed)} ${(await view(a)).marks.canFix} ${said((await view(a)).marks.undone)}`, 'none true none');

  await then('boards.raise', { id: a, text: 'MARK {"fixed":"파일을 잘못 봄"} 그 파일이 아니야' });
  expect('the session marks a Raise', said((await view(a)).marks.fixed), 'on session 파일을 잘못 봄');
  expect('the mark is not drawn as a row of the card', JSON.stringify((await view(a)).card.analysis), '[["받은 말","표시"]]');
  await call('boards.mark', { id: a, kind: 'fixed', on: false });
  expect('the person takes it off', said((await view(a)).marks.fixed), 'off person 파일을 잘못 봄');
  await call('boards.mark', { id: a, kind: 'fixed', on: true });
  expect('and puts it back', said((await view(a)).marks.fixed), 'on person 파일을 잘못 봄');
  await then('boards.press', { id: a, button: 'call', pick: 1 });
  expect('a Call of an option has no words to mark', `${said((await view(a)).marks.fixed)} ${(await view(a)).marks.canFix} ${await refused('boards.mark', { id: a, kind: 'fixed', on: true })}`, 'none false no words of the person to mark');

  const b = await open('둘째 판 BOARD');
  await then('boards.press', { id: b, button: 'call', pick: 'own', text: 'MARK {"fixed":"순서를 바꿈"} 이렇게 해' });
  expect('the person’s own plan can be a correction', said((await view(b)).marks.fixed), 'on session 순서를 바꿈');
  await then('boards.raise', { id: b, text: 'MARK {"undone":"설정을 되돌림"} 봐' });
  expect('a change taken back', said((await view(b)).marks.undone), 'on session 설정을 되돌림');
  await call('boards.mark', { id: b, kind: 'undone', on: false });
  await then('boards.raise', { id: b, text: 'MARK {"undone":"또 되돌림"} 봐' });
  expect('the person’s word on it stays', said((await view(b)).marks.undone), 'off person 설정을 되돌림');
  await then('boards.raise', { id: b, text: 'MARK {"fixed":"  ","undone":7} 봐' });
  expect('an empty mark is none', said((await view(b)).marks.fixed), 'none');
  await call('boards.mark', { id: b, kind: 'fixed', on: true });
  expect('the person marks one the session did not', said((await view(b)).marks.fixed), 'on person');
  await then('boards.press', { id: b, button: 'call', pick: 3 });
  expect('a Call of an option is no correction, even when the session says so', `${(await view(b)).records.at(-1).text.includes('"fixed":"선택지에 쓴 말"')} ${said((await view(b)).marks.fixed)}`, 'true none');
  expect('an unknown mark is refused', await refused('boards.mark', { id: b, kind: 'answer', on: true }), 'unknown mark');

  const c = await open('셋째 판 BOARD');
  expect('the request itself is no correction', (await view(c)).marks.canFix, false);
  await call('boards.raise', { id: c, text: 'TOUCH 해 줘' });
  await until('the approval', async () => (await view(c)).asks.length === 1);
  await call('boards.answer', { id: c, ask: (await view(c)).asks[0].id, allow: true });
  await until('the report after the approval', async () => (await reports(c)) === 2);
  expect('an approval answered is counted once', count("SELECT count(*) FROM board_marks WHERE board_id = ? AND kind = 'answer'", c), 1);
  const now = (await call('boards.days', { n: 1 }))[0];
  expect('today holds them', `${now.fixed} ${now.undone} ${now.raises} ${now.replies === count("SELECT count(*) FROM board_log WHERE kind = 'report' AND board_id > 903")}`, '3 0 6 true');
  const told = starts().find((s) => s.args.includes('--append-system-prompt'));
  const lines2 = told.args[told.args.indexOf('--append-system-prompt') + 1].split('\n').filter((l) => /^- "(fixed|undone)"/.test(l));
  expect('a board is told how to mark', lines2.length, 2);

  // ---- 3. The day's end.
  const end1 = await open('넷째 판 BOARD');
  await then('boards.press', { id: end1, button: 'call' });
  const end2 = await open('다섯째 판 BOARD');
  await then('boards.press', { id: end2, button: 'call' });
  const busy = await open('여섯째 판 BOARD');
  await call('boards.raise', { id: busy, text: 'BGWAIT 60' });
  await until('the background work', async () => (await view(busy)).bg.length === 1);
  // Put off (Check) while its work runs on behind.
  const later = await open('여덟째 판 BOARD');
  await call('boards.raise', { id: later, text: 'BGWAIT 60' });
  await until('its background work', async () => (await view(later)).bg.length === 1 && !(await view(later)).replying);
  await call('boards.press', { id: later, button: 'check' });
  const asking = await open('일곱째 판 BOARD');
  await call('boards.raise', { id: asking, text: 'TOUCH 해 줘' });
  await until('the second approval', async () => (await view(asking)).asks.length === 1);
  const pidOf = (id) => lines('said').filter((s) => s.text.includes(id)).at(-1).pid;
  const pids = { end1: pidOf('넷째'), end2: pidOf('다섯째'), busy: pidOf('여섯째'), later: pidOf('여덟째'), asking: pidOf('일곱째'), a: pidOf('첫 판') };
  expect('two wait at Showdown', `${(await view(end1)).stage} ${(await view(end1)).state} ${(await view(end2)).stage} ${(await view(end2)).state}`, 'Showdown mine Showdown mine');
  const r = await call('boards.endDay', { call: [end1, b, 4242] });
  expect('the chosen one ends; one not at Showdown does not, and says why', `${r.ended} | ${r.failed.map((f) => `${f.id === b ? 'b' : f.id}: ${f.why}`).join(' · ')}`, `${end1} | b: not waiting at Showdown · 4242: no board 4242`);
  expect('the one not chosen stays as it was', `${(await view(end2)).state} ${(await view(end2)).endedAt}`, 'mine null');
  expect('a working one and one that asks are left', r.working.sort((x, y) => x - y).join(), [busy, later, asking].join());
  await wait(300);
  expect('idle sessions are closed, the others live', `${alive(pids.a)} ${alive(pids.end2)} ${alive(pids.end1)} ${alive(pids.busy)} ${alive(pids.later)} ${alive(pids.asking)}`, 'false false false true true true');
  expect('closed: the four idle ones', r.closed, 4);
  expect('the approval still waits', (await view(asking)).asks.length, 1);
  const again = await call('boards.endDay', { call: [] });
  expect('pressed again: nothing more to close', `${again.closed} ${again.working.length} ${again.ended.length}`, '0 3 0');
  const s0 = starts().length;
  await then('boards.raise', { id: a, text: '아침 말' });
  const s = starts().at(-1);
  expect('the next word goes on with the same conversation', `${starts().length - s0} ${s.args[s.args.indexOf('--resume') + 1] === db((x) => x.prepare('SELECT value FROM settings WHERE key = ?').get(`board.${a}.session`).value)}`, '1 true');

  // ---- 4. A board deleted for good takes its numbers with it; the record has no new kind of line.
  await call('boards.archive', { id: b, fold: true });
  await call('boards.remove', { id: b });
  expect('gone with the board', `${count('SELECT count(*) FROM board_calls WHERE board_id = ?', b)} ${count('SELECT count(*) FROM board_marks WHERE board_id = ?', b)}`, '0 0');
  expect('no line of the record an earlier Royal does not know', db((x) => x.prepare('SELECT DISTINCT kind FROM board_log ORDER BY kind').all().map((k) => k.kind).join()), 'button,name,raise,report,task');
  expect('nothing went wrong (core log)', log.split('\n').filter((l) => /Error/.test(l)).join(' | '), '');
} catch (err) {
  console.error('check failed:', err.message);
  failed++;
} finally {
  core.stdin.end();
  await wait(400);
  rmSync(root, { recursive: true, force: true });
  console.log(failed ? `tally-check: ${failed} failed (${passed} passed)` : `tally-check: ok (${passed})`);
  process.exitCode = failed ? 1 : 0;
}
