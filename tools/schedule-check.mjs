// Checks the schedules (J-182 · J-183, src/core/schedules.ts) and the daily
// copy of the data (src/core/backups.ts), with the built core and a stand-in
// claude.
//   node tools/schedule-check.mjs
// The core looks at them every fifth of a second here. A time is made due by
// moving what the data says was dealt with (seen) back. Nothing goes over the
// network and no real agent runs.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { writeFakeClaude } from './fake-claude.mjs';

const electron = createRequire(import.meta.url)('electron');
const root = mkdtempSync(join(tmpdir(), 'royal-schedule-'));
const [home, bin, data, work, rec] = ['home', 'bin', 'data', 'work', 'rec'].map((d) => join(root, d));
for (const d of [home, bin, data, work, rec]) mkdirSync(d, { recursive: true });
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
writeFakeClaude(bin, rec);
// A git that takes its time while rec/slow is there: so does a board to open.
writeFileSync(join(bin, 'git'), `#!/bin/bash\n[ -f '${rec}/slow' ] && sleep 0.7\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });

let failed = 0;
let passed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  ok ? passed++ : failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${String(got).slice(0, 400)}${ok ? '' : ` (want ${want})`}`);
};
const why = (f) => {
  try {
    f();
    return 'taken';
  } catch (e) {
    return e.message.split(':')[0];
  }
};

const LOOK = 200;
let core;
let log = '';
let nextId = 1;
const pending = new Map();
const events = [];
const opened = [];
const boot = (look = LOOK) => {
  core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, HOME: home, ROYAL_STOP_WAIT_MS: '800', ROYAL_SCHEDULE_LOOK_MS: String(look) }, stdio: ['pipe', 'pipe', 'pipe'] });
  core.stderr.on('data', (d) => (log += d));
  // One that ends by itself leaves its callers waiting for good: say so, and end.
  core.on('exit', (code, signal) => {
    if (!quitting) {
      console.log(`check failed: the core ended by itself (${code ?? signal})\n${log.slice(-1500)}`);
      process.exit(1);
    }
  });
  createInterface({ input: core.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.event === 'iris.event') events.push(m.params);
    if (m.event === 'board.opened') opened.push(m.params);
    if (m.event || !pending.has(m.id)) return;
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? reject(new Error(m.error.message)) : resolve(m.result);
  });
};
let quitting = false;
const quit = async () => {
  quitting = true;
  const gone = new Promise((r) => core.on('exit', r));
  core.stdin.end();
  await gone;
  quitting = false;
};
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    core.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
  });
