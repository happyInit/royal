// Checks that each board has a folder of its own (J-119, src/core/boards/
// folders.ts) with the built core and a stand-in claude.
//   node tools/folder-check.mjs
// The home folder is a throwaway one, so Royal's own place for the folders
// (~/.royal/boards) is in it. Nothing goes over the network and no real agent runs.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { writeFakeClaude } from './fake-claude.mjs';

const electron = createRequire(import.meta.url)('electron');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'royal-folder-')));
const [home, bin, data, work, rec, other] = ['home', 'bin', 'data', 'work', 'rec', 'other'].map((d) => join(root, d));
for (const d of [home, bin, data, work, rec, other]) mkdirSync(d, { recursive: true });
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
writeFakeClaude(bin, rec);
const place = join(home, '.royal', 'boards');
const hadRoyal = existsSync(join(process.env.HOME, '.royal'));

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
  // No git setting of this computer reaches the check, and no git variable of the shell it runs in.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  core = spawn(electron, ['dist/core/main.js'], { env: { ...env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, HOME: home, ROYAL_STOP_WAIT_MS: '800', ROYAL_TAKEOVER_AT: '' }, stdio: ['pipe', 'pipe', 'pipe'] });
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
const again = async () => {
  await quit();
  boot();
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
const view = (id) => call('boards.view', { id });
const reportsOf = async (id) => (await view(id)).records.filter((r) => r.kind === 'report');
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
// What a board's session was started with: the folders given, the word after them, its variable, its instructions.
const started = (s = starts().at(-1)) => {
  const i = s.args.indexOf('--add-dir');
  const told = s.args[s.args.indexOf('--append-system-prompt') + 1];
  return { dir: i < 0 ? null : s.args[i + 1], next: i < 0 ? null : s.args[i + 2], env: s.boardDir, cwd: s.cwd, resume: s.args.includes('--resume'), told };
};
const mark = (dir) => JSON.parse(readFileSync(join(dir, '.royal-board.json'), 'utf8'));
const setting = (key) => {
  const db = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
  const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  db.close();
  return v ?? null;
};
const NO_NAME = 'git has no name and email for repositories in that folder';
const HAS_NAME = 'git has a name and email for repositories in that folder';
const news = () => lines('news');
const set = (sql, ...args) => {
  const db = new DatabaseSync(join(data, 'royal.db'));
  db.prepare(sql).run(...args);
  db.close();
};

try {
  boot();
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  await call('iris.folder', { folder: work });

  // 1. A board gets a folder of its own as it opens, beside the work folder.
  expect('the place is Royal’s own until the person picks one', JSON.stringify(await call('boards.place')), '{"folder":"~/.royal/boards","picked":false}');
  expect('no folder is made before a board opens', existsSync(join(home, '.royal')), false);
  await call('iris.send', { text: 'MD 안녕' });
  await until('Iris’s reply', async () => !(await call('iris.state')).busy);
  expect('Iris gets none', `${started().dir} ${started().env} ${existsSync(join(home, '.royal'))}`, 'null null false');
  const a = await open('BOARD 첫 판');
  const da = join(place, `b${a}`);
  let s = started();
  expect('the board’s session is given its folder', s.dir, da);
  expect('a flag follows it (the flag takes every word up to the next one)', s.next.startsWith('--'), true);
  expect('it works in the work folder as before', realpathSync(s.cwd), work);
  expect('its variable says the folder too', s.env, da);
  expect('its instructions say to keep the progress there as it goes, and to read it when the conversation was shortened', `${s.told.includes(`keep ${da}/progress.md as you go, not at the end`)} ${s.told.includes('When this conversation has been shortened, read it before you go on.')}`, 'true true');
  expect('and how long that file may be, and where the details of what is over go', s.told.includes('A new session is given its first 24000 characters and no more, so past 12000 move the details of what is over to progress-steps.md beside it.'), true);
  expect('its instructions say the folder and what goes there', `${s.told.includes(`beside the work folder: ${da} `)} ${s.told.includes('copies of repositories')} ${s.told.includes(`Of what else is in ${da}, outside the folder for trials, Royal deletes at the end only what can be had again`)}`, 'true true true');
  expect('its instructions say to clear up before a trial is run again, and to look once at what earlier ones left', `${s.told.includes('Before you run a trial again, delete what its last run left, or run in the same place.')} ${s.told.includes('When you first read this, look at what earlier trials of this board left in that folder')}`, 'true true');
  expect('the folder and the place are the person’s only', [da, place, join(home, '.royal')].map((d) => (statSync(d).mode & 0o777).toString(8)).join(' '), '700 700 700');
  let v = await view(a);
  expect('its mark says which board, and when it opened', `${mark(da).board === a} ${mark(da).opened === v.createdAt} ${mark(da).royal === setting('royal.install')}`, 'true true true');
  expect('only the mark and the folder for trials are in it', readdirSync(da).join(' '), '.royal-board.json trial');
  expect('the card has its path as the person reads it', v.folder.path, `~/.royal/boards/b${a}`);
  expect('the list has it too', (await call('boards.list')).find((b) => b.id === a).folder.path, `~/.royal/boards/b${a}`);
  expect('the shell gets it whole', await call('boards.folder', { id: a }), da);
  const b = await open('BOARD 둘째 판');
  expect('another board has another folder', started().dir, join(place, `b${b}`));

  // 2. git's name. This home has none: the card and the session are told.
  expect('git has no name here: the card says nothing of it (the person’s own setting)', JSON.stringify(v.folder), JSON.stringify({ path: `~/.royal/boards/b${a}`, trial: null }));
  expect('git has no name here: Royal knows', JSON.parse(setting(`board.${a}.folder`)).git, false);
  expect('git has no name here: the session is told to ask', s.told.includes(NO_NAME), true);
  expect('git would have made one up from the computer’s name', s.told.includes('nor with the one git makes from the computer'), true);
  writeFileSync(join(da, 'result.tsv'), 'kept\n');
  writeFileSync(join(home, 'who'), '[user]\n\tname = t\n\temail = t@example.invalid\n');
  writeFileSync(join(home, '.gitconfig'), `[includeIf "gitdir:~/other/"]\n\tpath = ~/who\n`);
  await again();
  await raise(a, '이름은 다른 폴더에만');
  expect('a name for another folder is none here', JSON.parse(setting(`board.${a}.folder`)).git, false);
  writeFileSync(join(home, '.gitconfig'), `[includeIf "gitdir:~/.royal/boards/"]\n\tpath = ~/who\n`);
  await again();
  await raise(a, '다시 켠 뒤');
  s = started();
  expect('after a restart: the same conversation, the same folder', `${s.resume} ${s.dir === da} ${s.env === da}`, 'true true true');
  expect('what was in it stays, and nothing is left behind', readdirSync(da).sort().join(' '), '.royal-board.json result.tsv trial');
  expect('git has a name by folder: the instructions say so', `${JSON.parse(setting(`board.${a}.folder`)).git} ${s.told.includes(NO_NAME)} ${s.told.includes(HAS_NAME)}`, 'true false true');
  expect('the name itself is kept nowhere', `${/example\.invalid/.test(setting(`board.${a}.folder`))} ${log.includes('t@example.invalid')}`, 'false false');

  // 3. The folder deleted by hand, and a board opened before this: the next start makes one.
  rmSync(da, { recursive: true });
  expect('deleted by hand: the card shows none', `${(await view(a)).folder} ${await refused('boards.folder', { id: a })}`, 'null no folder');
  await again();
  await raise(a, '지운 뒤');
  expect('the next start makes it again', `${started().dir === da} ${existsSync(join(da, '.royal-board.json'))}`, 'true true');
  await quit();
  let db = new DatabaseSync(join(data, 'royal.db'));
  db.prepare('DELETE FROM settings WHERE key = ?').run(`board.${b}.folder`);
  db.close();
  rmSync(join(place, `b${b}`), { recursive: true });
  boot();
  expect('a board opened before this has none yet', (await view(b)).folder, null);
  await raise(b, '앞에 연 판');
  expect('it goes on in the same conversation with a folder', `${started().resume} ${started().dir === join(place, `b${b}`)}`, 'true true');

  // 4. What is there already and is not this board's stays as it is.
  const n = b + 1;
  mkdirSync(join(place, `b${n}`));
  writeFileSync(join(place, `b${n}`, 'mine.txt'), '사람이 둔 것');
  const c = await open('BOARD 셋째 판');
  expect('a folder with no mark is not used', `${c === n} ${started().dir === join(place, `b${n}-2`)}`, 'true true');
  expect('nor touched', readdirSync(join(place, `b${n}`)).join(' '), 'mine.txt');
  symlinkSync(other, join(place, `b${n + 1}`));
  writeFileSync(join(other, '.royal-board.json'), '{}');
  await open('BOARD 넷째 판');
  expect('a link is not used, nor what it leads to', `${started().dir === join(place, `b${n + 1}-2`)} ${readdirSync(other).join(' ')}`, 'true .royal-board.json');
  mkdirSync(join(place, `b${n + 2}`));
  writeFileSync(join(place, `b${n + 2}`, '.royal-board.json'), JSON.stringify({ royal: 'another', board: n + 2, opened: 'x' }));
  await open('BOARD 다섯째 판');
  expect('another Royal’s folder of the same number is not used', started().dir, join(place, `b${n + 2}-2`));
  // Its own folder swapped for a link to somewhere else: not opened, not given.
  const dc = join(place, `b${n}-2`);
  renameSync(dc, join(other, 'moved'));
  symlinkSync(join(other, 'moved'), dc);
  expect('a folder swapped for a link is not the board’s any more', await refused('boards.folder', { id: c }), 'no folder');

  // The mark has to be this Royal's, for this board, opened then: each alone is not enough.
  const db2 = join(place, `b${b}`);
  const good = readFileSync(join(db2, '.royal-board.json'), 'utf8');
  for (const [what, wrong] of [['another Royal', { royal: 'another' }], ['another board', { board: a }], ['another opening', { opened: 'x' }]]) {
    writeFileSync(join(db2, '.royal-board.json'), JSON.stringify({ ...JSON.parse(good), ...wrong }));
    expect(`a mark that says ${what} is not this board's`, await refused('boards.folder', { id: b }), 'no folder');
  }
  writeFileSync(join(db2, '.royal-board.json'), good);
  expect('its own mark again', await call('boards.folder', { id: b }), db2);

  // 5. Another place: what is refused, and which boards it holds for.
  symlinkSync(work, join(other, 'to-work'));
  mkdirSync(join(work, 'in'));
  const why = { '/': '따로 골라', [home]: '따로 골라', [work]: '작업 폴더 안', [join(work, 'in')]: '작업 폴더 안', [join(other, 'to-work')]: '작업 폴더 안', [data]: '자료 폴더 안', [join(other, 'none')]: '찾을 수 없습니다', [join(other, '.royal-board.json')]: '찾을 수 없습니다', 'a/b': '전체 경로' };
  for (const [folder, says] of Object.entries(why)) expect(`refused as a place: ${folder.replace(root, '') || folder}`, (await refused('boards.setPlace', { folder })).includes(says), true);
  const shut = join(other, 'shut');
  mkdirSync(shut);
  chmodSync(shut, 0o500);
  expect('refused as a place: one that cannot be written', (await refused('boards.setPlace', { folder: shut })).includes('쓸 수 없습니다'), true);
  expect('a refused place changes nothing', JSON.stringify(await call('boards.place')), '{"folder":"~/.royal/boards","picked":false}');
  const mine = join(other, '내 자리');
  mkdirSync(mine);
  expect('a place the person picked', JSON.stringify(await call('boards.setPlace', { folder: mine })), JSON.stringify({ folder: mine, picked: true }));
  await again();
  await raise(a, '자리를 바꾼 뒤');
  expect('a board that has a folder keeps it', started().dir, da);
  const f = await open('BOARD 새 자리의 판');
  expect('a board opened after goes to the new place', started().dir, join(mine, `b${f}`));

  // 6. The place is gone: the work goes on without a folder, and the card says why.
  renameSync(mine, join(other, 'away'));
  const g = await open('BOARD 자리가 없는 판');
  s = started();
  v = await view(g);
  expect('no folder: the session starts without one', `${s.dir} ${s.env} ${s.told.includes('a folder of its own, given')}`, 'null null false');
  expect('no folder: the card says why', v.log.some((x) => !x.me && x.ev.type === 'notice' && x.ev.text.includes('판 폴더를 만들지 못했습니다(고른 자리가 없음)')), true);
  expect('no folder: nothing is made in a place that is gone', existsSync(mine), false);
  renameSync(join(other, 'away'), mine);
  await again();
  await raise(g, '자리가 돌아온 뒤');
  expect('the place is back: the next start has it', started().dir, join(mine, `b${g}`));
  expect('back to Royal’s own place', JSON.stringify(await call('boards.setPlace', { folder: null })), '{"folder":"~/.royal/boards","picked":false}');

  // 7. A long board's new session gets the same folder (J-120).
  await raise(a, 'SIZE 260000');
  await until('the new session made ready', async () => (await view(a)).takeover.now === 'ready');
  await raise(a, '새 세션의 첫 말');
  expect('a new session of the same board has the same folder', `${started().resume} ${started().dir === da}`, 'false true');

  // 8. What Royal tells a conversation that goes on (iris/chat.ts, newsFor):
  // the agent keeps the instructions of the conversation's start, so what has
  // changed since goes with the next message, once.
  const told = news();
  expect('a new conversation gets no such message', told.some((x) => x.session === `sess-${starts()[1].pid}` && x.text.includes('This conversation is one board in Royal')), false);
  expect('git got a name: that line went along, and none that was told before', `${told.some((x) => x.text.includes(HAS_NAME) && !x.text.includes('Work in stages'))}`, 'true');
  await quit();
  set('DELETE FROM settings WHERE key = ?', `board.${b}.told`);
  boot();
  let k = news().length;
  await raise(b, '지시를 모르는 판의 말');
  let got = news().at(-1).text;
  expect('a board opened before this is told all of it once', `${news().length - k} ${got.includes(`beside the work folder: ${join(place, `b${b}`)} `)} ${got.includes('Work in stages')} ${got.endsWith('The message your reply answers:\n\n')}`, '1 true true true');
  expect('the card and the record have the person’s words only', `${(await view(b)).records.filter((r) => r.kind === 'raise').at(-1).text} | ${(await view(b)).log.filter((x) => x.me).at(-1).text.includes('[Royal]')}`, '지시를 모르는 판의 말 | false');
  await raise(b, '바로 다음 말');
  await again();
  await raise(b, '다시 켠 뒤의 말');
  expect('and not again, nor after a restart', news().length - k, 1);
  await quit();
  set('UPDATE boards SET name = ? WHERE id = ?', '새 이름', b);
  boot();
  k = news().length;
  await raise(b, '이름이 바뀐 뒤');
  got = news().at(-1).text;
  expect('a new name goes along alone', `${news().length - k} ${got.includes('Royal calls this session "판 · 새 이름".')} ${got.split('\n\n').length}`, '1 true 4');
  // A line put in other words since: an open board is told it whole, and nothing else.
  const tidy = started().told.split('\n').find((l) => l.startsWith('Of what else is in '));
  const key = createHash('sha1').update(tidy).digest('hex').slice(0, 12);
  await quit();
  const had = JSON.parse(setting(`board.${b}.told`));
  set('UPDATE settings SET value = ? WHERE key = ?', JSON.stringify({ ...had, lines: had.lines.map((l) => (l === key ? 'older words' : l)) }), `board.${b}.told`);
  boot();
  k = news().length;
  await raise(b, '문장이 바뀐 뒤');
  got = news().at(-1).text;
  expect('a line put in other words goes along whole, and alone', `${had.lines.includes(key)} ${news().length - k} ${got.includes(tidy)} ${got.split('\n\n').length}`, 'true 1 true 4');
  await quit();
  set("DELETE FROM settings WHERE key = 'iris.told'");
  boot();
  k = news().length;
  const irisDone = async () => !(await call('iris.state')).busy;
  await call('iris.send', { text: '/usage' });
  await until('the command answered', irisDone);
  expect('a command goes as it is', news().length - k, 0);
  await call('iris.send', { text: 'MD 다음 말' });
  await until('Iris answered', irisDone);
  expect('Iris is told too, with the message after it', `${news().length - k} ${news().at(-1).front} ${news().at(-1).text.includes('the front desk of Royal')}`, '1 true true');
  // The earlier session takes the board back: told too, with what it missed after.
  await call('boards.back', { id: a });
  k = news().length;
  await raise(a, '앞 세션으로 온 말');
  expect('the session before, back again: told, then what it missed', `${news().length - k} ${lines('given').at(-1).text.includes('The person brought this board back to you')} ${(await reportsOf(a)).at(-1).text.includes('Royal tells')}`, '1 true false');

  // 9. The end: what is no copy or package stays (tools/clean-check.mjs has the rest).
  writeFileSync(join(da, 'left.txt'), 'x');
  await call('boards.press', { id: a, button: 'fold' });
  expect('a board that ended keeps its folder', `${(await view(a)).folder.path} ${existsSync(join(da, 'left.txt'))}`, `~/.royal/boards/b${a} true`);
  await call('boards.archive', { id: a });
  await call('boards.remove', { id: a });
  expect('a board deleted: its folder stays, its setting goes', `${existsSync(join(da, 'left.txt'))} ${setting(`board.${a}.folder`)}`, 'true null');

  expect('no line of the record an earlier Royal does not know', (() => {
    db = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
    const kinds = db.prepare('SELECT DISTINCT kind FROM board_log ORDER BY kind').all().map((x) => x.kind).join(',');
    db.close();
    return kinds;
  })(), 'name,raise,report,task');
  expect('the real home folder was not touched', existsSync(join(process.env.HOME, '.royal')) === hadRoyal, true);
  expect('nothing else went wrong (core log)', log.split('\n').filter((l) => /folder:|Error/.test(l)).join(' | '), `[board ${g}] folder: ENOENT`);
} catch (err) {
  console.error('check failed:', err.message);
  failed++;
} finally {
  core.stdin.end();
  await wait(500);
  if (existsSync(join(other, 'shut'))) chmodSync(join(other, 'shut'), 0o700);
  rmSync(root, { recursive: true, force: true });
  console.log(failed ? `folder-check: ${failed} failed (${passed} passed)` : `folder-check: ok (${passed})`);
  process.exitCode = failed ? 1 : 0;
}
