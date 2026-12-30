// Checks that a long board goes on in a new session (J-120, src/core/boards/
// takeover.ts) with the built core and a stand-in claude.
//   node tools/takeover-check.mjs
// The stand-in says how much its conversation reads (SIZE) and how it gives
// its note (NOTE...). Nothing goes over the network and no real agent runs.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { writeFakeClaude } from './fake-claude.mjs';

const electron = createRequire(import.meta.url)('electron');
const root = mkdtempSync(join(tmpdir(), 'royal-over-'));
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
const events = [];
const asks = [];
const irisEvents = [];
const boot = () => {
  core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, HOME: home, ROYAL_STOP_WAIT_MS: '800', ROYAL_TAKEOVER_WAIT_MS: '2500', ROYAL_NOTE_END_MS: '300', ROYAL_FILE_WAIT_MS: '1200', ROYAL_TAKEOVER_AT: '' }, stdio: ['pipe', 'pipe', 'pipe'] });
  core.stderr.on('data', (d) => (log += d));
  createInterface({ input: core.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.event === 'board.event') events.push(m.params);
    if (m.event === 'board.ask') asks.push(m.params);
    if (m.event === 'iris.event') irisEvents.push(m.params);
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
    await wait(40);
  }
};
const refused = (method, params) => call(method, params).then(() => 'accepted', (e) => e.message);
const lines = (f) => (existsSync(join(rec, f)) ? readFileSync(join(rec, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const starts = () => lines('starts').filter((s) => !s.args.join(' ').includes('disableAllHooks') && s.args.includes('--input-format'));
const said = () => lines('said').filter((x) => !x.front);
const notes = () => lines('notes');
const given = () => lines('given');
const midturn = () => lines('midturn');
const startOf = (pid) => starts().find((x) => x.pid === pid);
const view = (id) => call('boards.view', { id });
const reportsOf = async (id) => (await view(id)).records.filter((r) => r.kind === 'report');
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// A board opened, its first report in. Then one more word and its report.
const open = async (task) => {
  const b = await call('boards.open', { task });
  await until(`the first report of ${task}`, async () => (await reportsOf(b.id)).length === 1);
  return b.id;
};
const raise = async (id, text) => {
  const n = (await reportsOf(id)).length;
  await call('boards.raise', { id, text });
  await until(`the report after ${text.slice(0, 40)}`, async () => (await reportsOf(id)).length === n + 1);
};
const ready = (id) => until('the new session made ready', async () => (await view(id)).takeover.now === 'ready');
const sessionOf = (id) => {
  const db = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
  const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(`board.${id}.session`)?.value;
  db.close();
  return v;
};
const stateOf = (id) => {
  const db = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
  const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(`board.${id}.takeover`)?.value;
  db.close();
  return v ? JSON.parse(v) : null;
};

try {
  boot();
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  await call('iris.folder', { folder: work });

  // 0. Two words in one step, the process running: the second waits for the first's reply.
  await call('iris.send', { text: 'MD 먼저' });
  await until('Iris’s first reply', async () => !(await call('iris.state')).busy);
  await Promise.all([call('iris.send', { text: '하나' }), call('iris.send', { text: '둘' })]);
  await until('both answered', async () => (await call('iris.state')).log.filter((x) => !x.me && x.ev.type === 'done').length === 3);
  expect('two words in one step go one after the other', (await call('iris.state')).log.filter((x) => x.me || x.ev.type === 'text').slice(-4).map((x) => (x.me ? x.text : x.ev.text)).join(' | '), '하나 | echo: 하나 | 둘 | echo: 둘');

  // 1. When. Under the size nothing happens; past it, once the report waits for
  // the person, the session writes its note and its process ends.
  const a = await open('BOARD 길어지는 판의 첫 요청\n둘째 줄도 그대로');
  await raise(a, '첫 말씀 SIZE 249999');
  await wait(400);
  expect('under 250 thousand: no note is asked', `${notes().length} ${(await view(a)).takeover.now}`, '0 null');
  await raise(a, 'EDIT /tmp/example/one.yaml');
  await raise(a, 'EDIT /tmp/example/one.yaml');
  await call('boards.press', { id: a, button: 'call', how: {}, pick: 'own', text: '제 방식대로 HDR:Flop 가 주세요' });
  await until('the Call answered', async () => (await reportsOf(a)).length === 5);
  const before = await view(a);
  const s1 = sessionOf(a);
  const p1 = said().at(-1).pid;
  const news = irisEvents.filter((e) => e.type === 'board').length;
  await raise(a, '두 번째 말씀 HDR:Flop SIZE 260000');
  await ready(a);
  const newsAfter = irisEvents.filter((e) => e.type === 'board').length;
  await wait(300);
  let v = await view(a);
  expect('past it: one note, asked once the report was in', `${notes().length} ${notes()[0]?.text.startsWith('Royal has the note')}`, '1 true');
  expect('the card stays: the person’s turn, the same stage, the last report', `${v.state} ${v.stage} ${before.stage} ${v.card?.analysis[0]?.[1].includes('두 번째 말씀')}`, 'mine Flop Flop true');
  expect('the note’s turn is no report and no line of the conversation', `${v.records.filter((r) => r.kind === 'report').length} ${JSON.stringify(v.log).includes('NOTE-TURN-REPLY')} ${events.some((e) => JSON.stringify(e.ev).includes('NOTE-TURN-REPLY'))} ${JSON.stringify(v.log).includes('take_over_note')}`, '6 false false false');
  expect('no news of it on Iris’s screen after the report’s own', irisEvents.filter((e) => e.type === 'board').length - newsAfter, 0);
  expect('the report’s news came (a word sent, a report)', newsAfter - news, 2);
  expect('the earlier session’s process has ended, its id still kept', `${alive(p1)} ${sessionOf(a) === s1}`, 'false true');

  // 2. The new session: started fresh, given all of it, answering the person's word.
  await raise(a, '세 번째 말씀');
  v = await view(a);
  const st = starts().at(-1);
  expect('the person’s next word starts a new conversation, on the same board', `${st.args.includes('--resume')} ${sessionOf(a) !== s1} ${v.records.filter((r) => r.kind === 'report').at(-1).text}`, 'false true echo: Raise · Flop: 세 번째 말씀');
  expect('the agent’s own shortening is set for the launch', st.args[st.args.indexOf('--autocompact') + 1], '1000000');
  const g = given().at(-1).text;
  expect('given: the request whole', g.includes('# The request\nBOARD 길어지는 판의 첫 요청\n둘째 줄도 그대로'), true);
  expect('given: every word of the person, in order, as said', ['Raise: 첫 말씀 SIZE 249999', 'Raise: EDIT /tmp/example/one.yaml', 'Button: Call: 제 방식대로 HDR:Flop 가 주세요', 'Raise: 두 번째 말씀 HDR:Flop SIZE 260000'].map((w) => g.indexOf(w)).every((x, i, all) => x > 0 && (!i || x > all[i - 1])), true);
  expect('given: the word it answers comes once, after all this', `${g.includes('세 번째 말씀')} ${said().at(-1).text.endsWith("The person's word now, which your reply answers:\n\nRaise · Flop: 세 번째 말씀")}`, 'false true');
  expect('given: the last report with its options, whole', g.includes((await reportsOf(a))[5].text), true);
  expect('given: the files changed, each once', g.split('/tmp/example/one.yaml').length - 1 >= 1 && g.includes('# Files the earlier session changed (1)\n- /tmp/example/one.yaml'), true);
  expect('given: the note, its parts under their names, an empty one left out', `${g.includes(`## Decided, and why\n정함: 가 안으로 간다(${s1})`)} ${g.includes('## To do next\n다음: 시험을 돌린다')} ${g.includes('## Tried')}`, 'true true false');
  expect('the window shows the person’s words only', `${v.log.filter((e) => e.me).at(-1).text} ${JSON.stringify(v.log).includes('You take over this board')}`, 'Raise · Flop: 세 번째 말씀 false');
  expect('the card says a session took over, with what a call reads before and after', `${v.takeover.now} ${v.takeover.last.kind} ${v.takeover.last.before} ${v.takeover.last.after} ${v.takeover.back}`, 'null new 260000 60000 true');
  await raise(a, '네 번째 말씀');
  expect('the next word goes on with it, nothing given again', `${given().length} ${said().at(-1).pid === st.pid} ${said().at(-1).text}`, '1 true Raise · Flop: 네 번째 말씀');

  // 3. The record's tool.
  await raise(a, 'RECORD {"n":1}');
  expect('board_record gives a line whole', (await reportsOf(a)).at(-1).text.endsWith('· Request\nBOARD 길어지는 판의 첫 요청\n둘째 줄도 그대로'), true);
  await raise(a, 'RECORD {"find":"제 방식대로"}');
  expect('board_record finds words, the person’s and the reports’', (await reportsOf(a)).at(-1).text.split('\n').filter((l) => l.includes('제 방식대로')).length >= 2, true);
  await raise(a, 'RECORD {"n":999}');
  expect('board_record says when there is no such line', (await reportsOf(a)).at(-1).text.startsWith("record: no line 999: this board's record has lines 1 to "), true);
  await raise(a, 'TAKENOTE');
  expect('a note no one asked for is refused', (await reportsOf(a)).at(-1).text.startsWith('note: refused · Royal has not asked for a note'), true);

  // 4. A second time over, and back to the session before, which had missed what came since.
  await raise(a, '다섯 번째 말씀 SIZE 300000');
  await ready(a);
  const s2 = sessionOf(a);
  await raise(a, '여섯 번째 말씀');
  expect('a third session after the second', `${sessionOf(a) !== s2} ${given().length} ${given().at(-1).text.includes(`(${s2})`)}`, 'true 2 true');
  await call('boards.back', { id: a });
  v = await view(a);
  expect('back: the card says so, and cannot go back twice', `${v.takeover.last.kind} ${v.takeover.back} ${sessionOf(a) === s2} ${await refused('boards.back', { id: a })}`, 'back false true no earlier session');
  await raise(a, '일곱 번째 말씀 SIZE 310000');
  const st3 = starts().at(-1).args;
  const g3 = given().at(-1).text;
  expect('the earlier conversation goes on (resumed), given what it missed', `${st3[st3.indexOf('--resume') + 1] === s2} ${g3.startsWith('[Royal] The person brought this board back to you')} ${g3.includes('Raise: 여섯 번째 말씀')} ${g3.includes('Report of the other session:\necho: Raise · Flop: 여섯 번째 말씀')} ${g3.includes('다섯 번째 말씀')} ${g3.includes('일곱 번째 말씀')}`, 'true true true true false false');
  await wait(400);
  expect('a board brought back stays with that session, however long', `${(await view(a)).takeover.now} ${stateOf(a).held}`, 'null true');
  expect('there the agent shortens it earlier, since nothing else does', st3[st3.indexOf('--autocompact') + 1], '400000');
  await raise(a, 'TOOLS 360000 EACH 400');
  expect('and a long reply there is not told to finish', midturn().length, 0);
  await call('boards.press', { id: a, button: 'fold' });

  // 5. Back before the new session has begun: nothing was missed, nothing is given.
  const c = await open('BOARD 바로 되돌리는 판');
  await raise(c, 'SIZE 260000');
  await ready(c);
  const sc = sessionOf(c);
  await call('boards.back', { id: c });
  const gn = given().length;
  await raise(c, '되돌린 뒤의 말');
  const stc = starts().at(-1).args;
  expect('back before it began: the same conversation, nothing given', `${stc[stc.indexOf('--resume') + 1] === sc} ${given().length - gn} ${sessionOf(c) === sc}`, 'true 0 true');
  await call('boards.press', { id: c, button: 'fold' });

  // 6. The person's word while the note is written: taken once, kept for the new session.
  const d = await open('BOARD 적는 중에 말하는 판');
  await raise(d, 'NOTELATE SIZE 260000');
  await until('the note being written', async () => (await view(d)).takeover.now === 'writing');
  v = await view(d);
  expect('while it writes the board is the person’s, not replying', `${v.state} ${v.replying}`, 'mine false');
  await call('boards.raise', { id: d, text: '적는 중에 한 말' });
  v = await view(d);
  expect('the word is taken: the board goes on, the note still being written', `${v.state} ${v.takeover.now} ${v.raised.text}`, 'going writing 적는 중에 한 말');
  expect('a second word waits its turn, as while a board works', await refused('boards.raise', { id: d, text: '또 한 말' }), 'the board is working');
  await call('boards.stop', { id: d });
  await until('the word answered', async () => (await reportsOf(d)).length === 3);
  expect('it goes to the new session, once, and 멈춤 does not lose it', `${(await reportsOf(d)).at(-1).text} ${given().at(-1).text.includes('적는 중에 한 말')} ${said().filter((x) => x.text.includes('적는 중에 한 말')).length} ${stateOf(d).lines.at(-1).kind}`, 'echo: Raise · Preflop: 적는 중에 한 말 false 1 new');
  await call('boards.press', { id: d, button: 'fold' });

  // 7. A note with a part left out is sent back; without one, nothing changes.
  const e = await open('BOARD 글이 모자란 판');
  let nn = notes().length;
  await raise(e, 'NOTEFIX SIZE 260000');
  await ready(e);
  expect('a part left out: sent back, saying which, then taken', notes().slice(nn).map((x) => x.text.slice(0, 31)).join(' | '), 'The note is missing next: write | Royal has the note, and the new');
  await call('boards.press', { id: e, button: 'fold' });
  const f = await open('BOARD 글을 못 받는 판');
  nn = notes().length;
  await raise(f, 'NOTEBAD SIZE 260000');
  const sf = sessionOf(f);
  await until('given up on the note', () => stateOf(f)?.fails === 1);
  v = await view(f);
  expect('no good note: the board stays with its session, the card says nothing', `${notes().length - nn} ${v.takeover.now} ${v.takeover.last} ${v.state}`, '2 null null mine');
  const pf = said().at(-1).pid;
  await raise(f, '이어서 한 말');
  expect('the same conversation goes on', `${said().filter((x) => x.text.includes('이어서 한 말'))[0].pid === pf} ${sessionOf(f) === sf}`, 'true true');
  await until('tried again after the next report', () => stateOf(f)?.fails === 2);
  await raise(f, '한 번 더');
  await until('and once more', () => stateOf(f)?.fails === 3);
  nn = notes().length;
  await raise(f, '그 뒤의 말');
  await wait(400);
  expect('after three in a row it is not asked again', `${notes().length - nn} ${stateOf(f).fails}`, '0 3');
  await call('boards.press', { id: f, button: 'fold' });
  const g0 = await open('BOARD 글을 안 주는 판');
  nn = notes().length;
  await raise(g0, 'NOTENEVER SIZE 260000');
  await until('no note given', () => stateOf(g0)?.fails === 1);
  expect('none given: asked a second time, then the board goes on as it was', notes().slice(nn).map((x) => `${x.again}:${x.text}`).join(' '), 'false:none true:none');
  await call('boards.press', { id: g0, button: 'fold' });

  // 8. A note that never ends is stopped at its time; the word sent meanwhile goes to the same session.
  const h = await open('BOARD 글이 끝나지 않는 판');
  await raise(h, 'NOTEHANG SIZE 260000');
  await until('the note being written', async () => (await view(h)).takeover.now === 'writing');
  const ph = said().at(-1).pid;
  await call('boards.raise', { id: h, text: '기다리던 말' });
  await until('the word answered by the same session', async () => (await reportsOf(h)).length === 3);
  v = await view(h);
  expect('past its time: stopped, the word answered by the same session', `${said().filter((x) => x.text.includes('기다리던 말')).map((x) => x.pid === ph).join()} ${stateOf(h).fails >= 1} ${v.log.some((x) => !x.me && x.ev.type === 'notice' && x.ev.text.startsWith('멈췄습니다'))}`, 'true true false');
  await call('boards.press', { id: h, button: 'fold' });

  // The session's process gone in the middle of its note: the board goes on with the same conversation.
  const h2 = await open('BOARD 적다가 끊기는 판');
  await raise(h2, 'NOTEDIE SIZE 260000');
  const sh2 = sessionOf(h2);
  await until('its end seen', () => stateOf(h2)?.fails === 1);
  await raise(h2, 'NOTEOK 끊긴 뒤의 말');
  const std = starts().at(-1).args;
  expect('its process gone in the middle: the same conversation goes on', `${std[std.indexOf('--resume') + 1] === sh2} ${(await reportsOf(h2)).at(-1).text}`, 'true echo: Raise · Preflop: NOTEOK 끊긴 뒤의 말');
  await ready(h2);
  await call('boards.press', { id: h2, button: 'fold' });

  // 9. Nothing in that turn asks the person.
  const na = asks.length;
  const i = await open('BOARD 묻는 판');
  await raise(i, 'NOTECMD SIZE 260000');
  await ready(i);
  expect('a command in the note’s turn is refused without asking', `${asks.length - na} ${lines('note-asks').at(-1).behavior}`, '0 deny');
  await call('boards.press', { id: i, button: 'fold' });

  // 10. Work left in the background keeps the session until it ends.
  const j = await open('BOARD 뒤에서 도는 판');
  nn = notes().length;
  await call('boards.raise', { id: j, text: 'BGWAIT 2 SIZE 260000' });
  await until('the work in the background', async () => (await view(j)).bg.length === 1);
  await wait(500);
  expect('work in the background: not handed on', `${notes().length - nn} ${(await view(j)).takeover.now}`, '0 null');
  await ready(j);
  expect('handed on once that work ended and its report was in', `${(await reportsOf(j)).at(-1).text.includes('OWN-AFTER-WORK')} ${notes().length - nn}`, 'true 1');
  await call('boards.press', { id: j, button: 'fold' });

  // 11. Showdown: a Call ends the board with no note; a Raise is handed on first, then answered.
  const k = await open('BOARD 끝에서 길어진 판');
  nn = notes().length;
  await raise(k, 'HDR:Showdown SIZE 100000');
  await call('boards.press', { id: k, button: 'call', pick: 'own', text: 'HDR:Showdown SIZE 260000' });
  await until('the Showdown report', async () => (await view(k)).stage === 'Showdown' && (await view(k)).state === 'mine');
  await wait(400);
  expect('at Showdown nothing is asked by itself', notes().length - nn, 0);
  await call('boards.raise', { id: k, text: '끝내기 전에 하나 더' });
  await until('the Raise answered', async () => (await reportsOf(k)).at(-1).text.includes('끝내기 전에 하나 더'));
  expect('a Raise there: the note first, then the new session answers it', `${notes().length - nn} ${given().at(-1).text.includes('끝내기 전에 하나 더')} ${(await view(k)).takeover.last.kind} ${(await view(k)).stage}`, '1 false new Showdown');
  // What the earlier session never saw is told when the person goes back.
  await call('boards.back', { id: k });
  await raise(k, '돌아온 뒤');
  expect('back from there: it hears the Raise it never got', given().at(-1).text.includes('Raise: 끝내기 전에 하나 더'), true);
  await call('boards.press', { id: k, button: 'call' });
  expect('a Call ends it', (await view(k)).state, 'done');

  // 12. Folded while the note is written: over, with nothing left behind.
  const l = await open('BOARD 적는 중에 접는 판');
  await raise(l, 'NOTELATE SIZE 260000');
  await until('the note being written', async () => (await view(l)).takeover.now === 'writing');
  const pl = said().at(-1).pid;
  await call('boards.press', { id: l, button: 'fold' });
  await until('its process gone', () => !alive(pl));
  await wait(1700);
  v = await view(l);
  expect('folded meanwhile: folded, no session made ready', `${v.state} ${v.takeover.now} ${stateOf(l)}`, 'folded null null');

  // 13. A model with a small window is handed on earlier.
  writeFileSync(join(rec, 'small-window'), '');
  const m = await open('BOARD 창이 작은 모델');
  await raise(m, 'SIZE 119000');
  await wait(400);
  expect('a window of 200 thousand: not under 120 thousand', (await view(m)).takeover.now, null);
  await raise(m, 'SIZE 121000');
  await ready(m);
  expect('a window of 200 thousand: past 120 thousand', stateOf(m).lines.at(-1).before, 121000);
  rmSync(join(rec, 'small-window'));

  // 14. Very long words are cut, saying where the rest is.
  const long = '가'.repeat(9000);
  const o = await open('BOARD 긴 말을 붙인 판');
  await raise(o, long);
  await raise(o, 'SIZE 260000');
  await ready(o);

  // 15. A board opened for a side task: its material goes along again.
  const q = await open('BOARD 넘기는 판');
  await raise(q, 'HANDOFF1 하나');
  await until('Iris asks', () => irisEvents.some((x) => x.type === 'text' && x.text.startsWith('board turn ')));
  const hid = (await view(q)).handoffs[0].id;
  await call('iris.send', { text: `넘긴 곁가지(넘김 ${hid})로 새 판을 열어 주세요` });
  await until('the board opened for it', async () => (await view(q)).handoffs[0].opened);
  const r = (await view(q)).handoffs[0].opened.id;
  await until('its first report', async () => (await reportsOf(r)).length === 1);
  await raise(r, 'SIZE 260000');
  await ready(r);

  // 15a. Work under way is finished first (12-25). A reply past 350 thousand is
  // told once, while a tool of it runs, to finish what is in its hands and report.
  const FIN = '[Royal] This conversation has grown long, so after your next report';
  const w = await open('BOARD 일하다 길어지는 판');
  await raise(w, 'TOOLS 300000,349999 EACH 300');
  await ready(w);
  expect('under 350 thousand: not told; handed on after the report as before', `${midturn().length} ${stateOf(w).lines.at(-1).before}`, '0 349999');
  await raise(w, 'TOOLS 60000,349999 EACH 300');
  await wait(400);
  v = await view(w);
  expect('a session that has just taken over keeps the board past its first report under 350 thousand', `${v.takeover.now} ${v.takeover.last.after}`, 'null 349999');
  await raise(w, 'SIZE 251000');
  await ready(w);
  expect('and hands it on after the next, past 250 thousand', stateOf(w).lines.at(-1).before, 251000);
  nn = notes().length;
  const own0 = irisEvents.filter((e) => e.type === 'board').length;
  await call('boards.raise', { id: w, text: 'TOOLS 340000,351000,360000,365000 EACH 400' });
  await until('it is told', () => midturn().length === 1);
  v = await view(w);
  expect('past 350 thousand: told while the tool runs, read with its result, the reply going on', `${midturn()[0].how} ${midturn()[0].after} ${midturn()[0].text.startsWith(FIN)} ${v.state} ${v.replying} ${notes().length - nn}`, 'read 2 true going true 0');
  const dirW = startOf(midturn()[0].pid).boardDir;
  expect('told where to put it in order, and that it is no stop', `${midturn()[0].text.includes(`bring ${join(dirW, 'progress.md')} up to date`)} ${midturn()[0].text.includes('it is no stop')} ${midturn()[0].text.includes('do not cut it short, skip its check')} ${midturn()[0].text.includes('the one change you are making')} ${midturn()[0].text.includes('start nothing more of what was approved')}`, 'true true true true true');
  await until('its report', async () => (await reportsOf(w)).length === 5);
  await ready(w);
  v = await view(w);
  expect('once a reply; then the report, and the board is handed on though it was the first', `${midturn().length} ${notes().length - nn} ${stateOf(w).lines.at(-1).before} ${(await reportsOf(w)).length} ${v.state}`, '1 1 365000 5 mine');
  expect('the window has a line of it, the board’s record none, the words none of the person’s', `${v.log.filter((x) => !x.me && x.ev.type === 'notice' && x.ev.text.startsWith('대화가 길어져, 지금 하던 명령이나 고침 하나까지만')).length} ${v.records.some((x) => x.text?.includes('grown long'))} ${v.log.some((x) => x.me && x.text.includes('[Royal]'))}`, '1 false false');
  expect('Iris’s screen has the report’s news only', irisEvents.filter((e) => e.type === 'board').length - own0, 2);
  // A tool that ends at once would be over before the message came: nothing is sent.
  await raise(w, 'TOOLS 355000,356000 EACH 20 THEN 500');
  await ready(w);
  expect('with quick tools only it is not told; handed on after the report', midturn().length, 1);

  // Not read before the reply ended: the turn the session starts for it is
  // ended as it starts, and the word sent meanwhile waits for what comes.
  await call('boards.raise', { id: w, text: 'TOOLS 355000 EACH 400 UNREAD' });
  await until('its report', async () => (await reportsOf(w)).length === 7);
  await call('boards.raise', { id: w, text: '바로 이어서 한 말' });
  await until('the word answered', async () => (await reportsOf(w)).length === 8);
  v = await view(w);
  expect('not read: its own turn is stopped, no report of it', `${midturn().length} ${midturn().at(-1).how} ${midturn().at(-1).stopped} ${JSON.stringify(v.records).includes('UNREAD-REPLY')} ${v.log.some((x) => !x.me && x.ev.type === 'notice' && x.ev.text.startsWith('멈췄습니다'))}`, '2 own true false false');
  expect('the word sent meanwhile is answered once', `${said().filter((x) => x.text.includes('바로 이어서 한 말')).length} ${(await reportsOf(w)).at(-1).text}`, `1 echo: Raise · Preflop: 바로 이어서 한 말`);
  await call('boards.press', { id: w, button: 'fold' });
  const w2 = await open('BOARD 닿지 않은 판');
  await raise(w2, 'TOOLS 355000 EACH 400 UNREAD');
  await ready(w2);
  expect('not read, nothing sent: handed on after its own turn is over', `${midturn().length} ${midturn().at(-1).stopped} ${stateOf(w2).lines.length} ${stateOf(w2).lines[0].kind}`, '3 true 1 new');
  await call('boards.press', { id: w2, button: 'fold' });

  // The person stops such a reply: no hand-off without a report, and the same session goes on.
  const w3 = await open('BOARD 멈추는 판');
  const s3 = sessionOf(w3);
  nn = notes().length;
  await call('boards.raise', { id: w3, text: 'TOOLS 355000 EACH 3000' });
  await until('the line that it was told', async () => (await view(w3)).log.some((x) => !x.me && x.ev.type === 'notice' && x.ev.text.startsWith('대화가 길어져, 지금 하던 명령이나 고침 하나까지만')));
  await call('boards.stop', { id: w3 });
  await until('what was not read ended too', () => midturn().length === 4);
  await wait(1400);
  v = await view(w3);
  expect('stopped by the person: what was not read ends too, no note is asked', `${midturn().at(-1).how} ${midturn().at(-1).stopped} ${notes().length - nn} ${v.state} ${v.takeover.now} ${(await reportsOf(w3)).length}`, 'own true 0 mine null 1');
  await raise(w3, 'SIZE 100000');
  expect('the same session goes on', sessionOf(w3) === s3, true);
  await call('boards.press', { id: w3, button: 'fold' });

  // With work in the background a turn that starts by itself may be that work's: it goes on.
  const w4 = await open('BOARD 뒤에서도 도는 판');
  await raise(w4, 'TOOLS 355000 EACH 400 UNREAD WITHBG');
  await until('its own turn over', () => midturn().length === 5);
  expect('with work in the background its own turn is not stopped', midturn().at(-1).stopped, false);
  await ready(w4);
  await call('boards.press', { id: w4, button: 'fold' });

  // 15b. Once Royal has the note, its turn is not waited for.
  const y = await open('BOARD 글을 주고 안 끝나는 판');
  await raise(y, 'NOTESTAY SIZE 260000');
  await ready(y);
  expect('the note is in: its turn is ended soon, well before its time', `${stateOf(y).lines.at(-1).kind} ${stateOf(y).lines.at(-1).ms < 2000}`, 'new true');
  const ask = said().filter((x) => x.text.startsWith("[Royal] This board's conversation has grown long")).at(-1);
  const file = join(startOf(ask.pid).boardDir, 'progress.md');
  expect('the note is asked for with its limit, and the file for what lives on', `${ask.text.includes('up to 16000 characters')} ${ask.text.includes(`bring ${file} up to date, then call take_over_note once`)}`, 'true true');
  await raise(y, '파일이 없을 때의 말');
  expect('no progress file: nothing is said of one', given().at(-1).text.includes('progress file'), false);

  // 15c. The progress file goes to the new session whole, and a very long one cut.
  writeFileSync(file, '# 정한 것\n가 안으로 간다(까닭: 되돌리기 쉬움)\n');
  await raise(y, '한 번 더');
  await raise(y, 'NOTEOK SIZE 260000');
  await ready(y);
  await raise(y, '파일이 있을 때의 말');
  const gy = given().at(-1).text;
  expect('a short progress file: asked to bring it up to date, nothing put beside it nor said of it', `${lines('tidy').at(-1).anew} ${lines('tidy').at(-1).beside} ${gy.includes('progress-steps.md')}`, '0 null false');
  expect('the progress file is given whole, saying where it is', gy.includes(`# The board's progress file (${file}), kept by the sessions before you: go on keeping it\n# 정한 것\n가 안으로 간다(까닭: 되돌리기 쉬움)\n\n# The earlier session's note`), true);
  writeFileSync(file, '다'.repeat(20000));
  await raise(y, '더');
  await raise(y, 'NOTEOK SIZE 260000');
  await ready(y);
  expect('a file that still goes whole to a new session is not written anew', `${lines('tidy').at(-1).anew} ${lines('tidy').at(-1).beside}`, '0 null');
  await raise(y, '파일이 조금 길 때의 말');
  expect('and goes whole', given().at(-1).text.includes(`\n${'다'.repeat(20000)}\n\n# The earlier session's note`), true);
  writeFileSync(file, '나'.repeat(25000));
  await raise(y, '두 번 더');
  await raise(y, 'NOTEOK SIZE 260000');
  await ready(y);
  await raise(y, '파일이 길 때의 말');
  const gl = given().at(-1).text;
  expect('a very long one is cut, saying so', `${gl.includes('나'.repeat(24000))} ${gl.includes('나'.repeat(24001))} ${gl.includes('(cut here at 24000 of 25000 characters: read the rest in the file)')}`, 'true false true');
  await call('boards.press', { id: y, button: 'fold' });

  // 15c-2. A progress file longer than a new session is given is written anew on
  // the way (12-30): the note first, then all of the file is kept beside it, and
  // the session writes it short. As long as the longest of a real board, of the
  // kinds of lines it had.
  const tidied = () => lines('tidy');
  const copies = (t) => t.split('\n').filter((l) => /^# \[Royal\] .*progress\.md is right\.$/.test(l)).length;
  const lp = await open('BOARD 진행 파일이 긴 판');
  const dirQ = startOf(said().at(-1).pid).boardDir;
  const fileQ = join(dirQ, 'progress.md');
  const besideQ = join(dirQ, 'progress-steps.md');
  const lastOf = () => stateOf(lp).lines.at(-1);
  let grown = '# 진행 파일\n머리말\n';
  for (let i = 0; i < 231; i++) grown += `${i % 33 ? '' : `\n## 절 ${i / 33 + 1}\n\n`}- ${i}번째로 적은 것: ${'정한 것과 본 것을 적은 글 '.repeat(24)}\n${i % 4 ? '' : `  - ${i}번째에 딸린 줄\n`}`;
  grown += `- ${'끝'.repeat(98_709 - grown.length - 3)}\n`;
  writeFileSync(fileQ, grown);
  let nNotes = notes().length;
  await raise(lp, 'TIDYOK NOTEOK SIZE 260000');
  await ready(lp);
  let td = tidied().at(-1);
  expect(
    'a long file: the note is asked for first, the file left as it is till then',
    [td.ask.includes(`Do no work now and write no report: call take_over_note once, do what its answer asks for ${fileQ}, then end your reply with one word.`), td.ask.includes('leave it as it is until then'), td.ask.includes('up to date')].join(' '),
    'true true false',
  );
  expect('of 98 thousand characters: all of it stood beside it, letter for letter, when the session was asked to write it anew', `${grown.length} ${td.beside?.includes(`\n\n${grown}`)} ${copies(td.beside ?? '')}`, '98709 true 1');
  expect(
    'asked how: how long it is, how long it may be, what to put in it, and no second note',
    [`One thing is left: ${fileQ} is 98708 characters long, and that session is given only the first 24000.`, 'in at most 12000 characters: what was settled and why, what was turned down or did not work, what to be careful of', 'Keep in it what your note says is in that file.', 'do not give the note again'].map((x) => td.answer.includes(x)).join(' '),
    'true true true true',
  );
  expect('it had the time to write it, within that length, and the board is handed on with one note', `${readFileSync(fileQ, 'utf8').length <= 12000} ${stateOf(lp).lines.length} ${lastOf().kind} ${stateOf(lp).fails} ${notes().length - nNotes}`, 'true 1 new 0 1');
  await raise(lp, '정리한 뒤의 말');
  let gv = given().at(-1).text;
  expect(
    'the new session gets the file whole, and hears of the one beside it without what it says',
    `${gv.includes(readFileSync(fileQ, 'utf8').trim())} ${gv.includes('(cut here at 24000')} ${gv.includes(`# progress-steps.md, beside progress.md in the board's folder (${readFileSync(besideQ, 'utf8').trim().length} characters)`)} ${gv.includes('Where the two differ, progress.md is right.')} ${gv.includes('100번째로 적은 것')}`,
    'true false true true false',
  );

  // What a session notes down as it is asked for its note is kept too, though it leaves it out of the new file.
  const besideFirst = readFileSync(besideQ, 'utf8');
  const wasLong = `${readFileSync(fileQ, 'utf8')}- ${'다음 세션이 더한 글 '.repeat(1200)}\n`;
  writeFileSync(fileQ, wasLong);
  await raise(lp, 'TIDYADD NOTEOK SIZE 260000');
  await ready(lp);
  const besideNext = readFileSync(besideQ, 'utf8');
  expect('a result noted down right before the note: left out of the new file, kept beside it', `${readFileSync(fileQ, 'utf8').includes('바로 앞에 적은 결과')} ${besideNext.includes(`${wasLong}- 글을 주기 바로 앞에 적은 결과\n`)} ${besideNext.startsWith(besideFirst)} ${copies(besideNext)}`, 'false true true 2');
  await raise(lp, '더한 뒤의 말');

  // A second note after that says only that it is as before: the first one goes to the new session.
  writeFileSync(fileQ, wasLong);
  nNotes = notes().length;
  await raise(lp, 'TIDYTWICE NOTEOK SIZE 260000');
  await ready(lp);
  await raise(lp, '글을 두 번 준 뒤의 말');
  gv = given().at(-1).text;
  expect('a second note does not take the place of the first', `${notes().length - nNotes} ${notes().at(-1).text} ${gv.includes('정함: 가 안으로 간다')} ${gv.includes('앞과 같음')}`, '2 Royal has the note, and the new session gets it. End your reply now with one word. true false');

  // Given before the file is written, it does not end the turn: the file is asked for again.
  writeFileSync(fileQ, wasLong);
  nNotes = notes().length;
  await raise(lp, 'TIDYAGAIN NOTEOK SIZE 260000');
  await ready(lp);
  expect('a second note before the file is written: asked for the file again, with the time to write it', `${notes().slice(nNotes).map((x) => x.text.includes('One thing is left')).join(' ')} ${readFileSync(fileQ, 'utf8').length <= 12000} ${lastOf().kind}`, 'true true true new');
  await raise(lp, '글을 또 준 뒤의 말');
  expect('and it is the first note that the new session gets', `${given().at(-1).text.includes('정함: 가 안으로 간다')} ${given().at(-1).text.includes('앞과 같음')}`, 'true false');

  // Written anew before it was asked for, against what the session was told: what it held is kept all the same.
  const early = `${wasLong}- 새로 쓰기 전에만 있던 줄\n`;
  writeFileSync(fileQ, early);
  await raise(lp, 'TIDYEARLY NOTEOK SIZE 260000');
  await ready(lp);
  expect('written anew before the note: all it held is kept beside it', `${readFileSync(fileQ, 'utf8').length <= 12000} ${readFileSync(besideQ, 'utf8').includes(early)} ${notes().at(-1).text} ${lastOf().kind}`, 'true true Royal has the note, and the new session gets it. End your reply now with one word. new');
  await raise(lp, '먼저 쓴 뒤의 말');

  // No note in the first turn, and one when it is asked again: the file is asked for then.
  writeFileSync(fileQ, wasLong);
  await raise(lp, 'TIDYOK NOTENEXT SIZE 260000');
  await ready(lp);
  expect('the note given only when asked again: the file is written anew after it', `${notes().slice(-2).map((x) => `${x.again} ${x.text.includes('One thing is left')}`).join(' ')} ${readFileSync(fileQ, 'utf8').length <= 12000} ${lastOf().kind}`, 'false false true true true new');
  await raise(lp, '다시 부탁받은 뒤의 말');

  // Longer than was asked, and still given whole to a new session: that will do, this time and the next.
  writeFileSync(fileQ, wasLong);
  nNotes = notes().length;
  await raise(lp, 'TIDYOVER NOTEOK SIZE 260000');
  await ready(lp);
  await raise(lp, '조금 넘긴 뒤의 말');
  await raise(lp, 'TIDYOK NOTEOK SIZE 260000');
  await ready(lp);
  expect('written somewhat longer than asked: not asked for again, nor the next time', `${readFileSync(fileQ, 'utf8').length} ${notes().length - nNotes} ${tidied().at(-1).anew}`, '15000 2 0');
  await raise(lp, '그다음의 말');

  // Whatever becomes of the file the board is handed on: never written, a turn
  // that does not end (its own time, then the time of the whole), and what the
  // person sent meanwhile goes to the new session.
  writeFileSync(fileQ, wasLong);
  await raise(lp, 'TIDYNOT NOTEOK SIZE 260000');
  await ready(lp);
  await raise(lp, '쓰지 않은 뒤의 말');
  gv = given().at(-1).text;
  expect('never written anew: handed on, cut as before, and all of it beside', `${lastOf().kind} ${stateOf(lp).fails} ${gv.includes('(cut here at 24000 of')} ${readFileSync(besideQ, 'utf8').includes(wasLong)}`, 'new 0 true true');
  const session = sessionOf(lp);
  await raise(lp, 'TIDYHANG NOTEOK SIZE 260000');
  await until('the file asked for', () => notes().at(-1).text.includes('One thing is left'));
  await raise(lp, '기다리는 동안 한 말');
  expect('a turn that goes on without the file: ended in the time the file has, the word sent meanwhile answered by a new session', `${lastOf().kind} ${lastOf().ms >= 1200 && lastOf().ms < 2300} ${sessionOf(lp) !== session} ${given().at(-1).session === sessionOf(lp)}`, 'new true true true');
  // The note comes so late that the time of the whole (2.5 s here) is over well before the file's own (1.2 s more).
  await raise(lp, 'TIDYHANG NOTETARDY SIZE 260000');
  await ready(lp);
  expect('the time of the whole over while the file is written: the note is in, and the board is handed on', `${lastOf().kind} ${stateOf(lp).fails} ${lastOf().ms >= 2400 && lastOf().ms < 3200}`, 'new 0 true');
  await raise(lp, '시간이 다 된 뒤의 말');

  // With no note the file is not asked for: the board stays with its session, and the copy that was there is the same one.
  const copiesWas = copies(readFileSync(besideQ, 'utf8'));
  await raise(lp, 'TIDYOK NOTENEVER SIZE 260000');
  await until('the try that came to nothing', () => stateOf(lp).fails === 1);
  expect('no note: the file is not asked for, and no other copy of it is made', `${tidied().at(-1).anew} ${copies(readFileSync(besideQ, 'utf8')) - copiesWas} ${readFileSync(fileQ, 'utf8') === wasLong} ${lastOf().kind}`, '0 0 true failed');
  await raise(lp, 'TIDYOK NOTEOK SIZE 260000');
  await ready(lp);
  expect('the next try goes as any other', `${tidied().at(-1).anew} ${readFileSync(fileQ, 'utf8').length <= 12000} ${stateOf(lp).fails}`, '12000 true 0');

  // What cannot be kept beside it is not asked to be left out.
  await raise(lp, '한 마디');
  rmSync(besideQ);
  writeFileSync(join(root, 'elsewhere.md'), '다른 곳\n');
  symlinkSync(join(root, 'elsewhere.md'), besideQ);
  writeFileSync(fileQ, wasLong);
  await raise(lp, 'TIDYOK NOTEOK SIZE 260000');
  await ready(lp);
  expect('the file beside it is a link elsewhere: nothing written there, the file not asked for, the board handed on', `${tidied().at(-1).anew} ${readFileSync(join(root, 'elsewhere.md'), 'utf8').trim()} ${readFileSync(fileQ, 'utf8') === wasLong} ${lastOf().kind}`, '0 다른 곳 true new');
  await call('boards.press', { id: lp, button: 'fold' });

  // 15d. On a small window it is told before the agent shortens the conversation itself.
  writeFileSync(join(rec, 'small-window'), '');
  const z = await open('BOARD 창이 작은 긴 판');
  const mz = midturn().length;
  await raise(z, 'TOOLS 159000 EACH 300');
  await ready(z);
  expect('a window of 200 thousand: not told under 160 thousand', midturn().length - mz, 0);
  await raise(z, 'TOOLS 161000,162000 EACH 300');
  await until('its report over', async () => (await view(z)).takeover.now === 'ready');
  expect('told past it', `${midturn().length - mz} ${midturn().at(-1).how}`, '1 read');
  await call('boards.press', { id: z, button: 'fold' });
  rmSync(join(rec, 'small-window'));

  // 16. The app closed and opened again with a new session made ready: nothing is lost.
  await quit();
  boot();
  v = await view(o);
  expect('after a restart the new session is still ready', `${v.takeover.now} ${v.takeover.back}`, 'ready true');
  await raise(o, '껐다 켠 뒤의 말');
  const go = given().at(-1).text;
  expect('after a restart the next word starts it, given all', `${starts().at(-1).args.includes('--resume')} ${go.includes('## Decided, and why')} ${go.includes('BOARD 긴 말을 붙인 판')}`, 'false true true');
  expect('a very long word is cut, saying where the rest is', `${go.includes('가'.repeat(8000))} ${go.includes('가'.repeat(8001))} ${go.includes('board_record with n 3 gives it whole')}`, 'true false true');
  await raise(r, '곁가지 판의 다음 말');
  const gr = given().at(-1).text;
  expect('a side task’s board: what was handed on goes along, still marked', `${gr.includes(`<royal-material id="h-${hid}"`)} ${gr.includes('결제 화면 1번 곁가지를 고친다')}`, 'true true');
  // The size is known after a restart too: a Showdown Raise is still handed on first.
  const u = await open('BOARD 껐다 켜는 긴 판');
  await call('boards.press', { id: u, button: 'call', pick: 'own', text: 'HDR:Showdown SIZE 270000' });
  await until('the Showdown report', async () => (await view(u)).stage === 'Showdown' && (await view(u)).state === 'mine');
  await quit();
  boot();
  nn = notes().length;
  await call('boards.raise', { id: u, text: '켠 뒤의 말' });
  await until('answered', async () => (await reportsOf(u)).at(-1).text.includes('켠 뒤의 말'));
  expect('the size is kept over a restart', `${notes().length - nn} ${stateOf(u).lines.at(-1).before}`, '1 270000');

  // 17. What an earlier Royal finds: no line of the record it does not know.
  const db = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
  const kinds = db.prepare('SELECT DISTINCT kind FROM board_log ORDER BY kind').all().map((x) => x.kind);
  db.close();
  expect('the record has no new kind of line', kinds.join(','), 'button,edit,name,raise,report,task');
  expect('nothing of the notes or the words reaches the core log', ['정함', '말씀', 'NOTE-TURN', '한 일'].filter((w) => log.includes(w)).length, 0);
  expect('nothing went wrong on the way (core log)', log.split('\n').filter((l) => /takeover:|Error/.test(l)).join(' | '), '');
} catch (err) {
  console.error('check failed:', err.message);
  failed++;
} finally {
  core.stdin.end();
  await wait(500);
  rmSync(root, { recursive: true, force: true });
  console.log(failed ? `takeover-check: ${failed} failed (${passed} passed)` : `takeover-check: ok (${passed})`);
  process.exitCode = failed ? 1 : 0;
}
