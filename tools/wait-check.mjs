// Boards that wait for the person's own step (J-141), and what else happens
// meanwhile: the built core with a stand-in claude that plays a script.
//   node build.mjs && node tools/wait-check.mjs
// Nothing goes over the network and no real agent runs. The scenes run side by
// side, so the whole takes as long as the longest of them.
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const electron = createRequire(import.meta.url)('electron');
let failed = 0;
let passed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  ok ? passed++ : failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${String(got).slice(0, 300)}${ok ? '' : ` (want ${want})`}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- The stand-in: one turn at a time, as the real one (a message, or the
// notice that background work ended, waits for the turn under way). A message
// holds its script, {"do": [steps], "own": {<work>: [steps]}}:
//   ["bg", id, kind, what, ms]  background work that ends after ms (0: never)
//   ["wait", ms]                the turn goes on for so long (a stop ends it)
//   ["size", n]                 how much one call reads from now on
//   ["ask"]                     asks to run a command
//   ["die", ms]                 the process ends after ms (killed when below 0)
//   ["say", text]               the reply's words
// own: what the session's own turn does when that work has ended. rec/slow: ms
// from the end of the work to that turn; rec/gamma: a server not seen before.
function writeStandIn(bin, rec) {
  writeFileSync(
    join(bin, 'claude'),
    `#!${process.execPath}
const fs = require('fs');
const { spawn } = require('child_process');
const a = process.argv.slice(2);
const rec = ${JSON.stringify(rec)};
if (a[0] === '--version') { console.log('2.1.300 (Claude Code)'); process.exit(0); }
if (a[0] === 'auth') { console.log('{"loggedIn": true, "authMethod": "claude.ai"}'); process.exit(0); }
if (a[0] === 'mcp') { console.log(''); process.exit(0); }
const note = (o) => fs.appendFileSync(rec + '/trace', JSON.stringify({ pid: process.pid, ...o }) + '\\n');
const flag = (f) => (a.includes(f) ? a[a.indexOf(f) + 1] : undefined);
const session = flag('--resume') || 'sess-' + process.pid;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let size = 60000;
const usage = () => ({ input_tokens: 2, cache_creation_input_tokens: 1000, cache_read_input_tokens: size - 1002, output_tokens: 50 });
const live = new Map();
const own = {};
const queue = [];
let running = false;
let cancel = null;
const list = () => out({ type: 'system', subtype: 'background_tasks_changed', tasks: [...live.values()].map((t) => t.info) });
function finish(id) {
  const t = live.get(id);
  if (!t) return false;
  clearTimeout(t.timer);
  live.delete(id);
  list();
  setTimeout(() => { queue.push({ notice: id }); next(); }, fs.existsSync(rec + '/slow') ? Number(fs.readFileSync(rec + '/slow', 'utf8')) : 5);
  return true;
}
function royal(name, args) {
  return new Promise((resolve) => {
    const cfg = JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')).mcpServers.royal;
    const p = spawn(cfg.command, cfg.args, { env: { ...process.env, ...cfg.env }, stdio: ['pipe', 'pipe', 'inherit'] });
    const send = (m) => p.stdin.write(JSON.stringify(m) + '\\n');
    let buf = '';
    p.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d;
      for (let nl; (nl = buf.indexOf('\\n')) >= 0; ) {
        const m = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (m.id === 1) send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } });
        if (m.id === 3) { p.kill(); resolve(m.error ? m.error.message : m.result.content[0].text); }
      }
    });
    send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stand-in', version: '0' } } });
  });
}
const pause = (ms) => new Promise((r) => {
  const t = setTimeout(() => { cancel = null; r(false); }, ms);
  cancel = () => { clearTimeout(t); cancel = null; r(true); };
});
async function turn(steps) {
  running = true;
  out({ type: 'system', subtype: 'init', session_id: session, model: 'test-model', slash_commands: [] });
  let stopped = false;
  for (const [k, ...v] of steps) {
    if (k === 'bg') {
      const [id, kind, what, ms] = v;
      live.set(id, { info: { task_id: id, task_type: kind, description: what, start_time: Date.now() }, timer: ms ? setTimeout(() => finish(id), ms) : null });
      list();
    } else if (k === 'wait') { if ((stopped = await pause(v[0]))) break; }
    else if (k === 'size') size = v[0];
    else if (k === 'die') setTimeout(() => (v[0] < 0 ? process.kill(process.pid, 'SIGKILL') : process.exit(1)), Math.abs(v[0]));
    else if (k === 'ask') note({ asked: JSON.parse(await royal('ask', { tool_name: 'Bash', input: { command: 'gh pr checks 1' }, tool_use_id: 't1' })).behavior });
    else if (k === 'note') { await royal('take_over_note', { decided: 'd', checked: 'c', done: 'o', next: 'n' }); note({ noted: true }); }
    else if (k === 'say') out({ type: 'assistant', message: { model: 'test-model', usage: usage(), content: [{ type: 'text', text: v[0] }] } });
  }
  out({ type: 'result', subtype: stopped ? 'error_during_execution' : 'success', is_error: stopped, total_cost_usd: 0.01, modelUsage: { 'test-model': { inputTokens: 2, outputTokens: 50, contextWindow: 1000000 } } });
  running = false;
  setTimeout(next, 5);
}
function next() {
  if (running || !queue.length) return;
  const q = queue.shift();
  if (q.notice) return void turn(own[q.notice] || [['say', '[Turn · High Card] ' + q.notice + ' is over']]);
  if (/^\\[Royal\\] (?:This board's conversation has grown long|Royal has no note yet)/.test(q.text)) return void turn([['wait', 200], ['note'], ['say', 'ok']]);
  // The last one: Royal's own lines before the message may hold the board's title.
  const at = q.text.lastIndexOf('{"do"');
  const s = at < 0 ? { do: [['say', '[Turn · High Card] echo']] } : JSON.parse(q.text.slice(at, q.text.lastIndexOf('}') + 1));
  Object.assign(own, s.own || {});
  void turn(s.do);
}
let buf = '';
process.stdin.setEncoding('utf8').on('data', (d) => {
  buf += d;
  for (let nl; (nl = buf.indexOf('\\n')) >= 0; ) {
    const m = JSON.parse(buf.slice(0, nl));
    buf = buf.slice(nl + 1);
    if (m.type !== 'control_request') {
      queue.push({ text: (m.message.content.find((x) => x.type === 'text') || {}).text || '' });
      setTimeout(next, 5);
      continue;
    }
    const r = m.request;
    const answer = (o) => out({ type: 'control_response', response: { subtype: 'success', request_id: m.request_id, response: {}, ...o } });
    if (r.subtype === 'stop_task') answer(finish(r.task_id) ? {} : { subtype: 'error', error: 'No task found' });
    else if (r.subtype === 'mcp_status') answer({ response: { mcpServers: fs.existsSync(rec + '/gamma') ? [{ name: 'gamma', status: 'connected' }] : [] } });
    else if (r.subtype === 'initialize') answer({ response: { models: [{ value: 'opus', resolvedModel: 'x', displayName: 'Opus', supportsEffort: true, supportedEffortLevels: ['high'] }] } });
    else { answer({}); if (r.subtype === 'interrupt' && cancel) cancel(); }
  }
});
process.stdin.on('end', () => process.exit(0));
`,
  );
  chmodSync(join(bin, 'claude'), 0o755);
}

// ---- A core of its own, on a data folder of its own.
async function start() {
  const root = mkdtempSync(join(tmpdir(), 'royal-wait-'));
  const [home, bin, data, work, rec] = ['home', 'bin', 'data', 'work', 'rec'].map((d) => join(root, d));
  for (const d of [home, bin, data, work, rec]) mkdirSync(d, { recursive: true });
  writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
  writeStandIn(bin, rec);
  let core;
  let n = 1;
  let log = '';
  const pending = new Map();
  const news = [];
  const boot = () => {
    core = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, ROYAL_AI_WORK: 'off', ROYAL_NOTE_END_MS: '300', ROYAL_QUIET_MS: '1500', HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
    core.stderr.on('data', (d) => (log += d));
    let buf = '';
    core.stdout.setEncoding('utf8').on('data', (d) => {
      buf += d;
      for (let nl; (nl = buf.indexOf('\n')) >= 0; ) {
        const m = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (m.event === 'iris.event' && m.params.type === 'board') news.push(m.params);
        const p = m.event ? undefined : pending.get(m.id);
        pending.delete(m.id);
        if (p) (m.error ? p.no(new Error(m.error.message)) : p.yes(m.result));
      }
    });
  };
  const call = (method, params = {}) =>
    new Promise((yes, no) => {
      const id = n++;
      pending.set(id, { yes, no });
      core.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  const gone = async () => {
    const over = new Promise((r) => core.on('exit', r));
    core.stdin.end();
    await over;
  };
  const view = (id) => call('boards.view', { id });
  const until = async (what, cond, ms = 20_000) => {
    for (const t = Date.now(); !(await cond()); await wait(25)) if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
  };
  const reports = async (id) => (await view(id)).records.filter((r) => r.kind === 'report').map((r) => r.text.split('\n')[0]);
  const reported = (id, k) => until(`report ${k} of board ${id}`, async () => (await reports(id)).length >= k);
  boot();
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  await call('iris.folder', { folder: work });
  return {
    rec, call, view, until, reports, reported,
    told: (id, words) => news.filter((x) => x.id === id && x.text.includes(words)).map((x) => x.text),
    // Opened with a script, and what its first report left.
    open: async (script) => {
      const b = await call('boards.open', { task: JSON.stringify(script) });
      await reported(b.id, 1);
      await wait(120);
      return b.id;
    },
    // The states a board goes through from now on, until asked.
    course: (id) => {
      const seen = [];
      let on = true;
      void (async () => {
        for (; on; await wait(15)) {
          const v = await view(id).catch(() => null);
          if (v && seen.at(-1) !== v.state) seen.push(v.state);
        }
      })();
      return () => {
        on = false;
        return seen.join(' > ');
      };
    },
    kept: () => {
      const db = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
      const rows = db.prepare("SELECT s.key, b.state FROM settings s JOIN boards b ON s.key = 'board.' || b.id || '.hand' WHERE b.state IN ('done', 'folded')").all();
      db.close();
      return rows.length;
    },
    raise: (id, script) => call('boards.raise', { id, text: JSON.stringify(script) }),
    callOwn: (id, script) => call('boards.press', { id, button: 'call', pick: 'own', text: JSON.stringify(script) }),
    stands: async (id) => stands(await view(id)),
    trace: () => (existsSync(join(rec, 'trace')) ? readFileSync(join(rec, 'trace'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []),
    again: async () => {
      await gone();
      boot();
    },
    log: () => log,
    end: async () => {
      await gone();
      await wait(100);
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const stands = (v) => `${v.state} ${v.bg.length} ${v.hand ? `${v.hand.what || '(by hand)'}, ${v.hand.watched ? 'watched' : 'not watched'}` : 'no step'}`;
const report = (head, o = {}) => ['say', `[${head} · High Card] words\n\n\`\`\`royal\n${JSON.stringify({ analysis: [['지금', 'x']], options: [['간다', 'a']], ...o })}\n\`\`\``];
const MERGE = { waits: ['person', 'PR 1 머지'] };
const watch = (ms, id = 'w1') => ['bg', id, 'local_bash', 'PR 1이 머지되면 끝', ms];
const helper = (ms) => ['bg', 'x1', 'local_agent', '독립 검토', ms];

// Each scene with its results, printed in the scenes' order once all are over.
const scenes = [];
const scene = (name, run) => scenes.push({ name, run });

// ---- Someone else's step (J-161): the person is called the same, with the words to send.
const REVIEW = '안녕하세요. PR 1 리뷰를 부탁드립니다.\nhttps://example.invalid/pr/1';
const CODE = '이 명령을 돌려 주세요.\n```\nkubectl get pods\n```\n결과를 여기에 적어 주세요.';
const review = (...more) => ({ waits: ['other', '동료: PR 1 리뷰', ...more] });
const words = (v) => JSON.stringify(v.hand?.words ?? null);
scene('someone else’s step', async (r, h) => {
  const at = async (id) => `${await h.stands(id)} ${words(await h.view(id))}`;
  const id = await h.open({ do: [watch(1500), report('Turn', review('w1', REVIEW))], own: { w1: [['wait', 200], report('Turn')] } });
  r('the person is called, with whose step it is and the words to send, whole', await at(id), `mine 1 동료: PR 1 리뷰, watched ${JSON.stringify(REVIEW)}`);
  r('Iris is told once that it is someone else’s', h.told(id, '기다립니다').join(' / '), '다른 사람이 할 일을 기다립니다 · 동료: PR 1 리뷰');
  await h.reported(id, 2);
  await wait(150);
  r('once it is done the board goes on by itself', await at(id), 'mine 0 no step null');
  await Promise.all(
    [
      ['the id left out: its words are not taken for one', [REVIEW], REVIEW],
      ['no words: whose step and what, to send', ['w1'], '동료: PR 1 리뷰'],
      ['blank lines at the ends of the words go', ['w1', `\n\n${REVIEW}\n \n`], REVIEW],
      // Such words end the block's own fence no more than any other text of it.
      ['words with a piece of code in them', ['w1', CODE], CODE],
      ['an id with more around it is not words to send', ['ID: w1'], '동료: PR 1 리뷰'],
      ['nor with what it watches', ['w1 (PR 1이 머지되면 끝, 2시간 뒤 포기하는 감시)'], '동료: PR 1 리뷰'],
    ].map(async ([name, more, want]) => r(name, await at(await h.open({ do: [watch(0), report('Turn', review(...more))] })), `mine 1 동료: PR 1 리뷰, watched ${JSON.stringify(want)}`)),
  );
  const bare = await h.open({ do: [watch(0), report('Turn', { waits: ['other'] })] });
  r('nothing said but that it is someone else’s: they are called, with nothing to copy', await at(bare), 'mine 1 (by hand), watched ""');
  // A step is the same by its name; not when it goes from one to the other.
  const same = { waits: ['other', 'PR 1 머지', 'w1', REVIEW] };
  await Promise.all(
    [
      ['someone else’s, put off, then the person’s own', same, MERGE, 'mine 1 PR 1 머지, watched null'],
      ['the person’s own, put off, then someone else’s', MERGE, same, `mine 1 PR 1 머지, watched ${JSON.stringify(REVIEW)}`],
      ['someone else’s still, in other words', same, { waits: ['other', 'PR 1 머지', 'w2', CODE] }, `later 1 PR 1 머지, watched ${JSON.stringify(CODE)}`],
    ].map(async ([name, first, then, want]) => {
      const x = await h.open({ do: [watch(1200), report('Turn', first)], own: { w1: [watch(0, 'w2'), report('Turn', then)] } });
      await h.call('boards.press', { id: x, button: 'check' });
      await h.reported(x, 2);
      await wait(150);
      r(name, await at(x), want);
    }),
  );
  const dead = await h.open({ do: [['die', 900], watch(0), report('Turn', review('w1', REVIEW))] });
  await h.until('the process gone', async () => (await h.view(dead)).bg.length === 0);
  await wait(900);
  r('its watch died: the person is told what to do then, the words still there', `${await at(dead)} | ${h.told(dead, '지켜보기가 끝났습니다').join(' / ')}`, `mine 0 동료: PR 1 리뷰, not watched ${JSON.stringify(REVIEW)} | 지켜보기가 끝났습니다 · 그 일이 되면 판에 알려 주세요 · 동료: PR 1 리뷰`);
  const next = await h.open({ do: [watch(900), report('Turn', review('w1', REVIEW))], own: { w1: [watch(0, 'w2'), report('Turn', MERGE)] } });
  await h.reported(next, 2);
  await wait(150);
  r('then a step of the person’s own', await at(next), 'mine 1 PR 1 머지, watched null');
});

// The block a card is drawn from may hold pieces with fences of their own.
scene('a piece with a fence in it', async (r, h) => {
  const file = '# 제목\n```yaml\nreplicas: 3\n```\n끝';
  const id = await h.open({ do: [report('Turn', { run: [['README.md에 넣을 글', file]] })] });
  const v = await h.view(id);
  r('the card is whole, and so is the piece', JSON.stringify([v.card?.options.length, v.card?.run, v.words]), JSON.stringify([1, [['README.md에 넣을 글', file]], 'words']));
  const two = await h.open({ do: [['say', '[Turn · High Card] 앞\n```royal\n{"options":[["옛것","a"]]}\n```\n가운데\n```royal\n{"options":[["새것","a"]]}\n```']] });
  const w = await h.view(two);
  r('of two blocks the last counts', `${w.card?.options[0]?.[0]} ${w.words.includes('옛것')} ${w.words.includes('새것')}`, '새것 true false');
  const broken = await h.open({ do: [['say', '[Turn · High Card] 앞\n```royal\n{"options":[["옛것","a"]]}\n```\n```royal\n{"options":[["깨짐"\n```']] });
  const b = await h.view(broken);
  r('a last block that does not read is no card, and its words are shown', `${b.card} ${b.words.includes('깨짐')}`, 'null true');
});

// ---- The step is done, and other work of the session's goes on.
for (const [name, kind] of [['an agent', 'local_agent'], ['another command', 'local_bash']])
  scene(`done while ${name} of the session's runs`, async (r, h) => {
    const id = await h.open({ do: [watch(1200), ['bg', 'x1', kind, '독립 검토', 6000], report('Turn', MERGE)], own: { w1: [['wait', 200], report('Turn')], x1: [report('Turn')] } });
    r('first the step is theirs', await h.stands(id), 'mine 2 PR 1 머지, watched');
    await h.reported(id, 2);
    await wait(150);
    r('then nothing is asked of them again', await h.stands(id), 'going 1 no step');
  });
scene('an agent beside the watch ends first', async (r, h) => {
  const id = await h.open({ do: [watch(0), helper(900), report('Turn', MERGE)], own: { x1: [['wait', 200], report('Turn')] } });
  await h.reported(id, 2);
  await wait(150);
  r('the step is still theirs, although the report says nothing of it', await h.stands(id), 'mine 1 PR 1 머지, watched');
});

// ---- A long board: the session's own turn comes before the note for a new one.
scene('a long board, the watch ending during the reply to a Raise', async (r, h) => {
  const id = await h.open({
    do: [['size', 300_000], watch(1500), report('Turn', MERGE)],
    own: { w1: [['bg', 'd1', 'local_bash', '배포가 끝나면 끝', 1500], ['ask'], report('Turn', { waits: ['machine', '배포'] })], d1: [['wait', 200], report('River')] },
  });
  await h.raise(id, { do: [['wait', 2200], report('Turn', MERGE)] });
  await h.until('the approval its own turn asks for', async () => (await h.view(id)).asks.length === 1);
  await h.call('boards.answer', { id, ask: (await h.view(id)).asks[0].id, allow: true });
  await h.reported(id, 3);
  await wait(150);
  r('its own report is kept, and what it left goes on', await h.stands(id), 'going 1 no step');
  await h.reported(id, 4);
  await h.until('the new session', async () => (await h.view(id)).takeover.now === 'ready');
  // The process that asked for the approval is this board's.
  const { pid } = h.trace().find((x) => x.asked);
  r('then the board is handed to a new session, once', `${(await h.reports(id)).length} reports, ${h.trace().filter((x) => x.noted && x.pid === pid).length} note, ${(await h.view(id)).state}`, '4 reports, 1 note, mine');
});
// These two on the core whose agent takes a moment to start its own turn.
const slow = [];
const slowly = (name, run) => slow.push({ name, run });
slowly('a long board, a Call as the watch ends', async (r, h) => {
  const id = await h.open({ do: [['size', 300_000], watch(1000), report('Turn', MERGE)], own: { w1: [['wait', 400], report('Turn')] } });
  await h.until('the watch over', async () => (await h.view(id)).bg.length === 0);
  await h.callOwn(id, { do: [['wait', 300], report('River')] });
  await h.until('the new session', async () => (await h.view(id)).takeover.now === 'ready');
  r('no report is lost to the note', (await h.reports(id)).join(' > '), '[Turn · High Card] words > [River · High Card] words > [Turn · High Card] words');
});
slowly('a long board at Showdown, a Raise as the watch ends', async (r, h) => {
  const id = await h.open({ do: [['size', 300_000], watch(1000), report('Showdown', MERGE)], own: { w1: [['wait', 400], report('Showdown')] } });
  await h.until('the watch over', async () => (await h.view(id)).bg.length === 0);
  await h.raise(id, { do: [['wait', 300], report('Showdown')] });
  await h.reported(id, 3);
  r('no report is lost to the note', `${(await h.reports(id)).length} ${(await h.view(id)).takeover.now}`, '3 null');
});

// ---- The stage goes with the word the work was started under (J-82).
scene('a Raise asked and answered while a Call’s watch runs', async (r, h) => {
  const id = await h.open({ do: [report('Flop')] });
  await h.callOwn(id, { do: [watch(1500), report('Turn', MERGE)], own: { w1: [report('Showdown')] } });
  await h.reported(id, 2);
  await wait(100);
  await h.raise(id, { do: [report('River', MERGE)] });
  await h.reported(id, 3);
  await wait(100);
  r('the answer to the Raise keeps the stage', (await h.view(id)).stage, 'Turn');
  await h.reported(id, 4);
  await wait(100);
  r('the watch’s own report moves it, as the Call’s', (await h.view(id)).stage, 'Showdown');
});
scene('work a Raise started', async (r, h) => {
  const id = await h.open({ do: [report('Flop')] });
  await h.raise(id, { do: [['bg', 'd1', 'local_bash', '시험', 700], report('Flop')], own: { d1: [report('Turn')] } });
  await h.reported(id, 3);
  await wait(100);
  r('its own report is the Raise’s still: the stage stays', (await h.view(id)).stage, 'Flop');
});

// ---- Put off (Check): back when the step is done, and only then.
const putOff = async (h, script, seen = {}) => {
  const id = await h.open(script);
  await h.call('boards.press', { id, button: 'check', note: '내일' });
  const course = h.course(id);
  await h.reported(id, 2);
  await wait(150);
  seen.course = course();
  return id;
};
scene('put off, and an agent beside the watch ends', async (r, h) => {
  const seen = {};
  const id = await putOff(h, { do: [watch(0), helper(900), report('Turn', MERGE)], own: { x1: [['wait', 300], report('Turn')] } }, seen);
  r('it is put off again', await h.stands(id), 'later 1 PR 1 머지, watched');
  r('and shows that it works while it does', seen.course, 'later > going > later');
});
scene('put off, and the watch gives up', async (r, h) => {
  const id = await putOff(h, { do: [watch(900), report('Turn', MERGE)], own: { w1: [report('Turn', { waits: ['person', 'PR 1  머지.'] })] } });
  r('it is put off again, and says that nothing watches', `${await h.stands(id)} | ${h.told(id, '지켜보기가 끝났습니다').length}`, 'later 0 PR 1  머지., not watched | 1');
});
scene('put off, the step done, and another one to do', async (r, h) => {
  const id = await putOff(h, { do: [watch(900), report('Turn', MERGE)], own: { w1: [watch(0, 'w2'), report('Turn', { waits: ['person', 'PR 2 머지'] })] } });
  r('it comes to the person with that', await h.stands(id), 'mine 1 PR 2 머지, watched');
});
scene('put off, the step done, and another one its list alone tells', async (r, h) => {
  const run = (n) => ({ run: [['머지', `gh pr merge ${n}`]] });
  const id = await putOff(h, { do: [watch(900), report('Turn', run(1))], own: { w1: [watch(0, 'w2'), report('Turn', run(2))] } });
  r('it comes to the person with that', await h.stands(id), 'mine 1 (by hand), watched');
});
scene('put off, and the step done', async (r, h) => {
  const id = await putOff(h, { do: [watch(900), report('Turn', MERGE)], own: { w1: [report('River')] } });
  r('it comes back to the person', await h.stands(id), 'mine 0 no step');
});
scene('put off, the step done, and more to wait for', async (r, h) => {
  const id = await putOff(h, { do: [watch(900), report('Turn', MERGE)], own: { w1: [['bg', 'd1', 'local_bash', '배포가 끝나면 끝', 900], report('Turn', { waits: ['machine', '배포'] })], d1: [report('River')] } });
  r('it works on', await h.stands(id), 'going 1 no step');
  await h.reported(id, 3);
  await wait(150);
  r('and then comes to the person', await h.stands(id), 'mine 0 no step');
});

// ---- The session says which command watches for the step.
const NAMED = { waits: ['person', 'PR 1 머지', 'w1'] };
scene('the watch named, and another command ends first', async (r, h) => {
  const id = await h.open({ do: [['bg', 'x1', 'local_bash', '개발 서버', 900], watch(0), report('Turn', NAMED)], own: { x1: [report('Turn')] } });
  await h.reported(id, 2);
  await wait(150);
  r('the step is still theirs, although the report says nothing of it', await h.stands(id), 'mine 1 PR 1 머지, watched');
});
scene('put off until two steps, one watch each, both named', async (r, h) => {
  const id = await putOff(h, { do: [['bg', 'x1', 'local_bash', '개발 서버', 0], watch(0), watch(900, 'w2'), report('Turn', { waits: ['person', 'PR 1, 2 머지', 'w1 w2'] })], own: { w2: [watch(0, 'w3'), report('Turn', { waits: ['person', 'PR 12 머지', 'ID: w3'] })] } });
  r('one done and other words for the rest: it comes to the person', await h.stands(id), 'mine 3 PR 12 머지, watched');
});
scene('the watch named, and a Raise answered with new work left', async (r, h) => {
  const id = await h.open({ do: [watch(0), report('Turn', NAMED)] });
  await h.raise(id, { do: [['bg', 't1', 'local_bash', '시험', 700], report('Turn')], own: { t1: [report('Turn')] } });
  await h.reported(id, 3);
  await wait(150);
  r('the step is still theirs once that has ended', await h.stands(id), 'mine 1 PR 1 머지, watched');
});

// ---- A reply cut short by the end of its process.
scene('the session dies in the middle of a reply', async (r, h) => {
  const b = await h.call('boards.open', { task: JSON.stringify({ do: [['die', 400], ['wait', 5000], report('Turn')] }) });
  await h.until('the board told', async () => (await h.view(b.id)).state === 'mine');
  r('the board comes to the person, who is told', `${await h.stands(b.id)} | ${h.told(b.id, '답이 끊겼습니다').length}`, 'mine 0 no step | 1');
  await h.raise(b.id, { do: [report('Turn')] });
  await h.reported(b.id, 1);
  await wait(150);
  r('and goes on with their next word', await h.stands(b.id), 'mine 0 no step');
});
scene('the session dies in a reply while its watch runs', async (r, h) => {
  const id = await h.open({ do: [watch(0), report('Turn', MERGE)] });
  await h.raise(id, { do: [['die', 300], ['wait', 5000], report('Turn')] });
  await h.until('the board told', async () => (await h.view(id)).state === 'mine');
  await wait(1900);
  r('the person is told once of both', `${await h.stands(id)} | ${h.told(id, '답이 끊겼습니다').length} ${h.told(id, '지켜보기가 끝났습니다').length}`, 'mine 0 PR 1 머지, not watched | 1 0');
});
scene('put off, and the session killed in its own turn', async (r, h) => {
  const id = await h.open({ do: [watch(900), report('Turn', MERGE)], own: { w1: [['die', -300], ['wait', 5000], report('Turn')] } });
  await h.call('boards.press', { id, button: 'check' });
  await h.until('the board told', async () => (await h.view(id)).state === 'mine');
  await wait(1900);
  r('it comes to the person, who is told once', `${await h.stands(id)} | ${h.told(id, '답이 끊겼습니다').length} ${h.told(id, '지켜보기가 끝났습니다').length}`, 'mine 0 PR 1 머지, not watched | 1 0');
});

// ---- The day's end leaves a board at Showdown whose step is still to do.
scene('the day’s end, a step to do and nothing watching', async (r, h) => {
  const id = await h.open({ do: [watch(0), report('Showdown', MERGE)] });
  await h.call('boards.stop', { id });
  await wait(300);
  const day = await h.call('boards.endDay', { call: [id] });
  r('it is not ended', `${day.ended.length} ${day.failed.length} ${await h.stands(id)}`, '0 1 mine 0 PR 1 머지, not watched');
});

// ---- 멈춤, a restart, and a watch that dies.
const RUN = { run: [['PR 1 머지', 'gh pr merge 1']] };
const kept = [
  ['said by the session', MERGE, false],
  ['from its list for the person’s hand', RUN, false],
  ['said, then a Raise answered without it', MERGE, true],
  ['someone else’s, with the words to send', review('w1', REVIEW), true],
];
const waiting = async (h, extra, raise) => {
  const id = await h.open({ do: [watch(0), report('Turn', extra)] });
  if (raise) {
    await h.raise(id, { do: [report('Turn')] });
    await h.reported(id, 2);
    await wait(120);
  }
  return id;
};
const alone = [];
const lone = (name, run) => alone.push({ name, run });
lone('멈춤 and a restart', async (r, h) => {
  const left = [];
  const stopped = [];
  // The app closed in the middle of the turn that goes on from the step.
  const cut = await h.open({ do: [watch(5000), report('Turn', MERGE)], own: { w1: [['wait', 20_000], report('River')] } });
  await h.call('boards.press', { id: cut, button: 'check' });
  await Promise.all(
    kept.map(async ([name, extra, raise], i) => {
      const what = extra.waits?.[1] ?? '(by hand)';
      const id = await waiting(h, extra, raise);
      r(`${name}: watched`, await h.stands(id), `mine 1 ${what}, watched`);
      r(`${name}: 멈춤 says at once that nothing watches`, (await h.call('boards.stop', { id })).hand?.watched, false);
      stopped.push(id);
      await wait(2200);
      r(`${name}: 멈춤 leaves the step to do`, await h.stands(id), `mine 0 ${what}, not watched`);
      left[i] = [name, what, await waiting(h, extra, raise)];
    }),
  );
  r('멈춤 is the person’s own press: no word that the watch is over', stopped.flatMap((id) => h.told(id, '지켜보기가 끝났습니다')).length, 0);
  await h.until('the board put off at work', async () => (await h.view(cut)).state === 'going');
  await h.again();
  r('closed while a board put off went on by itself: it comes to the person', await h.stands(cut), 'mine 0 PR 1 머지, not watched');
  for (const [name, what, id] of left) r(`${name}: so does a restart`, await h.stands(id), `mine 0 ${what}, not watched`);
  r('and the words to send', words(await h.view(left.at(-1)[2])), JSON.stringify(REVIEW));
});
lone('the watch dies with the session’s process', async (r, h) => {
  const id = await h.open({ do: [['die', 900], watch(0), report('Turn', MERGE)] });
  r('watched until then', await h.stands(id), 'mine 1 PR 1 머지, watched');
  await h.until('the process gone', async () => (await h.view(id)).bg.length === 0);
  await wait(900);
  r('the card says so soon, and the person is told once', `${await h.stands(id)} | ${h.told(id, '지켜보기가 끝났습니다').join(' / ')}`, 'mine 0 PR 1 머지, not watched | 지켜보기가 끝났습니다 · 하신 뒤 판에 알려 주세요 · PR 1 머지');
  writeFileSync(join(h.rec, 'gamma'), '');
  const g = await h.open({ do: [watch(0), ['wait', 200], report('Turn', MERGE)] });
  await wait(900);
  r('and when Royal starts it again for a new server', `${await h.stands(g)} | ${h.told(g, '지켜보기가 끝났습니다').length}`, 'mine 0 PR 1 머지, not watched | 1');
});

const running = [];
const play = async (list, h) => {
  const out = await Promise.all(
    list.map(async ({ name, run }) => {
      const rows = [];
      await run((label, got, want) => rows.push([`${name}: ${label}`, got, want]), h).catch((e) => rows.push([`${name}: ${e.message}`, 'failed', 'done']));
      return rows;
    }),
  );
  return out.flat();
};
try {
  // The second core's agent takes a moment to start its own turn, so that a
  // Call comes in between; the third's restarts and dies.
  const [one, two, three] = await Promise.all([start(), start(), start()]);
  writeFileSync(join(two.rec, 'slow'), '400');
  running.push(one, two, three);
  const parts = await Promise.all([
    play(scenes, one),
    play(slow, two),
    (async () => {
      const rows = [];
      for (const s of alone) rows.push(...(await play([s], three)));
      return rows;
    })(),
  ]);
  for (const row of parts.flat()) expect(...row);
  // Boards that have ended keep no step to do.
  for (const b of await one.call('boards.list')) if (b.hand) await one.call('boards.press', { id: b.id, button: 'fold' });
  expect('a board that has ended keeps no step to do', one.kept(), 0);
  expect('nothing went wrong on the way (core log)', running.map((h) => h.log()).join('').split('\n').filter((l) => /takeover:|Error/.test(l)).join(' | '), '');
} catch (e) {
  console.error('check failed:', e.message);
  failed++;
} finally {
  await Promise.all(running.map((h) => h.end().catch(() => undefined)));
  console.log(failed ? `wait-check: ${failed} failed (${passed} passed)` : `wait-check: ok (${passed})`);
  process.exitCode = failed ? 1 : 0;
}
