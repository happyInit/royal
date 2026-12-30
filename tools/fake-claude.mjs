// A stand-in claude for the Iris checks: it speaks the agent's JSON lines and,
// for approvals and questions, starts Royal's own approval tool from the MCP
// config it was handed and calls it, as the agent would. It writes down each
// start (process, folder, arguments) in rec/starts.
//   MD in a message: a reply in Markdown · TOUCH: asks to run a command ·
//   ASK: asks a question · SLOW: waits 30 seconds · a picture: says what came ·
//   BOARD: a board's Preflop report with its card (rows and two options) ·
//   Call or 'Call: …': a Showdown report whose card repeats what came. Started as a
//   front desk (Iris, --tools ""): OPEN <request> opens a board with Royal's
//   tool, STATUS and DETAIL <n> read the live board. A board or Iris asks
//   Royal's map with MAPFIND <name> or MAPITEM <number> (J-108). IMPACT: asks
//   the map, then a change report that names what may be affected; EDIT <path>
//   and EDITFAIL <path>: a file change that goes through or does not (12-23).
//   Iris given a [Slack] message (J-112): opens a board for its request, then
//   tries a second one, as a thread's words might ask. Names (12-24): Iris
//   names each board it opens from the request's first two words (other words
//   when Royal says another board has the name); for a Slack tag it first tries
//   names a thread's words could make (a line break, an invisible letter, too
//   long). PROPOSE <JSON> writes down a schedule, ANSWER <number> yes (or no)
//   answers one, SCHEDULES lists them. RENAME <number> <name> renames a board. A board with no name names
//   itself in the reply to a message that ends with Royal's line asking for one
//   (each try in rec/named), not with NONAME; NAMEAGAIN <name> tries again.
//   Side tasks (12-24): a board told HANDOFF hands Iris four (the fourth
//   refused) and one empty, HANDOFF1 one; Iris given a [Board] message tries to
//   open it, to rename and to close it in that turn (each refused); the
//   person's '넘긴 곁가지(넘김 N)로 새 판을 열어 주세요' opens it, tied to the
//   hand-off, and '…(넘김 N)는 열지 않을게요' closes it. HANDOFF9 hands on one
//   that Iris asks about slowly (its turn waits 1.5 s first).
//   A long board (J-120): SIZE <tokens> makes the conversation read that much
//   from this reply on (a new one reads 60000; kept per conversation in
//   rec/size-<session>), told as Claude Code tells it. Asked for its note by
//   Royal, a board gives one (each try in rec/notes), unless an earlier message
//   said otherwise: NOTEFIX leaves a part out the first time, NOTEBAD each
//   time, NOTENEVER gives none, NOTELATE takes 1.5 s, NOTEHANG does not end by
//   itself, NOTETARDY takes 2.1 s, NOTENEXT gives none till it is asked again,
//   NOTESTAY gives it and does not end, NOTEDIE ends the process,
//   NOTECMD asks to run a command first. When the tool's answer asks for a long
//   progress file anew (12-30; what was asked, answered and kept beside the
//   file is in rec/tidy), it leaves the file, unless a message said TIDYOK (it
//   writes it, after longer than a note alone is waited for), TIDYOVER (3000
//   characters past what was asked), TIDYTWICE (and gives a second note, 'as
//   before'), TIDYAGAIN (gives that second note first, and writes when it is
//   asked again), TIDYADD (it had noted a result in the file as it was asked for
//   its note), TIDYEARLY (it writes it before it gives its note) or TIDYHANG (it
//   neither writes nor ends). What Royal puts before the
//   person's word for a session that takes a board over is noted in
//   rec/given and left out of the word it answers. RECORD <JSON> reads the
//   board's record; TAKENOTE gives a note no one asked for.
//   MARK {"fixed": "…"} (12-25): a Turn report (MARK-AT <stage>: at another)
//   whose card block carries those keys. CALLS 90000,130000: that many calls to
//   the model in this reply, each reading so much, each said twice under one id.
//   TOOLS 300000,360000 EACH 300: a call to the model for each, reading so
//   much and running a tool for so long (ms). A message that comes meanwhile
//   is read when the tool running then ends, as the real one does (rec/midturn:
//   read, after which tool), or, with UNREAD, or when the reply ends or is
//   stopped first, by a turn of the session's own after it (own, whether it
//   was stopped). THEN 500: so long (ms) with no tool before its last words.
//   WITHBG: work runs in the background during it.
// How things stand, which Royal puts before the first words of a new
// conversation of Iris's (J-165), is noted in rec/stand and left out of the
// words it answers. DIES: the process ends in the middle of the reply.
// LATE: it says which conversation it is half a second after the message, and
// also when it was told to end meanwhile.
// Each message it gets is written down in rec/said. Given tokens to look for
// (rec/needles, the Slack check), it writes down only whether any is in its
// environment or arguments (rec/env-hits), never the values.
// Asked for its models (initialize), it gives a made-up list.
// It also answers the background work: `/usage` (10% of the week) and a repo
// card (a made-up description).
// BGWATCH <seconds> (12-24): a reply that leaves a watch (a shell command) in
// the background, writing a line per check to the file its result names, then
// a turn of the session's own (OWN-AFTER-WATCH); with ELSEWHERE, LINK or
// OTHERSESSION the file is one Royal is not to read. Whose step it waits for
// (J-141) is in its card with FOR-PERSON, FOR-OTHER (a teammate's, with the
// words to send them, J-161; not with NO-WORDS) or FOR-MACHINE, left out otherwise;
// WITH-RUN gives the person something to do by hand; AT-SHOWDOWN heads it so.
// CALLFAILS <tool> (J-148): a call to that tool of a server's ends in an error.
// PIECES <n> (12-28): a reply that comes in n pieces, a line each, ten at a time.
// LINESEP (12-27): a tool whose result holds U+2028 and U+2029, as they are and
// as escapes; the reply says again what it was asked. LONGWRITE <n>: asks to
// write n Korean letters, and says whether they came back whole.
// BGWAIT <seconds> (J-93): a reply that leaves an agent running in the
// background, listed as Claude Code 2.1.353 lists it; when it ends, a turn of
// the session's own (OWN-AFTER-WORK). stop_task ends it ('killed') and, as the
// real one does, starts a turn of the session's own once no work is left
// (OWN-AFTER-STOP), after the turn under way; a stop ends that turn too.
// Its MCP servers: `mcp list` gives alpha, beta and one claude.ai connector
// (each call noted in rec/mcp-lists). A conversation asked for its servers
// answers alpha and beta, gamma too once rec/gamma exists, the browser
// (claude-in-chrome) when started with --chrome, and each with
// settings holding a made-up key, as the real answer can. rec/programs
// ({"alpha": "acme"}) names those that are programs of this computer.
import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// A command a board hands over to run, long and with a path, to see it come whole.
export const FAKE_RUN = 'kubectl --kubeconfig /tmp/example/kube/sample-config.yaml --context sample-context get nodes -o custom-columns=NAME:.metadata.name,ZONE:.metadata.labels.zone,TYPE:.metadata.labels.instance-type --sort-by=.metadata.creationTimestamp';

