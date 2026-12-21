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
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);

// The stand-in agent.
writeFakeClaude(bin, rec);

let failed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};

const core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
let log = '';
core.stderr.on('data', (d) => (log += d));
const pending = new Map();
let nextId = 1;
const events = [];
const asks = [];
const boardEvents = [];
const boardAsks = [];
const boardOpened = [];
createInterface({ input: core.stdout }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.event === 'iris.event') events.push(m.params);
  if (m.event === 'iris.ask') asks.push(m.params);
  if (m.event === 'board.event') boardEvents.push(m.params);
  if (m.event === 'board.ask') boardAsks.push(m.params);
  if (m.event === 'board.opened') boardOpened.push(m.params);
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
  expect('Royal’s board tools run without asking', first.args[first.args.indexOf('--allowedTools') + 1], 'mcp__royal__open_board,mcp__royal__boards,mcp__royal__board');
  expect('so the agent’s servers are not listed for Iris', existsSync(join(rec, 'mcp-lists')), false);
  const deny = denied(first.args);
  expect('tools that reach past the session are left out', OUTSIDE.every((t) => deny.includes(t)), true);
  expect('messages from other sessions are refused', args.includes('--settings {"crossSessionInbound":"refuse"}'), true);
  // Told its name at start, so a folder's rule that asks for it (a session board) does not send it looking (12-21).
  const note = first.args[first.args.indexOf('--append-system-prompt') + 1] ?? '';
  expect('the session is told its name and that other-session tools are left out', `${note.includes('calls it "Iris"')} ${note.includes('left out on purpose')}`, 'true true');
  expect('and that it is the front desk: requests for work open a board', `${note.includes('front desk of Royal')} ${note.includes('open_board')}`, 'true true');
  expect('its approval tool also serves the board tools', JSON.parse(readFileSync(join(data, 'iris-mcp.json'), 'utf8')).mcpServers.royal.env.ROYAL_TOOLS, 'open_board,boards,board');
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

  // Stopping a reply ends the process; the next message goes on with the same conversation.
  const session = (await call('iris.state')).session;
  await call('iris.send', { text: 'SLOW' });
  st = await call('iris.stop');
  expect('stopped: no process, not busy', `${st.running} ${st.busy}`, 'false false');
  await call('iris.send', { text: 'again' });
  await until('the reply after stopping', () => texts().at(-1) === 'echo: again');
  expect('the next message resumes the conversation', starts().at(-1).args.join(' ').includes(`--resume ${session}`), true);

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
  await until('Iris’s reply after opening a board', () => texts().at(-1)?.startsWith('Opened board'));
  const opened = boardOpened.at(-1);
  expect('a board opened by Iris, said so on the screen', `${opened?.by} ${texts().at(-1)}`, `iris Opened board ${opened?.id}: "BOARD 디스크 경보 보기". Its session starts with a Preflop report for the person.`);
  const bid = opened.id;
  await until('the board’s Preflop report', () => reports(bid) === 1);
  let b = (await call('boards.list')).find((x) => x.id === bid);
  expect('the report read: stage and importance, waiting for the person', `${b.state} ${b.stage} ${b.importance}`, 'mine Preflop High Card');
  await until('the board’s news on Iris’s screen', () => news().some((n) => n.id === bid && n.text.includes('Preflop')));
  expect('the news: which board, what it waits for', JSON.stringify(news().find((n) => n.id === bid && n.text.includes('Preflop'))), JSON.stringify({ type: 'board', id: bid, title: 'BOARD 디스크 경보 보기', text: 'Preflop 보고 · 답을 기다립니다' }));
  expect('Royal’s server lists the board tools for Iris only', readFileSync(join(rec, 'tools'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((t) => t.front).at(-1)?.tools.join(','), 'ask,open_board,boards,board');
  const bs = starts().slice(startsBefore).find((x) => !x.args.includes('--tools'));
  const bnote = bs.args[bs.args.indexOf('--append-system-prompt') + 1] ?? '';
  expect('its own conversation in the work folder, named, told the way of working', `${bs.cwd === realpathSync(work)} ${bnote.includes(`calls it "판 ${bid} · BOARD 디스크 경보 보기"`)} ${bnote.includes('[Stage · Importance]')} ${bnote.includes('One Pair')}`, 'true true true true');
  expect('a board opens with a Preflop plan and waits for the person', bnote.includes('Open with a Preflop report and wait for the person'), true);
  expect('its own approval channel', bs.args[bs.args.indexOf('--mcp-config') + 1].endsWith(`b${bid}-mcp.json`), true);
  expect('a board runs in auto mode too', bs.args.join(' ').includes('--permission-mode auto'), true);
  // A board does the work: the agent's tools and the chosen servers.
  const bdeny = denied(bs.args);
  expect('the chosen server loads on a board, the one not chosen is left out', `${bdeny.includes('mcp__alpha')} ${bdeny.includes('mcp__beta')}`, 'false true');
  expect('Royal’s own approval tool is never left out', bdeny.some((t) => t.startsWith('mcp__royal')), false);
  expect('no connector chosen: the agent fetches none', `${bs.connectors} ${bdeny.some((t) => t.startsWith('mcp__claude_ai'))}`, 'false false');
  expect('something chosen: the agent’s servers are not all skipped', bs.args.includes('--strict-mcp-config'), false);
  expect('the agent’s servers listed once for the folder', readFileSync(join(rec, 'mcp-lists'), 'utf8').trim().split('\n').join(), realpathSync(work));
  const after = await call('logins.state');
  expect('the login list reads the servers as the board reported them', after.filter((r) => r.group === 'mcp').map((r) => `${r.name}:${r.state}`).join(' '), 'alpha:ok');

  // Iris reads the live board.
  await call('iris.send', { text: 'STATUS' });
  await until('the live board', () => texts().at(-1)?.startsWith('Board'));
  const board = texts().at(-1);
  expect('each board: where it stands and what it waits for', board.split('\n')[0].replace(/changed \d\d:\d\d$/, 'changed HH:MM'), `Board ${bid} · "BOARD 디스크 경보 보기" · waits for the person's answer to its report · Preflop · High Card · changed HH:MM`);
  expect('with the first line of its last report', board.split('\n')[1], '  last report: [Preflop · High Card] 이해한 일: 시험 요청입니다. 기획: 상태를 보고 답합니다.');
  await call('iris.send', { text: `DETAIL ${bid}` });
  await until('one board in full', () => texts().at(-1)?.includes('Request:'));
  expect('one board: its request and its reports', `${texts().at(-1).includes('Request:\nBOARD 디스크 경보 보기')} ${texts().at(-1).includes('Report at')}`, 'true true');
  await call('iris.send', { text: 'DETAIL 999' });
  await until('a board that is not there', () => texts().at(-1)?.includes('no board 999'));
  expect('a board that is not there: said so, nothing opened', (await call('boards.list')).length, 1);

  // The card a report closes with (the mockup's analysis and options), its words without the header and the block.
  let v = await call('boards.view', { id: bid });
  expect('the card: analysis rows and options, the recommended first', `${v.card?.analysis.length} ${v.card?.options.map((o) => o[0]).join(' / ')}`, '4 이해한 대로 Flop으로 간다 / 범위를 줄여 다시 정한다');
  expect('the report’s own words without the header and the block', v.words, '이해한 일: 시험 요청입니다. 기획: 상태를 보고 답합니다.');
  // A command the person runs comes whole, never cut (12-21 user: a cut command could not be run).
  expect('the card’s command to run, whole', JSON.stringify(v.card?.run), JSON.stringify([['노드 상태 보기', FAKE_RUN]]));
  expect('a board is told to hand commands over whole, never shortened', `${bnote.includes('- run: each command the person is to run themselves')} ${bnote.includes('Never shorten a command, a path, an address or a name')}`, 'true true');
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
  expect('a board’s server serves the approval tool only', readFileSync(join(rec, 'tools'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((x) => !x.front).at(-1)?.tools.join(','), 'ask');
  await call('boards.answer', { id: t.id, ask: boardAsks[0].ask.id, allow: true });
  await until('the reply after allowing', () => reports(t.id) === 1);
  expect('allowed: the call ran as asked', btext(t.id), 'done');
  await call('boards.raise', { id: t.id, text: 'TOUCH' });
  await until('the second approval request', () => boardAsks.length === 2);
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

  await call('boards.press', { id: t.id, button: 'fold' });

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
  await until('the reply after gamma', () => btext(g.id) === 'echo: after gamma');
  const afterGamma = starts().at(-1).args;
  expect('the next start leaves gamma out and goes on with the conversation', `${starts().length - gammaStarts} ${denied(afterGamma).includes('mcp__gamma')} ${afterGamma.join(' ').includes(`--resume sess-${gStart.pid}`)}`, '1 true true');
  await call('boards.raise', { id: g.id, text: 'once more' });
  await until('the reply once more', () => btext(g.id) === 'echo: once more');
  expect('no second restart once gamma is left out', starts().length - gammaStarts, 1);
  // A Raise with a picture (12-21: the card's box takes pictures like the Iris window's): the
  // picture reaches the board's session, and the board's record says how many went.
  await untilAsync('the board to wait again', async () => (await call('boards.view', { id: g.id })).state === 'mine');
  await call('boards.raise', { id: g.id, text: '', images: [{ mediaType: 'image/png', data: png }] });
  await until('the picture on the board', () => btext(g.id) === `image image/png ${Buffer.from(png, 'base64').length}`);
  expect('a Raise with a picture: on record with how many', (await call('boards.view', { id: g.id })).raised?.text, '사진 1장');
  await refused('a Raise with no words and no picture', 'boards.raise', { id: g.id, text: ' ' }, 'empty message');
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
  expect('a Raise goes as written, then waits for the person', `${btext(c.id)} ${(await call('boards.view', { id: c.id })).state}`, 'echo: 범위를 줄여서 mine');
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
  const irisSession = (await call('iris.state')).session;
  await call('iris.send', { text: 'picked' });
  await until('Iris’s reply after the pick', () => texts().at(-1) === 'echo: picked');
  const ia = starts().at(-1).args.join(' ');
  expect('Iris goes on with the same conversation on her pick', `${ia.includes('--model opus --effort low')} ${ia.includes(`--resume ${irisSession}`)}`, 'true true');
  const pb = await call('boards.open', { task: 'BOARD 고른 모델' });
  await until('the report on Iris’s pick', () => reports(pb.id) === 1);
  expect('a new board starts with Iris’s pick and keeps it', `${starts().at(-1).args.join(' ').includes('--model opus --effort low')} ${(await call('boards.view', { id: pb.id })).pick?.effort}`, 'true low');
  const bp = await call('boards.pick', { id: pb.id, model: 'opus', effort: 'high' });
  expect('the board’s own pick, Iris’s stays', `${bp.pick?.effort} ${(await call('iris.state')).pick?.effort}`, 'high low');
  await call('boards.raise', { id: pb.id, text: '다시' });
  await until('the reply on the board’s pick', () => reports(pb.id) === 2);
  const pa = starts().at(-1).args.join(' ');
  expect('the board goes on with its conversation on its own pick', `${pa.includes('--model opus --effort high')} ${pa.includes('--resume')}`, 'true true');
  await call('boards.press', { id: pb.id, button: 'fold' });
  await refused('an ended board’s model is not changed', 'boards.pick', { id: pb.id, effort: 'low' }, 'the board has ended');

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
