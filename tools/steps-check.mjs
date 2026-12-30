// Checks the steps of a large board (J-159, src/core/boards/worksteps.ts) with
// the built core and a stand-in claude, whose reports this check writes whole.
//   node tools/steps-check.mjs
// Nothing goes over the network and no real agent runs.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { writeFakeClaude } from './fake-claude.mjs';

const electron = createRequire(import.meta.url)('electron');
const root = mkdtempSync(join(tmpdir(), 'royal-steps-'));
const [home, bin, data, work, rec] = ['home', 'bin', 'data', 'work', 'rec'].map((d) => join(root, d));
for (const d of [home, bin, data, work, rec]) mkdirSync(d, { recursive: true });
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\nexport CLAUDE_CODE_TMPDIR="${join(root, 'tmp')}"\n`);
writeFakeClaude(bin, rec);

let failed = 0;
let passed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  ok ? passed++ : failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${String(got).slice(0, 420)}${ok ? '' : ` (want ${want})`}`);
};

let core;
let log = '';
let nextId = 1;
const pending = new Map();
const iris = [];
const boot = () => {
  core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, HOME: home, ROYAL_STOP_WAIT_MS: '800', ROYAL_TAKEOVER_WAIT_MS: '4000', ROYAL_NOTE_END_MS: '300' }, stdio: ['pipe', 'pipe', 'pipe'] });
  core.stderr.on('data', (d) => (log += d));
  createInterface({ input: core.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    if (m.event === 'iris.event' && m.params.type === 'text') iris.push(m.params.text);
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
const lines = (f) =>
  existsSync(join(rec, f))
    ? readFileSync(join(rec, f), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];
// What a board's session last got from the person, whole (of any board: the last of all).
const boardOf = (pid) => Number(/\/b(\d+)$/.exec(lines('starts').findLast((x) => x.pid === pid)?.boardDir ?? '')?.[1]);
const got = (id) => lines('said').findLast((x) => !x.front && (id === undefined || boardOf(x.pid) === id))?.text ?? '';
const stepSaid = (id) =>
  got(id)
    .split('\n\n')
    .filter((l) => /^\[Royal\] (?!This board has no name)/.test(l))
    .join(' | ');
const view = (id) => call('boards.view', { id });
const reportsOf = async (id) => (await view(id)).records.filter((r) => r.kind === 'report').length;
const kept = (key) => {
  const db = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
  const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  db.close();
  return v;
};

// The next report, whole: its header and the parts of its block.
const next = (header, block = {}, file = 'next-reply') => writeFileSync(join(rec, file), `[${header}] 시험 보고입니다.\n\n\`\`\`royal\n${JSON.stringify({ analysis: [['지금', '시험']], ...block })}\n\`\`\``);
const answered = async (id, what, send) => {
  const n = await reportsOf(id);
  await send();
  await until(`the report after ${what}`, async () => (await reportsOf(id)) === n + 1 && (await view(id)).state !== 'going');
  return view(id);
};
const press = (id, pick, header, block, text) => {
  if (header) next(header, block, `next-reply.b${id}`);
  return answered(id, `Call ${pick}`, () => call('boards.press', { id, button: 'call', pick, text }));
};
const raise = (id, text, header, block) => {
  if (header) next(header, block, `next-reply.b${id}`);
  return answered(id, `Raise ${text}`, () => call('boards.raise', { id, text }));
};
// One at a time: its number is not known before it is open.
let opening = Promise.resolve();
const open = (task, header, block) =>
  (opening = opening.then(async () => {
    next(header, block);
    const b = await call('boards.open', { task });
    await until(`the first report of ${task}`, async () => (await view(b.id)).state === 'mine');
    return b.id;
  }));
// Where a board stands: its step and how many, and its stage.
const at = (v) => `${v.steps ? `${v.steps.at + 1}/${v.steps.list.length} ` : '- '}${v.stage}`;
const names = (v) => (v.steps?.list ?? []).map((s) => s.name).join(' ');
// What each option does: the step and the stage it goes to, 'end', or - (it stays).
const does = (v) => v.calls.map((c) => (c.ends ? 'end' : [c.step, c.to].filter(Boolean).join(' ') || '-')).join(', ');
const THREE = [
  ['가 넣기', '가가 떠 있음'],
  ['나 넣기', '나가 떠 있음'],
  ['다 넣기', ''],
];
const PLAN = {
  steps: THREE,
  options: [
    ['이 계획으로 간다', '추천'],
    ['다르게 간다', ''],
  ],
};
const DONE = {
  options: [
    ['다음 것을 넣는다', '', 'next step'],
    ['고치러 간다', '', 'Turn'],
    ['더 본다', ''],
  ],
};
// A board at the River of its first step.
const atRiver = async (task) => {
  const id = await open(task, 'Flop · High Card', PLAN);
  await press(id, 1, 'River · High Card · 스텝 1/3', DONE);
  return id;
};

try {
  boot();
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  await call('iris.folder', { folder: work });

  // 1. A board that gives no list goes as it always did.
  const a = await open('작은 일', 'Preflop · High Card', { options: [['간다', '']] });
  let v = await press(a, 1, 'River · High Card', {
    options: [
      ['끝낸다', ''],
      ['고치러 간다', '', 'Turn'],
      ['다음 스텝', '', 'next step'],
    ],
  });
  expect('no list: no steps, nothing offered, "next step" is an option like any other', `${at(v)} ${v.offered} ${does(v)}`, '- River null Showdown, Turn, Showdown');
  expect('and its session gets the word alone', stepSaid(), '');
  v = await press(a, 3, 'Turn · High Card · 스텝 2/3', { options: [['간다', '']] });
  expect('a header with a step moves nothing there: back only by an option that goes back', at(v), '- River');
  v = await press(a, 1, 'River · High Card', { options: [['고치러 간다', '', 'Turn']] });
  v = await press(a, 1, 'Turn · High Card', { options: [['간다', '']] });
  expect('and such an option takes it back as before', at(v), '- Turn');

  // How a list is read: Royal numbers them; one step alone is no list.
  const one = await open('하나뿐', 'Flop · High Card', { steps: [['하나 넣기', '']], options: [['간다', '']] });
  expect('one step alone is no list', `${(await view(one)).offered} ${does(await view(one))}`, 'null Turn');
  v = await raise(one, '둘로', 'Flop · High Card', { steps: ['1. 준비', ['2) 넣기', '떠 있음'], ['3.1 판 올리기', ''], ['', '이름 없음'], 7], options: [] });
  expect('its numbers go, a name that starts with one stays, what is no step is left out', v.offered.list.map((s) => `${s.name}:${s.end}`).join(','), '준비:,넣기:떠 있음,3.1 판 올리기:');
  next('Turn · High Card · 스텝 1/3', { options: [['간다', '']] }, `next-reply.b${one}`);
  v = await answered(one, 'a plain Call', () => call('boards.press', { id: one, button: 'call' }));
  expect('a plain Call of a report with no options settles it too', at(v), '1/3 Turn');

  // 2. The plan's list: offered, settled by the Call of an option.
  const b = await open('큰 일', 'Flop · One Pair', PLAN);
  v = await view(b);
  expect('a list is offered, not settled yet; the card says a Call starts step 1', `${at(v)} | ${v.offered.from} ${v.offered.list.map((s) => `${s.name}:${s.end}`).join(',')} by ${v.offered.by} | ${does(v)}`, '- Flop | 1 가 넣기:가가 떠 있음,나 넣기:나가 떠 있음,다 넣기: by 1,2 | 1, 1');
  v = await raise(b, '왜 셋이야?', 'Flop · One Pair', { options: [['간다', '']] });
  expect('a Raise settles nothing; a report without the list offers none', `${at(v)} ${v.offered} ${does(v)}`, '- Flop null Turn');
  v = await raise(b, '다시 줘', 'Flop · One Pair', PLAN);
  v = await press(b, 'own', 'Flop · One Pair', PLAN, '둘째부터 하자');
  expect('nor does a Call in words of their own, and the session is told so', `${at(v)} | ${stepSaid()}`, '- Flop | [Royal] The steps your report gave are not settled: the person goes on in words of their own. Give the whole list again in your next report, changed as they say, and name in its header the step that report is about.');
  next('River · One Pair · 스텝 1/3', DONE, `next-reply.b${b}`);
  const pressed = await call('boards.press', { id: b, button: 'call', pick: 2 });
  expect('the Call of any option settles it at once, the stage as it was at the plan', `${at(pressed)} ${names(pressed)}`, '1/3 Flop 가 넣기 나 넣기 다 넣기');
  await until('the first step done', async () => (await view(b)).stage === 'River' && (await view(b)).state === 'mine');
  v = await view(b);
  expect('the session is told which step starts and when it is over', stepSaid(), '[Royal] The steps are settled as your report gave them. Step 1 of 3 starts: 가 넣기. It is over when: 가가 떠 있음');
  expect("the window shows the person's word without that line", v.log.filter((l) => l.me).at(-1).text, 'Call: 2. 다르게 간다');
  expect(
    'a line where the session is read says the step started',
    v.log.some((l) => !l.me && l.ev.type === 'notice' && l.ev.text === '스텝 1/3 시작: 가 넣기'),
    true,
  );
  expect('at River: the options start the next step, go back, or neither', `${at(v)} | ${does(v)} | ${v.card.back.join(',')}`, '1/3 River | 2, Turn, - | ,Turn,');

  // 3. A fix stays in the step; the next step starts at the Call, once.
  v = await press(b, 2, 'Turn · One Pair · 스텝 1/3', { options: [['넣고 본다', '']] });
  expect('back to fix: the same step, an earlier stage', `${at(v)} | ${stepSaid()}`, '1/3 Turn | [Royal] The board is in step 1 of 3: 가 넣기. It is over when: 가가 떠 있음');
  v = await press(b, 1, 'River · One Pair · 스텝 1/3', DONE);
  next('Turn · One Pair · 스텝 2/3', { options: [['넣고 본다', '']] }, `next-reply.b${b}`);
  const went = await call('boards.press', { id: b, button: 'call', pick: 1 });
  expect('the next step starts as the person presses, its stages from the beginning', at(went), '2/3 Preflop');
  await until('the second step at Turn', async () => (await view(b)).stage === 'Turn' && (await view(b)).state === 'mine');
  expect('and the session is told', stepSaid(), '[Royal] Step 2 of 3 starts: 나 넣기. It is over when: 나가 떠 있음');
  v = await raise(b, '이건 왜?', 'River · One Pair · 스텝 3/3', { options: [['간다', '']] });
  expect('a Raise moves neither step nor stage, whatever the header says', `${at(v)} | ${stepSaid()}`, '2/3 Turn | [Royal] The board is in step 2 of 3: 나 넣기. It is over when: 나가 떠 있음');

  // 4. The list changed on the way: of those still to do, the one it is in first.
  const split = [
    ['나 앞쪽', '앞이 떠 있음'],
    ['나 뒤쪽', ''],
    ['다 넣기', ''],
  ];
  v = await raise(b, '더 나눠 줘', 'Turn · One Pair · 스텝 2/3', { steps: split, options: [['이렇게 나눈다', '']] });
  expect('a new list is offered from the step it is in', `${at(v)} | ${v.offered.from} ${v.offered.list.map((s) => s.name).join(' ')} | ${does(v)}`, '2/3 Turn | 2 나 앞쪽 나 뒤쪽 다 넣기 | 2');
  v = await press(b, 1, 'Turn · One Pair · 스텝 2/4', { steps: [THREE[0], ...split], options: [['넣고 본다', '']] });
  expect('settled: what is done stays, the rest is the new list', `${at(v)} ${names(v)}`, '2/4 Turn 가 넣기 나 앞쪽 나 뒤쪽 다 넣기');
  expect('the same list again, with what is done in it, offers nothing', `${v.offered} ${does(v)}`, 'null River');
  const LEFT = [
    ['나 뒤쪽', '뒤가 떠 있음'],
    ['라 넣기', ''],
  ];
  v = await press(b, 1, 'River · One Pair · 스텝 2/4', {
    steps: LEFT,
    options: [
      ['고치러 간다', '', 'Turn'],
      ['더 본다', ''],
      ['다음 것을 넣는다', '', '다음 스텝'],
    ],
  });
  expect('at River a new list may leave out the step it is in: that one is over only by the option of the next', `${v.offered.from} ${v.offered.list.map((s) => s.name).join(' ')} | ${does(v)}`, '2 나 앞쪽 나 뒤쪽 라 넣기 | Turn, -, 3');
  v = await press(b, 1, 'Turn · One Pair · 스텝 2/4', { options: [['넣고 본다', '']] });
  expect('back to fix it, the new list settled', `${at(v)} ${names(v)}`, '2/4 Turn 가 넣기 나 앞쪽 나 뒤쪽 라 넣기');
  v = await press(b, 1, 'River · One Pair · 스텝 2/4', { steps: LEFT, options: [['다음 것을 넣는다', '', '다음 스텝']] });
  v = await press(b, 1, 'Turn · One Pair · 스텝 3/4', { options: [['넣고 본다', '']] });
  expect('and the next one starts by its option', `${at(v)} ${names(v)}`, '3/4 Turn 가 넣기 나 앞쪽 나 뒤쪽 라 넣기');

  // 5. Showdown with a step still to do: said, kept out of the day's end, and gone on from.
  v = await press(b, 1, 'Showdown · One Pair · 스텝 3/4', {
    options: [
      ['남은 것을 한다', '', 'next step'],
      ['여기서 끝낸다', ''],
    ],
  });
  expect('at Showdown each option goes on, the next step to its step', `${at(v)} | ${does(v)}`, '3/4 Showdown | 4, -');
  const day = await call('boards.endDay', { call: [b] });
  expect("the day's end leaves it", `${day.ended.length} ${day.failed.map((f) => f.why).join()} ${(await view(b)).state}`, '0 steps are left mine');
  v = await press(b, 1, 'River · One Pair · 스텝 4/4', {
    options: [
      ['끝낸다', ''],
      ['더', '', 'next step'],
    ],
  });
  expect('Called, the board goes on in the last step', `${v.state} ${at(v)}`, 'mine 4/4 River');
  expect('after the last there is no next one', does(v), 'Showdown, Showdown');
  v = await press(b, 1, 'Showdown · One Pair · 스텝 4/4', {
    steps: [
      ['라 넣기', ''],
      ['마 넣기', ''],
    ],
    options: [
      ['더 넣는다', '', 'next step'],
      ['끝낸다', ''],
    ],
  });
  const heard = got();
  const more = await call('boards.endDay', { call: [b] });
  expect("the day's end only ends: one whose Call would start another step is left, and its session hears nothing", `${does(v)} | ${more.ended.length} ${more.failed.map((f) => f.why).join()} ${(await view(b)).state} ${got() === heard}`, '5, - | 0 steps are left mine true');
  v = await raise(b, '아니 여기까지', 'Showdown · One Pair · 스텝 4/4', {
    steps: [
      ['라 넣기', ''],
      ['마 넣기', ''],
    ],
  });
  expect('a list at Showdown with no option is not offered: a Call there ends', `${v.offered} ${does(v)}`, 'null end');
  v = await raise(b, '끝', 'Showdown · One Pair · 스텝 4/4');
  expect("with none left the day's end takes it", `${at(v)} ${(await call('boards.endDay', { call: [b] })).ended.join()} ${(await view(b)).state}`, `4/4 Showdown ${b} done`);

  // 5b. What is Called at Showdown is done, not taken for the end (12-29 user:
  // "하나가 남아서 거기서 call을 하는데 그냥 끝나버려"). A board with no steps.
  {
    const LEFT = {
      options: [
        ['커밋하고 올린다', '', 'Turn'],
        ['더 본다', ''],
      ],
    };
    const word = (id) => got(id).split('\n\n')[0];
    const refused = (how) => call('boards.press', { button: 'call', ...how }).then(() => 'taken', (err) => err.message);
    const z = await open('끝에서 고름', 'River · High Card', { options: [['마친다', '']] });
    expect('the end is a choice at Showdown only', await refused({ id: z, pick: 'end' }), 'the board is not at Showdown');
    v = await press(z, 1, 'Showdown · High Card');
    expect('a Showdown report that offers nothing: a Call ends', `${at(v)} ${does(v)}`, '- Showdown end');
    v = await raise(z, '이것도', 'Showdown · High Card', LEFT);
    expect('one with options: each goes on, to the stage it goes back to when it names one', `${at(v)} ${does(v)}`, '- Showdown Turn, -');
    const leaves = await call('boards.endDay', { call: [z] });
    expect("the day's end leaves it", `${leaves.ended.length} ${leaves.failed.map((f) => f.why).join()} ${(await view(z)).state}`, '0 steps are left mine');
    v = await press(z, 1, 'River · High Card', { options: [['마친다', '']] });
    expect('Called, its session is told; done and checked, it comes back at River', `${v.state} ${at(v)} | ${word(z)}`, 'mine - River | Call: 1. 커밋하고 올린다');
    await press(z, 1, 'Showdown · High Card', LEFT);
    v = await press(z, 1, 'Flop · High Card', LEFT);
    expect('a stage before the one it goes back to is not taken', at(v), '- Showdown');
    v = await press(z, 2, 'Turn · High Card', LEFT);
    expect('nor any, by an option that names none; it is told all the same', `${v.state} ${at(v)} | ${word(z)}`, 'mine - Showdown | Call: 2. 더 본다');
    v = await press(z, 'own', 'Showdown · High Card', LEFT, '이렇게 해 줘');
    expect("so are the person's own words", `${v.state} ${at(v)} | ${word(z)}`, 'mine - Showdown | Call: 이렇게 해 줘');
    const told = got(z);
    v = await call('boards.press', { id: z, button: 'call', pick: 'end' });
    expect('the end picked by itself ends it, and its session hears nothing', `${v.state} ${got(z) === told} ${(await view(z)).records.at(-1).text}`, 'done true Call · 여기서 끝내기');
    const y = await open('끝에서 말함', 'River · High Card', { options: [['마친다', '']] });
    await press(y, 1, 'Showdown · High Card');
    v = await press(y, 'own', 'Showdown · High Card', {}, '이것만 더');
    expect('own words go on where the report offers nothing too', `${v.state} | ${word(y)}`, 'mine | Call: 이것만 더');
    expect('and a plain Call ends it as ever', (await call('boards.press', { id: y, button: 'call' })).state, 'done');
    // Taken on to its next step by own words and cut short there, it is not at Showdown any more.
    const cut = await open('다음 스텝에서 끊김', 'Flop · High Card', PLAN);
    await press(cut, 1, 'River · High Card · 스텝 1/3', DONE);
    await press(cut, 1, 'River · High Card · 스텝 2/3', { options: [['마무리', '']] });
    await press(cut, 1, 'Showdown · High Card · 스텝 2/3');
    writeFileSync(join(rec, 'hang-after'), '1');
    next('Turn · High Card · 스텝 3/3', { options: [['넣고 본다', '']] }, `next-reply.b${cut}`);
    await call('boards.press', { id: cut, button: 'call', pick: 'own', text: '다음 스텝도' });
    await until('the next step', async () => at(await view(cut)) === '3/3 Turn');
    await call('boards.stop', { id: cut });
    rmSync(join(rec, 'hang-after'));
    await until('the stop', async () => (await view(cut)).state === 'mine');
    v = await view(cut);
    // (Pressed again on the same report, a Call goes on from how the board stood when it came: 6.)
    expect('a board cut short in the step its own words took it to does not end by a Call', `${at(v)} ${does(v)}`, '3/3 Turn 2');
    // What a Call back left running reports late, on a board the person has gone on with.
    const late = await open('늦은 보고', 'Showdown · High Card', { options: [['BGWATCH 2 FOR-PERSON 고친다', '', 'Turn']] });
    await press(late, 1, 'Turn · High Card', { options: [['이어 간다', '']], waits: ['person', 'PR 1 머지'] });
    writeFileSync(join(rec, `own-reply.b${late}`), '[River · High Card] 확인했습니다.\n\n```royal\n' + JSON.stringify({ analysis: [['지금', '확인함']] }) + '\n```');
    v = await press(late, 1, 'Showdown · High Card');
    const past = `${at(v)} ${does(v)}`;
    const n = await reportsOf(late);
    await until('the late report', async () => (await reportsOf(late)) > n && (await view(late)).state === 'mine', 15000);
    v = await view(late);
    expect('a late report of a Call back moves no board that is past it', `${past} | ${at(v)} ${does(v)}`, '- Showdown end | - Showdown end');
  }

  // 6. Pressed again on the same report: from how the board stood when it came.
  const c = await atRiver('두 번 누르기');
  const slow = async (pick) => {
    // The reply hangs until 멈춤: no report comes of this Call.
    writeFileSync(join(rec, 'hang'), '1');
    await call('boards.press', { id: c, button: 'call', pick });
    await until('it works again', async () => (await view(c)).replying);
    const now = at(await view(c));
    await call('boards.stop', { id: c });
    await until('stopped again', async () => (await view(c)).state === 'mine' && !(await view(c)).replying);
    rmSync(join(rec, 'hang'), { force: true });
    return now;
  };
  expect('the next step called, stopped, called again: one step on, not two', `${await slow(1)} | ${await slow(1)} | ${does(await view(c))}`, '2/3 Preflop | 2/3 Preflop | 2, 1 Turn, 1');
  expect('then the fix instead: the step before it again', `${await slow(2)} | ${stepSaid()}`, '1/3 River | [Royal] The board is in step 1 of 3: 가 넣기. It is over when: 가가 떠 있음');
  v = await press(c, 2, 'Turn · High Card · 스텝 1/3', DONE);
  expect('and its report goes back as that option says', at(v), '1/3 Turn');
  // Stopped once the reply had said it is in the next step: from the report still on the card.
  const said = await atRiver('말한 뒤 멈춤');
  writeFileSync(join(rec, 'hang-after'), '1');
  next('Flop · High Card · 스텝 2/3', { options: [['간다', '']] }, `next-reply.b${said}`);
  await call('boards.press', { id: said, button: 'call', pick: 'own', text: '다음 스텝 가자' });
  await until('it says so', async () => at(await view(said)) === '2/3 Flop');
  await call('boards.stop', { id: said });
  await until('stopped', async () => (await view(said)).state === 'mine' && !(await view(said)).replying);
  rmSync(join(rec, 'hang-after'));
  const back = does(await view(said));
  v = await press(said, 1, 'Turn · High Card · 스텝 2/3', { options: [['간다', '']] });
  expect('moved on by a reply that was stopped, then by the option: one step on', `${back} | ${at(v)}`, '2, 1 Turn, 1 | 2/3 Turn');
  const plan = await open('계획에서 멈춤', 'Flop · High Card', PLAN);
  writeFileSync(join(rec, 'hang'), '1');
  await call('boards.press', { id: plan, button: 'call', pick: 1 });
  await until('it works', async () => (await view(plan)).replying);
  await call('boards.stop', { id: plan });
  await until('stopped', async () => (await view(plan)).state === 'mine' && !(await view(plan)).replying);
  rmSync(join(rec, 'hang'));
  v = await view(plan);
  expect('a list settled by a Call that was stopped is not offered again', `${at(v)} ${v.offered}`, '1/3 Flop null');
  // Stopped as the next step starts, then asked: the answer gives the options of the step before again.
  for (const [header, block] of [
    ['River · High Card · 스텝 1/3', DONE],
    ['River · High Card', DONE],
    ['Preflop · High Card · 스텝 2/3', DONE],
    ['River · High Card · 스텝 1/3', { steps: THREE, ...DONE }],
  ]) {
    const x = await atRiver(`멈추고 묻기 ${header.length} ${block.steps ? '목록' : ''}`);
    writeFileSync(join(rec, 'hang'), '1');
    await call('boards.press', { id: x, button: 'call', pick: 1 });
    await until('it works', async () => (await view(x)).replying);
    await call('boards.stop', { id: x });
    await until('stopped', async () => (await view(x)).state === 'mine' && !(await view(x)).replying);
    rmSync(join(rec, 'hang'), { force: true });
    v = await raise(x, '잠깐, 이건?', header, block);
    const before = `${at(v)} ${does(v)}`;
    v = await press(x, 1, 'Turn · High Card · 스텝 2/3', { options: [['간다', '']] });
    expect(`the next step, stopped before it reported, is not passed over (${header}${block.steps ? ', the list again' : ''})`, `${before} | ${at(v)} ${names(v)}`, '2/3 Preflop 2, Turn, Flop | 2/3 Turn 가 넣기 나 넣기 다 넣기');
  }

  // 7. Late words of an earlier step. The boards side by side: each waits for its watch.
  const HAND = { waits: ['person', 'PR 1 머지'] };
  const late = [];
  late.push(async () => {
    let v;
    const d = await atRiver('늦게 온 보고');
    await answered(d, 'a watch', () => call('boards.press', { id: d, button: 'call', pick: 'own', text: 'BGWATCH 3 FOR-PERSON' }));
    v = await raise(d, '그사이 물음', 'River · High Card · 스텝 1/3', DONE);
    next('River · High Card', { options: [['간다', '']] }, `own-reply.b${d}`);
    v = await press(d, 1, 'Flop · High Card · 스텝 2/3', { options: [['간다', '']] });
    expect('the next step starts while a watch of the one before still runs', `${at(v)} ${v.bg.length}`, '2/3 Flop 1');
    const n = await reportsOf(d);
    await until('the watch ends and its report comes', async () => (await reportsOf(d)) === n + 1 && (await view(d)).state === 'mine');
    expect('what it reports late moves nothing of the step the board is in', at(await view(d)), '2/3 Flop');
  });
  // A late report with the options of its own step.
  late.push(async () => {
    let v;
    const g = await atRiver('늦은 보고의 다음 스텝');
    await answered(g, 'a watch', () => call('boards.press', { id: g, button: 'call', pick: 'own', text: 'BGWATCH 2 FOR-PERSON' }));
    await raise(g, '그사이', 'River · High Card · 스텝 1/3', DONE);
    next('River · High Card · 스텝 1/3', DONE, `own-reply.b${g}`);
    await press(g, 1, 'Flop · High Card · 스텝 2/3', { options: [['간다', '']] });
    const seen = await reportsOf(g);
    await until('the late report', async () => (await reportsOf(g)) === seen + 1 && (await view(g)).state === 'mine');
    v = await view(g);
    expect('a late report says which step it is about, and its next step is the one the board is in', `${at(v)} ${v.about} ${does(v)}`, '2/3 Flop 1 2, Turn, Turn');
    v = await press(g, 1, 'Turn · High Card · 스텝 2/3', { options: [['간다', '']] });
    expect('Called, no step is passed over', `${at(v)} ${v.about} | ${stepSaid(g)}`, '2/3 Turn null | [Royal] The board is in step 2 of 3: 나 넣기. It is over when: 나가 떠 있음');
  });
  // Work left from before the board had steps, by its first reply or by a Call
  // (a watch for the person's step: the board is theirs while it runs).
  for (const how of ['first', 'call'])
    late.push(async () => {
      let v;
      const h = await open(how === 'first' ? 'BGWATCH 3 FOR-PERSON 처음 답' : '남긴 일', 'Flop · High Card', how === 'first' ? { ...PLAN, ...HAND } : PLAN);
      if (how === 'call') await press(h, 'own', 'Flop · High Card', { ...PLAN, ...HAND }, 'BGWATCH 3 FOR-PERSON');
      await press(h, 1, 'River · High Card · 스텝 1/3', DONE);
      await press(h, 1, 'Flop · High Card · 스텝 2/3', { options: [['간다', '']] });
      next('River · High Card', DONE, `own-reply.b${h}`);
      const k = await reportsOf(h);
      await until('what it left reports', async () => (await reportsOf(h)) === k + 1 && (await view(h)).state === 'mine');
      v = await view(h);
      expect(`work left before the steps (${how}) moves nothing of them, though its report names no step`, `${at(v)} ${v.about}`, '2/3 Flop 1');
    });
  // A watch the reply started before it went on to the next step, and one after.
  late.push(async () => {
    let v;
    const w = await atRiver('같은 답에서 남긴 일');
    next('Flop · High Card · 스텝 2/3', { options: [['간다', '']], ...HAND }, `next-reply.b${w}`);
    await answered(w, 'own words that go on', () => call('boards.press', { id: w, button: 'call', pick: 'own', text: 'BGWATCH 2 FOR-PERSON 하고 다음 스텝' }));
    next('River · High Card · 스텝 2/3', { options: [['간다', '']] }, `own-reply.b${w}`);
    const m = await reportsOf(w);
    await until('its report', async () => (await reportsOf(w)) === m + 1 && (await view(w)).state === 'mine');
    expect('a late turn that names the step the board is in is of that step', `${at(await view(w))} ${(await view(w)).about}`, '2/3 River null');
  });
  // The same watch, whose report names no step: it was started before the reply went on.
  late.push(async () => {
    const x = await atRiver('넘어가기 전에 남긴 일');
    next('Flop · High Card · 스텝 2/3', { options: [['간다', '']], ...HAND }, `next-reply.b${x}`);
    await answered(x, 'own words that go on', () => call('boards.press', { id: x, button: 'call', pick: 'own', text: 'BGWATCH 1 FOR-PERSON 하고 다음 스텝' }));
    next('River · High Card', { options: [['간다', '']] }, `own-reply.b${x}`);
    const n = await reportsOf(x);
    await until('its report', async () => (await reportsOf(x)) === n + 1 && (await view(x)).state === 'mine');
    const v = await view(x);
    expect('what a reply left running before it went on is of the step before', `${at(v)} ${v.about}`, '2/3 Flop 1');
  });
  // At Showdown a late report's "next step" is no end of the board, and an own turn that goes on is of the step it goes to.
  late.push(async () => {
    const x = await atRiver('Showdown에서 늦은 보고');
    await answered(x, 'a watch', () => call('boards.press', { id: x, button: 'call', pick: 'own', text: 'BGWATCH 2 FOR-PERSON' }));
    await raise(x, '그사이', 'River · High Card · 스텝 1/3', DONE);
    next('River · High Card · 스텝 1/3', DONE, `own-reply.b${x}`);
    await press(x, 1, 'Showdown · High Card · 스텝 2/3', DONE);
    const n = await reportsOf(x);
    await until('its report', async () => (await reportsOf(x)) === n + 1 && (await view(x)).state === 'mine');
    const v = await view(x);
    expect('at Showdown the next step of a late report goes on in the step the board is in', `${at(v)} ${v.about} ${does(v)}`, '2/3 Showdown 1 2, Turn, -');
  });
  late.push(async () => {
    const x = await atRiver('스스로 이어 간 답');
    await answered(x, 'a watch', () => call('boards.press', { id: x, button: 'call', pick: 'own', text: 'BGWATCH 1 FOR-PERSON 끝나면 다음 스텝' }));
    writeFileSync(join(rec, `own-reply.b${x}`), '[Flop · High Card · 스텝 2/3] 머지되어 다음 스텝으로 갑니다.\n@@\n[Turn · High Card] 시험 보고입니다.');
    const n = await reportsOf(x);
    await until('its report', async () => (await reportsOf(x)) === n + 1 && (await view(x)).state === 'mine');
    const v = await view(x);
    expect('a turn of its own that goes on to the next step reports of that one', `${at(v)} ${v.about}`, '2/3 Turn null');
  });
  // A watch started in this step, for what an earlier one left: its number says so.
  late.push(async () => {
    const x = await atRiver('이 스텝이 앞 스텝을 지켜봄');
    await press(x, 1, 'Flop · High Card · 스텝 2/3', { options: [['간다', '']] });
    await answered(x, 'a watch', () => call('boards.press', { id: x, button: 'call', pick: 'own', text: 'BGWATCH 1 FOR-PERSON' }));
    next('River · High Card · 스텝 1/3', DONE, `own-reply.b${x}`);
    const n = await reportsOf(x);
    await until('its report', async () => (await reportsOf(x)) === n + 1 && (await view(x)).state === 'mine');
    const v = await view(x);
    expect('a late report that names an earlier step moves nothing, whatever started it', `${at(v)} ${v.about}`, '2/3 Turn 1');
  });
  await Promise.all(late.map((run) => run()));

  // 8. The header names a later step after a Call: the board goes there.
  const e = await atRiver('말로 다음 스텝');
  v = await press(e, 'own', 'Flop · High Card · 스텝 2/3', { options: [['간다', '']] }, '다음 스텝 가자');
  expect("sent on in the person's own words, the report's header takes the board there", `${at(v)} | ${v.steps.list[0].name}`, '2/3 Flop | 가 넣기');
  v = await press(e, 1, 'River · High Card · 스텝 1/3', { options: [['간다', '']] });
  expect('a wrong, earlier number in a direct answer holds nothing up', at(v), '2/3 River');
  v = await press(e, 1, 'Turn · High Card · 스텝 9/3', { options: [['간다', '']] });
  expect('one past the end is no step', at(v), '2/3 River');
  const far = await atRiver('건너뛴 번호');
  v = await press(far, 3, 'River · High Card · 스텝 3/3', DONE);
  expect('nor is a number two further on: one step at a time', at(v), '1/3 River');
  // The plan gone on with in words of their own: the list is settled later, by the step its report is about.
  const own = await open('말로 정한 계획', 'Flop · High Card', PLAN);
  v = await press(
    own,
    'own',
    'River · High Card · 스텝 1/3',
    {
      steps: THREE,
      options: [
        ['다음 것을 넣는다', '', 'next step'],
        ['더 본다', ''],
      ],
    },
    '응 그대로 가자',
  );
  expect('a list given again once its first step is done says so', `${at(v)} | ${v.offered.from} | ${does(v)}`, '- River | 2 | 2, 1');
  const own2 = await open('말로 정한 계획 둘', 'Flop · High Card', PLAN);
  v = await press(own2, 'own', 'River · High Card · 스텝 1/3', { steps: THREE, options: [['더 본다', '']] }, '응 그대로 가자');
  v = await press(own2, 1, 'River · High Card · 스텝 1/3', DONE);
  expect('settled by another option, that step goes on where it stands', `${at(v)} ${does(v)}`, '1/3 River 2, Turn, -');
  v = await press(own, 1, 'Turn · High Card · 스텝 2/3', { options: [['간다', '']] });
  expect('and the next step is the second', `${at(v)} | ${stepSaid()}`, '2/3 Turn | [Royal] The steps are settled as your report gave them. Step 2 of 3 starts: 나 넣기. It is over when: 나가 떠 있음');
  // A large board that is open already gets its first list late, wherever it stands.
  for (const [how, header, options] of [
    [
      'by its first step',
      'River · High Card · 스텝 1/3',
      [
        ['1번 스텝을 시작한다', '', 'next step'],
        ['더 본다', ''],
      ],
    ],
    ['by an option like any other', 'River · High Card · 스텝 1/3', [['이대로 간다', '']]],
  ]) {
    const x = await open(`늦게 나눈 판 ${how.length}`, 'Turn · High Card', { options: [['간다', '']] });
    await press(x, 1, 'River · High Card', { options: [['간다', '']] });
    v = await raise(x, '남은 일은 스텝으로 나눠서 하자', header, { steps: THREE, options });
    const before = `${v.offered.from} ${v.calls[0].step}`;
    v = await press(x, 1, 'Turn · High Card · 스텝 1/3', { options: [['간다', '']] });
    expect(`a first list that comes late starts with its first step, ${how}`, `${before} | ${at(v)} ${names(v)}`, '1 1 | 1/3 Turn 가 넣기 나 넣기 다 넣기');
  }
  // One press, one step at most: a Call that started one, or went back, is not carried on by a number.
  const once = await atRiver('한 번에 하나');
  v = await press(once, 2, 'Turn · High Card · 스텝 2/3', DONE);
  expect('a Call that goes back to fix stays in its step, whatever number comes', at(v), '1/3 Turn');
  v = await press(once, 1, 'River · High Card · 스텝 3/3', DONE);
  expect('nor does one that started a step go on to another, and that step has reported', `${at(v)} ${does(v)}`, '2/3 River 3, Turn, -');
  // What a reply says of the step before on its way moves nothing of the new one; an own turn that goes on is of the step it went to.
  writeFileSync(join(rec, `next-reply.b${once}`), '[River · High Card · 스텝 2/3] 앞 스텝은 이렇게 끝났습니다.\n@@\n[Flop · High Card · 스텝 3/3] 시험 보고입니다.');
  v = await press(once, 1);
  expect('a look back on the way leaves the new step where its report says', at(v), '3/3 Flop');
  // A list up to the step the board is in, for one option, and the next step by another.
  const upTo = await atRiver('여기까지만');
  await press(upTo, 1, 'River · High Card · 스텝 2/3', {
    steps: THREE.slice(0, 2),
    options: [
      ['3번을 빼고 마무리한다', ''],
      ['3번도 그대로 한다', '', 'next step'],
    ],
  });
  v = await view(upTo);
  expect('a list that ends with the step the board is in drops the rest by its option, and not by the next step', `${does(v)} | ${v.offered.from} ${v.offered.list.map((s) => s.name).join(' ')} by ${v.offered.by}`, 'Showdown, 3 | 2 나 넣기 by 1');
  v = await press(upTo, 2, 'Turn · High Card · 스텝 3/3', { options: [['간다', '']] });
  expect('and no step stands in it twice', `${at(v)} ${names(v)}`, '3/3 Turn 가 넣기 나 넣기 다 넣기');
  // Lists that are not plain: names alike, a step to do again, nothing more to do, many.
  const TWICE = [
    ['적용', '하나'],
    ['확인', ''],
    ['적용', '둘'],
    ['확인', ''],
  ];
  const q = await open('같은 이름', 'Flop · High Card', { steps: TWICE, options: [['간다', '']] });
  await press(q, 1, 'River · High Card · 스텝 1/4', DONE);
  await press(q, 1, 'River · High Card · 스텝 2/4', DONE);
  v = await press(q, 1, 'Turn · High Card · 스텝 3/4', { steps: TWICE.slice(2), options: [['간다', '']] });
  expect('steps named alike are not taken for those that are done', `${at(v)} ${names(v)} ${v.offered}`, '3/4 Turn 적용 확인 적용 확인 null');
  v = await raise(q, '하나를 다시', 'Turn · High Card · 스텝 3/4', {
    steps: [
      ['처음부터 다시', ''],
      ['적용', '둘'],
      ['확인', ''],
    ],
    options: [['간다', '']],
  });
  v = await press(q, 1, 'Turn · High Card · 스텝 3/5', { steps: [], options: [['간다', '']] });
  expect('one to do again goes in where the board is', `${at(v)} ${names(v)}`, '3/5 Turn 적용 확인 처음부터 다시 적용 확인');
  v = await press(q, 1, 'River · High Card · 스텝 3/3', DONE);
  expect('an empty list drops what was to come', `${at(v)} ${names(v)} ${does(v)}`, '3/3 River 적용 확인 처음부터 다시 Showdown, Turn, Showdown');
  const many = await open('많은 스텝', 'Flop · High Card', { steps: Array.from({ length: 25 }, (_, i) => [`서비스 ${i + 1}`, '']), options: [['간다', '']] });
  expect('a long list is taken whole', (await view(many)).offered.list.length, 25);

  // 9. After a restart, and in a new session.
  const f = await atRiver('다시 켬');
  await quit();
  boot();
  v = await view(f);
  expect('a restart keeps the step, the stage and what the options do', `${at(v)} | ${does(v)}`, '1/3 River | 2, Turn, -');
  v = await press(f, 1, 'Turn · High Card · 스텝 2/3', { options: [['간다', '']] });
  expect('and the next step starts as before', at(v), '2/3 Turn');
  v = await raise(f, 'SIZE 300000 길어짐', 'Turn · High Card · 스텝 2/3', { options: [['간다', '']] });
  await until('the note is written', async () => (await view(f)).takeover.now === 'ready');
  await press(f, 1, 'River · High Card · 스텝 2/3', DONE);
  const handed = lines('said')
    .filter((x) => !x.front)
    .at(-1).text;
  expect('a new session gets the steps and which it is in', handed.slice(handed.indexOf('# The steps of this work'), handed.indexOf('# Files the earlier')).trim(), '# The steps of this work, as the person settled them\n1. 가 넣기: done\n2. 나 넣기: the one the board is in. It is over when: 나가 떠 있음\n3. 다 넣기: to do.');
  await call('boards.back', { id: f });
  await raise(f, '앞 세션으로', 'River · High Card · 스텝 2/3', DONE);
  expect(
    'so does the earlier one the board is brought back to',
    lines('said')
      .filter((x) => !x.front)
      .at(-1)
      .text.includes('The steps of this work, as the person settled them:\n1. 가 넣기: done'),
    true,
  );

  // A long board that goes on from Showdown is handed on first, as after a Raise there.
  const long = await atRiver('길어진 채 이어 감');
  await raise(long, 'SIZE 300000 여기까지', 'River · High Card · 스텝 1/3', DONE);
  await until('handed on', async () => (await view(long)).takeover.now === 'ready');
  await press(long, 3, 'Showdown · High Card · 스텝 1/3', DONE);
  await raise(long, 'SIZE 300000 또', 'Showdown · High Card · 스텝 1/3', DONE);
  const sessions = (await view(long)).takeover.last?.at;
  await press(long, 1, 'Turn · High Card · 스텝 2/3', { options: [['간다', '']] });
  v = await view(long);
  expect('a long board that goes on from Showdown goes to a new session', `${at(v)} ${v.takeover.last?.at !== sessions} ${got(long).includes('2. 나 넣기: the one the board is in')}`, '2/3 Turn true true');

  // The next step Called while the board is handed on and its long progress file
  // is written anew: what goes with that Call is read by the session after, so
  // it says nothing of the length the file had.
  const anew = await atRiver('넘기는 중에 다음 스텝');
  const progress = join(lines('starts').findLast((x) => boardOf(x.pid) === anew).boardDir, 'progress.md');
  writeFileSync(progress, `- ${'길게 '.repeat(9000)}\n`);
  await raise(anew, 'TIDYOK NOTELATE SIZE 300000 여기까지', 'River · High Card · 스텝 1/3', DONE);
  await until('asked for its note', async () => (await view(anew)).takeover.now !== null);
  await press(anew, 1, 'Turn · High Card · 스텝 2/3', { options: [['간다', '']] });
  expect('a step that starts as the file is written anew: told nothing of its old length', `${readFileSync(progress, 'utf8').length <= 12000} ${got(anew).includes('2. 나 넣기: the one the board is in')} ${got(anew).includes('characters long, and every new session reads it whole')}`, 'true true false');

  // 10. Where else a step is said.
  await call('iris.send', { text: 'STATUS' });
  await until('Iris reads the boards', () => iris.some((t) => t.includes('step 2 of 3 · River')));
  await call('iris.send', { text: `DETAIL ${f}` });
  await until('and one of them', () => iris.some((t) => t.includes('The steps of its work:\n1. 가 넣기: done')));
  expect('Iris reads the step of a board, and its steps', true, true);
  const news = await call('boards.news', {});
  expect(
    'the briefing names the step of a report',
    news.some((x) => x.id === f && x.text === '스텝 2 River 보고'),
    true,
  );

  // 11. A board deleted leaves nothing; one whose keeping broke goes as with none.
  const db2 = new DatabaseSync(join(data, 'royal.db'));
  db2.prepare('UPDATE settings SET value = ? WHERE key = ?').run('{"list":[],"at":7', `board.${e}.steps`);
  db2.close();
  v = await view(e);
  expect('what cannot be read is no steps', `${at(v)} ${does(v)}`, '- River Showdown');
  await call('boards.press', { id: q, button: 'fold' });
  await call('boards.archive', { id: q });
  await call('boards.remove', { id: q });
  expect('a board deleted takes its steps along', kept(`board.${q}.steps`), undefined);
} catch (err) {
  failed++;
  console.log(`FAIL ${err.stack ?? err}`);
}
await quit().catch(() => undefined);
if (failed && log) console.log(`--- the core said:\n${log.slice(-1500)}`);
rmSync(root, { recursive: true, force: true });
console.log(failed ? `steps-check: ${failed} failed` : `steps-check: ok (${passed})`);
process.exit(failed ? 1 : 0);
