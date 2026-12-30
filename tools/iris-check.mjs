// Checks the Iris conversation with the built core and a stand-in claude.
//   node tools/iris-check.mjs
// The stand-in speaks the agent's JSON lines, and for approvals and questions
// it starts Royal's own approval tool from the MCP config it was handed and
// calls it, as the agent would. Nothing goes over the network and no real
// agent runs.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FAKE_RUN, writeFakeClaude } from './fake-claude.mjs';

const require = createRequire(import.meta.url);
const electron = require('electron');
const root = mkdtempSync(join(tmpdir(), 'royal-iris-'));
const home = join(root, 'home');
const bin = join(root, 'bin');
const data = join(root, 'data');
const work = join(root, 'work');
const rec = join(root, 'rec');
for (const d of [home, bin, data, work, rec]) mkdirSync(d, { recursive: true });
// Claude Code's temp folder, where a background command's output goes (a watch's lines, 12-24).
const cctmp = join(root, 'cctmp');
mkdirSync(cctmp, { recursive: true });
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\nexport CLAUDE_CODE_TMPDIR="${cctmp}"\n`);
// Left in the data folder from before (data folder plan ③): a board that is
// gone left its conversation config; a file that is no board's is not touched.
writeFileSync(join(data, 'b77-mcp.json'), '{}');
writeFileSync(join(data, 'notes-mcp.json'), '{}');

// The stand-in agent.
writeFakeClaude(bin, rec);

let failed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};

// A stopped reply that does not end is waited for 0.8 s here (10 s in the app).
const core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, HOME: home, ROYAL_STOP_WAIT_MS: '800', ROYAL_TAIL_MS: '200' }, stdio: ['pipe', 'pipe', 'pipe'] });
let log = '';
core.stderr.on('data', (d) => (log += d));
const pending = new Map();
let nextId = 1;
const events = [];
const asks = [];
const boardEvents = [];
const boardAsks = [];
const boardOpened = [];
const boardRemoved = [];
const inbound = [];
const handoffEvents = [];
createInterface({ input: core.stdout }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.event === 'iris.inbound') inbound.push(m.params);
  if (m.event === 'handoff.changed') handoffEvents.push(m.params);
  if (m.event === 'iris.event') events.push(m.params);
  if (m.event === 'iris.ask') asks.push(m.params);
  if (m.event === 'board.event') boardEvents.push(m.params);
  if (m.event === 'board.ask') boardAsks.push(m.params);
  if (m.event === 'board.opened') boardOpened.push(m.params);
  if (m.event === 'board.removed') boardRemoved.push(m.params);
  if (m.event || !pending.has(m.id)) return;
  const { resolve, reject } = pending.get(m.id);
  pending.delete(m.id);
  m.error ? reject(new Error(m.error.message)) : resolve(m.result);
});
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    core.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
const until = async (what, cond, ms = 15000) => {
  const t = Date.now();
  while (!cond()) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const refused = async (label, method, params, want) => {
  try {
    await call(method, params);
    expect(label, 'accepted', want);
  } catch (e) {
    expect(label, e.message.includes(want), true);
  }
};
const dones = () => events.filter((e) => e.type === 'done').length;
const texts = () => events.filter((e) => e.type === 'text').map((e) => e.text);
// Each conversation the stand-in was started for (not the runs that only ask for the model list).
const starts = () => readFileSync(join(rec, 'starts'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((s) => !s.args.join(' ').includes('disableAllHooks'));
// The changes Royal asked of a running conversation (a stop, a model, an effort level).
const controls = () => (existsSync(join(rec, 'controls')) ? readFileSync(join(rec, 'controls'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const stops = () => events.filter((e) => e.type === 'done' && e.error === 'stopped').length;

const untilAsync = async (what, cond, ms = 15000) => {
  const t = Date.now();
  while (!(await cond())) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
// The agent's own tools that reach past the session (other sessions, the cloud, schedules).
const OUTSIDE = ['SendMessage', 'ListAgents', 'RemoteTrigger', 'Workflow', 'SendToProject', 'SendToProjectContext', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'PushNotification', 'DesignSync', 'EnterWorktree', 'ExitWorktree'];
const denied = (args) => {
  const i = args.indexOf('--disallowedTools');
  return i === -1 ? [] : args[i + 1].split(',');
};

try {
  await call('plugins.attach', { plugin: 'claude' });
  expect('at start, a gone board’s conversation config is removed, a file that is no board’s stays', `${existsSync(join(data, 'b77-mcp.json'))} ${existsSync(join(data, 'notes-mcp.json'))}`, 'false true');
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  // Chosen on the first-run screen: alpha. The agent also has beta and a connector.
  await call('ssot.choose', { kind: 'mcp', name: 'alpha', on: true });

  // The model window: Claude Code's own list (its /model menu), asked without a model run.
  {
    const w = await call('models.window');
    const menu = w.agents.find((a) => a.id === 'claude').menu;
    const row = (id) => menu.models.find((m) => m.id === id);
    expect('the moving names first, with the model they are now', `${row('opus')?.label} ${row('opus')?.fixed ?? false} ${row('opus')?.note}`, 'Opus 9 false 대부분의 코딩과 여러 단계 일 · 새 버전이 나오면 따라감');
    expect('fixed versions too, each with its own effort levels', `${row('test-opus-8')?.label} ${row('test-opus-8')?.fixed} ${row('test-opus-8')?.efforts.join(',')}`, 'Opus 8 true low,medium,high,max');
    expect('a version without effort levels takes none', row('test-haiku-7')?.efforts.length, 0);
    expect('the default row is one of the others, so it is left out', row('default'), undefined);
    const asked = readFileSync(join(rec, 'model-lists'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const aa = asked[0].args.join(' ');
    expect('asked with no MCP server, no connector, no hook, the person’s settings only, from home', `${aa.includes('--strict-mcp-config --mcp-config {"mcpServers":{}}')} ${aa.includes('--setting-sources user')} ${aa.includes('"disableAllHooks":true')} ${asked[0].cwd === realpathSync(home)}`, 'true true true true');
    await call('models.window');
    expect('asked once and kept', readFileSync(join(rec, 'model-lists'), 'utf8').trim().split('\n').length, 1);
    await refused('an effort level that version does not take', 'models.set', { work: 'important', agent: 'claude', model: 'test-opus-8', effort: 'xhigh' }, 'unknown effort level');
  }

  let st = await call('iris.state');
  expect('no work folder at first', st.folder, null);
  await refused('a message before a work folder is set', 'iris.send', { text: 'hello' }, 'no work folder');
  await refused('a folder that is not there', 'iris.folder', { folder: join(root, 'nope') }, 'not a folder');
  st = await call('iris.folder', { folder: work });
  expect('the work folder the person set', st.folder, realpathSync(work));
  // The login list never starts the agent's servers itself (a server's sign-in can ask for the password each start).
  const before = await call('logins.state');
  expect('login list before a board: servers not started, said so', `${existsSync(join(rec, 'mcp-lists'))} ${before.filter((r) => r.group === 'mcp').map((r) => `${r.name}:${r.state}:${r.note}`).join(' ')}`, 'false alpha:unknown:판을 열면 봅니다');

  await call('iris.send', { text: 'hello' });
  await until('the first reply', () => dones() === 1);
  expect('the reply, streamed then whole', events.map((e) => e.type).join(' '), 'started delta text done');
  expect('the reply text', texts()[0], 'echo: hello');
  st = await call('iris.state');
  expect('conversation kept, commands listed, not busy', `${st.session?.startsWith('sess-')} ${st.commands.join(',')} ${st.busy}`, 'true compact,usage,review false');
  const first = starts()[0];
  expect('started in the work folder', first.cwd, realpathSync(work));
  const args = first.args.join(' ');
  expect('JSON lines in and out, text as it comes', ['-p', '--input-format stream-json', '--output-format stream-json', '--verbose', '--include-partial-messages'].every((x) => args.includes(x)), true);
  expect('approvals go to Royal’s tool', args.includes('--permission-prompt-tool mcp__royal__ask') && args.includes('--mcp-config'), true);
  expect('the model for important work, without asking the agent again', `${args.includes('--model opus --effort high')} ${readFileSync(join(rec, 'model-lists'), 'utf8').trim().split('\n').length}`, 'true 1');
  expect('a new conversation is not resumed', args.includes('--resume'), false);
  // Iris is the front desk (PLAN 12-19, 12-21): none of the agent's own tools,
  // none of its MCP servers, Royal's board tools allowed without asking.
  expect('auto mode by default, the model taking it (12-21 user)', args.includes('--permission-mode auto'), true);
  const toolsAt = first.args.indexOf('--tools');
  expect('Iris has none of the agent’s own tools', toolsAt !== -1 && first.args[toolsAt + 1] === '', true);
  expect('Iris loads no MCP server but Royal’s, and no connector', `${first.args.includes('--strict-mcp-config')} ${first.connectors}`, 'true false');
  expect('Iris goes without the browser tools (Claude in Chrome)', first.args.includes('--chrome'), false);
  expect('Royal’s board tools and the map’s run without asking', first.args[first.args.indexOf('--allowedTools') + 1], 'mcp__royal__open_board,mcp__royal__decline_handoff,mcp__royal__boards,mcp__royal__board,mcp__royal__rename_board,mcp__royal__schedules,mcp__royal__propose_schedule,mcp__royal__answer_schedule,mcp__royal__map_find,mcp__royal__map_item');
  expect('so the agent’s servers are not listed for Iris', existsSync(join(rec, 'mcp-lists')), false);
  const deny = denied(first.args);
  expect('tools that reach past the session are left out', OUTSIDE.every((t) => deny.includes(t)), true);
  expect('messages from other sessions are refused', args.includes('--settings {"crossSessionInbound":"refuse"}'), true);
  // Told its name at start, so a folder's rule that asks for it (a session board) does not send it looking (12-21).
  const note = first.args[first.args.indexOf('--append-system-prompt') + 1] ?? '';
  expect('the session is told its name and that other-session tools are left out', `${note.includes('calls it "Iris"')} ${note.includes('left out on purpose')}`, 'true true');
  expect('and that it is the front desk: requests for work open a board', `${note.includes('front desk of Royal')} ${note.includes('open_board')}`, 'true true');
  expect('its approval tool also serves the board tools and the map’s', JSON.parse(readFileSync(join(data, 'iris-mcp.json'), 'utf8')).mcpServers.royal.env.ROYAL_TOOLS, 'open_board,decline_handoff,boards,board,rename_board,schedules,propose_schedule,answer_schedule,map_find,map_item');
  expect('the conversation is asked for its servers, and the window never gets that', events.some((e) => e.type === 'tools'), false);

  // A picture.
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108020000009077', 'hex').toString('base64');
  await call('iris.send', { text: '', images: [{ mediaType: 'image/png', data: png }] });
  await until('the reply to a picture', () => dones() === 2);
  expect('the picture reached the agent', texts().at(-1), `image image/png ${Buffer.from(png, 'base64').length}`);
  await refused('a picture of a kind the agent does not read', 'iris.send', { text: 'x', images: [{ mediaType: 'image/svg+xml', data: png }] }, 'bad image kind');
  await refused('an empty message', 'iris.send', { text: '  ' }, 'empty message');
  // /usage: the limits as numbers for a card (from the agent's report, not its text), the text with them.
  await call('iris.send', { text: '/usage' });
  await until('the usage answer', () => dones() === 3);
  const use = events.filter((e) => e.type === 'usage').at(-1);
  expect('/usage as rows for a card', use?.rows.map((r) => `${r.label} ${r.percent} ${r.resetsAt} ${r.warn}`).join(' | '), '이번 주 · 모든 모델 21 2026-12-27T06:00:00+00:00 false | 이번 주 · Fable 16 2026-12-27T06:00:00+00:00 false');
  expect('its text comes with it, not as a reply of its own', `${use?.text.startsWith('Current week')} ${texts().at(-1)?.startsWith('Current week')}`, 'true false');
  expect('one process for the whole conversation', new Set(starts().map((s) => s.pid)).size, 1);

  // Stopping a reply keeps the process (K-62: each start connects the MCP
  // servers again, and a sign-in can ask for a password each time): the agent
  // ends the reply, and the next message goes on in the same process.
  const session = (await call('iris.state')).session;
  const startsAtStop = starts().length;
  await call('iris.send', { text: 'SLOW' });
  await call('iris.stop');
  await until('the stopped reply to end', () => stops() === 1);
  st = await call('iris.state');
  expect('stopped: the process stays, not busy', `${st.running} ${st.busy}`, 'true false');
  expect('the stop was asked of the agent, its process not ended', `${controls().filter((c) => c.request.subtype === 'interrupt').length} ${starts().length - startsAtStop}`, '1 0');
  expect('said once on the screen', events.filter((e) => e.type === 'notice' && e.text.startsWith('멈췄습니다')).length, 1);
  await call('iris.send', { text: 'again' });
  await until('the reply after stopping', () => texts().at(-1) === 'echo: again');
  expect('the next message goes on in the same process', starts().length - startsAtStop, 0);
  // A reply that does not end when asked: its process ends after the wait, and
  // the next message resumes the same conversation (the way before K-62).
  await call('iris.send', { text: 'SLOWDEAF' });
  await call('iris.stop');
  await until('the reply that does not end to be ended', () => stops() === 2, 5000);
  st = await call('iris.state');
  expect('not ended by the agent: its process ends after the wait', `${st.running} ${st.busy}`, 'false false');
  await call('iris.send', { text: 'again2' });
  await until('the reply after the wait', () => texts().at(-1) === 'echo: again2');
  expect('then the next message resumes the conversation', `${starts().length - startsAtStop} ${starts().at(-1).args.join(' ').includes(`--resume ${session}`)}`, '1 true');

  // A new conversation is not resumed.
  st = await call('iris.reset');
  expect('a new conversation has no session yet', `${st.session} ${st.running}`, 'null false');
  await call('iris.send', { text: 'fresh' });
  await until('the reply in the new conversation', () => texts().at(-1) === 'echo: fresh');
  expect('the new conversation starts fresh', starts().at(-1).args.includes('--resume'), false);

  // A request for work: Iris opens a board for it with Royal's tool. The
  // board's session starts in the work folder with the request and begins
  // with a Preflop report; Iris's screen gets the board's news (the live board).
  const reports = (id) => boardEvents.filter((e) => e.id === id && e.ev.type === 'done').length;
  const news = () => events.filter((e) => e.type === 'board');
  const startsBefore = starts().length;
  await call('iris.send', { text: 'OPEN BOARD 디스크 경보 보기' });
  await until('Iris’s reply after opening a board', () => texts().at(-1)?.startsWith('Opened the board'));
  const opened = boardOpened.at(-1);
  // Named by Iris as it opens it (12-24): its name first, its number for the board tool only, its title.
  expect('a board opened by Iris, named, said so on the screen', `${opened?.by} ${texts().at(-1)}`, `iris Opened the board "BOARD 디스크" (board ${opened?.id}): BOARD 디스크 경보 보기. Its session starts with a Preflop report for the person.`);
  const bid = opened.id;
  await until('the board’s Preflop report', () => reports(bid) === 1);
  let b = (await call('boards.list')).find((x) => x.id === bid);
  expect('the report read: stage and importance, waiting for the person', `${b.state} ${b.stage} ${b.importance}`, 'mine Preflop High Card');
  await until('the board’s news on Iris’s screen', () => news().some((n) => n.id === bid && n.text.includes('Preflop')));
  expect('the news: which board, what it waits for', JSON.stringify(news().find((n) => n.id === bid && n.text.includes('Preflop'))), JSON.stringify({ type: 'board', id: bid, name: 'BOARD 디스크', title: 'BOARD 디스크 경보 보기', text: 'Preflop 보고 · 답을 기다립니다' }));
  expect('Royal’s server lists the board tools for Iris only, and the map’s', readFileSync(join(rec, 'tools'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.front).at(-1)?.tools.join(','), 'ask,open_board,decline_handoff,boards,board,rename_board,schedules,propose_schedule,answer_schedule,map_find,map_item');
  const bs = starts().slice(startsBefore).find((x) => !x.args.includes('--tools'));
  const bnote = bs.args[bs.args.indexOf('--append-system-prompt') + 1] ?? '';
  expect('its own conversation in the work folder, named, told the way of working', `${bs.cwd === realpathSync(work)} ${bnote.includes('calls it "판 · BOARD 디스크"')} ${bnote.includes('[Stage · Importance]')} ${bnote.includes('One Pair')}`, 'true true true true');
  expect('a board opens with a Preflop plan and waits for the person', bnote.includes('Open with a Preflop report and wait for the person'), true);
  expect('its own approval channel', bs.args[bs.args.indexOf('--mcp-config') + 1].endsWith(`b${bid}-mcp.json`), true);
  expect('a board runs in auto mode too', bs.args.join(' ').includes('--permission-mode auto'), true);
  // A board does the work: the agent's tools and the chosen servers.
  const bdeny = denied(bs.args);
  expect('the chosen server loads on a board, the one not chosen is left out', `${bdeny.includes('mcp__alpha')} ${bdeny.includes('mcp__beta')}`, 'false true');
  expect('Royal’s own approval tool is never left out', bdeny.some((t) => t.startsWith('mcp__royal')), false);
  expect('no connector chosen: the agent fetches none', `${bs.connectors} ${bdeny.some((t) => t.startsWith('mcp__claude_ai'))}`, 'false false');
  expect('something chosen: the agent’s servers are not all skipped', bs.args.includes('--strict-mcp-config'), false);
  // The browser tools (12-23 user: Claude in Royal must be able to use Chrome):
  // the agent's own server, not the folder's, so never left out.
  expect('a board has the browser tools, never left out', `${bs.args.includes('--chrome')} ${bdeny.some((t) => t.includes('chrome'))}`, 'true false');
  expect('the browser is not taken for a server that turned up unchosen', boardEvents.some((e) => e.id === bid && e.ev.type === 'notice' && e.ev.text.includes('chrome')), false);
  // The map (J-108): a board has Royal's two read-only map tools, allowed without
  // asking, and still the agent's own tools (it is no front desk).
  const bmcp = JSON.parse(readFileSync(bs.args[bs.args.indexOf('--mcp-config') + 1], 'utf8')).mcpServers.royal.env.ROYAL_TOOLS;
  expect('a board has the map’s tools, allowed without asking, and its own tools', `${bmcp} ${bs.args[bs.args.indexOf('--allowedTools') + 1]} ${bs.args.includes('--tools')}`, 'map_find,map_item,name_board,take_over_note,board_record,hand_to_iris mcp__royal__map_find,mcp__royal__map_item,mcp__royal__name_board,mcp__royal__take_over_note,mcp__royal__board_record,mcp__royal__hand_to_iris false');
  // Named by Iris as it opened (12-24): not asked to name itself.
  expect('a board Iris named is not asked to name itself', bnote.includes('had no name when this session started'), false);
  expect('a board is told to find what is in its folders in the files, and to ask the map for what reaches it from outside or when it does not know which repo to look in', ['find what is inside the folders you work in by reading their files', "ask Royal's map for that (map_find, then map_item), and also when you do not know which repo to look in", 'Then confirm in the files'].every((w) => bnote.includes(w)), true);
  expect('no line tells it to ask the map first any more', /map first|before searching files/.test(bnote), false);
  expect('what it will change is still looked up in the map, always', `${bnote.includes('What you are about to change is always looked up in the map')} ${bnote.includes("look up in Royal's map each thing it will change")}`, 'true true');
  expect(
    'a board is told, for a change, to read the map before the plan and name what may be affected',
    `${bnote.includes('When the work changes something (code, settings, infrastructure or other resources)')} ${bnote.includes('Reading the map is not starting the work.')} ${bnote.includes('Give that report an analysis row labelled "영향받을 수 있는 곳"')} ${bnote.includes('that does not mean nothing is affected')}`,
    'true true true true',
  );
  expect('the agent’s servers listed once for the folder', readFileSync(join(rec, 'mcp-lists'), 'utf8').trim().split('\n').join(), realpathSync(work));
  const after = await call('logins.state');
  expect('the login list reads the servers as the board reported them', after.filter((r) => r.group === 'mcp').map((r) => `${r.name}:${r.state}`).join(' '), 'alpha:ok');

  // Iris reads the live board.
  await call('iris.send', { text: 'STATUS' });
  await until('the live board', () => texts().at(-1)?.startsWith('"BOARD 디스크"'));
  const board = texts().at(-1);
  // By its name, its number for the board tool only, then its title (12-24).
  expect('each board: its name, where it stands and what it waits for', board.split('\n')[0].replace(/changed \d\d:\d\d$/, 'changed HH:MM'), `"BOARD 디스크" (board ${bid}): BOARD 디스크 경보 보기 · waits for the person's answer to its report · Preflop · High Card · changed HH:MM`);
  expect('with the first line of its last report', board.split('\n')[1], '  last report: [Preflop · High Card] 이해한 일: 시험 요청입니다. 기획: 상태를 보고 답합니다.');
  await call('iris.send', { text: `DETAIL ${bid}` });
  await until('one board in full', () => texts().at(-1)?.includes('Request:'));
  expect('one board: its request and its reports', `${texts().at(-1).includes('Request:\nBOARD 디스크 경보 보기')} ${texts().at(-1).includes('Report at')}`, 'true true');
  // The board tool's line on Iris's screen names the board by its name, not its number (12-24).
  expect('the board tool’s line says the board’s name, not its number', events.filter((e) => e.type === 'tool' && e.name === 'mcp__royal__board').at(-1)?.summary, 'BOARD 디스크');
  // Iris renames a board when the person asks: its row on Iris's screen changes in place.
  await call('iris.send', { text: `RENAME ${bid} 디스크 경보` });
  await until('Iris’s answer to the rename', () => texts().at(-1)?.startsWith('rename: '));
  expect('renamed by Iris, said so', texts().at(-1), `rename: The board (board ${bid}) is now called "디스크 경보".`);
  expect('the rename is news that changes the row in place', JSON.stringify(news().filter((n) => n.id === bid).at(-1)), JSON.stringify({ type: 'board', id: bid, name: '디스크 경보', title: 'BOARD 디스크 경보 보기', text: '', rename: true }));
  expect('the board is called so now', (await call('boards.view', { id: bid })).name, '디스크 경보');
  await call('iris.send', { text: 'DETAIL 999' });
  await until('a board that is not there', () => texts().at(-1)?.includes('no board 999'));
  expect('a board that is not there: said so, nothing opened', (await call('boards.list')).length, 1);
  // Iris answers a short question from the map itself (J-108) and opens a board for more;
  // its map questions are counted.
  await call('iris.send', { text: 'MAPFIND ledger' });
  await until('Iris’s answer from the map', () => texts().at(-1)?.startsWith('map: '));
  expect('Iris’s map questions counted', JSON.stringify((await call('iris.state')).mapAsked), '{"asked":1,"empty":1}');
  const inote = first.args[first.args.indexOf('--append-system-prompt') + 1] ?? '';
  expect('Iris is told the map answers a short question, a board the rest', `${inote.includes("Royal's map (map_find, then map_item)")} ${inote.includes('open a board for it')}`, 'true true');

  // The card a report closes with (the mockup's analysis and options), its words without the header and the block.
  let v = await call('boards.view', { id: bid });
  expect('the card: analysis rows and options, the recommended first', `${v.card?.analysis.length} ${v.card?.options.map((o) => o[0]).join(' / ')}`, '4 이해한 대로 Flop으로 간다 / 범위를 줄여 다시 정한다');
  expect('the report’s own words without the header and the block', v.words, '이해한 일: 시험 요청입니다. 기획: 상태를 보고 답합니다.');
  // A command the person runs comes whole, never cut (12-21 user: a cut command could not be run).
  expect('the card’s command to run, whole', JSON.stringify(v.card?.run), JSON.stringify([['노드 상태 보기', FAKE_RUN]]));
  expect('a board is told to hand commands over whole, never shortened', `${bnote.includes('- run: each command the person is to run themselves')} ${bnote.includes('Never shorten a command, a path, an address or a name')}`, 'true true');
  // The steps of a large board (J-159, tools/steps-check.mjs has what Royal does with them).
  expect(
    'a board is told: what goes in steps, that a Call settles their list, one at a time, and how an option starts the next',
    `${bnote.includes('Work with several parts, each put in place on its own')} ${bnote.includes('while no such line has come the board has no steps, so give the list again')} ${bnote.includes('do not start it in the same reply')} ${bnote.includes('["what the next step does", "why", "next step"]')} ${bnote.includes('[["the step, in a few words", "what shows that it is over"], ...]')} ${bnote.includes('[Turn · High Card · 스텝 3/8]')}`,
    'true true true true true true',
  );
  // 12-24 (planning A · B · C, user 14:44 · 14:47 · 15:03): River is the check after the real change, a
  // rehearsal stays at Turn; all the person does by hand is copyable, a web step as its command.
  expect(
    'a board is told: River after the real change, a rehearsal stays at Turn, where the work lands, ask before the real change',
    `${bnote.includes('River is only the check after the real change is in place')} ${bnote.includes('stays at Turn, and so does what the person does to get ready')} ${bnote.includes('where the work finally lands')} ${bnote.includes('look at the importance again for the real change, and ask before you make it')} ${bnote.includes('No option goes back to Preflop')}`,
    'true true true true true',
  );
  expect(
    'a board is told: everything done by hand goes in run, whole, a web step as its command with a check',
    `${bnote.includes('everything else they are to do by hand: a value to enter, a piece of text to put in or change')} ${bnote.includes('as the command that does it when there is one (for example gh pr merge with its number), with a command that checks it after')}`,
    'true true',
  );
  // 12-24 (user: "watch 돌려놓고 있다가 머지되면 이제 알아서"): a wait is a watch that ends by itself.
  expect(
    'a board is told to wait with a watch that ends by itself, a line per check, a give-up time, never its own process',
    `${bnote.includes('wait with a watch, as Claude Code does')} ${bnote.includes('ends the moment it holds')} ${bnote.includes('Royal shows the last one on the card')} ${bnote.includes('Give it a give-up time that fits the wait')} ${bnote.includes('Never wait for a process your own session started')}`,
    'true true true true true',
  );
  expect('its session by the start of its id, its importance with what it means', `${/^sess-\d+$/.test(v.session ?? '') || v.session?.length === 8} ${v.meaning?.startsWith('A light piece of work')}`, 'true true');
  await refused('a Call with an option the card does not have', 'boards.press', { id: bid, button: 'call', pick: 9 }, 'no such option');
  await refused('a Call with an empty plan of the person’s own', 'boards.press', { id: bid, button: 'call', pick: 'own', text: ' ' }, 'empty plan');
  // Call with the recommended option goes on; at Showdown a Call ends the board, and the record stays.
  await call('boards.press', { id: bid, button: 'call', pick: 1 });
  await until('the report after Call', () => reports(bid) === 2);
  b = (await call('boards.list')).find((x) => x.id === bid);
  expect('after Call: the next report and stage', `${b.state} ${b.stage}`, 'mine Showdown');
  v = await call('boards.view', { id: bid });
  expect('the Call named the option picked', v.card?.analysis.find((r) => r[0] === '받은 말')?.[1], 'Call: 1. 이해한 대로 Flop으로 간다');
  await call('boards.press', { id: bid, button: 'call' });
  const view = await call('boards.view', { id: bid });
  expect('Call at Showdown ends the board, its record kept', `${view.state} ${view.records.map((r) => r.kind).join(',')}`, 'done task,report,button,report,button');
  expect('the approval channel goes with it', existsSync(join(data, `b${bid}-mcp.json`)), false);
  await refused('an ended board takes nothing more', 'boards.raise', { id: bid, text: 'more' }, 'the board has ended');
  // Today's briefing reads what the boards reported: each report by its stage and the end, newest first.
  const reported = await call('boards.news', {});
  expect('the briefing’s 받은 보고: reports by stage and the end, newest first', reported.filter((n) => n.id === bid).map((n) => n.text).join(' / '), '끝남 / Showdown 보고 / Preflop 보고');
  expect('a time after them reads none', (await call('boards.news', { since: new Date(Date.now() + 60_000).toISOString() })).length, 0);

  // An approval on a board: asked on Royal's screen, allowed, then denied. Iris's screen says the board waits.
  const bevents = (id) => boardEvents.filter((e) => e.id === id).map((e) => e.ev);
  const btext = (id) => bevents(id).filter((e) => e.type === 'text').at(-1)?.text;
  const t = await call('boards.open', { task: 'TOUCH' });
  await until('the approval request', () => boardAsks.length === 1);
  expect('what is asked', `${boardAsks[0].id} ${boardAsks[0].ask.kind} ${boardAsks[0].ask.tool} ${boardAsks[0].ask.summary}`, `${t.id} permission Bash touch x`);
  expect('the request waits on the board', (await call('boards.view', { id: t.id })).asks.length, 1);
  await until('Iris says the board waits for an approval', () => news().some((n) => n.id === t.id && n.text === '허락을 기다립니다 · Bash'));
  expect('a board’s server serves the approval tool, its own naming and hand-off and the map’s, no board tools', readFileSync(join(rec, 'tools'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => !x.front).at(-1)?.tools.join(','), 'ask,name_board,hand_to_iris,take_over_note,board_record,map_find,map_item');
  // A board the person opened has no name: told so, and Royal's message asks for one; its session names it first (12-24).
  const tstart = starts().find((x) => x.args.includes('--mcp-config') && x.args[x.args.indexOf('--mcp-config') + 1].endsWith(`b${t.id}-mcp.json`));
  expect('a board the person opened is asked to name itself first', (tstart?.args[tstart.args.indexOf('--append-system-prompt') + 1] ?? '').includes('had no name when this session started'), true);
  const named = () => readFileSync(join(rec, 'named'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  expect('its session named it before the work', `${(await call('boards.view', { id: t.id })).name} ${named().at(-1)?.text}`, `TOUCH This board is now called "TOUCH". Royal calls this session "판 · TOUCH" from now on: where the folder's instructions keep this session's name (a session board, for one), use that name.`);
  // The line Royal ends a message with while the board has no name (12-24 16:20):
  // the session reads it, the window shows the person's words only.
  const saidOf = (pid) => readFileSync(join(rec, 'said'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => x.pid === pid);
  const ASKED = '\n\n[Royal] This board has no name yet: before anything else in this reply, name it with name_board (';
  expect('its request went with Royal’s line asking for a name', saidOf(tstart.pid)[0]?.text.startsWith(`TOUCH${ASKED}`), true);
  expect('the window shows the request without it', (await call('boards.view', { id: t.id })).log.find((e) => e.me)?.text, 'TOUCH');
  await call('boards.answer', { id: t.id, ask: boardAsks[0].ask.id, allow: true });
  await until('the reply after allowing', () => reports(t.id) === 1);
  expect('allowed: the call ran as asked', btext(t.id), 'done');
  await call('boards.raise', { id: t.id, text: 'TOUCH' });
  await until('the second approval request', () => boardAsks.length === 2);
  expect('named: the next message asks no more', saidOf(tstart.pid).at(-1)?.text.includes('[Royal]'), false);
  await call('boards.answer', { id: t.id, ask: boardAsks[1].ask.id, allow: false });
  await until('the reply after denying', () => reports(t.id) === 2);
  expect('denied: the call did not run', btext(t.id), 'denied');
  await refused('an answer to a question already answered', 'boards.answer', { id: t.id, ask: boardAsks[1].ask.id, allow: true }, 'no such question');
  // The agent's own question, answered by choosing.
  await call('boards.raise', { id: t.id, text: 'ASK' });
  await until('the question', () => boardAsks.length === 3);
  expect('a question with its options', `${boardAsks[2].ask.kind} ${boardAsks[2].ask.questions[0].options.map((o) => o.label).join('/')}`, 'question Red/Blue');
  await until('Iris says the board waits for an answer', () => news().some((n) => n.id === t.id && n.text === '질문에 답을 기다립니다'));
  await call('boards.answer', { id: t.id, ask: boardAsks[2].ask.id, allow: true, answers: { 'Color?': 'Blue' } });
  await until('the reply after the answer', () => reports(t.id) === 3);
  expect('the answer reached the agent', btext(t.id), 'Blue');
  // A board's session names its board once, while it has none; the program keeps that (12-24).
  await call('boards.raise', { id: t.id, text: 'NAMEAGAIN 다른 이름' });
  await until('the reply to naming again', () => reports(t.id) === 4);
  expect('named already: its session cannot change the name', `${btext(t.id)} ${(await call('boards.view', { id: t.id })).name}`, 'name again: This board is called "TOUCH" already, and only the person renames it. TOUCH');
  // The person has Iris rename it (J-121: not on its card); its session still cannot.
  const renameTo = async (name) => {
    const n = dones();
    await call('iris.send', { text: `RENAME ${t.id} ${JSON.stringify(name)}` });
    await until('Iris’s answer to the rename', () => dones() > n);
    return texts().at(-1);
  };
  const nameNow = async () => (await call('boards.view', { id: t.id })).name;
  await renameTo('  사람이   지은 이름 ');
  expect('renamed at the person’s word: spaces at the ends off, a run of them one', await nameNow(), '사람이 지은 이름');
  await refused('a card has no way to rename', 'boards.rename', { id: t.id, name: '카드 이름' }, 'unknown method');
  await call('boards.raise', { id: t.id, text: 'NAMEAGAIN 판이 지은 이름' });
  await until('the reply to naming after the person', () => reports(t.id) === 5);
  expect('the person’s name stays: the session cannot change it', `${btext(t.id).startsWith('name again: This board is called "사람이 지은 이름" already')} ${(await call('boards.view', { id: t.id })).name}`, 'true 사람이 지은 이름');
  // Royal takes a name by its shape only, and says why it does not (names.ts).
  for (const [label, name, why] of [
    ['a line break', '둘째\n줄', 'hidden'],
    ['an invisible letter', '보이지\u200b않음', 'hidden'],
    ['a direction mark', '방향\u202e표시', 'hidden'],
    ['too long', '스물한 글자가 넘는 아주 긴 판 이름입니다', 'long'],
    ['one letter', '판', 'short'],
    ['spaces only', '   ', 'empty'],
    ['a long dash', '긴\u2014줄표', 'dash'],
    ['a number', '17', 'number'],
    ['판 and a number', '판 17', 'number'],
    ['not words', 17, 'empty'],
  ]) expect(`a name with ${label} is refused, and why`, (await renameTo(name)).startsWith(`rename: bad name (${why})`), true);
  expect('a name refused changes nothing', (await call('boards.view', { id: t.id })).name, '사람이 지은 이름');
  await renameTo('스무 글자 꽉 채운 이름입니다요 네요');
  expect('twenty letters are a name', await nameNow(), '스무 글자 꽉 채운 이름입니다요 네요');
  // One name for one board on the lists, case and spaces aside; the archive may share it.
  expect('the name of another board on the lists is refused', (await renameTo('디스크  경보')).startsWith('rename: bad name (taken)'), true);
  await call('boards.archive', { id: bid });
  await renameTo('디스크 경보');
  expect('the name of a board in the archive is free', await nameNow(), '디스크 경보');
  await refused('out of the archive not while a board on the lists has its name', 'boards.unarchive', { id: bid }, 'bad name (taken)');
  await renameTo('TOUCH 다시');
  expect('out of the archive once its name is free', (await call('boards.unarchive', { id: bid })).archivedAt, null);

  await call('boards.press', { id: t.id, button: 'fold' });

  // A board that answered and named nothing (12-24 16:20; board 13 did so in a
  // long conversation): Royal's next message asks again, and none once named.
  const nn = await call('boards.open', { task: 'NONAME 이름 없이 간 판' });
  await until('the reply that names nothing', () => reports(nn.id) === 1);
  expect('it answered with no name', (await call('boards.view', { id: nn.id })).name, null);
  await call('boards.raise', { id: nn.id, text: '두 번째 말' });
  await until('the reply to the next message', () => reports(nn.id) === 2);
  const nstart = starts().find((x) => x.args.includes('--mcp-config') && x.args[x.args.indexOf('--mcp-config') + 1].endsWith(`b${nn.id}-mcp.json`));
  expect('each message asked while it had none, and the next reply named it', `${saidOf(nstart.pid).map((x) => x.text.includes(ASKED)).join(' ')} ${(await call('boards.view', { id: nn.id })).name}`, 'true true 두 번째');
  await call('boards.raise', { id: nn.id, text: '세 번째 말' });
  await until('the reply after it was named', () => reports(nn.id) === 3);
  expect('named: Royal asks no more', saidOf(nstart.pid).at(-1)?.text, 'Raise: 세 번째 말');
  expect('the window shows the person’s words only', (await call('boards.view', { id: nn.id })).log.filter((e) => e.me).map((e) => e.text).join(' / '), 'NONAME 이름 없이 간 판 / Raise: 두 번째 말 / Raise: 세 번째 말');
  await call('boards.press', { id: nn.id, button: 'fold' });

  // A server neither chosen nor seen before turns up in a board's conversation:
  // its screen says so, the process ends after the reply, and the next message
  // goes on with the same conversation with that server left out.
  writeFileSync(join(rec, 'gamma'), '');
  const g = await call('boards.open', { task: 'with gamma' });
  await until('the reply with gamma there', () => btext(g.id) === 'echo: with gamma');
  expect('the board’s screen says which server is left out', bevents(g.id).some((e) => e.type === 'notice' && e.text.includes('gamma')), true);
  await untilAsync('the board to wait for the person', async () => (await call('boards.view', { id: g.id })).state === 'mine');
  await new Promise((r) => setTimeout(r, 300));
  const gStart = starts().find((x) => x.args[x.args.indexOf('--mcp-config') + 1].endsWith(`b${g.id}-mcp.json`));
  const gammaStarts = starts().length;
  await call('boards.raise', { id: g.id, text: 'after gamma' });
  await until('the reply after gamma', () => btext(g.id) === 'echo: Raise: after gamma');
  const afterGamma = starts().at(-1).args;
  expect('the next start leaves gamma out and goes on with the conversation', `${starts().length - gammaStarts} ${denied(afterGamma).includes('mcp__gamma')} ${afterGamma.join(' ').includes(`--resume sess-${gStart.pid}`)}`, '1 true true');
  expect('the browser stays on that start, named in no notice', `${afterGamma.includes('--chrome')} ${denied(afterGamma).some((t) => t.includes('chrome'))} ${bevents(g.id).some((e) => e.type === 'notice' && e.text.includes('chrome'))}`, 'true false false');
  await call('boards.raise', { id: g.id, text: 'once more' });
  await until('the reply once more', () => btext(g.id) === 'echo: Raise: once more');
  expect('no second restart once gamma is left out', starts().length - gammaStarts, 1);
  // A Raise with a picture (12-21: the card's box takes pictures like the Iris window's): the
  // picture reaches the board's session, and the board's record says how many went.
  await untilAsync('the board to wait again', async () => (await call('boards.view', { id: g.id })).state === 'mine');
  await call('boards.raise', { id: g.id, text: '', images: [{ mediaType: 'image/png', data: png }] });
  await until('the picture on the board', () => btext(g.id) === `image image/png ${Buffer.from(png, 'base64').length}`);
  expect('a Raise with a picture: on record with how many', (await call('boards.view', { id: g.id })).raised?.text, '사진 1장');
  await refused('a Raise with no words and no picture', 'boards.raise', { id: g.id, text: ' ' }, 'empty message');
  // The board's agent asks the map (J-108; this map is not made yet, so its answers hold
  // nothing): the answer as the map words it, each question one line of the board's
  // record, counted, and not drawn on the card as the person's words.
  await untilAsync('the board to wait for the map question', async () => (await call('boards.view', { id: g.id })).state === 'mine');
  await call('boards.raise', { id: g.id, text: 'MAPFIND payments' });
  await until('the map’s answer on the board', () => (btext(g.id) ?? '').startsWith('map: '));
  await untilAsync('the board to wait again after the map', async () => (await call('boards.view', { id: g.id })).state === 'mine');
  await call('boards.raise', { id: g.id, text: 'MAPITEM 999' });
  await until('the map’s answer for an item it does not hold', () => /^map: No item #999/.test(btext(g.id) ?? ''));
  const mv = await call('boards.view', { id: g.id });
  expect('the board’s map questions counted, both answers empty, none drawn as the person’s words', `${JSON.stringify(mv.mapAsked)} ${mv.records.some((r) => r.kind === 'map')}`, '{"asked":2,"empty":2} false');
  const mapRow = bevents(g.id).find((e) => e.type === 'tool' && e.name === 'mcp__royal__map_find');
  const itemRow = bevents(g.id).find((e) => e.type === 'tool' && e.name === 'mcp__royal__map_item');
  expect('the tool lines say what was asked: the name, the map item (not a board)', `${mapRow?.summary} / ${itemRow?.summary}`, 'payments / 항목 #999');
  expect('a board’s server lists its own naming and hand-off and the map’s tools only', readFileSync(join(rec, 'tools'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => !t.front).at(-1)?.tools.join(','), 'ask,name_board,hand_to_iris,take_over_note,board_record,map_find,map_item');
  // A change proposed with what may be affected (12-23): the map first, then the
  // report's row; a file change is counted when it went through; none of it is
  // drawn on the card as the person's words.
  await untilAsync('the board to wait before the change', async () => (await call('boards.view', { id: g.id })).state === 'mine');
  await call('boards.raise', { id: g.id, text: 'IMPACT' });
  await until('the report that names what may be affected', () => (btext(g.id) ?? '').includes('(IMPACT)'));
  await untilAsync('the board to wait after the change report', async () => (await call('boards.view', { id: g.id })).state === 'mine');
  await call('boards.raise', { id: g.id, text: 'EDITFAIL a.txt' });
  await until('the change that did not go through', () => btext(g.id) === 'edit failed');
  await untilAsync('the board to wait after the failed change', async () => (await call('boards.view', { id: g.id })).state === 'mine');
  await call('boards.raise', { id: g.id, text: 'EDIT notes.txt' });
  await until('the change that went through', () => btext(g.id) === 'edited');
  const tv = await call('boards.view', { id: g.id });
  expect(
    'counted: one report names what may be affected, after three map questions; one file changed (the failed one not), none drawn on the card',
    `${JSON.stringify(tv.track)} ${tv.records.some((r) => r.kind === 'edit' || r.kind === 'map')}`,
    '{"impactReports":1,"mapBeforeImpact":3,"edits":1} false',
  );
  const editRow = bevents(g.id).find((e) => e.type === 'tool' && e.name === 'Edit');
  expect('the agent’s plugin marks its file tools, not the map’s', `${editRow?.edits} ${mapRow?.edits ?? false}`, 'true false');
  rmSync(join(rec, 'gamma'));
  await call('boards.press', { id: g.id, button: 'fold' });

  // Check is later; a Raise goes as written; Fold ends it. The model pick of the moment is used.
  await call('models.set', { work: 'important', agent: 'claude', model: 'test-opus-8', effort: 'max' });
  const c = await call('boards.open', { task: 'BOARD 두 번째' });
  await until('the second board report', () => reports(c.id) === 1);
  expect('a fixed version picked: the board runs with it', starts().at(-1).args.join(' ').includes('--model test-opus-8 --effort max'), true);
  await call('boards.press', { id: c.id, button: 'check', note: '다른 판이 끝나면' });
  v = await call('boards.view', { id: c.id });
  expect('Check: later, with when to look again', `${v.state} ${v.note}`, 'later 다른 판이 끝나면');
  await call('boards.raise', { id: c.id, text: '범위를 줄여서' });
  await until('the reply to a Raise', () => reports(c.id) === 2);
  expect('a Raise goes as written, with the stage, then waits for the person', `${btext(c.id)} ${(await call('boards.view', { id: c.id })).state}`, 'echo: Raise · Preflop: 범위를 줄여서 mine');
  await call('boards.press', { id: c.id, button: 'call', pick: 'own', text: '내 안으로 간다' });
  await until('the report after a Call with the person’s own plan', () => reports(c.id) === 3);
  expect('a Call with the person’s own plan sends it', (await call('boards.view', { id: c.id })).card?.analysis.find((r) => r[0] === '받은 말')?.[1], 'Call: 내 안으로 간다');
  await call('boards.press', { id: c.id, button: 'fold', note: '이번에는 안 함' });
  v = await call('boards.view', { id: c.id });
  expect('Fold ends it, with the reason', `${v.state} ${v.note}`, 'folded 이번에는 안 함');
  await refused('a button Royal does not have', 'boards.press', { id: c.id, button: 'allin' }, 'bad button');

  // Asked each time, when the person chooses so in the model window; and a model that does not take auto mode is asked each time too.
  expect('the model window says the approval mode', (await call('models.window')).permissionMode, 'auto');
  await refused('an approval mode Royal does not have', 'models.permission', { mode: 'yolo' }, 'bad permission mode');
  await call('models.permission', { mode: 'manual' });
  const m1 = await call('boards.open', { task: 'BOARD 매번 묻기' });
  await until('the report asked each time', () => reports(m1.id) === 1);
  expect('asked each time: no mode given (a -p run starts in Manual)', starts().at(-1).args.includes('--permission-mode'), false);
  await call('models.permission', { mode: 'auto' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'test-haiku-7', effort: '' });
  const m2 = await call('boards.open', { task: 'BOARD 자동 안 받는 모델' });
  await until('the report with a model that does not take auto mode', () => reports(m2.id) === 1);
  expect('a model that does not take auto mode: no mode given', `${starts().at(-1).args.join(' ').includes('--model test-haiku-7')} ${starts().at(-1).args.includes('--permission-mode')}`, 'true false');
  await call('models.set', { work: 'important', agent: 'claude', model: 'test-opus-8', effort: 'max' });
  for (const x of [m1, m2]) await call('boards.press', { id: x.id, button: 'fold' });

  // A conversation's own model (the chip, 12-21 user): Iris keeps her own pick,
  // apart from the first-run picks; a board opened after starts with it and
  // keeps it; a board's own pick holds from its next reply, its conversation going on.
  const firstRun = JSON.stringify((await call('models.window')).picks.important);
  await refused('an effort level the model does not take', 'iris.pick', { model: 'test-opus-8', effort: 'xhigh' }, 'unknown effort level');
  const ip = await call('iris.pick', { model: 'opus', effort: 'low' });
  expect('Iris’s own pick; the first-run pick stays', `${ip.pick?.model} ${ip.pick?.effort} ${JSON.stringify((await call('models.window')).picks.important) === firstRun}`, 'opus low true');
  const startsAtPick = starts().length;
  await call('iris.send', { text: 'picked' });
  await until('Iris’s reply after the pick', () => texts().at(-1) === 'echo: picked');
  const asked = (n) => controls().slice(-n).map((x) => JSON.stringify(x.request)).join(' ');
  expect('Iris’s pick goes on her running process, not a new one', `${starts().length - startsAtPick} ${asked(2)}`, '0 {"subtype":"set_model","model":"opus"} {"subtype":"apply_flag_settings","settings":{"effortLevel":"low"}}');
  const pb = await call('boards.open', { task: 'BOARD 고른 모델' });
  await until('the report on Iris’s pick', () => reports(pb.id) === 1);
  expect('a new board starts with Iris’s pick and keeps it', `${starts().at(-1).args.join(' ').includes('--model opus --effort low')} ${(await call('boards.view', { id: pb.id })).pick?.effort}`, 'true low');
  const bp = await call('boards.pick', { id: pb.id, model: 'opus', effort: 'high' });
  expect('the board’s own pick, Iris’s stays', `${bp.pick?.effort} ${(await call('iris.state')).pick?.effort}`, 'high low');
  const startsAtBoardPick = starts().length;
  await call('boards.raise', { id: pb.id, text: '다시' });
  await until('the reply on the board’s pick', () => reports(pb.id) === 2);
  expect('the board’s pick goes on its running process, not a new one', `${starts().length - startsAtBoardPick} ${asked(2)}`, '0 {"subtype":"set_model","model":"opus"} {"subtype":"apply_flag_settings","settings":{"effortLevel":"high"}}');
  await call('boards.press', { id: pb.id, button: 'fold' });
  await refused('an ended board’s model is not changed', 'boards.pick', { id: pb.id, effort: 'low' }, 'the board has ended');

  // A board's stop keeps its session too (K-62): the board waits for the
  // person once the reply has ended, and the stopped reply is no report.
  const s1 = await call('boards.open', { task: 'BOARD 멈춤' });
  await until('the report to stop after', () => reports(s1.id) === 1);
  const startsAtBoardStop = starts().length;
  await call('boards.raise', { id: s1.id, text: 'SLOW' });
  await call('boards.stop', { id: s1.id });
  await untilAsync('the stopped board to wait for the person', async () => (await call('boards.view', { id: s1.id })).state === 'mine');
  const sv = await call('boards.view', { id: s1.id });
  expect('a stopped board: no report from the stopped reply, the person’s turn', `${sv.records.filter((r) => r.kind === 'report').length} ${sv.state}`, '1 mine');
  await call('boards.raise', { id: s1.id, text: '이어서' });
  await until('the reply after the board’s stop', () => reports(s1.id) === 3);
  expect('the next Raise goes on in the same process', starts().length - startsAtBoardStop, 0);
  await call('boards.press', { id: s1.id, button: 'fold' });

  // J-93 (12-22 user: "독립 뭐 검사? 그거 하는동안 기다려야하는데 … 이건 사실 아직
  // 나한테 턴이 안온거잖아?"): a reply that ends with work running in the
  // background leaves the board working, the work shown; when that work ends,
  // the session's own turn makes the report, and only then is it the person's.
  const w1 = await call('boards.open', { task: 'BOARD BGWAIT 2' });
  await until('the reply that leaves work in the background', () => reports(w1.id) === 1);
  let wv = await call('boards.view', { id: w1.id });
  expect('background work: the board keeps working, the work and its start shown', `${wv.state} ${wv.bg.map((x) => x.what).join(',')} ${!!wv.bg[0]?.since} ${wv.replying}`, 'going 독립 검토 true false');
  await until('the session’s own turn after the work', () => reports(w1.id) === 2);
  wv = await call('boards.view', { id: w1.id });
  expect('its own turn makes the report, then it is the person’s turn', `${wv.state} ${wv.bg.length} ${wv.words.includes('OWN-AFTER-WORK')} ${wv.records.filter((r) => r.kind === 'report').length}`, 'mine 0 true 2');
  await call('boards.press', { id: w1.id, button: 'fold' });

  // 멈춤 ends the background work too (12-22 user: 멈추면 뒤에서 도는 것도), the
  // session staying: the turn it then starts itself (the notice that its work
  // ended) is stopped as it starts, no report from it, and the next Raise goes
  // on in the same process.
  const w2 = await call('boards.open', { task: 'BOARD BGWAIT 30' });
  await until('the reply that leaves work in the background', () => reports(w2.id) === 1);
  const startsAtBgStop = starts().length;
  const controlsAtBgStop = controls().length;
  await call('boards.stop', { id: w2.id });
  let wv2 = await call('boards.view', { id: w2.id });
  expect('멈춤 with only background work: the person’s turn at once', wv2.state, 'mine');
  await until('the turn of its own to be stopped as it starts', () => controls().slice(controlsAtBgStop).some((c) => c.request.subtype === 'interrupt'));
  await new Promise((r) => setTimeout(r, 2500));
  wv2 = await call('boards.view', { id: w2.id });
  expect(
    '멈춤 stopped the work and the turn the session started itself: no report from it, still the person’s turn, nothing listed',
    `${controls().slice(controlsAtBgStop).map((c) => `${c.request.subtype}${c.request.task_id ? `:${c.request.task_id}` : ''}`).join(' ')} ${wv2.records.filter((r) => r.kind === 'report').length} ${wv2.state} ${wv2.bg.length} ${wv2.words.includes('OWN-AFTER-STOP')}`,
    'stop_task:bgtask1 interrupt 1 mine 0 false',
  );
  expect('said once on the board’s screen', boardEvents.filter((e) => e.id === w2.id && e.ev.type === 'notice' && e.ev.text.startsWith('뒤에서 하던 일을 멈췄습니다')).length, 1);
  await call('boards.raise', { id: w2.id, text: '이어서' });
  await until('the reply after stopping the background work', () => reports(w2.id) === 3);
  wv2 = await call('boards.view', { id: w2.id });
  expect('the next Raise goes on in the same process, the person’s turn after it', `${starts().length - startsAtBgStop} ${wv2.state}`, '0 mine');

  // 멈춤 while a reply is under way and work runs in the background: both end,
  // the reply as a stop (said once), the work with stop_task, and the turn of
  // its own after it is stopped too.
  await call('boards.raise', { id: w2.id, text: 'BGWAIT 30' });
  await until('a second piece of background work', () => reports(w2.id) === 4);
  await call('boards.raise', { id: w2.id, text: 'SLOW' });
  const controlsAtBoth = controls().length;
  const notesAtBoth = boardEvents.filter((e) => e.id === w2.id && e.ev.type === 'notice' && e.ev.text.startsWith('멈췄습니다')).length;
  await call('boards.stop', { id: w2.id });
  await untilAsync('the stopped board to wait for the person', async () => (await call('boards.view', { id: w2.id })).state === 'mine');
  await until('the turn of its own to be stopped too', () => controls().slice(controlsAtBoth).filter((c) => c.request.subtype === 'interrupt').length === 2);
  await new Promise((r) => setTimeout(r, 2500));
  wv2 = await call('boards.view', { id: w2.id });
  expect(
    'a reply and background work stopped together: both asked, said once, still the person’s turn, same process',
    `${controls().slice(controlsAtBoth).map((c) => c.request.subtype).join(' ')} ${boardEvents.filter((e) => e.id === w2.id && e.ev.type === 'notice' && e.ev.text.startsWith('멈췄습니다')).length - notesAtBoth} ${wv2.state} ${wv2.bg.length} ${starts().length - startsAtBgStop}`,
    'stop_task interrupt interrupt 1 mine 0 0',
  );
  await call('boards.press', { id: w2.id, button: 'fold' });

  // J-82 (12-22 user): a Raise never moves a board, River included; a Call
  // moves it forward, and back only when the option Called goes back.
  const j = await call('boards.open', { task: 'BOARD 단계' });
  await until('the Preflop report', () => reports(j.id) === 1);
  await call('boards.raise', { id: j.id, text: 'HDR:Flop 질문' });
  await until('the reply to the Raise', () => reports(j.id) === 2);
  let jv = await call('boards.view', { id: j.id });
  expect('a Raise goes with the stage; its reply does not move the board', `${jv.card?.analysis.find((r) => r[0] === '받은 말')?.[1]} · ${jv.stage}`, 'Raise · Preflop: HDR:Flop 질문 · Preflop');
  expect('said once on the board’s screen', boardEvents.filter((e) => e.id === j.id && e.ev.type === 'notice' && e.ev.text.startsWith('판 단계는 Preflop 그대로')).length, 1);
  await call('boards.press', { id: j.id, button: 'call', pick: 'own', text: 'HDR:River 가자' });
  await until('the reply to the Call', () => reports(j.id) === 3);
  expect('a Call moves it forward', (await call('boards.view', { id: j.id })).stage, 'River');
  await call('boards.raise', { id: j.id, text: 'HDR:Turn 하나 더' });
  await until('the reply to a Raise at River', () => reports(j.id) === 4);
  expect('a Raise at River stays at River', (await call('boards.view', { id: j.id })).stage, 'River');
  await call('boards.press', { id: j.id, button: 'call', pick: 1 });
  await until('the reply to a Call that does not go back', () => reports(j.id) === 5);
  expect('a Call does not take it back by itself', (await call('boards.view', { id: j.id })).stage, 'River');
  await call('boards.press', { id: j.id, button: 'call', pick: 2 });
  await until('the reply to the option going back', () => reports(j.id) === 6);
  jv = await call('boards.view', { id: j.id });
  expect('the option that goes back takes it back (the card names where)', `${jv.stage} ${jv.card?.back?.join(',')}`, 'Turn ,Turn,');
  // J-115 (12-24, user 14:44 via planning): never back to Preflop, not even by
  // an option that says so: a board is one piece of work.
  expect('an option back to Preflop is read as no way back', jv.card?.back?.[2], null);
  await call('boards.press', { id: j.id, button: 'call', pick: 3 });
  await until('the reply to the option that says Preflop', () => reports(j.id) === 7);
  expect(
    'a Call never takes a board back to Preflop, and the board says so',
    `${(await call('boards.view', { id: j.id })).stage} ${boardEvents.some((e) => e.id === j.id && e.ev.type === 'notice' && e.ev.text.includes('판은 Preflop으로 돌아가지 않습니다'))}`,
    'Turn true',
  );
  const jnote = starts().at(-1).args[starts().at(-1).args.indexOf('--append-system-prompt') + 1] ?? '';
  expect('a board is told: a Raise never moves it, going back is an option', `${jnote.includes('A Raise never moves the board')} ${jnote.includes('third item')}`, 'true true');
  expect('a board gives the options there really are (12-22 user)', `${jnote.includes('as many as there really are, one to five')} ${jnote.includes('recommendation first, one to three')}`, 'true false');
  await call('boards.press', { id: j.id, button: 'fold' });

  // J-95 (12-22 user 16:49): the header is the last stage a report finished.
  // At Turn, a Call answered by a report that ran the work and checked it
  // (headed River) takes the board to River; Showdown comes with the next Call.
  const r95 = await call('boards.open', { task: 'BOARD 실행 확인' });
  await until('the Preflop report (J-95)', () => reports(r95.id) === 1);
  const note95 = starts().at(-1).args[starts().at(-1).args.indexOf('--append-system-prompt') + 1] ?? '';
  await call('boards.press', { id: r95.id, button: 'call', pick: 'own', text: 'HDR:Turn 해 보자' });
  await until('the Turn report (J-95)', () => reports(r95.id) === 2);
  const at95 = [(await call('boards.view', { id: r95.id })).stage];
  await call('boards.press', { id: r95.id, button: 'call', pick: 'own', text: 'HDR:River 실행하고 확인까지' });
  await until('the report that ran it and checked it', () => reports(r95.id) === 3);
  at95.push((await call('boards.view', { id: r95.id })).stage);
  await call('boards.press', { id: r95.id, button: 'call' });
  await until('the Showdown report (J-95)', () => reports(r95.id) === 4);
  at95.push((await call('boards.view', { id: r95.id })).stage);
  expect('at Turn, a Call answered with River (ran it and checked it) is River; the next Call Showdown', at95.join(' '), 'Turn River Showdown');
  expect('a board is told: the header is the last stage finished, ran and checked is River, Showdown with the next Call', `${note95.includes('the last stage the report finished')} ${note95.includes('has finished River, not Turn')} ${note95.includes("Showdown (or the next step) comes with the person's next Call")}`, 'true true true');
  await call('boards.press', { id: r95.id, button: 'fold' });

  // A wait is a watch (12-24, user: "vscode 여기서 일할때도 머지기다리면 watch
  // 돌려놓고 있다가 머지되면 이제 알아서 그 뒤에 확인할거하고 그 뒤에 플로우
  // 알려주고"): the card shows what it waits for and what it saw last, read from
  // the file the agent writes for it; when it ends, the board goes on by itself.
  const viewOf = (id) => call('boards.view', { id });
  const settle = (ms) => new Promise((r) => setTimeout(r, ms));
  const watchSeen = async (id, ms = 8000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await viewOf(id);
      if (v.bg[0]?.last || Date.now() > end) return v;
      await settle(100);
    }
  };
  const wb = await call('boards.open', { task: 'BOARD BGWATCH 3' });
  let wtv = await watchSeen(wb.id);
  expect(
    'the card shows the watch: what ends it, its kind, its last line (colours taken out), the board working',
    `${wtv.bg[0]?.what} | ${wtv.bg[0]?.kind} | ${/^\d+번째 확인 · 아직 열림$/.test(wtv.bg[0]?.last ?? '')} | ${wtv.bg[0]?.tail.length > 0} | ${wtv.state}`,
    'PR이 머지되면 끝 · 2시간 뒤 포기 | local_bash | true | true | going',
  );
  const wtvFirst = wtv;
  await settle(700);
  const wtv2 = await viewOf(wb.id);
  expect('its last line goes on as the watch writes', /^\d+번째 확인 · 아직 열림$/.test(wtv2.bg[0]?.last ?? '') && wtv2.bg[0]?.last !== wtv.bg[0]?.last, true);
  await until('the board’s own report after the watch', () => boardEvents.some((e) => e.id === wb.id && e.ev.type === 'text' && e.ev.text.includes('OWN-AFTER-WATCH')), 20000);
  await until('the reply after the watch ends', () => reports(wb.id) === 2, 10000);
  wtv = await viewOf(wb.id);
  expect('when the watch ends, the board goes on by itself and the line goes', `${wtv.bg.length} ${wtv.words.includes('OWN-AFTER-WATCH')}`, '0 true');
  expect('the watch’s lines go to the screen only, not the board’s record', JSON.stringify(wtv.records).includes('번째 확인'), false);
  await call('boards.press', { id: wb.id, button: 'fold' });
  // A file that is not the one the agent writes for that task of that conversation is not read.
  for (const how of ['ELSEWHERE', 'LINK', 'OTHERSESSION']) {
    const xb = await call('boards.open', { task: `BOARD BGWATCH 2 ${how}` });
    let xv = await viewOf(xb.id);
    for (let i = 0; i < 100 && !xv.bg.length; i++) {
      await settle(100);
      xv = await viewOf(xb.id);
    }
    await settle(900);
    xv = await viewOf(xb.id);
    expect(`a file ${how === 'ELSEWHERE' ? 'outside Claude Code’s temp folder' : how === 'LINK' ? 'that is a link to another file' : 'in another conversation’s folder'} is not read`, `${xv.bg.length} ${xv.bg[0]?.last} ${xv.bg[0]?.tail.length}`, '1 null 0');
    await until(`the ${how} board’s own report`, () => reports(xb.id) === 2, 15000);
    await call('boards.press', { id: xb.id, button: 'fold' });
  }

  // A wait for the person's own step (J-141, 12-27 user: "Pr 머지를 기다리는데
  // 말을 안해줘서 내가 알 수 없었어"): the board is the person's at once, with
  // what they are to do, the watch goes on, and once they have done it the
  // board goes on by itself. One for a machine leaves them be, as before.
  const stateOf = (v) => `${v.state} ${v.bg.length} ${v.hand ? `${v.hand.what || '(by hand)'} ${v.hand.watched ? 'watched' : 'not watched'}` : 'no step'}`;
  const course = (id) => {
    const seen = [];
    let on = true;
    void (async () => {
      for (; on; await settle(20)) {
        const v = await viewOf(id).catch(() => null);
        const at = v && `${v.state}${v.bg.length ? '+watch' : ''}`;
        if (at && seen.at(-1) !== at) seen.push(at);
      }
    })();
    // (A watch begins a moment before the report of its turn is in: a look between the two may see it.)
    return () => {
      on = false;
      return seen.join(' > ').replace('going > going+watch > mine+watch', 'going > mine+watch');
    };
  };
  const waitsFor = async (words) => {
    const b = await call('boards.open', { task: `BOARD BGWATCH ${words}` });
    await until(`the report that leaves a watch (${words})`, () => reports(b.id) === 1);
    await settle(200);
    return b.id;
  };
  const ps = await call('boards.open', { task: 'BOARD BGWATCH 3 FOR-PERSON' });
  const psSeen = course(ps.id);
  await until('the report that waits for the person', () => reports(ps.id) === 1);
  await settle(200);
  expect('a wait for the person’s step: their turn, what they are to do, the watch going on', stateOf(await viewOf(ps.id)), 'mine 1 PR 1 머지 watched');
  await call('iris.send', { text: `DETAIL ${ps.id}` });
  await until('Iris told of the step', () => texts().at(-1)?.includes(`(board ${ps.id})`));
  expect('Iris is told what it waits for', texts().at(-1).split('\n')[0].split(' · ').find((x) => x.startsWith('waits')), 'waits for the person to do a step themselves: PR 1 머지 (it watches for it, and goes on by itself once it is done)');
  await until('the board’s own report once it is done', () => reports(ps.id) === 2, 15000);
  await settle(200);
  expect('once they have done it the board goes on by itself, and then reports', psSeen(), 'going > mine+watch > going > mine');
  expect('nothing is left for them to do', stateOf(await viewOf(ps.id)), 'mine 0 no step');
  const pm = await call('boards.open', { task: 'BOARD BGWATCH 3 FOR-MACHINE WITH-RUN' });
  const pmSeen = course(pm.id);
  await until('the machine’s wait, over', () => reports(pm.id) === 2, 15000);
  await settle(200);
  expect('a wait for a machine leaves the person be, a list for their hand or not', pmSeen(), 'going > going+watch > going > mine');
  const [pr, pq] = [await waitsFor('30 WITH-RUN'), await waitsFor('30')];
  expect('a session that does not say: the person’s with something for their hand, else working', `${stateOf(await viewOf(pr))} | ${stateOf(await viewOf(pq))}`, 'mine 1 (by hand) watched | going 1 no step');
  // The person's words meanwhile: the watch lives, and the step is still theirs after the reply.
  const pw = await waitsFor('7 FOR-PERSON');
  await call('boards.raise', { id: pw, text: '왜 이렇게 했어' });
  await until('the reply meanwhile', () => reports(pw) === 2);
  await settle(200);
  expect('a Raise meanwhile: answered, the watch lives, the step still theirs', stateOf(await viewOf(pw)), 'mine 1 PR 1 머지 watched');
  await until('the board going on after that', () => reports(pw) === 3, 15000);
  await settle(200);
  expect('and it goes on by itself all the same', `${stateOf(await viewOf(pw))} ${(await viewOf(pw)).words.includes('OWN-AFTER-WATCH')}`, 'mine 0 no step true');
  // 멈춤: the watch alone; the board stays theirs and says that nothing watches.
  const pt = await waitsFor('30 FOR-PERSON');
  expect('멈춤: the card says at once that nothing watches', (await call('boards.stop', { id: pt })).hand?.watched, false);
  await settle(1500);
  const ptv = await viewOf(pt);
  expect('멈춤 ends the watch alone: still theirs, not watched, no report from it', `${stateOf(ptv)} ${ptv.records.filter((r) => r.kind === 'report').length}`, 'mine 0 PR 1 머지 not watched 1');
  // Put off (Check): the watch lives, and doing it later brings the board back.
  const pc = await waitsFor('4 FOR-PERSON');
  await call('boards.press', { id: pc, button: 'check', note: '나중에' });
  expect('put off: the watch lives', stateOf(await viewOf(pc)), 'later 1 PR 1 머지 watched');
  const pcSeen = course(pc);
  await until('the board put off going on by itself', () => reports(pc) === 2, 15000);
  await settle(200);
  expect('done later, it comes back to the person by itself', pcSeen(), 'later+watch > going > mine');
  // 하루 마무리 leaves one that waits for their step, at Showdown too.
  const pd = await waitsFor('30 FOR-PERSON AT-SHOWDOWN');
  const day = await call('boards.endDay', { call: [pd] });
  expect('the day’s end does not end it nor close its session', `${day.ended.length} ${day.failed.length} ${day.working.includes(pd)} ${stateOf(await viewOf(pd))}`, '0 1 true mine 1 PR 1 머지 watched');
  // Someone else's step (J-161, 12-28 user: "그 남이 반영해달라고 말을 해야 반영을
  // 시키는데 내 차례인줄 몰라서 한참 기다리다가 열어보고 알았음"): the person is called
  // the same, with the words to send them, and the board goes on by itself once
  // it is done, put off meanwhile or not.
  const wordsOf = (v) => JSON.stringify(v.hand?.words ?? null);
  const po = await call('boards.open', { task: 'BOARD BGWATCH 4 FOR-OTHER' });
  const poSeen = course(po.id);
  await until('the report that waits for someone else', () => reports(po.id) === 1);
  await settle(200);
  const pov = await viewOf(po.id);
  expect('a wait for someone else’s step: the person’s turn, whose step and the words to send, the watch going on', `${stateOf(pov)} ${wordsOf(pov)}`, 'mine 1 동료: PR 1 리뷰 watched "안녕하세요. PR 1 리뷰를 부탁드립니다.\\nhttps://example.invalid/pr/1\\n승인되면 바로 반영합니다."');
  await call('iris.send', { text: `DETAIL ${po.id}` });
  await until('Iris told whose step it is', () => texts().at(-1)?.includes(`(board ${po.id})`));
  expect('Iris is told that it is someone else’s', texts().at(-1).split('\n')[0].split(' · ').find((x) => x.startsWith('waits')), 'waits for someone else to do a step, whom the person may have to tell: 동료: PR 1 리뷰 (it watches for it, and goes on by itself once it is done)');
  await call('boards.press', { id: po.id, button: 'check', note: '전했음' });
  await until('the board’s own report once they have done it', () => reports(po.id) === 2, 15000);
  await settle(200);
  expect('told and put off, it goes on by itself once they have done it, and comes back', `${poSeen()} | ${stateOf(await viewOf(po.id))}`, 'going > mine+watch > later+watch > going > mine | mine 0 no step');
  const pn = await waitsFor('30 FOR-OTHER NO-WORDS');
  expect('a session that gives no words: whose step and what, to copy all the same', wordsOf(await viewOf(pn)), '"동료: PR 1 리뷰"');
  await call('boards.stop', { id: pn });
  await settle(1500);
  expect('멈춤 leaves it theirs to tell, not watched', `${stateOf(await viewOf(pn))} ${wordsOf(await viewOf(pn))}`, 'mine 0 동료: PR 1 리뷰 not watched "동료: PR 1 리뷰"');
  expect('the person’s own step has no words to send', `${wordsOf(await viewOf(pt))} ${wordsOf(await viewOf(pd))}`, 'null null');
  for (const id of [po.id, pn]) await call('boards.press', { id, button: 'fold' });
  const pnote = starts().at(-1).args[starts().at(-1).args.indexOf('--append-system-prompt') + 1] ?? '';
  expect('a board is told to say whose step it waits for, someone else’s with the words to send, and to watch for it alone', `${pnote.includes('- "waits": in every report that ends with work of yours still running')} ${/\["other", "<who is to do what[^\]]*"<the words to send them>"\]/.test(pnote)} ${pnote.includes('waits for that step alone and ends the moment it is done')}`, 'true true true');
  for (const id of [ps.id, pm.id, pr, pq, pw, pt, pc, pd]) await call('boards.press', { id, button: 'fold' });

  // A board's side task to Iris (12-24, user 12:24 via planning: "곁가지로
  // 나온것들 … 바로 iris에게 전달하고 iris가 나에게 물어보고 진행할지 말지
  // 결정하면 좋겠어"): the board's tool hands it on, three at most waiting;
  // Iris asks, and nothing opens in that turn; the person's 새 판 열기 (a turn
  // they typed) opens it, tied to the hand-off, with what the board wrote as
  // marked material; a no (their words, or 열지 않기 with no turn) closes one,
  // and no board opens for it after.
  const ho = await call('boards.open', { task: 'HANDOFF 결제 화면 고치기' });
  await until('the board’s report after handing on', () => reports(ho.id) === 1);
  const boardText = (id) => boardEvents.filter((e) => e.id === id && e.ev.type === 'text').at(-1)?.ev.text ?? '';
  const hoIds = [...boardText(ho.id).matchAll(/ok (\d+)/g)].map((m) => Number(m[1]));
  expect(
    'a board hands on three, the fourth refused (three wait at most), an empty one refused',
    boardText(ho.id).split('\n')[0].replace(/ok \d+/g, 'ok N'),
    "[Flop · High Card] handoff: ok N | ok N | ok N | refused: This board has 3 side tasks waiting for the person's answer already: hand on no more until they answer. Say this one in your report instead. | empty: Say what the new board would do (request).",
  );
  let hv = await call('boards.view', { id: ho.id });
  expect('its card shows the three, waiting for the person', hv.handoffs.map((h) => `${h.state}:${h.request}`).join(' | '), [1, 2, 3].map((i) => `asking:결제 화면 ${i}번 곁가지를 고친다`).join(' | '));
  expect('the window is told of each hand-off', [...new Set(handoffEvents.map((e) => e.id))].join(','), hoIds.join(','));
  // Iris gets each as a message the person did not type, one turn each, and opens nothing in it.
  await until('Iris’s three hand-off turns', () => texts().filter((t) => t.startsWith('board turn ')).length === 3, 30000);
  expect('Iris gets each from the board, not as the person’s words', inbound.map((m) => `${m.from?.kind}:${m.from?.board === ho.id}:${m.from?.handoff}:${m.text}`).join(' | '), hoIds.map((h, i) => `board:true:${h}:결제 화면 ${i + 1}번 곁가지를 고친다`).join(' | '));
  expect(
    'in a hand-off’s own turn Iris opens nothing, renames nothing, closes nothing',
    texts().find((t) => t.startsWith(`board turn ${hoIds[0]}:`)),
    `board turn ${hoIds[0]}: open=Royal opens no board in the turn a hand-off started: ask the person, and open it when they answer (open_board with handoff ${hoIds[0]}). | rename=Royal renames a board only in a turn the person typed in this window. | decline=Royal closes a hand-off only in a turn the person typed in this window.`,
  );
  expect('no board opened in those turns', boardOpened.filter((o) => o.id > ho.id).length, 0);
  const saidLines = () => readFileSync(join(rec, 'said'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const irisRead = saidLines().filter((x) => x.front && x.text.startsWith('[Board]'));
  expect(
    'Iris reads the side task as an agent’s material, with why, not typed by the person',
    `${irisRead.length} ${irisRead[0]?.text.includes(`<royal-material id="h-${hoIds[0]}" source="board ${ho.id}" written-by="an agent"`)} ${irisRead[0]?.text.includes('"이 판의 일과 다른 화면"')} ${irisRead[0]?.text.includes('the person did not type it')}`,
    '3 true true true',
  );
  expect('the log keeps them as from the board', (await call('iris.state')).log.filter((e) => e.me && e.from?.kind === 'board').length, 3);
  const inote2 = starts().filter((x) => x.args.includes('--tools')).at(-1)?.args ?? [];
  expect('Iris is told a [Board] message is a hand-off, asked before anything opens', (inote2[inote2.indexOf('--append-system-prompt') + 1] ?? '').includes('A message that begins with [Board] was not typed in this window either'), true);
  // Iris's live board lists them as waiting.
  await call('iris.send', { text: 'STATUS' });
  await until('the live board with hand-offs', () => texts().at(-1)?.includes('Hand-off '));
  expect('the live board lists each hand-off waiting', texts().at(-1).split('\n').filter((l) => l.startsWith('Hand-off ') && l.includes("waiting for the person's answer")).length, 3);
  // The person's 새 판 열기: a turn they typed, in which Iris opens it, tied to the hand-off.
  await call('iris.send', { text: `넘긴 곁가지(넘김 ${hoIds[0]})로 새 판을 열어 주세요` });
  await until('the board opened for the hand-off', () => texts().at(-1)?.startsWith('Opened the board'));
  const hn = boardOpened.at(-1).id;
  expect('opened for the hand-off, said so', texts().at(-1).includes(`It is tied to hand-off ${hoIds[0]}, and what that board wrote goes with it as material.`), true);
  await until('the new board’s first report', () => reports(hn) === 1);
  const hnv = await call('boards.view', { id: hn });
  expect('the new board knows where it came from, marked as no others’ text', `${hnv.from?.handoff === hoIds[0]} ${hnv.from?.board === ho.id} ${hnv.others}`, 'true true false');
  hv = await call('boards.view', { id: ho.id });
  expect('the board that handed it shows it opened, the others waiting', hv.handoffs.map((h) => `${h.state}${h.opened ? `:${h.opened.id === hn}` : ''}`).join(' '), 'opened:true asking asking');
  const first2 = saidLines().find((x) => !x.front && x.text.includes(`(hand-off ${hoIds[0]})`) && x.text.startsWith('곁가지'));
  expect(
    'the new board gets Iris’s request, then what the board wrote, marked as an agent’s',
    `${first2?.text.startsWith(`곁가지 ${hoIds[0]}번 고치기\n\nRoyal opened this board, after the person answered Iris`)} ${first2?.text.includes(`<royal-material id="h-${hoIds[0]}" source="board ${ho.id}" written-by="an agent"`)} ${first2?.text.includes("결제 화면 1번 곁가지를 고친다\n\nWhy it was not that board's work: 이 판의 일과 다른 화면")}`,
    'true true true',
  );
  // A no in words closes one; 열지 않기 (the button, no turn) closes another; nothing opens for either.
  await call('iris.send', { text: `넘긴 곁가지(넘김 ${hoIds[1]})는 열지 않을게요` });
  await until('Iris closes the hand-off', () => texts().at(-1)?.startsWith('declined: '));
  expect('closed at the person’s word', texts().at(-1), `declined: Hand-off ${hoIds[1]} is closed: no board opens for it. The card of the board that handed it shows that the person said no.`);
  expect('열지 않기 closes one with no turn', (await call('boards.declineHandoff', { id: hoIds[2] })).state, 'declined');
  await refused('closed once only', 'boards.declineHandoff', { id: hoIds[2] }, `hand-off ${hoIds[2]} was declined already`);
  await call('iris.send', { text: `넘긴 곁가지(넘김 ${hoIds[2]})로 새 판을 열어 주세요` });
  await until('Iris told no board opens for a declined one', () => texts().at(-1)?.includes('Royal opens no board for it'));
  expect('no board opens for a hand-off the person declined', texts().at(-1), `the person said no to hand-off ${hoIds[2]}: Royal opens no board for it`);
  await call('iris.send', { text: `넘긴 곁가지(넘김 ${hoIds[0]})로 새 판을 열어 주세요` });
  await until('Iris told the hand-off has its board', () => texts().at(-1)?.includes('has its board already'));
  expect('one board for one hand-off', texts().at(-1), `hand-off ${hoIds[0]} has its board already`);
  hv = await call('boards.view', { id: ho.id });
  expect('its card shows what the person said of each', hv.handoffs.map((h) => h.state).join(' '), 'opened declined declined');
  // With none waiting, the board hands on again.
  await call('boards.raise', { id: ho.id, text: 'HANDOFF1 하나 더' });
  await until('the report after handing on one more', () => reports(ho.id) === 2);
  expect('with none waiting, the board hands on again', /^\[Flop · High Card\] handoff: ok \d+$/.test(boardText(ho.id).split('\n')[0]), true);
  await until('Iris’s turn for the fourth', () => texts().filter((t) => t.startsWith('board turn ')).length === 4, 30000);
  // Today's briefing has a line for each, as the person has answered it so far.
  const hnews = (await call('boards.news', { since: new Date(Date.now() - 3_600_000).toISOString() })).filter((x) => x.text.startsWith('곁가지 넘김'));
  expect('the briefing has a line for each hand-off', hnews.map((x) => `${x.id === ho.id}:${x.text}`).join(' | '), `true:곁가지 넘김 · 답을 기다림 | true:곁가지 넘김 · 열지 않음 | true:곁가지 넘김 · 열지 않음 | true:곁가지 넘김 · 새 판 '${hnv.name}'`);
  // A word the person sends while Iris asks about a side task waits for that
  // turn to end (12-24): the turn stays the hand-off's, and still opens nothing.
  await call('boards.raise', { id: ho.id, text: 'HANDOFF9 천천히' });
  await until('the board hands on the slow one', () => reports(ho.id) === 3);
  await until('Iris’s turn for it under way', () => inbound.length === 5);
  const turnsBefore = texts().filter((t) => t.startsWith('board turn ')).length;
  await call('iris.send', { text: 'MD 끼어든 말' });
  await until('the slow hand-off turn', () => texts().filter((t) => t.startsWith('board turn ')).length === turnsBefore + 1, 30000);
  expect('a word sent meanwhile does not make the hand-off’s turn the person’s: nothing opens', texts().filter((t) => t.startsWith('board turn ')).at(-1)?.includes('open=Royal opens no board in the turn a hand-off started'), true);
  await until('the word sent meanwhile, answered after', () => texts().at(-1)?.startsWith('**Iris** 시험 답입니다'));
  expect('the word sent meanwhile goes after the turn, as the person’s', `${(await call('iris.state')).log.filter((e) => e.me && !e.from && e.text === 'MD 끼어든 말').length} ${boardOpened.filter((o) => o.id > hn).length}`, '1 0');
  // The board opened for it is deleted later: the hand-off keeps that it opened, with no board now.
  await call('boards.archive', { id: hn, fold: true, note: '넘김 시험' });
  await call('boards.remove', { id: hn });
  hv = await call('boards.view', { id: ho.id });
  expect('its board deleted, the hand-off shows it opened, with no board now', `${hv.handoffs[0].state} ${hv.handoffs[0].opened}`, 'opened null');
  await call('boards.press', { id: ho.id, button: 'fold' });

  // The archive (보관함, 12-22 user): an ended board is put away, its record
  // kept; one not ended only when the person says fold; out again; deleted for
  // good from the archive only, with its record and what Royal kept for it.
  const a1 = await call('boards.open', { task: 'BOARD 보관' });
  await until('the report on the board to put away', () => reports(a1.id) === 1);
  await refused('a board not ended is not put away by itself', 'boards.archive', { id: a1.id }, 'the board has not ended');
  let av = await call('boards.archive', { id: a1.id, fold: true, note: '보관함으로' });
  expect('put away when the person says fold: folded with the reason, in the archive', `${av.state} ${av.note} ${!!av.archivedAt}`, 'folded 보관함으로 true');
  const d0 = dones();
  await call('iris.send', { text: 'STATUS' });
  await until('the live board after putting one away', () => dones() > d0);
  expect('Iris does not list a board put away', texts().at(-1).includes(`Board ${a1.id} `), false);
  av = await call('boards.unarchive', { id: a1.id });
  expect('taken out: back on the lists', av.archivedAt, null);
  await refused('only a board in the archive is deleted', 'boards.remove', { id: a1.id }, 'only an archived board is deleted');
  await call('boards.archive', { id: a1.id });
  // Its conversation closed when it was folded; a config left by name (as after a restart) goes with the board too.
  writeFileSync(join(data, `b${a1.id}-mcp.json`), '{}');
  await call('boards.remove', { id: a1.id });
  expect('deleted with no conversation open: its conversation config goes by name', existsSync(join(data, `b${a1.id}-mcp.json`)), false);
  expect('deleted: gone from the boards, said so', `${(await call('boards.list')).some((x) => x.id === a1.id)} ${boardRemoved.some((x) => x.id === a1.id)}`, 'false true');
  await refused('a deleted board has no view', 'boards.view', { id: a1.id }, `no board ${a1.id}`);

  // Nothing chosen: none of the agent's MCP servers starts on a board (only Royal's own tool).
  await call('ssot.choose', { kind: 'mcp', name: 'alpha', on: false });
  const n = await call('boards.open', { task: 'BOARD 아무것도 안 고름' });
  await until('the report with nothing chosen', () => reports(n.id) === 1);
  const none = starts().at(-1).args;
  expect('nothing chosen: the agent’s servers are skipped, Royal’s tool stays', `${none.includes('--strict-mcp-config')} ${none.includes('--mcp-config')}`, 'true true');
  expect('the agent’s servers listed only once in all', readFileSync(join(rec, 'mcp-lists'), 'utf8').trim().split('\n').length, 1);
  {
    const { DatabaseSync } = await import('node:sqlite');
    const saved = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
    const values = saved.prepare('SELECT key, value FROM settings').all();
    saved.close();
    expect('only server names are kept, not their settings', JSON.stringify(values).includes('FAKE-KEY'), false);
    const left = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
    const logRows = left.prepare('SELECT count(*) AS n FROM board_log WHERE board_id = ?').get(a1.id).n;
    left.close();
    expect('a deleted board leaves no record and no settings of its own', `${logRows} ${values.filter((v) => v.key.startsWith(`board.${a1.id}.`)).length}`, '0 0');
    // Each name kept in the board's record, who gave it (12-24).
    const kept = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
    const names = (id) => kept.prepare("SELECT text FROM board_log WHERE board_id = ? AND kind = 'name' ORDER BY id").all(id).map((r) => { const o = JSON.parse(r.text); return `${o.by}:${o.from ?? '-'}>${o.to}`; }).join(' ');
    expect('each name in the record, who gave it', `${names(bid)} | ${names(t.id)}`, 'iris:->BOARD 디스크 iris:BOARD 디스크>디스크 경보 | board:->TOUCH iris:TOUCH>사람이 지은 이름 iris:사람이 지은 이름>스무 글자 꽉 채운 이름입니다요 네요 iris:스무 글자 꽉 채운 이름입니다요 네요>디스크 경보 iris:디스크 경보>TOUCH 다시');
    kept.close();
    expect('the names kept for the folder', values.find((v) => v.key === `mcp.known:${realpathSync(work)}`)?.value, '["alpha","beta","claude.ai Example Docs","gamma"]');
  }

  expect('nothing said in the conversation reaches the core log', ['hello', 'echo:', 'Blue', 'touch x', 'fresh', '디스크'].filter((w) => log.includes(w)).length, 0);
  expect('no server settings reach the core log', log.includes('FAKE-KEY'), false);
  expect('the approval tool config holds no keys of the person', /key|token/i.test(Object.keys(JSON.parse(readFileSync(join(data, 'iris-mcp.json'), 'utf8')).mcpServers.royal.env).filter((k) => k !== 'ROYAL_ASK_TOKEN').join(',')), false);
} catch (e) {
  console.error('check failed:', e.message);
  failed++;
} finally {
  core.stdin.end();
  await new Promise((r) => setTimeout(r, 500));
  rmSync(root, { recursive: true, force: true });
  console.log(failed ? `iris-check: ${failed} failed` : 'iris-check: ok');
  process.exitCode = failed ? 1 : 0;
}