const refused = (method, params) => call(method, params).then(() => 'taken', (e) => e.message.split(':')[0]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, cond, ms = 12000) => {
  const t = Date.now();
  while (!(await cond())) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
    await wait(30);
  }
};
const db = (f) => {
  const d = new DatabaseSync(join(data, 'royal.db'));
  d.exec('PRAGMA busy_timeout = 3000');
  try {
    return f(d);
  } finally {
    d.close();
  }
};
const lines = (f) => (existsSync(join(rec, f)) ? readFileSync(join(rec, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const boardsSaid = () => lines('said').filter((x) => !x.front);
const irisSaid = () => lines('said').filter((x) => x.front);
const told = (pid) => {
  const a = lines('starts').find((s) => s.pid === pid)?.args ?? [];
  return a[a.indexOf('--append-system-prompt') + 1] ?? '';
};
const next = (header) => writeFileSync(join(rec, 'next-reply'), `[${header}] 시험 보고입니다.\n\n\`\`\`royal\n${JSON.stringify({ analysis: [['지금', '시험']] })}\n\`\`\``);
const list = async () => (await call('schedules.list')).list;
const one = async (id) => (await list()).find((s) => s.id === id);
const boardsOf = async (id) => (await call('boards.list')).filter((b) => b.schedule === id).sort((a, b) => b.id - a.id);
const saidOf = (id) => events.filter((e) => e.type === 'schedule' && e.id === id).map((e) => e.what);
const p2 = (x) => String(x).padStart(2, '0');
const hm = (d) => `${p2(d.getHours())}:${p2(d.getMinutes())}`;
const ymd = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const ago = (min) => new Date(Date.now() - min * 60_000);
// Its times since then are not dealt with yet, and its boards are of before them.
const since = (id, days) =>
  db((d) => {
    d.exec('BEGIN IMMEDIATE');
    for (const x of [id].flat()) {
      d.prepare("UPDATE boards SET created_at = '2000-01-01T00:00:00.000Z' WHERE schedule = ?").run(x);
      d.prepare('UPDATE schedules SET seen = ? WHERE id = ?').run(ago(days * 1440).toISOString(), x);
    }
    d.exec('COMMIT');
  });
const slow = (on) => (on ? writeFileSync(join(rec, 'slow'), '') : rmSync(join(rec, 'slow'), { force: true }));
const inDb = (sql, ...a) => db((d) => d.prepare(sql).get(...a));
const spokenNow = () => { const d = new Date(); return `${ymd(d)} (${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getDay()]}) ${hm(d)}`; };
const settled = async (id) => until('the board of it to report', async () => (await boardsOf(id))[0]?.state === 'mine');
// Long enough for the looks that would have opened something.
const looks = () => wait(LOOK * 8);

try {
  // ---- 1. The times, by the calendar (no core)
  await build({ entryPoints: ['src/core/schedules.ts'], bundle: true, platform: 'node', format: 'esm', outfile: join(root, 'schedules.mjs'), logLevel: 'error' });
  const { lastTime, nextTime, readWhen } = await import(pathToFileURL(join(root, 'schedules.mjs')).href);
  const both = (w, now) => [lastTime(w, now), nextTime(w, now)].map((d) => (d ? `${ymd(d)} ${hm(d)}` : '-')).join(' | ');
  // 2026-12-30 is a Wednesday.
  const wed = new Date(2026, 11, 30, 9, 0);
  expect('every day', both({ kind: 'daily', time: '08:00' }, wed), '2026-12-30 08:00 | 2026-12-31 08:00');
  expect('at the very minute it has come', both({ kind: 'daily', time: '09:00' }, wed), '2026-12-30 09:00 | 2026-12-31 09:00');
  expect('later today', both({ kind: 'daily', time: '23:30' }, wed), '2026-12-29 23:30 | 2026-12-30 23:30');
  expect('weekdays, on a Friday evening: Monday is next, over the year', both({ kind: 'weekdays', time: '08:00' }, new Date(2027, 0, 1, 18, 0)), '2027-01-01 08:00 | 2027-01-04 08:00');
  expect('weekdays, on a Sunday: Friday was the last', both({ kind: 'weekdays', time: '08:00' }, new Date(2027, 0, 3, 12, 0)), '2027-01-01 08:00 | 2027-01-04 08:00');
  expect('each week, on its day before its time', both({ kind: 'weekly', time: '10:00', day: 3 }, wed), '2026-12-23 10:00 | 2026-12-30 10:00');
  expect('each week, on its day after its time', both({ kind: 'weekly', time: '08:00', day: 3 }, wed), '2026-12-30 08:00 | 2027-01-06 08:00');
  expect('each week, on Sunday', both({ kind: 'weekly', time: '08:00', day: 0 }, wed), '2026-12-27 08:00 | 2027-01-03 08:00');
  expect('once, ahead and over', `${both({ kind: 'once', time: '10:00', date: '2026-12-31' }, wed)} · ${both({ kind: 'once', time: '08:59', date: '2026-12-30' }, wed)}`, '- | 2026-12-31 10:00 · 2026-12-30 08:59 | -');
  expect('the last day of February', both({ kind: 'daily', time: '08:00' }, new Date(2028, 1, 28, 9, 0)), '2028-02-28 08:00 | 2028-02-29 08:00');
  expect(
    'a time that is none is not taken',
    [{ kind: 'hourly', time: '08:00' }, { kind: 'daily', time: '8:00' }, { kind: 'daily', time: '24:00' }, { kind: 'weekly', time: '08:00' }, { kind: 'weekly', time: '08:00', day: 7 }, { kind: 'once', time: '08:00' }, { kind: 'once', time: '08:00', date: '2027-02-29' }, null].map((w) => why(() => readWhen(w))).join(', '),
    'schedule kind, schedule time, schedule time, schedule day, schedule day, schedule date, schedule date, schedule kind',
  );
  // Awake: looks further apart than they are set, or a clock set back, start it anew.
  await build({ entryPoints: ['src/core/every.ts'], bundle: true, platform: 'node', format: 'esm', outfile: join(root, 'every.mjs'), logLevel: 'error' });
  const { Awake } = await import(pathToFileURL(join(root, 'every.mjs')).href);
  const aw = new Awake(20, 60);
  expect('awake for three looks, slept, awake again, the clock set back', [1000, 1020, 1040, 1060, 1080, 1200, 1220, 1240, 1260, 500, 520, 540, 560].map((t) => (aw.look(t) ? 'y' : '-')).join(''), '---yy---y---y');
  expect('and what it does not need is left out', JSON.stringify(readWhen({ kind: 'daily', time: '08:00', day: 3, date: '2026-12-31', more: 1 })), '{"kind":"daily","time":"08:00"}');

  // ---- 2. Written in the window
  boot();
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  const daily = { kind: 'daily', time: hm(ago(2)) };
  expect('none at first', `${(await list()).length}`, '0');
  const a = await call('schedules.save', { name: ' 아침  훑기 ', request: ' 기한이 지난 것을 세어 알려 줘\n둘째 줄 ', when: daily });
  expect('one written: its words kept, on, and next tomorrow', `${a.name}|${a.request}|${a.state}|${a.by}|${a.next === nextTime(daily, new Date()).toISOString()}|${a.last}`, '아침 훑기|기한이 지난 것을 세어 알려 줘\n둘째 줄|on|person|true|null');
  expect(
    'what is no name, no request or no time is not taken',
    [await refused('schedules.save', { name: '', request: 'x', when: daily }), await refused('schedules.save', { name: '스물한 글자가 넘는 아주 긴 예약 이름입니다', request: 'x', when: daily }), await refused('schedules.save', { name: '아침 훑기', request: 'x', when: daily }), await refused('schedules.save', { name: '다른 것', request: '  ', when: daily }), await refused('schedules.save', { name: '다른 것', request: 'x', when: { kind: 'daily', time: '8시' } }), await refused('schedules.save', { name: '다른 것', request: 'x', when: { kind: 'once', time: hm(ago(1)), date: ymd(ago(1)) } })].join(', '),
    'bad name (empty), bad name (long), schedule name, schedule request, schedule time, schedule past',
  );
  await looks();
  expect('its time today was over as it was written: nothing opens', `${(await boardsOf(a.id)).length} ${opened.length}`, '0 0');

  // ---- 3. Its time comes, with no work folder yet: said once, tried again, and opened when it can be
  since(a.id, 5);
  await until('it to be tried', async () => (await one(a.id)).last?.what === 'failed');
  await looks();
  expect('it cannot open: why is kept, and said once', `${(await one(a.id)).last.why} ${saidOf(a.id).join(' ')} ${(await one(a.id)).state}`, 'no work folder failed on');
  next('Showdown · High Card');
  await call('iris.folder', { folder: work });
  await until('its board', async () => (await boardsOf(a.id)).length === 1);
  await settled(a.id);
  await looks();
  let [b1] = await boardsOf(a.id);
  expect('missed for five days: one board, of the latest time only', `${(await boardsOf(a.id)).length} ${(await one(a.id)).last.what} ${(await one(a.id)).last.at === lastTime(daily, new Date()).toISOString()} ${(await one(a.id)).last.called}`, '1 opened true 아침 훑기');
  expect('the board: its name, its request as the person wrote it, and who opened it', `${b1.name}|${b1.title}|${b1.task === a.request}|${opened.at(-1).by}`, '아침 훑기|기한이 지난 것을 세어 알려 줘|true|schedule');
  const msg = boardsSaid().at(-1);
  expect('its session is told that a schedule opened it, and the request after that', `${msg.text.startsWith('[Royal] A schedule the person set opened this board at its time, and they may not be there. Give no plan first')} ${msg.text.endsWith(`The request, as the person set it:\n${a.request}`)}`, 'true true');
  expect('its instructions say how far it goes by itself, whatever the request asks for', ['there is no Preflop report to give', 'make your first report the result, with Showdown in its header', 'or be sent to anyone, stop, whatever the request asks for', 'Open with a Preflop report and wait for the person'].map((x) => told(msg.pid).includes(x)).join(' '), 'true true true false');
  expect('its first report is the result, and a Call ends it', `${b1.stage} ${b1.state} ${JSON.stringify(b1.calls)}`, 'Showdown mine [{"ends":true,"step":null,"to":null}]');
  expect('Iris’s window says so, and no turn of hers was spent', `${saidOf(a.id).join(' ')} ${events.at(-1).type === 'schedule' || events.some((e) => e.type === 'schedule' && e.what === 'opened' && e.board === b1.id)} ${irisSaid().length}`, 'failed opened true 0');
  const plain = await call('boards.open', { task: '사람이 연 판' });
  await until('its report', async () => (await call('boards.view', { id: plain.id })).state === 'mine');
  expect('a board the person opens is told as before, and is no schedule’s', `${told(boardsSaid().at(-1).pid).includes('Open with a Preflop report and wait for the person')} ${boardsSaid().at(-1).text.includes('A schedule the person set')} ${plain.schedule}`, 'true false null');

  // ---- 4. The board before is not over
  since(a.id, 1);
  await until('that time to be dealt with', async () => (await one(a.id)).last.what === 'skipped');
  await looks();
  expect('the board before is not over: none is opened, and it is said once', `${(await boardsOf(a.id)).length} ${saidOf(a.id).join(' ')} ${(await one(a.id)).last.board === b1.id}`, '1 failed opened skipped true');
  await call('boards.press', { id: b1.id, button: 'call' });
  await looks();
  expect('that time is not made up for once it is over', (await boardsOf(a.id)).length, 1);
  next('Showdown · High Card');
  since(a.id, 1);
  await until('another board', async () => (await boardsOf(a.id)).length === 2);
  await settled(a.id);
  const [b2, was] = await boardsOf(a.id);
  expect('over, the next time opens one of the same name, and the one before goes to the archive', `${b2.name} ${b2.archivedAt} ${was.id === b1.id} ${was.name} ${!!was.archivedAt} ${was.state}`, '아침 훑기 null true 아침 훑기 true done');
  await call('boards.press', { id: b2.id, button: 'fold' });

  // ---- 5. Off, and on again; changed; deleted
  await call('schedules.turn', { id: a.id, on: false });
  since(a.id, 3);
  await looks();
  expect('off: nothing opens, and there is no next time', `${(await boardsOf(a.id)).length} ${(await one(a.id)).next}`, '2 null');
  await call('schedules.turn', { id: a.id, on: true });
  await looks();
  expect('on again: what it missed is not made up for', `${(await boardsOf(a.id)).length} ${(await one(a.id)).state}`, '2 on');
  const changed = await call('schedules.save', { id: a.id, name: '아침 훑기', request: '바꾼 요청', when: { kind: 'weekly', time: hm(ago(3)), day: new Date().getDay() } });
  await looks();
  expect('changed to a time that is over today: it waits for the next', `${changed.id === a.id} ${changed.request} ${changed.when.kind} ${(await boardsOf(a.id)).length} ${(await list()).length}`, 'true 바꾼 요청 weekly 2 1');
  await call('schedules.turn', { id: a.id, on: false });
  expect('one that is off stays off as it is changed', (await call('schedules.save', { id: a.id, name: '아침 훑기', request: '또 바꾼 요청', when: daily })).state, 'off');
  await call('schedules.remove', { id: a.id });
  expect('deleted: gone, and its boards stay', `${(await list()).length} ${(await boardsOf(a.id)).length} ${await refused('schedules.turn', { id: a.id, on: true })}`, '0 2 no such schedule');
  const c = await call('schedules.save', { name: '아침 훑기', request: '새 예약', when: daily });
  expect('a number is not given again: a new one has no board of the old', `${c.id !== a.id} ${(await boardsOf(c.id)).length}`, 'true 0');

  // ---- 6. A board of the person's own has the name
  await call('iris.send', { text: `RENAME ${plain.id} 아침 훑기` }).catch(() => undefined);
  await until('the name', async () => (await call('boards.view', { id: plain.id })).name === '아침 훑기' || (await call('boards.list')).some((x) => !x.archivedAt && x.name === '아침 훑기'));
  next('Showdown · High Card');
  since(c.id, 1);
  await until('its board', async () => (await boardsOf(c.id)).length === 1);
  await settled(c.id);
  expect('a name a board on the lists has: it opens all the same, and its session names it', `${(await one(c.id)).last.what} ${(await boardsOf(c.id))[0].name !== '아침 훑기'} ${(await call('boards.view', { id: plain.id })).archivedAt}`, 'opened true null');
  await call('boards.press', { id: (await boardsOf(c.id))[0].id, button: 'fold' });
  await call('schedules.remove', { id: c.id });

  // ---- 7. Once
  const soon = new Date(Date.now() + 86_400_000);
  const o = await call('schedules.save', { name: '한 번 볼 것', request: '한 번만 본다', when: { kind: 'once', time: hm(soon), date: ymd(soon) } });
  expect('once: its time ahead', `${o.state} ${o.next === new Date(`${ymd(soon)}T${hm(soon)}`).toISOString()}`, 'on true');
  const over = ago(3);
  const ofOnce = (d, id = o.id) => {
    db((x) => x.prepare('UPDATE schedules SET when_value = ? WHERE id = ?').run(JSON.stringify({ time: hm(d), date: ymd(d) }), id));
    since(id, 2);
  };
  next('Showdown · High Card');
  ofOnce(over);
  await until('its board', async () => (await boardsOf(o.id)).length === 1);
  await settled(o.id);
  await looks();
  expect('it opens once and is off then', `${(await boardsOf(o.id)).length} ${(await one(o.id)).state} ${(await one(o.id)).next} ${(await one(o.id)).last.what}`, '1 off null opened');
  expect('its time is over: it is not turned on again as it is', await refused('schedules.turn', { id: o.id, on: true }), 'schedule past');
  expect('with a new date it is on again', (await call('schedules.save', { id: o.id, name: '한 번 볼 것', request: '다시 한 번', when: { kind: 'once', time: hm(soon), date: ymd(soon) } })).state, 'on');
  ofOnce(over);
  await until('that it waits', async () => (await one(o.id)).last.what === 'waits');
  await looks();
  expect('the board before is not over: its only time is not given up', `${(await boardsOf(o.id)).length} ${(await one(o.id)).state} ${saidOf(o.id).join(' ')}`, '1 on opened waits');
  next('Showdown · High Card');
  await call('boards.press', { id: (await boardsOf(o.id))[0].id, button: 'fold' });
  await until('its board', async () => (await boardsOf(o.id)).length === 2);
  await settled(o.id);
  expect('once that is over it opens', `${(await one(o.id)).state} ${(await one(o.id)).last.what}`, 'off opened');
  await call('boards.press', { id: (await boardsOf(o.id))[0].id, button: 'fold' });
  // Turned off by the person before its time: its words changed, it stays off.
  await call('schedules.save', { id: o.id, name: '한 번 볼 것', request: 'x', when: { kind: 'once', time: hm(soon), date: ymd(soon) } });
  await call('schedules.turn', { id: o.id, on: false });
  expect('one turned off before its time stays off as its words change', (await call('schedules.save', { id: o.id, name: '한 번 볼 것', request: 'y', when: { kind: 'once', time: hm(soon), date: ymd(soon) } })).state, 'off');
  await call('schedules.remove', { id: o.id });

  // ---- 7b. While a board takes its time to open
  const four = [];
  for (const name of ['여는 중', '꺼진 것', '고친 것', '지운 것']) four.push((await call('schedules.save', { name, request: `${name} 요청`, when: daily })).id);
  const [s1, s2, s3, s4] = four;
  next('Showdown · High Card');
  slow(true);
  since(four, 1);
  await until('the first to be opening', () => inDb('SELECT count(*) AS n FROM boards WHERE schedule = ?', s1).n === 1);
  await call('schedules.turn', { id: s2, on: false });
  await call('schedules.save', { id: s3, name: '고친 것', request: '고친 글', when: daily });
  await call('schedules.remove', { id: s4 });
  slow(false);
  await settled(s1);
  await looks();
  expect('several due at once: what the person turned off, changed or deleted as the first one opened does not open', `${(await boardsOf(s1)).length} ${(await boardsOf(s2)).length} ${(await boardsOf(s3)).length} ${(await boardsOf(s4)).length}`, '1 0 0 0');
  await call('boards.press', { id: (await boardsOf(s1))[0].id, button: 'fold' });
  for (const x of [s1, s2, s3]) await call('schedules.remove', { id: x });
  // Changed while its own board opens: what the person set stands.
  const g = await call('schedules.save', { name: '여는 중에 고침', request: '앞의 글', when: { kind: 'once', time: hm(soon), date: ymd(soon) } });
  next('Showdown · High Card');
  slow(true);
  ofOnce(over, g.id);
  await until('it to be opening', () => inDb('SELECT count(*) AS n FROM boards WHERE schedule = ?', g.id).n === 1);
  await call('schedules.save', { id: g.id, name: '여는 중에 고침', request: '새 글', when: { kind: 'once', time: hm(soon), date: ymd(soon) } });
  slow(false);
  await settled(g.id);
  await looks();
  expect('given a new date as its board opens: that date stands', `${(await boardsOf(g.id)).length} ${(await one(g.id)).state} ${(await one(g.id)).next !== null}`, '1 on true');
  await call('boards.press', { id: (await boardsOf(g.id))[0].id, button: 'fold' });
  // Ended in the middle of it: the board is there, and is not opened again.
  next('Showdown · High Card');
  slow(true);
  ofOnce(over, g.id);
  await until('it to be opening', () => inDb('SELECT count(*) AS n FROM boards WHERE schedule = ?', g.id).n === 2);
  const lastThen = inDb('SELECT last FROM schedules WHERE id = ?', g.id).last;
  quitting = true;
  core.kill('SIGKILL');
  await new Promise((r) => core.on('exit', r));
  quitting = false;
  slow(false);
  boot();
  await until('it to be dealt with', async () => (await one(g.id)).state === 'off');
  await looks();
  expect('the app ended as its board opened: once open again it is taken as opened, and opens no second', `${lastThen} ${(await boardsOf(g.id)).length} ${(await one(g.id)).last.what} ${(await one(g.id)).last.board === (await boardsOf(g.id))[0].id}`, 'null 2 opened true');
  await call('boards.press', { id: (await boardsOf(g.id))[0].id, button: 'fold' });
  await call('schedules.remove', { id: g.id });
  // The clock was a day ahead as it was written.
  const j = await call('schedules.save', { name: '앞선 시계', request: 'x', when: daily });
  db((d) => d.prepare('UPDATE schedules SET seen = ? WHERE id = ?').run(ago(-1440).toISOString(), j.id));
  await until('that to be set right', () => inDb('SELECT seen FROM schedules WHERE id = ?', j.id).seen <= new Date().toISOString());
  expect('written with the clock ahead: from now on, with nothing opened', (await boardsOf(j.id)).length, 0);
  // Its last board was made with the clock days ahead: that is no board of the time that has come.
  next('Showdown · High Card');
  since(j.id, 1);
  await until('its board', async () => (await boardsOf(j.id)).length === 1);
  await settled(j.id);
  await call('boards.press', { id: (await boardsOf(j.id))[0].id, button: 'fold' });
  next('Showdown · High Card');
  since(j.id, 1);
  db((d) => d.prepare('UPDATE boards SET created_at = ? WHERE schedule = ?').run(ago(-5 * 1440).toISOString(), j.id));
  await until('another board', async () => (await boardsOf(j.id)).length === 2);
  await settled(j.id);
  expect('a board made with the clock ahead does not stand for the times after it', (await one(j.id)).last.what, 'opened');
  await call('boards.press', { id: (await boardsOf(j.id))[0].id, button: 'fold' });
  await call('schedules.remove', { id: j.id });

  // ---- 8. Its session cannot be started: one board, not one at each look
  const e = await call('schedules.save', { name: '못 뜨는 것', request: '못 뜬다', when: daily });
  chmodSync(join(bin, 'claude'), 0o600);
  since(e.id, 1);
  await until('its board', async () => (await boardsOf(e.id)).length > 0);
  await looks();
  await looks();
  expect('a session that cannot start leaves one board, and the time is dealt with', `${(await boardsOf(e.id)).length} ${(await one(e.id)).last.what} ${(await boardsOf(e.id))[0].state}`, '1 opened mine');
  chmodSync(join(bin, 'claude'), 0o755);
  // The request had reached nobody: it goes before the person's next word, once.
  next('Showdown · High Card');
  const waits = (await boardsOf(e.id))[0].id;
  await call('boards.raise', { id: waits, text: '다시 해 줘' });
  await until('its report', async () => (await call('boards.view', { id: waits })).state === 'mine' && lines('given').length > 0);
  const got = lines('given').at(-1).text;
  expect('started later, its session is given the request before the person’s word, and told that no plan was approved', `${got.includes('a Call now approves nothing')} ${got.endsWith('The request:\n못 뜬다\n\n')} ${boardsSaid().at(-1).text.endsWith('다시 해 줘')}`, 'true true true');
  await call('boards.raise', { id: waits, text: '한 번 더' });
  await until('its report', async () => (await call('boards.view', { id: waits })).state === 'mine' && boardsSaid().at(-1).text.endsWith('한 번 더'));
  expect('and not again', lines('given').length, 1);
  await call('boards.press', { id: waits, button: 'fold' });
  // The same for a board of a side task: what the board that handed it on wrote goes along, marked.
  await call('iris.send', { text: 'STATUS' });
  const giver = await call('boards.open', { task: 'HANDOFF1 곁가지를 넘긴다' });
  await until('the side task asked about', () => events.some((x) => x.type === 'text' && /board turn 1/.test(x.text)) && events.at(-1).type === 'done');
  chmodSync(join(bin, 'claude'), 0o600);
  await call('iris.send', { text: '넘긴 곁가지(넘김 1)로 새 판을 열어 주세요' });
  await until('its board', async () => (await call('boards.list')).some((x) => x.from?.handoff === 1 && x.state === 'mine'));
  chmodSync(join(bin, 'claude'), 0o755);
  const side = (await call('boards.list')).find((x) => x.from?.handoff === 1).id;
  const before = lines('given').length;
  await call('boards.raise', { id: side, text: '이제 해 줘' });
  await until('its session to be given it', () => lines('given').length === before + 1);
  expect('a board of a side task that could not start is given what was handed on, marked', `${lines('given').at(-1).text.includes('written-by="an agent"')} ${lines('given').at(-1).text.includes('you are its first')}`, 'true true');
  await until('its report', async () => (await call('boards.view', { id: side })).state === 'mine');
  for (const x of [side, giver.id]) await call('boards.press', { id: x, button: 'fold' });
  // No agent is registered: the board is there before its first message fails.
  await call('plugins.detach', { plugin: 'claude' });
  since(e.id, 1);
  await until('its board', async () => (await boardsOf(e.id)).length > 1);
  await looks();
  await looks();
  expect('nor does one that no agent can take, and why is said', `${(await boardsOf(e.id)).length} ${(await one(e.id)).last.what} ${(await boardsOf(e.id))[0].state} ${(await one(e.id)).last.why} ${events.filter((x) => x.type === 'schedule').at(-1).why === (await one(e.id)).last.why}`, '2 opened mine no registered agent offers models true');
  await call('plugins.attach', { plugin: 'claude' });
  await call('boards.press', { id: (await boardsOf(e.id))[0].id, button: 'fold' });
  await call('schedules.remove', { id: e.id });

  // ---- 9. Asked of Iris in words: written down, and set by the person only
  const words = { name: '내일 볼 것', request: '내일 열 시에 배포가 끝났는지 본다', kind: 'once', time: hm(soon), date: ymd(soon) };
  const say = async (text) => {
    const k = events.filter((x) => x.type === 'done').length;
    await call('iris.send', { text });
    await until(`the reply to ${text.slice(0, 20)}`, () => events.filter((x) => x.type === 'done').length > k);
    return events.filter((x) => x.type === 'text').at(-1).text;
  };
  const wrote = await say(`PROPOSE ${JSON.stringify(words)}`);
  let [w] = await list();
  expect('Iris writes it down: not set, by whom, and the window is told', `${w.name}|${w.state}|${w.by}|${w.next}|${saidOf(w.id).join(' ')}`, '내일 볼 것|asking|iris|null|asking');
  expect('she is told when it first comes round, and that it is not set', `${wrote.includes(`once, on ${ymd(soon)} (`)} ${wrote.includes(`the first time ${ymd(soon)} (`)} ${wrote.includes('It is not set.')}`, 'true true true');
  const early = 'The person sent this before they could read of that schedule, so it is no answer to it: ask them, and set it in the turn they reply in.';
  expect('she cannot set it in the turn it was written down in', wrote.split('\nearly: ')[1], early);
  since(w.id, 1);
  await looks();
  expect('not set, it opens nothing, nor can it be turned on', `${(await boardsOf(w.id)).length} ${await refused('schedules.turn', { id: w.id, on: true })}`, '0 it waits for the person to set it');
  expect('the person says yes in words: set', `${await say(`ANSWER ${w.id} yes`)} ${(await one(w.id)).state} ${(await one(w.id)).next !== null}`, 'schedules: Set: "내일 볼 것". on true');
  expect('a second answer is none', await say(`ANSWER ${w.id} no`), 'schedules: that schedule is set already');
  // Sent as she was still writing it down: a later turn, and no word on it.
  const following = inDb("SELECT seq FROM sqlite_sequence WHERE name = 'schedules'").seq + 1;
  const dones = events.filter((x) => x.type === 'done').length;
  await call('iris.send', { text: `PROPOSE ${JSON.stringify({ ...words, name: '못 본 것' })}` });
  await call('iris.send', { text: `ANSWER ${following} yes` });
  await until('both replies', () => events.filter((x) => x.type === 'done').length === dones + 2);
  expect('words sent before it was written down do not set it, though their turn comes after', `${(await one(following)).state} ${events.filter((x) => x.type === 'text').at(-1).text}`, `asking schedules: ${early}`);
  // Sent once it was there, but before she had said anything of it: the same turn still went on.
  await say(`ANSWER ${following} no`);
  const third = following + 1;
  const dones3 = events.filter((x) => x.type === 'done').length;
  await call('iris.send', { text: `PROPOSE ${JSON.stringify({ ...words, name: '막 적힌 것' })}` });
  await until('it to be written down', () => events.some((x) => x.type === 'schedule' && x.id === third && x.what === 'asking'));
  await call('iris.send', { text: `ANSWER ${third} yes` });
  await until('both replies', () => events.filter((x) => x.type === 'done').length === dones3 + 2);
  expect('nor do words sent while the turn that wrote it down still went on', `${(await one(third)).state} ${events.filter((x) => x.type === 'text').at(-1).text === `schedules: ${early}`}`, 'asking true');
  expect('the next ones do', `${await say(`ANSWER ${third} yes`)} ${(await one(third)).state}`, 'schedules: Set: "막 적힌 것". on');
  await call('schedules.remove', { id: third });
  await say(`PROPOSE ${JSON.stringify({ ...words, name: '그만둘 것' })}`);
  expect('and dropping it is always open to her', await say(`ANSWER ${third + 1} no`), 'schedules: Dropped: nothing is set.');
  expect('letters that do not show are not taken from her', (await say(`PROPOSE ${JSON.stringify({ ...words, name: '숨은 글', request: '본다\u200b 숨은 글' })}`)).split('\n')[0].split(':').slice(0, 3).join(':'), 'wrote: schedule request: it holds letters that do not show. Write it in plain letters');
  expect('nor letters that only pick how another looks, or fill its place', [await say(`PROPOSE ${JSON.stringify({ ...words, name: '숨은 글', request: `본다${String.fromCodePoint(0xfe00)}` })}`), await say(`PROPOSE ${JSON.stringify({ ...words, name: '숨은 글', request: `본다${String.fromCodePoint(0xe0101)}` })}`), await say(`PROPOSE ${JSON.stringify({ ...words, name: '숨은 글', request: `본다${String.fromCodePoint(0x3164)}` })}`)].every((x) => x.includes('letters that do not show')), true);
  expect('a name another has', (await say(`PROPOSE ${JSON.stringify(words)}`)).split('\n')[0], 'wrote: schedule name: there is a schedule called "내일 볼 것" already');
  const read = await say('SCHEDULES');
  expect('and she reads them, with the time it is', `${/^schedules: It is now \d{4}-\d\d-\d\d \(\w{3}\) \d\d:\d\d\./.test(read)} ${read.includes(`schedule ${w.id} · "내일 볼 것" · on · once, on ${ymd(soon)}`)} ${read.includes('asks: 내일 열 시에 배포가 끝났는지 본다')}`, 'true true true');
  await say(`PROPOSE ${JSON.stringify({ name: '날마다 볼 것', request: 'x', kind: 'weekly', time: '08:00', day: 'mon' })}`);
  w = (await list())[0];
  expect('each week on a day said in letters', `${w.name} ${w.when.kind} ${w.when.day}`, '날마다 볼 것 weekly 1');
  expect('no: gone', `${await say(`ANSWER ${w.id} no`)} ${(await list()).length}`, 'schedules: Dropped: nothing is set. 1');
  expect('what is no time is refused with why', (await say(`PROPOSE ${JSON.stringify({ ...words, name: '지난 것', date: '2020-01-01' })}`)).split('\n')[0], 'wrote: schedule past: that time is over already (it is now ' + spokenNow() + ')');
  // The window's buttons do the same with no turn.
  await say(`PROPOSE ${JSON.stringify({ ...words, name: '단추로 정할 것' })}`);
  w = (await list())[0];
  const turns = irisSaid().length;
  await call('schedules.answer', { id: w.id, yes: true });
  expect('the button sets it, with no turn of hers', `${(await one(w.id)).state} ${irisSaid().length - turns}`, 'on 0');
  for (let i = 0; i < 6; i++) await say(`PROPOSE ${JSON.stringify({ ...words, name: `많은 것 ${i}` })}`);
  expect('five at most wait for the person', (await list()).filter((s) => s.state === 'asking').length, 5);
  expect('those come first in the list', (await list()).map((s) => s.state).join(' '), 'asking asking asking asking asking on on');
  const sixth = (await list())[0];
  expect('the person saves one from the window: set', (await call('schedules.save', { id: sixth.id, name: sixth.name, request: '고친 요청', when: sixth.when })).state, 'on');
  for (const s of await list()) await call('schedules.remove', { id: s.id });

  // Where the word is not the person's own (no core: the tools as Iris is given them).
  await build({ entryPoints: ['src/core/iris/front.ts'], bundle: true, platform: 'node', format: 'esm', outfile: join(root, 'front.mjs'), logLevel: 'error' });
  const { irisTools } = await import(pathToFileURL(join(root, 'front.mjs')).href);
  let now = { n: 1, from: { kind: 'board', handoff: 1 }, boards: 0, sent: 2, during: null };
  const did = [];
  const tools = irisTools(() => ({}), () => now, () => ({ propose: (p, by) => (did.push(`write by ${by}`), { schedule: { id: 7, name: p.name }, text: 'then' }), answer: () => (did.push('set'), { name: 'n' }), madeAt: () => 1, status: () => 's' }));
  const byBoard = why(() => tools.propose_schedule(words));
  now = { n: 2, from: { kind: 'slack' }, boards: 0, sent: 2, during: null };
  tools.propose_schedule(words);
  const bySlack = why(() => tools.answer_schedule({ schedule: 7, yes: true }));
  now = { n: 3, from: null, boards: 0, sent: 2, during: null };
  tools.answer_schedule({ schedule: 7, yes: true });
  expect('a hand-off’s turn writes none down, a Slack tag’s writes one down and sets none, the person’s next turn sets it', `${byBoard} / ${bySlack} / ${did.join(' ')}`, 'Royal writes down no schedule in the turn a hand-off started / Royal sets a schedule only in a turn the person typed in this window. / write by slack set');
  expect('without schedules the tools are as before', Object.keys(irisTools(() => ({}))).some((k) => k.includes('schedule')), false);

  // ---- 10. Closed, and asleep
  const f = await call('schedules.save', { name: '꺼져 있던 때', request: '꺼져 있었다', when: daily });
  await quit();
  since(f.id, 4);
  next('Showdown · High Card');
  const began = Date.now();
  boot();
  await until('its board', async () => (await boardsOf(f.id)).length === 1);
  expect('missed while the app was closed: opened as it is open again, once it has been awake a while', `${(await boardsOf(f.id)).length} ${Date.now() - began >= LOOK * 3}`, '1 true');
  await settled(f.id);
  await looks();
  expect('and only once', (await boardsOf(f.id)).length, 1);
  await call('boards.press', { id: (await boardsOf(f.id))[0].id, button: 'fold' });
  // A sleeping computer wakes for a few seconds now and then: the core is held still, and let go for a moment, over and over.
  core.kill('SIGSTOP');
  since(f.id, 1);
  await wait(LOOK * 4);
  for (let i = 0; i < 6; i++) {
    core.kill('SIGCONT');
    await wait(LOOK * 1.5);
    core.kill('SIGSTOP');
    await wait(LOOK * 4);
  }
  expect('while the computer only wakes for moments nothing is opened', db((d) => d.prepare('SELECT count(*) AS n FROM boards WHERE schedule = ?').get(f.id).n), 1);
  next('Showdown · High Card');
  core.kill('SIGCONT');
  await until('its board', async () => (await boardsOf(f.id)).length === 2);
  await settled(f.id);
  expect('awake for good, it is opened', (await one(f.id)).last.what, 'opened');
  await call('boards.press', { id: (await boardsOf(f.id))[0].id, button: 'fold' });
  // A kind a later Royal wrote.
  db((d) => d.prepare("UPDATE schedules SET when_kind = 'app-start', when_value = '{}', seen = ? WHERE id = ?").run(ago(9000).toISOString(), f.id));
  await looks();
  expect('a kind of time this Royal does not know: listed, and opens nothing', `${(await one(f.id)).when} ${(await one(f.id)).next} ${(await boardsOf(f.id)).length}`, 'null null 2');

  // ---- 11. A copy of the data once a day
  const dir = join(data, 'backups');
  const files = () => (existsSync(dir) ? readdirSync(dir).sort() : []);
  const state = async () => (await call('schedules.list')).backup;
  expect('one was made as the app was first open, and one only', `${files().length} ${/^royal-\d{8}-\d{6}\.db$/.test(files()[0])} ${(await state()).failed}`, '1 true null');
  expect('the window is told when, and how much it holds', `${Math.abs(Date.parse((await state()).last.at) - Date.now()) < 120_000} ${(await state()).last.bytes === statSync(join(dir, files()[0])).size}`, 'true true');
  const copyOf = (name, f2) => {
    const u = pathToFileURL(join(dir, name));
    u.search = '?immutable=1';
    const d = new DatabaseSync(u, { readOnly: true });
    const r = f2(d);
    d.close();
    return r;
  };
  expect('it is whole, of the same layout', copyOf(files()[0], (d) => `${d.prepare('PRAGMA integrity_check').get().integrity_check} ${d.prepare('PRAGMA user_version').get().user_version === db((x) => x.prepare('PRAGMA user_version').get().user_version)}`), 'ok true');
  // Older ones, a day each, two on one of them; one of long ago that holds a board the data no longer has, one that does not.
  await quit();
  const today = files()[0];
  const bytes = readFileSync(join(dir, today));
  const at = (days, h) => { const d = new Date(); d.setDate(d.getDate() - days); return `royal-${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(h)}0000.db`; };
  rmSync(join(dir, today));
  // One of two weeks ago is from before the app of now was put in.
  writeFileSync(join(data, 'backup-before-install'), `${at(14, 9)}\n`);
  writeFileSync(join(dir, 'making-1.db'), 'cut off');
  const older = [at(14, 9), at(1, 9), at(1, 18), at(2, 9), at(3, 9), at(4, 9), at(5, 9), at(6, 9), at(7, 9), at(20, 9), at(30, 9)];
  for (const x of older) writeFileSync(join(dir, x), bytes);
  { const d = new DatabaseSync(join(dir, at(30, 9))); d.exec("PRAGMA journal_mode = DELETE; INSERT INTO boards (id, title, task, state, created_at, updated_at) VALUES (900, 't', 't', 'done', '', '')"); d.close(); }
  writeFileSync(join(dir, 'failed-royal-20200101-000000.db'), 'x');
  boot();
  await until('a copy of today', () => files().some((x) => x.startsWith(at(0, 0).slice(0, 14)) ));
  await until('the others to go', () => !files().includes(at(20, 9)));
  expect('a day later another is made; the last of each of seven days stay, the one a roll back is about, and one that holds what the data does not; one cut off is gone', files().filter((x) => x !== files().find((y) => y.startsWith(at(0, 0).slice(0, 14)))).join(' '), ['failed-royal-20200101-000000.db', at(30, 9), at(14, 9), at(6, 9), at(5, 9), at(4, 9), at(3, 9), at(2, 9), at(1, 18)].join(' '));
  // It cannot be written: said, tried again an hour later, and nothing half made stays.
  await quit();
  for (const x of files()) rmSync(join(dir, x));
  chmodSync(dir, 0o500);
  boot();
  await until('that it failed', async () => (await state()).failed);
  const first = (await state()).failed.at;
  await looks();
  expect('a copy that cannot be made is said, and not tried at each look', `${(await state()).failed.at === first} ${(await state()).last} ${files().length}`, 'true null 0');
  chmodSync(dir, 0o700);
  await quit();
  boot();
  await until('a copy', async () => (await state()).last);
  expect('and made when it can be, with nothing of the try before', `${files().length} ${(await state()).failed}`, '1 null');
  await quit();
} catch (err) {
  failed++;
  console.log(`check failed: ${err.stack}`);
  if (log) console.log(log.slice(-1500));
  try {
    core.kill('SIGCONT');
    core.kill();
  } catch {
    // It is gone.
  }
}
rmSync(root, { recursive: true, force: true });
console.log(failed ? `schedule-check: ${failed} failed (${passed} passed)` : `schedule-check: ok (${passed})`);
process.exit(failed ? 1 : 0);