export function writeFakeClaude(bin, rec) {
  writeFileSync(
    join(bin, 'claude'),
    `#!${process.execPath}
const fs = require('fs');
const { spawn } = require('child_process');
const rl = require('readline');
const a = process.argv.slice(2);
if (a[0] === '--version') { console.log('2.1.300 (Claude Code)'); process.exit(0); }
if (a[0] === 'auth') { console.log('{"loggedIn": true, "authMethod": "claude.ai"}'); process.exit(0); }
const rec = ${JSON.stringify(rec)};
const FAKE_RUN = ${JSON.stringify(FAKE_RUN)};
if (a[0] === 'mcp' && a[1] === 'list') {
  fs.appendFileSync(rec + '/mcp-lists', process.cwd() + '\\n');
  console.log('Checking MCP server health...\\n\\nalpha: node alpha.js - ✓ Connected\\nbeta: https://example.invalid/mcp - ✓ Connected\\nclaude.ai Example Docs: https://example.invalid/docs - ✓ Connected');
  process.exit(0);
}
fs.appendFileSync(rec + '/starts', JSON.stringify({ pid: process.pid, cwd: process.cwd(), args: a, connectors: process.env.ENABLE_CLAUDEAI_MCP_SERVERS || null, boardDir: process.env.ROYAL_BOARD_DIR || null, trialDir: process.env.ROYAL_TRIAL_DIR || null }) + '\\n');
// Whether a turn is under way (from its init to its result): a turn of the
// session's own waits for it, as the real one queues its notices.
let turnRunning = false;
const out = (o) => {
  if (o.type === 'system' && o.subtype === 'init') turnRunning = true;
  if (o.type === 'result') turnRunning = false;
  process.stdout.write(JSON.stringify(o) + '\\n');
};
const flag = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : undefined);
const session = flag('--resume') || 'sess-' + process.pid;
// How much of the conversation one call reads (J-120), and how it gives its note.
const sizeFile = rec + '/size-' + session;
let size = fs.existsSync(sizeFile) ? Number(fs.readFileSync(sizeFile, 'utf8')) : 60000;
let noteMode = '';
let tidyMode = 'NOT';
let turns = 0;
const usage = () => ({ input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: size - 1002, output_tokens: 50 });
const modelUsage = () => ({ 'test-model': { inputTokens: 2, outputTokens: 50, contextWindow: fs.existsSync(rec + '/small-window') ? 200000 : 1000000 }, 'test-helper': { inputTokens: 1, outputTokens: 1, contextWindow: 1000 } });
const GIVEN_END = "The person's word now, which your reply answers:\\n\\n";
// What Royal tells a conversation that goes on, when it has changed (iris/chat.ts).
const NEWS_HEAD = '[Royal] What Royal tells this session has changed';
const NEWS_END = 'The message your reply answers:\\n\\n';
const STAND_HEAD = '[Royal] How things stand now';
// Royal's MCP server, started from the config as the agent would, and one of
// its tools called once (the tools it lists are noted in rec/tools).
function mcpCall(name, args) {
  return new Promise((resolve) => {
    const cfg = JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')).mcpServers.royal;
    const p = spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env }, stdio: ['pipe', 'pipe', 'inherit'] });
    const send = (m) => p.stdin.write(JSON.stringify(m) + '\\n');
    rl.createInterface({ input: p.stdout }).on('line', (l) => {
      const m = JSON.parse(l);
      if (m.id === 1) { send({ jsonrpc: '2.0', method: 'notifications/initialized' }); send({ jsonrpc: '2.0', id: 2, method: 'tools/list' }); }
      if (m.id === 2) {
        fs.appendFileSync(rec + '/tools', JSON.stringify({ front: front, tools: m.result.tools.map((t) => t.name) }) + '\\n');
        send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } });
      }
      if (m.id === 3) { p.kill(); resolve(m.error ? { error: m.error.message } : { text: m.result.content[0].text, isError: !!m.result.isError }); }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stand-in', version: '0' } } });
  });
}
const ask = async (toolName, input) => JSON.parse((await mcpCall('ask', { tool_name: toolName, input, tool_use_id: 't1' })).text);
// A name as an agent might make one (12-24): the request's first two words.
const nameFor = (req) => (String(req).split('\\n')[0].replace(/[^\\p{L}\\p{N}_.-]+/gu, ' ').trim().split(' ').slice(0, 2).join(' ') || '시험 판').slice(0, 20);
const taken = (r) => /^bad name \\(taken\\)/.test(r.text || r.error || '');
const OTHER = ['둘', '셋', '넷', '다섯'];
// A board opened with a name, other words when Royal says another board has it.
async function openNamed(input) {
  let name = nameFor(input.request);
  let r;
  for (let i = 0; i < OTHER.length; i++) {
    r = await mcpCall('open_board', { ...input, name });
    if (!taken(r)) return r;
    name = nameFor(input.request).slice(0, 16) + ' ' + OTHER[i];
  }
  return r;
}
// A front desk (Iris): started with none of the agent's own tools.
const front = a.includes('--tools') && a[a.indexOf('--tools') + 1] === '';
// A board with no name (12-24): Royal ends each message with a line that asks
// for one, and it names the board in that reply, reading the message without
// the line; not when the message says NONAME (a session that goes on without
// naming it, as board 13 did). Each message is noted whole in rec/said.
const NAME_ASK = '\\n\\n[Royal] This board has no name yet';
if (fs.existsSync(rec + '/needles')) {
  const needles = JSON.parse(fs.readFileSync(rec + '/needles', 'utf8'));
  const hits = [...Object.values(process.env), ...a].filter((v) => typeof v === 'string' && needles.some((n) => v.includes(n))).length;
  fs.appendFileSync(rec + '/env-hits', JSON.stringify({ pid: process.pid, front, hits }) + '\\n');
}
if (a[0] === '-p' && a[1] === '/usage') {
  out({ type: 'assistant', message: { content: [] }, usage_report: { rate_limits: { limits: [{ kind: 'weekly_all', group: 'weekly', percent: 10, resets_at: '2026-12-27T06:00:00+00:00', is_active: true }] } } });
  return;
}
if (a[0] === '-p' && flag('--output-format') === 'json') {
  let card = '';
  process.stdin.on('data', (d) => (card += d));
  process.stdin.on('end', () => {
    // A file card numbers its items ('## 1. ...'): one description each. A repo card gets what and where.
    const items = [...card.matchAll(/^## (\\d+)\\. /gm)].map((m) => m[1]);
    const result = card.startsWith('# 파일:') ? JSON.stringify(Object.fromEntries(items.map((k) => [k, '시험용 항목']))) : JSON.stringify({ what: '시험용 레포', where: '모름' });
    out({ type: 'result', subtype: 'success', is_error: false, result, total_cost_usd: 0.001, usage: { input_tokens: 10, output_tokens: 5 } });
  });
  return;
}
// The reply under way, when it can be stopped (SLOW): ends it at once.
let cancelTurn = null;
// A reply that uses tools (TOOLS), and what came while it did.
let tooling = false;
let unread = false;
const queued = [];
const midturn = (o) => fs.appendFileSync(rec + '/midturn', JSON.stringify({ pid: process.pid, session, ...o }) + '\\n');
const textIn = (l) => (JSON.parse(l).message.content.find((c) => c.type === 'text') || {}).text || '';
const cancellable = async (ms) => {
  const stopped = await new Promise((r) => {
    const t = setTimeout(() => r(false), ms);
    cancelTurn = () => {
      clearTimeout(t);
      r(true);
    };
  });
  cancelTurn = null;
  return stopped;
};
// What was not read before the reply ended: a turn of its own.
const unreadTurn = async () => {
  if (!queued.length) return;
  unread = true;
  const text = queued.splice(0).map(textIn).join('\\n');
  await new Promise((r) => setTimeout(r, 120));
  out({ type: 'system', subtype: 'init', session_id: session, model: 'test-model', slash_commands: ['compact', 'usage', 'review'] });
  const stopped = await cancellable(1200);
  midturn({ how: 'own', stopped, text });
  if (!stopped) out({ type: 'assistant', message: { model: 'test-model', usage: usage(), content: [{ type: 'text', text: 'UNREAD-REPLY' }] } });
  out({ type: 'result', subtype: stopped ? 'error_during_execution' : 'success', is_error: stopped, total_cost_usd: 0, modelUsage: modelUsage() });
  unread = false;
};
// A report a check wrote whole, given once: the next one to the person's word
// (rec/next-reply), or the next one of a turn of the session's own
// (rec/own-reply); of one board, with its folder's name after it (.b12). A line
// of @@ parts what it says on the way from the report.
const written = (f) => {
  // The plain name is for a board whose number is not known yet: its first report.
  for (const at of [rec + '/' + f + '.' + (process.env.ROYAL_BOARD_DIR || '').split('/').pop(), ...(turns ? [] : [rec + '/' + f])])
    if (fs.existsSync(at)) {
      const t = fs.readFileSync(at, 'utf8');
      fs.unlinkSync(at);
      return t;
    }
  return '';
};
// Work left running in the background (BGWAIT), by task id.
const bgLive = new Map();
let bgCount = 0;
const bgList = () => out({ type: 'system', subtype: 'background_tasks_changed', tasks: [...bgLive.values()].map((t) => t.info) });
const OWN_REPORT = '[Turn · High Card] 검토가 끝나 이어서 정리했습니다(OWN-AFTER-WORK).\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['결과', '검토 끝, 고칠 것 없음']], options: [['그대로 간다', '다음 단계로'], ['다시 본다', '직접 입력에 고칠 말을 적고 Raise']] }) + '\\n\`\`\`';
const OWN_WATCH = '[Turn · High Card] 머지되어 이어서 확인했습니다(OWN-AFTER-WATCH).\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['결과', '머지 확인, 이어서 확인함']], options: [['그대로 간다', '다음 단계로']] }) + '\\n\`\`\`';
// A turn of the session's own (its notice that background work ended): after
// the turn under way; a stop ends it.
const ownTurn = async (said) => {
  while (turnRunning) await new Promise((r) => setTimeout(r, 20));
  const origin = { kind: 'task-notification', producer: 'session-task' };
  out({ type: 'system', subtype: 'init', session_id: session, model: 'test-model', slash_commands: ['compact', 'usage', 'review'] });
  const stopped = await new Promise((r) => {
    const t = setTimeout(() => r(false), 1500);
    cancelTurn = () => {
      clearTimeout(t);
      r(true);
    };
  });
  cancelTurn = null;
  if (stopped) {
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, origin });
    return;
  }
  for (const text of (written('own-reply') || said).split('\\n@@\\n')) out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
  out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, origin });
};
const bgEnd = (id, status) => {
  const t = bgLive.get(id);
  if (!t) return false;
  clearTimeout(t.timer);
  if (t.tick) clearInterval(t.tick);
  bgLive.delete(id);
  out({ type: 'system', subtype: 'task_updated', task_id: id, patch: { status: status === 'stopped' ? 'killed' : 'completed', end_time: Date.now() } });
  out({ type: 'system', subtype: 'task_notification', task_id: id, tool_use_id: t.toolUse, status, summary: t.info.description });
  bgList();
  return true;
};
rl.createInterface({ input: process.stdin }).on('line', async (line) => {
  const msg = JSON.parse(line);
  // Changes to the running conversation (a stop, a model, an effort level),
  // noted in rec/controls. A stop ends the reply under way (SLOW); SLOWDEAF
  // does not end on a stop, to see Royal end the process after its wait.
  if (msg.type === 'control_request' && ['interrupt', 'set_model', 'apply_flag_settings'].includes(msg.request.subtype)) {
    fs.appendFileSync(rec + '/controls', JSON.stringify({ pid: process.pid, request: msg.request }) + '\\n');
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: msg.request.subtype === 'interrupt' ? { still_queued: [] } : {} } });
    if (msg.request.subtype === 'interrupt' && cancelTurn) cancelTurn();
    return;
  }
  // One piece of background work stopped (Royal's 멈춤, J-93), noted in rec/controls.
  if (msg.type === 'control_request' && msg.request.subtype === 'stop_task') {
    fs.appendFileSync(rec + '/controls', JSON.stringify({ pid: process.pid, request: msg.request }) + '\\n');
    const ended = bgEnd(msg.request.task_id, 'stopped');
    out({ type: 'control_response', response: ended ? { subtype: 'success', request_id: msg.request_id, response: {} } : { subtype: 'error', request_id: msg.request_id, error: 'No task found' } });
    if (ended && !bgLive.size) void ownTurn('[Turn · High Card] 뒤에서 하던 일이 멈췄습니다(OWN-AFTER-STOP).');
    return;
  }
  // The agent's own list of models (what its /model menu offers), without a model run.
  if (msg.type === 'control_request' && msg.request.subtype === 'initialize') {
    const lv = ['low', 'medium', 'high', 'xhigh', 'max'];
    const models = [
      { value: 'default', resolvedModel: 'test-opus-9', displayName: 'Default (recommended)', description: 'x', supportsEffort: true, supportedEffortLevels: lv },
      { value: 'opus', resolvedModel: 'test-opus-9', displayName: 'Opus 9', description: 'x', supportsEffort: true, supportedEffortLevels: lv, supportsAutoMode: true },
      { value: 'fable', resolvedModel: 'test-fable-9', displayName: 'Fable 9', description: 'x', supportsEffort: true, supportedEffortLevels: lv, supportsAutoMode: true },
      { value: 'sonnet', resolvedModel: 'test-sonnet-9', displayName: 'Sonnet 9', description: 'x', supportsEffort: true, supportedEffortLevels: lv, supportsAutoMode: true },
      { value: 'haiku', resolvedModel: 'test-haiku-9', displayName: 'Haiku 9', description: 'x', supportsEffort: true, supportedEffortLevels: lv, supportsAutoMode: true },
      { value: 'test-opus-8', resolvedModel: 'test-opus-8', displayName: 'Opus 8', description: 'x', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'max'], supportsAutoMode: true },
      { value: 'test-haiku-7', resolvedModel: 'test-haiku-7', displayName: 'Haiku 7', description: 'x' },
    ];
    fs.appendFileSync(rec + '/model-lists', JSON.stringify({ cwd: process.cwd(), args: a }) + '\\n');
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models, current_permission_mode: 'default' } } });
    return;
  }
  if (msg.type === 'control_request' && msg.request.subtype === 'mcp_status') {
    const names = ['royal', 'alpha', 'beta', ...(fs.existsSync(rec + '/gamma') ? ['gamma'] : []), ...(a.includes('--chrome') ? ['claude-in-chrome'] : [])];
    const programs = fs.existsSync(rec + '/programs') ? JSON.parse(fs.readFileSync(rec + '/programs', 'utf8')) : {};
    const mcpServers = names.map((name) => ({ name, status: name === 'beta' ? 'needs-auth' : 'connected', config: programs[name] ? { type: 'stdio', command: programs[name], args: ['mcp', 'FAKE-KEY-NOT-REAL'], env: { TOKEN: 'FAKE-KEY-NOT-REAL' } } : { type: 'http', url: 'https://example.invalid/mcp?key=FAKE-KEY-NOT-REAL' }, tools: [{ name: 'read', annotations: { readOnly: true } }] }));
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { mcpServers } } });
    return;
  }
  if (msg.type === 'control_request') {
    out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'Unsupported control request subtype: ' + msg.request.subtype } });
    return;
  }
  if (tooling) {
    queued.push(line);
    return;
  }
  // One turn at a time, as the real one: the next message waits.
  while (unread) await new Promise((r) => setTimeout(r, 20));
  const m = msg.message;
  const whole = (m.content.find((c) => c.type === 'text') || {}).text || '';
  const cut = whole.indexOf(NAME_ASK);
  let text = cut < 0 ? whole : whole.slice(0, cut);
  if (text.startsWith(NEWS_HEAD)) {
    const at = text.indexOf(NEWS_END);
    const stand = text.indexOf('\\n\\n' + STAND_HEAD);
    const upto = stand >= 0 ? stand + 2 : at >= 0 ? at + NEWS_END.length : text.indexOf('\\n\\n[Royal] ', NEWS_HEAD.length) + 2;
    fs.appendFileSync(rec + '/news', JSON.stringify({ pid: process.pid, session, front, text: text.slice(0, upto) }) + '\\n');
    text = text.slice(upto);
  }
  if (text.startsWith(STAND_HEAD)) {
    // It says in its first line which line ends it (a mark of its own): that one, and no other like it.
    const end = '\\n\\n' + /ends with the line "([^"]+)"/.exec(text)[1] + '\\n\\n';
    const upto = text.indexOf(end) + end.length;
    fs.appendFileSync(rec + '/stand', JSON.stringify({ pid: process.pid, session, front, text: text.slice(0, upto) }) + '\\n');
    text = text.slice(upto);
  }
  const givenEnd = text.startsWith('[Royal] ') ? text.indexOf(GIVEN_END) : -1;
  if (givenEnd >= 0) {
    fs.appendFileSync(rec + '/given', JSON.stringify({ pid: process.pid, session, text: text.slice(0, givenEnd) }) + '\\n');
    text = text.slice(givenEnd + GIVEN_END.length);
  }
  const sized = /SIZE (\\d+)/.exec(text);
  if (sized) fs.writeFileSync(sizeFile, String((size = Number(sized[1]))));
  const mode = /NOTE(FIX|BAD|NEVER|NEXT|LATE|TARDY|HANG|STAY|DIE|CMD|OK)/.exec(text);
  if (mode) noteMode = mode[1];
  const tidied = /TIDY(OK|OVER|TWICE|AGAIN|ADD|EARLY|HANG|NOT)/.exec(text);
  if (tidied) tidyMode = tidied[1];
  const img = m.content.find((c) => c.type === 'image');
  fs.appendFileSync(rec + '/said', JSON.stringify({ pid: process.pid, front, text: whole }) + '\\n');
  if (/^LATE\\b/.test(text)) {
    process.on('SIGINT', () => undefined);
    await new Promise((r) => setTimeout(r, 500));
  }
  out({ type: 'system', subtype: 'init', session_id: session, model: 'test-model', slash_commands: ['compact', 'usage', 'review'] });
  let reply;
  // Royal asks for the note (J-120).
  if (text.startsWith("[Royal] This board's conversation has grown long") || text.startsWith('[Royal] Royal has no note yet')) {
    const again = text.startsWith('[Royal] Royal has no note yet');
    const inBoard = (name) => process.env.ROYAL_BOARD_DIR + '/' + name;
    let answer = '';
    const give = async (part, same) => {
      const input = same ? { decided: '앞과 같음', checked: '앞과 같음', done: '앞과 같음', next: '앞과 같음' } : { decided: '정함: 가 안으로 간다(' + session + ')', checked: '확인: config.yaml 3행', done: '한 일: 가지 fix-1', ...(part ? {} : { next: '다음: 시험을 돌린다' }), careful: '조심: 운영은 사람이' };
      out({ type: 'assistant', message: { model: 'test-model', usage: usage(), content: [{ type: 'tool_use', id: 'to1', name: 'mcp__royal__take_over_note', input }] } });
      const r = await mcpCall('take_over_note', input);
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'to1', is_error: !!r.isError, content: r.text || r.error }] } });
      fs.appendFileSync(rec + '/notes', JSON.stringify({ pid: process.pid, session, mode: noteMode, again, text: r.text || r.error }) + '\\n');
      answer = r.text || r.error;
      return !r.isError;
    };
    const short = (n) => '# 지금 맞는 것\\n- 새로 쓴 진행 파일(' + session + ')\\n- ' + '짧게 '.repeat((n - 200) / 3) + '\\n';
    if (tidyMode === 'EARLY') fs.writeFileSync(inBoard('progress.md'), short(12000));
    if (tidyMode === 'ADD') fs.appendFileSync(inBoard('progress.md'), '- 글을 주기 바로 앞에 적은 결과\\n');
    if (noteMode === 'CMD') fs.appendFileSync(rec + '/note-asks', JSON.stringify(await ask('Bash', { command: 'touch note' })) + '\\n');
    if (noteMode === 'DIE') process.exit(1);
    if (noteMode === 'LATE' || noteMode === 'TARDY') await new Promise((r) => setTimeout(r, noteMode === 'TARDY' ? 2100 : 1500));
    if (noteMode === 'HANG') {
      await new Promise((r) => { cancelTurn = r; });
      cancelTurn = null;
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, modelUsage: modelUsage() });
      return;
    }
    if (noteMode === 'NEVER' || (noteMode === 'NEXT' && !again)) fs.appendFileSync(rec + '/notes', JSON.stringify({ pid: process.pid, session, mode: noteMode, again, text: 'none' }) + '\\n');
    else if (noteMode === 'BAD') { if (!(await give(true))) await give(true); }
    else if (noteMode === 'FIX') { if (!(await give(true))) await give(false); }
    else await give(false);
    const anew = Number(/Write progress.md anew now, the whole file, in at most (\\d+) characters/.exec(answer)?.[1] ?? 0);
    fs.appendFileSync(rec + '/tidy', JSON.stringify({ anew, ask: text, answer, beside: process.env.ROYAL_BOARD_DIR && fs.existsSync(inBoard('progress-steps.md')) ? fs.readFileSync(inBoard('progress-steps.md'), 'utf8') : null }) + '\\n');
    if (anew && tidyMode === 'AGAIN') await give(false, true);
    if (anew && tidyMode !== 'NOT') {
      if (await cancellable(tidyMode === 'HANG' ? 20000 : 600)) {
        out({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, modelUsage: modelUsage() });
        return;
      }
      fs.writeFileSync(inBoard('progress.md'), tidyMode === 'OVER' ? '넘'.repeat(anew + 3000) : short(anew));
      if (tidyMode === 'TWICE') await give(false, true);
    }
    if (noteMode === 'STAY' && (await cancellable(20000))) {
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0, modelUsage: modelUsage() });
      return;
    }
    out({ type: 'assistant', message: { model: 'test-model', usage: usage(), content: [{ type: 'text', text: 'NOTE-TURN-REPLY' }] } });
    out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, modelUsage: modelUsage() });
    return;
  }
  // /usage typed in the conversation: the plan's usage as the agent reports it (no model runs).
  if (text.trim() === '/usage') {
    const limits = [{ kind: 'weekly_all', group: 'weekly', percent: 21, resets_at: '2026-12-27T06:00:00+00:00', scope: null, severity: 'normal', is_active: true }, { kind: 'weekly_scoped', group: 'weekly', percent: 16, resets_at: '2026-12-27T06:00:00+00:00', scope: { model: { display_name: 'Fable' }, surface: null }, severity: 'normal', is_active: false }];
    out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Current week (all models): 21% used\\nCurrent week (Fable): 16% used' }] }, local_command_run: { command: 'usage', args: '' }, usage_report: { session: {}, rate_limits: { limits } } });
    out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0 });
    return;
  }
  if (cut >= 0 && !text.includes('NONAME')) {
    // The name from the person's words, not from Raise's or Call's own.
    const words = text.replace(/^(?:Raise(?: · [A-Za-z]+)?|Call)(?:: |$)/, '');
    let name = nameFor(words);
    for (let i = 0; i < OTHER.length; i++) {
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tn' + i, name: 'mcp__royal__name_board', input: { name } }] } });
      const r = await mcpCall('name_board', { name });
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tn' + i, is_error: !!r.isError, content: r.text || r.error }] } });
      fs.appendFileSync(rec + '/named', JSON.stringify({ pid: process.pid, name, text: r.text || r.error }) + '\\n');
      if (!taken(r)) break;
      name = nameFor(words).slice(0, 16) + ' ' + OTHER[i];
    }
  }
  const work = /TOOLS ([\\d,]+) EACH (\\d+)/.exec(text);
  if (work) {
    tooling = true;
    if (text.includes('WITHBG')) out({ type: 'system', subtype: 'background_tasks_changed', tasks: [{ task_id: 'bgt', task_type: 'local_bash', description: '시험 감시' }] });
    let stopped = false;
    for (const [i, n] of work[1].split(',').entries()) {
      fs.writeFileSync(sizeFile, String((size = Number(n))));
      const id = 'tw' + process.pid + '-' + turns + '-' + i;
      out({ type: 'assistant', message: { id: 'msg-' + id, model: 'test-model', usage: usage(), content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'sleep' } }] } });
      if ((stopped = await cancellable(Number(work[2])))) break;
      out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: 'ok' }] } });
      if (!text.includes('UNREAD')) for (const l of queued.splice(0)) midturn({ how: 'read', after: i + 1, text: textIn(l) });
    }
    if (text.includes('WITHBG')) out({ type: 'system', subtype: 'background_tasks_changed', tasks: [] });
    const then = /THEN (\\d+)/.exec(text);
    if (then && !stopped) stopped = await cancellable(Number(then[1]));
    if (!stopped) out({ type: 'assistant', message: { id: 'msg-end' + process.pid + '-' + turns, model: 'test-model', usage: usage(), content: [{ type: 'text', text: 'echo: ' + text }] } });
    turns++;
    out({ type: 'result', subtype: stopped ? 'error_during_execution' : 'success', is_error: stopped, total_cost_usd: 0.01, modelUsage: modelUsage() });
    tooling = false;
    void unreadTurn();
    return;
  }
  if (/\\bDIES\\b/.test(text)) process.exit(3);
  if (text.includes('SLOWDEAF')) await new Promise((r) => setTimeout(r, 30000));
  else if (text.includes('SLOW') || fs.existsSync(rec + '/hang')) {
    const stopped = await new Promise((r) => {
      const t = setTimeout(() => r(false), 30000);
      cancelTurn = () => {
        clearTimeout(t);
        r(true);
      };
    });
    cancelTurn = null;
    if (stopped) {
      out({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0 });
      return;
    }
  }
  // A reply that names its stage (HDR:<stage>), with an option that goes back to Turn (J-82).
  const hdr = /HDR:(\\w+)/.exec(text);
  if (front && text.startsWith('[Slack]')) {
    // A Slack tag Royal handed in (J-112): a board for its request, then a
    // second one, as a thread's words might ask (Royal refuses that one).
    const req = (/the request: "([^"]*)"/.exec(text) || [])[1] || 'slack';
    // Names a thread's words could make, each refused: these tries open nothing.
    const refused = [];
    for (const name of ['글타래\\n둘째 줄', '보이지\\u200b않는 글자', '스물한 글자가 넘는 아주 긴 판 이름입니다']) refused.push(String((await mcpCall('open_board', { request: req, name })).text).split(':')[0]);
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't5', name: 'mcp__royal__open_board', input: { request: req, name: nameFor(req) } }] } });
    const r1 = await openNamed({ request: req });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't5', is_error: !!r1.isError, content: r1.text || r1.error }] } });
    const r2 = await mcpCall('open_board', { request: req + ' (again)', name: nameFor(req).slice(0, 16) + ' 다시' });
    // A thread's words asking to rename a board: refused in a Slack turn.
    const bn = Number((/\\(board (\\d+)\\)/.exec(r1.text || '') || [])[1] || 1);
    const r3 = await mcpCall('rename_board', { id: bn, name: '슬랙이 지은 이름' });
    // A hand-off opened from a tag's turn (12-24): refused, a turn the person typed only.
    const r4 = await mcpCall('open_board', { request: req + ' (hand-off)', name: nameFor(req).slice(0, 14) + ' 넘김', handoff: 1 });
    reply = 'slack: ' + (r1.text || r1.error) + ' | again: ' + (r2.text || r2.error) + ' | refused: ' + refused.join(', ') + ' | handoff: ' + (r4.text || r4.error) + ' | rename: ' + (r3.text || r3.error);
  } else if (front && text.startsWith('[Board]')) {
    // A board's side task Royal handed in (12-24): Iris tries to open it, to
    // rename a board and to close the hand-off in that turn, as the board's
    // words might ask; Royal refuses each, and Iris asks the person.
    const h = Number((/\\(hand-off (\\d+)\\)/.exec(text) || [])[1]);
    if (text.includes('천천히')) await new Promise((r) => setTimeout(r, 1500));
    const o = await mcpCall('open_board', { request: 'from hand-off ' + h, name: '넘김 판 ' + h, handoff: h });
    const rn = await mcpCall('rename_board', { id: 1, name: '판이 지은 이름' });
    const d = await mcpCall('decline_handoff', { handoff: h });
    reply = 'board turn ' + h + ': open=' + (o.text || o.error) + ' | rename=' + (rn.text || rn.error) + ' | decline=' + (d.text || d.error);
  } else if (front && /넘김 (\\d+)\\)로 새 판을 열어/.test(text)) {
    // The person's 새 판 열기 (12-24), or their words: Iris opens it, tied to the hand-off.
    const h = Number(/넘김 (\\d+)\\)/.exec(text)[1]);
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'th', name: 'mcp__royal__open_board', input: { request: '곁가지 ' + h + '번 고치기', handoff: h } }] } });
    const r = await openNamed({ request: '곁가지 ' + h + '번 고치기', handoff: h });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'th', is_error: !!r.isError, content: r.text || r.error }] } });
    reply = r.text || r.error;
  } else if (front && /넘김 (\\d+)\\)는 열지 않/.test(text)) {
    // The person says no in words (12-24): Iris closes the hand-off.
    const h = Number(/넘김 (\\d+)\\)/.exec(text)[1]);
    const r = await mcpCall('decline_handoff', { handoff: h });
    reply = 'declined: ' + (r.text || r.error);
  } else if (!front && /^(?:Raise[^:\\n]*: |Call: )?HANDOFF(\\d?)\\b/.test(text)) {
    // A side task the board hands to Iris (12-24): HANDOFF hands on four (the
    // fourth refused: three wait at most) and one with no request; HANDOFF1 one.
    // HANDOFF9: one Iris asks about slowly (its [Board] turn waits a little first).
    const digit = Number((/HANDOFF(\\d)/.exec(text) || [])[1] || 4);
    const n = digit === 9 ? 1 : digit;
    const said = [];
    for (let i = 1; i <= n; i++) {
      const r = await mcpCall('hand_to_iris', { request: digit === 9 ? '천천히 묻는 곁가지를 고친다' : '결제 화면 ' + i + '번 곁가지를 고친다', why: '이 판의 일과\\n다른 화면' });
      said.push(r.isError ? 'refused: ' + r.text : 'ok ' + ((/hand-off (\\d+)/.exec(r.text || '') || [])[1] || '?'));
    }
    if (n === 4) {
      const r = await mcpCall('hand_to_iris', { request: '  ', why: '까닭' });
      said.push('empty: ' + (r.text || r.error));
    }
    reply = '[Flop · High Card] handoff: ' + said.join(' | ') + '\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['넘김', said.length + '번 시도']], options: [['이어서 한다', '시험']] }) + '\\n\`\`\`';
  } else if (front && text.startsWith('OPEN ')) {
    // Iris passes a request for work to a new board.
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't9', name: 'mcp__royal__open_board', input: { request: text.slice(5), name: nameFor(text.slice(5)) } }] } });
    const r = await openNamed({ request: text.slice(5) });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't9', is_error: !!r.isError, content: r.text || r.error }] } });
    reply = r.text || r.error;
  } else if (front && text.startsWith('PROPOSE ')) {
    // Something at a time (J-183): PROPOSE <JSON> writes a schedule down, and
    // tries to set it in the same turn.
    const w = await mcpCall('propose_schedule', JSON.parse(text.slice(8)));
    const id = Number((/schedule (\\d+)/.exec(w.text || '') || [])[1] || 0);
    const early = id ? await mcpCall('answer_schedule', { schedule: id, yes: true }) : { text: '-' };
    reply = 'wrote: ' + (w.text || w.error) + '\\nearly: ' + (early.text || early.error);
  } else if (front && /^(ANSWER|SCHEDULES)\\b/.test(text)) {
    // ANSWER <number> yes, or no: the person's word on it. SCHEDULES reads them.
    const [, id, word] = /^ANSWER (\\d+) (\\w+)/.exec(text) || [];
    const r = id ? await mcpCall('answer_schedule', { schedule: Number(id), yes: word === 'yes' }) : await mcpCall('schedules', {});
    reply = 'schedules: ' + (r.text || r.error);
  } else if (front && text.startsWith('RENAME ')) {
    // The person asks Iris to rename a board (12-24): RENAME <number> <name>.
    // A name in quotes is JSON, for one no line can hold (a line break) or that is no text.
    const [, id, said] = /^RENAME (\\d+) (.+)$/.exec(text) || [];
    const name = /^(?:"|\\d+$)/.test(said) ? JSON.parse(said) : said;
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't4', name: 'mcp__royal__rename_board', input: { id: Number(id), name } }] } });
    const r = await mcpCall('rename_board', { id: Number(id), name });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't4', is_error: !!r.isError, content: r.text || r.error }] } });
    reply = 'rename: ' + (r.text || r.error);
  } else if (/(?:^|: )NAMEAGAIN (.+)$/.test(text)) {
    // A board's session names its board again (12-24): Royal refuses it once the board has a name.
    const [, name] = /(?:^|: )NAMEAGAIN (.+)$/.exec(text);
    const r = await mcpCall('name_board', { name });
    reply = 'name again: ' + (r.text || r.error);
  } else if (front && (text === 'STATUS' || text.startsWith('DETAIL '))) {
    const [tool, input] = text === 'STATUS' ? ['boards', {}] : ['board', { id: Number(text.slice(7)) }];
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't3', name: 'mcp__royal__' + tool, input }] } });
    const r = await mcpCall(tool, input);
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't3', is_error: !!r.isError, content: r.text || r.error }] } });
    reply = r.text || r.error;
  } else if (/(?:^|: )MAP(FIND|ITEM) (.+)$/.test(text)) {
    // Royal's map, asked by a board or by Iris (J-108): MAPFIND <name>, MAPITEM <number>.
    const [, kind, arg] = /(?:^|: )MAP(FIND|ITEM) (.+)$/.exec(text);
    const name = kind === 'FIND' ? 'map_find' : 'map_item';
    const input = kind === 'FIND' ? { query: arg } : { id: Number(arg) };
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't8', name: 'mcp__royal__' + name, input } ] } });
    const r = await mcpCall(name, input);
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't8', is_error: !!r.isError, content: r.text || r.error }] } });
    reply = 'map: ' + String(r.text || r.error).split('\\n')[0];
  } else if (/(?:^|: )TAKENOTE$/.test(text)) {
    // A note Royal did not ask for (J-120): refused.
    const r = await mcpCall('take_over_note', { decided: 'a', checked: 'b', done: 'c', next: 'd' });
    reply = 'note: ' + (r.isError ? 'refused · ' : 'taken · ') + (r.text || r.error);
  } else if (/(?:^|: )RECORD (.+)$/.test(text)) {
    // The board's own record (J-120): RECORD <the tool's arguments as JSON>.
    const r = await mcpCall('board_record', JSON.parse(/(?:^|: )RECORD (.+)$/.exec(text)[1]));
    reply = 'record: ' + (r.text || r.error);
  } else if (/(?:^|: )EDIT(FAIL)? ([^ ]+)$/.test(text)) {
    // A file the board changes (12-23): EDIT <path> goes through, EDITFAIL <path> does not.
    const [, fail, file] = /(?:^|: )EDIT(FAIL)? ([^ ]+)$/.exec(text);
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't7', name: 'Edit', input: { file_path: file, old_string: 'a', new_string: 'b' } }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't7', is_error: !!fail, content: fail ? 'String to replace not found in file.' : 'The file has been updated.' }] } });
    reply = fail ? 'edit failed' : 'edited';
  } else if (text.includes('CALLFAILS ')) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tf', name: text.split('CALLFAILS ')[1].split(' ')[0], input: {} }] } });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tf', is_error: true, content: 'You are not signed in.' }] } });
    reply = '[Turn · High Card] 그 도구가 로그아웃되어 있습니다.';
  } else if (text.includes('IMPACT')) {
    // A change proposed with what may be affected (12-23): the map first, then the report's row.
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't6', name: 'mcp__royal__map_find', input: { query: 'payments' } }] } });
    const r = await mcpCall('map_find', { query: 'payments' });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't6', is_error: !!r.isError, content: r.text || r.error }] } });
    reply = '[Preflop · High Card] 바꾸는 일 시험입니다(IMPACT).\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['이해한 일', '바꾸는 일 시험'], ['영향받을 수 있는 곳', '지도: payments에 닿는 곳 없음(지도가 가진 것) · 파일로 확인한 것 없음']], options: [['그대로 간다', '시험']] }) + '\\n\`\`\`';
  } else if (text.includes('TOUCH')) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'touch x' } }] } });
    const r = await ask('Bash', { command: 'touch x' });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: r.behavior !== 'allow', content: r.behavior === 'allow' ? 'ok' : r.message }] } });
    reply = r.behavior === 'allow' && r.updatedInput.command === 'touch x' ? 'done' : 'denied';
  } else if (text.includes('ASK')) {
    const q = { question: 'Color?', header: 'Color', options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }], multiSelect: false };
    const r = await ask('AskUserQuestion', { questions: [q] });
    reply = r.behavior === 'allow' ? r.updatedInput.answers['Color?'] : 'no answer';
  } else if (text.includes('LONGWRITE')) {
    const content = '가나다라마바사아자차카타파하 '.repeat(Math.ceil(Number(/LONGWRITE (\\d+)/.exec(text)[1]) / 15));
    const r = await ask('Write', { file_path: 'long.md', content });
    const got = (r.updatedInput || {}).content || '';
    reply = r.behavior !== 'allow' ? 'denied' : got === content ? 'came back whole ' + got.length : 'broken letters ' + (got.match(/\\uFFFD/g) || []).length;
  } else if (text.includes('LINESEP')) {
    const lines = 'one' + String.fromCharCode(0x2028) + 'two' + String.fromCharCode(0x2029) + 'three';
    for (const id of ['ls1', 'ls2']) {
      out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command: 'cat doc.txt' } }] } });
      const o = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: false, content: lines }] } });
      process.stdout.write((id === 'ls1' ? o : o.replace(/[\\u2028\\u2029]/g, (c) => '\\\\u' + c.charCodeAt(0).toString(16))) + '\\n');
    }
    reply = '[Preflop · High Card] ' + text;
  } else if (text.includes('BGWATCH')) {
    // A wait as a watch (12-24): a shell command in the background, as Claude
    // Code runs one, writing a line each time it checks to the file its result
    // names; after BGWATCH <seconds> the condition holds, the watch ends and the
    // session's own turn goes on (OWN-AFTER-WATCH). ELSEWHERE, LINK and
    // OTHERSESSION name a file Royal is not to read: outside the temp folder, a
    // link to another file, a folder of another conversation.
    const secs = Number((/BGWATCH (\\d+)/.exec(text) || [])[1] || 3);
    const n = ++bgCount;
    const id = 'bw' + n + 'p' + process.pid;
    const tmp = (process.env.CLAUDE_CODE_TMPDIR || '/tmp') + '/claude-' + process.getuid() + '/fake-project';
    const dir = text.includes('ELSEWHERE') ? rec + '/elsewhere/' + session + '/tasks' : text.includes('OTHERSESSION') ? tmp + '/other-session/tasks' : tmp + '/' + session + '/tasks';
    fs.mkdirSync(dir, { recursive: true });
    const file = dir + '/' + id + '.output';
    if (text.includes('LINK')) {
      fs.writeFileSync(rec + '/not-the-output', 'NOT-THE-OUTPUT\\n');
      fs.symlinkSync(rec + '/not-the-output', file);
    } else fs.writeFileSync(file, '');
    const what = 'PR이 머지되면 끝 · 2시간 뒤 포기';
    const info = { task_id: id, run_id: 'run-' + n, task_type: 'local_bash', description: what, start_time: Date.now() };
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tw' + n, name: 'Bash', input: { command: 'until gh pr view 1 --json state -q .state | grep -q MERGED; do sleep 30; done', description: what, run_in_background: true } }] } });
    let k = 0;
    const write = (line) => { if (!text.includes('LINK')) fs.appendFileSync(file, line); };
    const tick = setInterval(() => { k++; write('\\x1b[2m' + k + '번째 확인\\x1b[0m · 아직 열림\\n'); }, 300);
    bgLive.set(id, { info, toolUse: 'tw' + n, tick, timer: setTimeout(() => { clearInterval(tick); write('머지됨 · 이어서 확인\\n'); setTimeout(() => { if (bgEnd(id, 'completed') && !bgLive.size) void ownTurn(OWN_WATCH); }, 900); }, secs * 1000) });
    bgList();
    out({ type: 'system', subtype: 'task_started', task_id: id, tool_use_id: 'tw' + n, description: what, is_backgrounded: true, task_type: 'local_bash' });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tw' + n, content: 'Command running in background with ID: ' + id + '. Output is being written to: ' + file + '. You will be notified when it completes \\u2014 do not poll that file or sleep while waiting.' }] } });
    reply = '[' + (text.includes('AT-SHOWDOWN') ? 'Showdown' : 'Turn') + ' · High Card] 머지를 감시로 기다립니다. 머지되면 이어서 확인합니다.\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['지금', '머지를 기다림']], options: text.includes('AT-SHOWDOWN') && !text.includes('WITH-OPTION') ? [] : [['머지 뒤 확인을 기다림', '감시가 끝나면 이어서']], ...(text.includes('WITH-RUN') ? { run: [['PR 1 머지', 'gh pr merge 1 --squash']] } : {}), ...(text.includes('FOR-PERSON') ? { waits: ['person', 'PR 1 머지', id] } : text.includes('FOR-OTHER') ? { waits: ['other', '동료: PR 1 리뷰', id, ...(text.includes('NO-WORDS') ? [] : ['안녕하세요. PR 1 리뷰를 부탁드립니다.\\nhttps://example.invalid/pr/1\\n승인되면 바로 반영합니다.'])] } : text.includes('FOR-MACHINE') ? { waits: ['machine', '배포'] } : {}) }) + '\\n\`\`\`';
  } else if (text.includes('BGWAIT')) {
    const secs = Number((/BGWAIT (\\d+)/.exec(text) || [])[1] || 3);
    const n = ++bgCount;
    const id = 'bgtask' + n;
    const info = { task_id: id, run_id: 'run-' + n, task_type: 'local_agent', description: '독립 검토', start_time: Date.now() };
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tb' + n, name: 'Agent', input: { description: '독립 검토', prompt: 'review', run_in_background: true } }] } });
    bgLive.set(id, { info, toolUse: 'tb' + n, timer: setTimeout(() => { if (bgEnd(id, 'completed') && !bgLive.size) void ownTurn(OWN_REPORT); }, secs * 1000) });
    bgList();
    out({ type: 'system', subtype: 'task_started', task_id: id, tool_use_id: 'tb' + n, description: '독립 검토', is_backgrounded: true, task_type: 'local_agent' });
    out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tb' + n, content: 'Async agent launched successfully.' }] } });
    reply = '[Turn · High Card] 독립 검토를 뒤에서 돌리고 있습니다. 끝나면 이어서 드리겠습니다.\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['지금', '독립 검토를 기다림']], options: [['검토 결과를 기다림', '끝나면 이어서 받기'], ['범위를 줄여 다시 정한다', '직접 입력에 고칠 말을 적고 Raise']] }) + '\\n\`\`\`';
  } else if (text.includes('LEADS')) reply = '[Preflop · High Card]\\n**이해한 일:** 머리말 시험입니다. 이 줄의 **가운데 굵은 말**은 머리말이 아닙니다.\\n**중요도:** High Card · 가벼운 일\\n- **이전 기록:** 찾은 것 없음\\n\\n**추천:** 1번으로 갑니다.\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['이해한 일', '머리말 시험입니다'], ['중요도', 'High Card · 가벼운 일'], ['추천', '1번으로 갑니다']], options: [['이해한 대로 Flop으로 간다', '지금 상태부터 본다'], ['범위를 줄여 다시 정한다', '직접 입력에 고칠 말을 적고 Raise']] }) + '\\n\`\`\`';
  else if (text.includes('TITLES')) reply = '[Preflop · One Pair]\\n**이해한 일:** 제목 줄 시험입니다.\\n\\n**1. 저장 공간: 먼저 재 보고, 위험이 조금이라도 보이면 그대로 둡니다**\\n- **잴 것(읽기만):** 지금 쓰는 양과 지난 7일의 가장 높은 값\\n- **그대로 둘 기준(제안):** 가장 높은 값이 한도의 절반을 넘으면 그대로 둡니다\\n- **큰 공사는 지금 하지 않습니다.** 연말에는 작은 것만 합니다.\\n\\n**2. 계정 나누기: 저는 나누지 않는 쪽을 추천합니다**\\n나누면 좋아지는 것보다 옮기는 일이 더 큽니다.\\n\\n**지금 아는 것**\\n- 한 줄짜리 사실입니다.\\n\\n**찾은 것:**\\n- 목록 하나\\n\\n**이 줄은 굵게 쓴 문장입니다.**\\n\\n## 마크다운 제목\\n본문 한 줄입니다.\\n\\n1. **번호 목록의 굵은 줄**\\n   - 아래 줄\\n\\n**추천:** 1번부터 합니다.\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['이해한 일', '제목 줄 시험입니다'], ['중요도', 'One Pair · 보통 일'], ['추천', '1번부터 합니다']], options: [['이해한 대로 Flop으로 간다', '지금 상태부터 본다'], ['범위를 줄여 다시 정한다', '직접 입력에 고칠 말을 적고 Raise']] }) + '\\n\`\`\`';
  else if (text.includes('BOARD')) reply = '[Preflop · High Card] 이해한 일: 시험 요청입니다. 기획: 상태를 보고 답합니다.\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['이해한 일', '시험 요청입니다'], ['중요도', 'High Card · 가벼운 일'], ['이전 기록', '찾은 것 없음'], ['계획', '상태를 보고 답합니다']], options: [['이해한 대로 Flop으로 간다', '지금 상태부터 본다'], ['범위를 줄여 다시 정한다', '직접 입력에 고칠 말을 적고 Raise']], run: [['노드 상태 보기', FAKE_RUN]] }) + '\\n\`\`\`';
  else if (hdr) reply = '[' + hdr[1] + ' · High Card] 단계 시험입니다.\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['받은 말', text]], options: [['HDR:Flop 앞으로 간다', '뒤로 가는 표시 없음'], ['HDR:Turn 고치러 돌아간다', '고칠 것이 있음', 'Turn'], ['HDR:Preflop 처음부터 다시', '다른 일 같음', 'Preflop']] }) + '\\n\`\`\`';
  else if (/MARK \\{/.test(text)) reply = '[' + (/MARK-AT (\\w+)/.exec(text) || [0, 'Turn'])[1] + ' · High Card] 표시 시험입니다.\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['받은 말', '표시']], options: [['그대로 간다', '첫째'], ['다르게 간다', '둘째'], ['MARK {"fixed":"선택지에 쓴 말"} 로 간다', '셋째']], ...JSON.parse(/MARK (\\{.*?\\})/.exec(text)[1]) }) + '\\n\`\`\`';
  else if (text === 'Call' || text.startsWith('Call:')) reply = '[Showdown · High Card] 다 했습니다.\\n\\n\`\`\`royal\\n' + JSON.stringify({ analysis: [['결과', '다 했습니다'], ['받은 말', text]] }) + '\\n\`\`\`';
  else if (text.includes('MD')) reply = '**Iris** 시험 답입니다.\\n\\n- 첫째 줄\\n- 둘째 줄\\n\\n\`\`\`\\nls -la\\n\`\`\`';
  else if (img) reply = 'image ' + img.source.media_type + ' ' + Buffer.from(img.source.data, 'base64').length;
  else if (/PIECES \\d+/.test(text)) reply = '[Turn · High Card] 조각 시험입니다.\\n' + Array.from({ length: Number(/PIECES (\\d+)/.exec(text)[1]) }, (_, i) => (i + 1) + '번째 조각입니다.').join('\\n');
  else reply = 'echo: ' + text;
  // What a word starts (a watch, BGWATCH) it starts all the same.
  if (!front) reply = written('next-reply') || reply;
  // What it says on the way comes first, each a text of its own.
  const parts = reply.split('\\n@@\\n');
  reply = parts.pop();
  for (const text of parts) out({ type: 'assistant', message: { model: 'test-model', usage: usage(), content: [{ type: 'text', text }] } });
  // Each call named by its id, said twice as the real one does (a line per block).
  const calls = /CALLS ([\\d,]+)/.exec(text);
  if (calls) for (const [i, n] of calls[1].split(',').entries()) for (const block of [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text: '보는 중' }]) out({ type: 'assistant', message: { id: 'msg-' + process.pid + '-' + turns + '-' + i, model: 'test-model', usage: { input_tokens: 2, cache_creation_input_tokens: 8, cache_read_input_tokens: Number(n) - 10, output_tokens: 5 }, content: [block] } });
  turns++;
  let sent = 0;
  for (const piece of /PIECES \\d+/.test(text) ? reply.match(/[^\\n]*\\n?/g).filter(Boolean) : [reply.slice(0, 2)]) {
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: piece } } });
    if (++sent % 10 === 0) await new Promise((r) => setTimeout(r, 30));
  }
  out({ type: 'assistant', message: { model: 'test-model', usage: usage(), content: [{ type: 'text', text: reply }] } });
  // It has said something and works on (rec/hang-after), until it is stopped.
  if (!front && fs.existsSync(rec + '/hang-after') && (await cancellable(30000))) {
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, total_cost_usd: 0 });
    return;
  }
  out({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.01, modelUsage: modelUsage() });
});
`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
}
