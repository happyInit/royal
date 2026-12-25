// Checks the map (J-69 ~ J-74) with the built core and a stand-in claude.
//   node tools/map-check.mjs
// Two example repos in a temp folder: a config repo (deploy documents, a
// Secret with a made-up value, a value file, the agent's own settings file)
// and a code repo that calls a service of the first. The stand-in answers the
// reading agent from the folder it was started in (citing real lines, plus one
// line that is not there) and says '가리킨다' to every sorting entry. It writes
// down each run's arguments, folder, what the folder held and what it was
// handed. Then two package repos, one importing the other, and the code repo
// importing them: what it may call through them (지도 ㉠). Then routes that
// send paths to services, and the code repo writing paths: which are
// candidates, and a route added later asks the code repo about its paths
// only (길 읽기). Nothing goes over the network.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const electron = require('electron');
let failed = 0;
const expect = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const root = mkdtempSync(join(tmpdir(), 'royal-map-'));
const [home, bin, data, rec] = ['home', 'bin', 'data', 'rec'].map((d) => join(root, d));
for (const d of [home, bin, data, rec]) mkdirSync(d, { recursive: true });
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);

// Made-up secrets, built when the check runs so the repo's word scan never sees them whole.
const GH = 'gh' + 'p_' + 'Zx9'.repeat(12);
const SECRETMARK = 'secretmark' + '-5521';
const ENVMARK = 'envmark' + '-8812';

writeFileSync(
  join(bin, 'claude'),
  `#!${process.execPath}
const fs = require('fs');
const path = require('path');
const a = process.argv.slice(2);
const rec = ${JSON.stringify(rec)};
if (a[0] === '--version') { console.log('2.1.300 (Claude Code)'); process.exit(0); }
if (a[0] === 'auth') { console.log('{"loggedIn": true, "authMethod": "claude.ai"}'); process.exit(0); }
if (a.join(' ').includes('disableAllHooks')) process.exit(0);
if (a[1] === '/usage') {
  // The week's usage: 20%, or what the check wrote down.
  const week = fs.existsSync(rec + '/week') ? Number(fs.readFileSync(rec + '/week', 'utf8')) : 20;
  console.log(JSON.stringify({ type: 'assistant', message: { content: [] }, usage_report: { rate_limits: { limits: [{ kind: 'weekly_all', group: 'weekly', percent: week, resets_at: '2099-12-27T06:00:00+00:00', is_active: true }] } } }));
  process.exit(0);
}
let input = '';
process.stdin.on('data', (d) => (input += d));
process.stdin.on('end', () => {
  fs.appendFileSync(rec + '/runs', JSON.stringify({ cwd: process.cwd(), args: a, input }) + '\\n');
  const done = (result, text = JSON.stringify(result)) => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 3, result: text, total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } }));
  if (input.startsWith('# 프로그램이 센 것:')) {
    // The reading agent: what the folder holds, then lines cited as they are.
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files.push(path.relative(process.cwd(), f)); } };
    walk(process.cwd());
    files.sort();
    fs.appendFileSync(rec + '/folders', JSON.stringify({ cwd: process.cwd(), files, text: files.map((f) => fs.readFileSync(f, 'utf8')).join('\\n') }) + '\\n');
    const links = [];
    for (const f of files) fs.readFileSync(f, 'utf8').split('\\n').forEach((l, i) => {
      if (links.length < 3 && ((f.endsWith('.md') && (l.includes('payments-api') || l.includes('seed-api'))) || l.includes('image:'))) links.push({ from: f, to: '상대', name: l.includes('payments-api') ? 'payments-api' : l.includes('seed-api') ? 'seed-api' : '', rel: '부름', file: './' + f, line: i + 1, quote: l.trim(), origin: f.endsWith('.md') ? '문서가 말함' : '파일에서 확인' });
      // An address made at run time from what a function is given, as a reading agent writes it down.
      if (l.includes('svc-\${')) links.push({ from: f, to: 'svc-\${ms}', name: 'svc-\${ms}', rel: '부름', file: './' + f, line: i + 1, quote: l.trim(), origin: '파일에서 확인' });
    });
    links.push({ from: 'x', to: 'y', name: '', rel: '부름', file: files[0], line: 1, quote: 'no such line anywhere', origin: '파일에서 확인' });
    const first = files[0];
    // An answer that is no map of the place (rec/bad says how), as a model gives now and then.
    const bad = files.includes('src/client.ts') && fs.existsSync(rec + '/bad') ? fs.readFileSync(rec + '/bad', 'utf8') : '';
    const part = { path: 'src/', what: '시험용 폴더', place: '', file: files[0], line: 1, quote: 'no such line anywhere' };
    if (bad === 'open quote') return done(null, JSON.stringify({ summary: '시험용 레포', parts: [part], links, followed: [], unknown: [] }).replace(/no such line anywhere"(?=[^]*$)/g, 'no such "line" anywhere"'));
    if (bad === 'no summary') return done({ parts: [], links: [] });
    if (bad === 'nothing there') return done({ summary: '다른 레포', parts: [part], links: [{ from: 'x', to: 'y', name: '', rel: '부름', file: files[0], line: 1, quote: 'no such line anywhere', origin: '파일에서 확인' }], followed: [], unknown: [] });
    const answer = () => done({ summary: '시험용 레포', parts: [{ path: path.dirname(first) + '/', what: '시험용 폴더', place: '', file: first, line: 1, quote: fs.readFileSync(first, 'utf8').split('\\n')[0] }], links, followed: ['시험'], unknown: [] });
    // The code repo is read slowly the first time: its reading still goes on when the config repo is sorted.
    const slow = rec + '/slow';
    if (files.includes('src/client.ts') && !fs.existsSync(slow)) {
      fs.writeFileSync(slow, '1');
      setTimeout(answer, 1500);
    } else answer();
  } else if (input.startsWith('# 가려낼 것:')) {
    // The first card is turned away once by a limit, as a busy plan does.
    const limited = rec + '/limited';
    if (!fs.existsSync(limited)) {
      fs.writeFileSync(limited, '1');
      console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, num_turns: 1, result: 'API Error: 429 rate_limit_error', total_cost_usd: 0, usage: { input_tokens: 0, output_tokens: 0 } }));
      return;
    }
    if (fs.existsSync(rec + '/bad') && 'cards ' + (input.match(/^# 가려낼 것: (\\S+)/) || [])[1] === fs.readFileSync(rec + '/bad', 'utf8')) return done(null, 'no decisions');
    const n = [...input.matchAll(/^## 묶음 (\\d+) · /gm)].map((m) => m[1]);
    // The first card is answered keyed by example (one key too many), as a model sometimes does.
    const once = rec + '/keyed-past';
    if (!fs.existsSync(once)) {
      fs.writeFileSync(once, '1');
      n.push(String(n.length + 1));
    }
    // Once a second place holds the same names (rec/many), svc-a's and svc-b's cards are
    // answered '여럿' (the name is in several places), and a unit whose first
    // example is in scripts/ is put in a helper script.
    const many = fs.existsSync(rec + '/many') && /^# 가려낼 것: svc-[ab]\\n/.test(input);
    const first = (k) => (input.split('## 묶음 ' + k + ' · ')[1] || '').match(/보기 가: (\\S+?):\\d+/);
    done(Object.fromEntries(n.map((k) => {
      const f = first(k);
      const block = (input.split('## 묶음 ' + k + ' · ')[1] || '').split('## 묶음 ')[0];
      const address = block.split('\\n')[1]?.startsWith("주소 '");
      // A unit that shows one of these words points at nothing (rec/no).
      if (fs.existsSync(rec + '/no') && new RegExp(fs.readFileSync(rec + '/no', 'utf8')).test(block)) return [k, { v: '아니다', to: null, ex: '가', rel: '', at: '설정', why: '시험' }];
      // A unit left out of the answer, as a model does now and then (rec/skip).
      if (fs.existsSync(rec + '/skip') && new RegExp(fs.readFileSync(rec + '/skip', 'utf8')).test(block)) return ['0', {}];
      const several = many || (fs.existsSync(rec + '/several') && new RegExp(fs.readFileSync(rec + '/several', 'utf8')).test(block));
      return [k, { v: '가리킨다', to: several ? '여럿' : 1, ex: '가', rel: address ? '부름' : '가리킴', at: many && f && f[1].startsWith('scripts/') ? '시험이나 보조 스크립트' : '설정', why: '시험' }];
    })));
  } else done({ what: '시험용', where: '모름' });
});
`,
);
chmodSync(join(bin, 'claude'), 0o755);

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'ignore' });
const repo = (name, files) => {
  const d = join(root, name);
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), body);
  }
  git(d, 'init', '-q', '-b', 'main');
  git(d, 'config', 'user.email', 'check@example.invalid');
  git(d, 'config', 'user.name', 'check');
  git(d, 'add', '-A');
  git(d, 'commit', '-q', '-m', 'first');
  return d;
};
const ops = repo('gitops', {
  'README.md': '# gitops\nDeploy documents for the shop.\n',
  'apps/svc-a.yaml': 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: svc-a\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          image: registry.example.invalid/team/svc-a:1.0\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: svc-a\nspec:\n  ports:\n    - port: 80\n',
  'apps/payments.yaml': 'apiVersion: v1\nkind: Service\nmetadata:\n  name: payments-api\nspec:\n  ports:\n    - port: 8080\n',
  'apps/route.yaml': 'apiVersion: networking.istio.io/v1\nkind: VirtualService\nmetadata:\n  name: shop-route\nspec:\n  http:\n    - route:\n        - destination:\n            host: svc-a\n    - route:\n        - destination:\n            host: payments-api\n',
  'apps/key.yaml': `apiVersion: v1\nkind: Secret\nmetadata:\n  name: shop-key\ndata:\n  password: ${SECRETMARK}\n`,
  'apps/hook.yaml': '# payments-api gets the call below\napiVersion: batch/v1\nkind: Job\nmetadata:\n  name: charge-hook\nspec:\n  template:\n    spec:\n      containers:\n        - name: run\n          image: registry.example.invalid/team/hook:1.0\n          args:\n            - |\n              curl -s http://payments-api:8080/hook\n',
  'apps/sweep.yaml': 'apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: nightly-sweep\n  namespace: default\nspec:\n  template:\n    spec:\n      restartPolicy: Never\n',
  'cluster/namespaces.yaml': 'apiVersion: v1\nkind: Namespace\nmetadata:\n  name: default\n---\napiVersion: v1\nkind: Namespace\nmetadata:\n  name: shop-data\n',
  '.env': `TOKEN=${ENVMARK}\n`,
  '.claude/settings.json': '{"permissions": {"allow": ["Bash"]}}\n',
});
const svc = repo('svc-a', {
  'README.md': '# svc-a\nCalls payments-api to charge.\n',
  'src/client.ts': `const url = 'http://payments-api:8080/charge';\nconst me = 'svc-a';\n// token ${GH}\nexport { url, me };\n`,
  'src/client.test.ts': "const fake = 'payments-api';\n",
});

const proc = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, HOME: home, ROYAL_AI_WORK: '', ROYAL_MAP_WORK: '', ROYAL_MAP_LIMIT_WAIT_MS: '300' }, stdio: ['pipe', 'pipe', 'pipe'] });
let log = '';
proc.stderr.on('data', (d) => (log += String(d)));
const pending = new Map();
let nextId = 1;
let mapEvents = 0;
// What ran at once, each time the screen was told.
const seenNow = [];
createInterface({ input: proc.stdout }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.event === 'map.progress') {
    mapEvents++;
    const now = msg.params.now.map((x) => `${x.name}:${x.step}`);
    if (now.length) seenNow.push(now);
  }
  if (msg.event || !pending.has(msg.id)) return;
  const { resolve, reject } = pending.get(msg.id);
  pending.delete(msg.id);
  msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
});
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    proc.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });

try {
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'simple', agent: 'claude', model: 'haiku', effort: 'medium' });
  // Describing is held, so only the map runs here.
  await call('describe.pause');
  const opsId = await call('ssot.add', { kind: 'repo', location: ops });
  const svcId = await call('ssot.add', { kind: 'repo', location: svc });
  const jobs = await call('map.jobs');
  expect('jobs: the place holding items first, each read then sorted, then the code repo', jobs.map((j) => `${j.name}:${j.step}:${j.config}`), ['gitops:browse:true', 'gitops:sort:true', 'svc-a:browse:false', 'svc-a:sort:false']);
  // The refresh button's way: run and wait until it ends.
  const ran = await call('map.run');
  let st = ran.state;
  expect('run waits for the end, says how it ended and counts this start', `${ran.ended} ${st.running} ${st.run.done}/${st.run.total}`, 'done false 4/4');
  expect('both steps done for both places, nothing blocked', `${st.places.browsed}/${st.places.total} ${st.places.sorted}/${st.places.total} ${st.blocked}`, '2/2 2/2 null');
  expect('a run a limit turned away waited and was asked again (counted, not failed)', `${st.spent.limited} ${st.failed}`, '1 0');
  expect('the place holding items starts first', seenNow[0], ['gitops:browse']);
  expect('a place is sorted as soon as it is read: the config repo was sorted while the code repo was still being read', seenNow.some((n) => n.includes('gitops:sort') && n.includes('svc-a:browse')), true);
  expect('nothing left to do', (await call('map.jobs')).length, 0);
  expect('a second run has nothing to do (only what changed is mapped again)', (await call('map.run')).state.run, { done: 0, total: 0 });
  // The refresh button's way (J-75): read everything again, then map only what changed.
  writeFileSync(join(svc, 'src/notify.ts'), "export const hook = 'http://payments-api:8080/notify';\n");
  git(svc, 'add', '-A');
  git(svc, 'commit', '-q', '-m', 'second');
  expect('reading everything again: only the repo with a new commit changed', await call('ssot.readAll'), [svcId]);
  expect('then the map has only that place to do', (await call('map.jobs')).map((j) => `${j.name}:${j.step}`), ['svc-a:browse', 'svc-a:sort']);
  expect('and maps only it', (await call('map.run')).state.run, { done: 2, total: 2 });
  await call('map.pause');
  expect('held: a run that goes by itself does not run', (await call('map.run')).ended, 'paused');
  expect('a press lifts the hold', (await call('map.run', { press: true })).ended, 'done');
  // A week at its stop: the run says why and nothing goes on by itself; a press later goes on.
  writeFileSync(join(svc, 'src/notify.ts'), "export const hook = 'http://payments-api:8080/notify2';\n");
  git(svc, 'add', '-A');
  git(svc, 'commit', '-q', '-m', 'third');
  await call('ssot.readAll');
  writeFileSync(join(rec, 'week'), '75');
  const full = await call('map.run', { press: true });
  expect('a week at its stop: the run ends blocked and says why and when it can go on', `${full.ended} ${/75%라 멈췄습니다\(70%에서 멈춤\)/.test(full.why)} ${/최신화로 이어 갈 수 있습니다/.test(full.why)} ${full.state.run.done}`, 'blocked true true 0');
  writeFileSync(join(rec, 'week'), '20');
  expect('once the week has room, a press goes on', (await call('map.run', { press: true })).ended, 'done');
  const built = await call('map.built');
  expect('made: when, complete, not running', `${typeof built.builtAt} ${built.complete} ${built.running}`, 'string true false');
  expect('progress went to the screen', mapEvents > 0, true);

  const runs = readFileSync(join(rec, 'runs'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const browse = runs.filter((r) => r.input.startsWith('# 프로그램이 센 것:'));
  const sort = runs.filter((r) => r.input.startsWith('# 가려낼 것:'));
  const flag = (r, f) => (r.args.includes(f) ? r.args[r.args.indexOf(f) + 1] : null);
  const real = realpathSync(data);
  expect('reading runs: three file tools, restricted, room for turns, in a folder of the map', [...new Set(browse.map((r) => `${flag(r, '--tools')} ${r.args.includes('--restricted')} ${flag(r, '--max-turns')} ${r.cwd.startsWith(join(real, 'map'))}`))], ['Read,Grep,Glob true 45 true']);
  expect('sorting runs: no tools, one turn, in the empty work folder', [...new Set(sort.map((r) => `${flag(r, '--tools')} ${flag(r, '--max-turns')} ${r.cwd === join(real, 'work')}`))], [' 1 true']);
  expect('the reading folders are gone after the read', existsSync(join(data, 'map')) ? readdirSync(join(data, 'map')).length : 0, 0);

  const folders = readFileSync(join(rec, 'folders'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const opsFolder = folders.find((f) => f.files.includes('apps/route.yaml'));
  expect('the config folder: no value file, no agent settings, the other files', opsFolder.files, ['README.md', 'apps/hook.yaml', 'apps/key.yaml', 'apps/payments.yaml', 'apps/route.yaml', 'apps/svc-a.yaml', 'apps/sweep.yaml', 'cluster/namespaces.yaml']);
  expect('a comment line is no candidate', sort.some((r) => r.input.includes('apps/hook.yaml:1\n')), false);
  expect('a line of a script held in a value is asked by name, not grouped as a shape', sort.some((r) => /이름 묶음: 'payments-api'[^]*?apps\/hook\.yaml:14/.test(r.input)), true);
  expect('a namespace every cluster has is no candidate (the Job in default is not tied to that file)', sort.some((r) => /Namespace default\b/.test(r.input)), false);
  const all = folders.map((f) => f.text).join('\n') + runs.map((r) => r.input).join('\n');
  expect('no secret value reached an agent (Secret blanked, value file left out, token masked)', [SECRETMARK, ENVMARK, GH].map((s) => all.includes(s)), [false, false, false]);
  expect('the Secret keeps its lines, blanked with a mark', opsFolder.text.includes('종류와 이름만 남김: Secret shop-key'), true);
  expect('test files are not candidates', sort.some((r) => r.input.includes('client.test.ts')), false);

  const find = await call('map.find', { q: 'payments' });
  const payments = find.find((f) => f.kind === 'Service' && f.name === 'payments-api');
  expect('finding an item by name', `${payments?.where} ${payments?.part}`, 'gitops apps/payments.yaml');
  const card = await call('map.item', { id: payments.id });
  const froms = card.in.map((l) => `${l.other?.kind} ${l.other?.name} ${l.origin} ${l.evidence?.where}:${l.evidence?.part}:${l.evidence?.line}`).sort();
  expect('what leans on the service: the route (decided), the script line in a Job and the code repo (decided once for the name), and its README (a document says)', froms, [
    'Job charge-hook ai gitops:apps/hook.yaml:14',
    'Repository svc-a ai svc-a:src/client.ts:1',
    'Repository svc-a doc svc-a:README.md:2',
    'VirtualService shop-route ai gitops:apps/route.yaml:12',
  ]);
  expect('each line keeps the line as it was and when it was checked', card.in.every((l) => l.evidence.quote.includes('payments-api') && l.checkedAt && l.version), true);
  const place = (await call('map.find', { q: 'svc-a' })).find((f) => f.kind === 'Repository' && f.name === 'svc-a');
  const pc = await call('map.item', { id: place.id });
  expect('the code repo: deployed as (the program), leans on the service', pc.out.map((l) => `${l.origin} ${l.rel} ${l.other?.kind} ${l.other?.name}`).sort(), ['ai 가리킴 Service payments-api', 'doc 부름 Service payments-api', 'program 배포됨 Deployment svc-a']);
  expect('its own name in its code is not a pointer (self)', sort.some((r) => r.input.includes("이름 묶음: 'svc-a'")), false);
  expect('the place card: what the reading agent said, the layout with evidence', `${pc.place.summary} ${pc.place.parts.length} ${pc.place.parts[0]?.part}:${pc.place.parts[0]?.line}`, '시험용 레포 1 README.md:1');
  const opsRuns = await call('map.state');
  expect('a cited line that is not there is dropped', opsRuns.lines.total > 0 && !JSON.stringify(card).includes('no such line'), true);
  expect('no text handed over reached the core log', [SECRETMARK, 'payments-api:8080'].some((s) => log.includes(s)), false);
  expect('an answer keyed past its units is not kept, and the card is asked again', log.includes('keyed past the units'), true);

  {
    // An answer that is no map (12-25: one with a quote left open was kept as an
    // empty map, and the lines drawn before were gone): what the map had stays,
    // the place is told as not done, and the next run reads it again.
    const held = () => {
      const d = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
      const of = (sql) => JSON.stringify(d.prepare(sql).all(svcId));
      const out = {
        read: of("SELECT from_item, to_item, to_name, part, line, quote, origin, version FROM map_lines WHERE source_id = ? AND origin IN ('doc', 'file') ORDER BY id"),
        parts: of('SELECT path, what, part, line, quote, version FROM map_parts WHERE source_id = ? ORDER BY rowid'),
        sorted: of("SELECT from_item, to_item, to_name, part, line, quote, origin, version FROM map_lines WHERE source_id = ? AND origin IN ('ai', 'shape', 'path') ORDER BY id"),
        last: (step) => d.prepare('SELECT state, error FROM map_runs WHERE source_id = ? AND step = ? ORDER BY id DESC LIMIT 1').get(svcId, step),
      };
      const lasts = { browse: out.last('browse'), sort: out.last('sort') };
      d.close();
      return { ...out, ...lasts };
    };
    // A line that says something else each time: only what changed is asked about.
    const again = async (n) => {
      writeFileSync(join(svc, 'src/notify.ts'), `export const hook = 'http://payments-api:8080/${['', 'one', 'two', 'three', 'four'][n]}';\n`);
      git(svc, 'add', '-A');
      git(svc, 'commit', '-q', '-m', `again ${n}`);
      await call('ssot.readAll');
    };
    const had = held();
    expect('before the bad answers: lines read, a layout and lines sorted are there', [had.read, had.parts, had.sorted].every((x) => x.length > 20), true);
    let turn = 0;
    for (const [bad, error] of [['open quote', 'no map in the answer'], ['no summary', 'no map in the answer'], ['nothing there', 'nothing cited is in the place']]) {
      await again(++turn);
      writeFileSync(join(rec, 'bad'), bad);
      const r = await call('map.run', { press: true });
      const h = held();
      expect(`a reading answered with ${bad}: failed, and the lines and layout read before stay`, `${h.browse.state} ${h.browse.error} ${h.read === had.read} ${h.parts === had.parts}`, `failed ${error} true true`);
      expect(`a reading answered with ${bad}: one place not done is told, its sorting went on, and it waits for the next run`, `${r.state.failed} ${h.sort.state} ${(await call('map.jobs')).map((j) => `${j.name}:${j.step}`)} ${(await call('map.built')).waiting}`, '1 done svc-a:browse 1');
    }
    const sortedBefore = held().sorted;
    await again(++turn);
    writeFileSync(join(rec, 'bad'), 'cards svc-a');
    const noCards = await call('map.run', { press: true });
    const afterCards = held();
    expect('a sorting none of whose cards could be read: failed, and the lines sorted before stay', `${afterCards.sort.state} ${/^(\d+) of \1 cards failed$/.test(afterCards.sort.error)} ${afterCards.sorted === sortedBefore} ${noCards.state.failed}`, 'failed true true 1');
    expect('and only the sorting is asked again', (await call('map.jobs')).map((j) => `${j.name}:${j.step}`), ['svc-a:sort']);
    // Another place fails in the next run: the one before it is no longer told.
    writeFileSync(join(ops, 'ping.sh'), 'curl -s http://payments-api:8080/ping\n');
    git(ops, 'add', '-A');
    git(ops, 'commit', '-q', '-m', 'words');
    await call('ssot.readAll');
    writeFileSync(join(rec, 'bad'), 'cards gitops');
    const other = await call('map.run', { press: true });
    expect('what the last run could not do is not counted in this one', `${other.state.failed} ${(await call('map.jobs')).map((j) => `${j.name}:${j.step}`)}`, '1 gitops:sort');
    rmSync(join(rec, 'bad'));
    const mended = await call('map.run', { press: true });
    expect('the next run does what was left, and nothing is told as not done', `${mended.ended} ${mended.state.failed} ${(await call('map.jobs')).length}`, 'done 0 0');
  }

  // Shared packages (지도 ㉠): lib-pay imports lib-core; svc-a imports lib-pay.
  rmSync(join(ops, 'ping.sh'));
  writeFileSync(join(ops, 'apps/more.yaml'), ['ledger-api', 'audit-api', 'fx-api', 'notice-api'].map((x) => `apiVersion: v1\nkind: Service\nmetadata:\n  name: ${x}\nspec:\n  ports:\n    - port: 80\n`).join('---\n'));
  git(ops, 'add', '-A');
  git(ops, 'commit', '-q', '-m', 'more services');
  const core = repo('lib-core', {
    'package.json': JSON.stringify({ name: '@demo/lib-core', main: 'dist/index.js' }),
    'tsconfig.json': '{\n  // built into dist\n  "compilerOptions": { "outDir": "dist", "rootDir": "src", "baseUrl": "src", },\n}\n',
    'src/index.ts': "export * from './notify';\n",
    'src/notify.ts': "import { NOTICE } from 'util/hosts';\nexport const notify = () => NOTICE;\n",
    'src/util/hosts.ts': "export const NOTICE = 'http://notice-api:80/send';\n",
  });
  const pay = repo('lib-pay', {
    'package.json': JSON.stringify({ name: '@demo/lib-pay', main: 'index.js' }),
    'index.js': "module.exports = require('./lib/charge');\n",
    'lib/charge.js': "const fx = require('./fmt');\nconst core = require('@demo/lib-core/dist/notify');\nconst url = 'http://payments-api:8080/charge';\nmodule.exports = { url, fx, core };\n",
    'lib/fmt.js': "module.exports = 'http://fx-api:80/rate';\n",
    'lib/request.js': "function call(ms) {\n  if (ms === 'ledger') ms = 'ledger-api';\n  let host = `http://svc-${ms}:7001`;\n  return host;\n}\nmodule.exports = call;\n",
    'lib/old.js': "module.exports = 'http://audit-api:80/log';\n",
  });
  writeFileSync(join(svc, 'package.json'), JSON.stringify({ name: 'svc-a', private: true, dependencies: { '@demo/lib-pay': '1.0.0' } }));
  writeFileSync(join(svc, 'src/pay.ts'), "import { url } from '@demo/lib-pay/lib/charge';\nimport call from '@demo/lib-pay/lib/request';\n// import old from '@demo/lib-pay/lib/old';\nexport { url, call };\n");
  writeFileSync(join(svc, 'src/pay.test.ts'), "import old from '@demo/lib-pay/lib/old';\n");
  git(svc, 'add', '-A');
  git(svc, 'commit', '-q', '-m', 'pays through the package');
  await call('ssot.add', { kind: 'repo', location: pay });
  await call('ssot.add', { kind: 'repo', location: core });
  await call('ssot.readAll');
  const withPkgs = await call('map.run', { press: true });
  expect('the run with the packages ends done', withPkgs.ended, 'done');
  const svcCard = await call('map.item', { id: place.id });
  const via = svcCard.via.out.map((v) => `${v.other?.kind} ${v.other?.name} ${v.line.where}:${v.line.part}:${v.line.line} hops ${v.hops}`).sort();
  expect('what the code repo may call through the packages: the file it imports, what that imports, the other package (through its build path and alias)', via, [
    'Repository lib-core lib-pay:lib/charge.js:2 hops 0',
    'Service fx-api lib-pay:lib/fmt.js:1 hops 0',
    'Service notice-api lib-core:src/util/hosts.ts:1 hops 1',
    'Service payments-api lib-pay:lib/charge.js:3 hops 0',
  ]);
  expect('not what a file that makes its address from what it is given names, nor a file nothing imports, nor what a test or a comment imports', ['ledger-api', 'audit-api'].map((x) => svcCard.via.out.some((v) => v.other?.name === x)), [false, false]);
  const notice = await call('map.item', { id: (await call('map.find', { q: 'notice-api' })).find((f) => f.kind === 'Service').id });
  expect('who may call the service through packages: the package that imports the other, then the code repo', notice.via.in.map((v) => `${v.other?.name} ${v.use.where}:${v.use.part}:${v.use.line} hops ${v.hops}`), ['lib-pay lib-pay:lib/charge.js:2 hops 0', 'svc-a svc-a:src/pay.ts:1 hops 1']);
  const nv = notice.via.in.find((v) => v.other?.name === 'svc-a');
  expect('each keeps the import line and the package line as they were', `${nv.use.quote.includes("'@demo/lib-pay/lib/charge'")} ${nv.line.quote.includes('notice-api')} ${nv.line.origin} ${typeof nv.line.checkedAt}`, 'true true ai string');
  expect('they are not lines of the map: the code repo\'s own lines never name them; the service\'s lines come only from the package that names it', `${svcCard.out.some((l) => ['fx-api', 'notice-api'].includes(l.other?.name))} ${notice.in.map((l) => l.other?.name).join(',')}`, 'false lib-core');
  const ps = await call('map.state');
  expect('counted apart from the lines (pairs of a place and what it may call)', ps.lines.via, 5);
  expect('following needs no AI: the core says only counts', /\[map\] packages followed: \d+ places scanned, \d+ import lines, \d+ files reached/.test(log), true);

  // Paths (길 읽기): a route sends a path to a service, so a path written in
  // code is a candidate for that service, asked on cards of its own.
  const rule = (p, host) => `    - match:\n        - uri:\n            prefix: ${p}\n      route:\n        - destination:\n            host: ${host}\n`;
  const routes = (more = '') =>
    'apiVersion: networking.istio.io/v1\nkind: VirtualService\nmetadata:\n  name: api-routes\n  namespace: shop\nspec:\n  hosts:\n    - api.example.invalid\n  http:\n' +
    rule('/ledger-internal', 'ledger-api') + rule('/shared/v1', 'audit-api') + rule('/shared/v1/', 'notice-api') + rule('/shared', 'fx-api') + rule('/rates', 'fx-api') + rule('/notice-api', 'notice-api') + rule('/me-api', 'svc-a-internal') + more +
    '---\napiVersion: networking.istio.io/v1\nkind: VirtualService\nmetadata:\n  name: pay-internal\n  namespace: shop\nspec:\n  http:\n' + rule('/pay-internal', 'payments-api');
  writeFileSync(join(ops, 'apps/routes.yaml'), routes());
  // svc-a's own Service picks its pods (selector app: svc-a).
  writeFileSync(join(ops, 'apps/svc-a.yaml'), 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: svc-a\nspec:\n  template:\n    metadata:\n      labels:\n        app: svc-a\n    spec:\n      containers:\n        - name: app\n          image: registry.example.invalid/team/svc-a:1.0\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: svc-a\nspec:\n  ports:\n    - port: 80\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: svc-a-internal\nspec:\n  selector:\n    app: svc-a\n  ports:\n    - port: 80\n');
  git(ops, 'add', '-A');
  git(ops, 'commit', '-q', '-m', 'routes');
  writeFileSync(join(svc, 'src/paths.ts'), [
    "export const entries = '/ledger-internal/v1/entries';",
    "export const full = 'https://api.example.invalid/ledger-internal/v2/sums';",
    "export const shared = '/shared/v1/items';",
    'export const tail = (id: string) => `/groups/${id}/rates/today`;',
    "export const elsewhere = 'https://other.example.invalid/rates/today';",
    "export const mine = '/me-api/v1/profile';",
    "export const named = '/notice-api/v1/send';",
    "export const later = '/audit/v1/log';",
    "export const both = ['payments-api', '/rates/today'];",
    "export const pay = '/pay-internal/v1/charge';",
    '',
  ].join('\n'));
  git(svc, 'add', '-A');
  git(svc, 'commit', '-q', '-m', 'calls by path');
  await call('ssot.readAll');
  const runsNow = () => readFileSync(join(rec, 'runs'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const before = runsNow().length;
  expect('the run with the routes ends done', (await call('map.run', { press: true })).ended, 'done');
  const svcCards = runsNow().slice(before).filter((r) => r.input.startsWith('# 가려낼 것: svc-a\n')).map((r) => r.input);
  const pathUnits = svcCards.flatMap((c) => [...c.matchAll(/이름 묶음: '(\/[^']*)'/g)].map((m) => m[1]));
  expect('a path the routes send to a service is a candidate; not a path under a shared one (no falling to a shorter one), the tail of a path made around a value, an address of another host, a path to the place\'s own Service, nor a path whose word names the same service', pathUnits.sort(), ['/ledger-internal', '/pay-internal', '/rates']);
  expect('the card says which route sends the path where', svcCards.some((c) => /길 '\/ledger-internal': VirtualService api-routes \[gitops: apps\/routes\.yaml:\d+\]이 이 길을 'ledger-api'로 보낸다\./.test(c)), true);
  expect('paths are asked on cards of their own', svcCards.filter((c) => c.includes("이름 묶음: '/")).every((c) => [...c.matchAll(/^## 묶음 \d+ · (.*)$/gm)].every((m) => m[1].startsWith("이름 묶음: '/"))), true);
  const sa = await call('map.item', { id: place.id });
  expect('a path line names the service its route sends to and keeps the line as it was; a name of another word on its line does not stop it, a line drawn for a word of the path does', sa.out.filter((l) => l.origin === 'path').map((l) => `${l.other?.kind} ${l.other?.name} ${l.name} ${l.evidence.quote.trim()}`).sort(), [
    "Service fx-api fx-api export const both = ['payments-api', '/rates/today'];",
    "Service ledger-api ledger-api export const entries = '/ledger-internal/v1/entries';",
  ]);
  expect('the line drawn for the word of the path stays', sa.out.some((l) => l.origin === 'ai' && l.name === 'pay-internal' && l.other?.kind === 'VirtualService'), true);
  const kept = sa.out.filter((l) => l.origin === 'ai' || l.origin === 'shape').map((l) => l.id).sort();
  // A new route for a path svc-a's code writes already: only its paths are asked again.
  writeFileSync(join(ops, 'apps/routes.yaml'), routes(rule('/audit', 'audit-api')));
  git(ops, 'add', '-A');
  git(ops, 'commit', '-q', '-m', 'one more route');
  await call('ssot.readAll');
  // None of its cards could be read: its path lines stay, and it still waits for its paths.
  writeFileSync(join(rec, 'bad'), 'cards svc-a');
  const unread = await call('map.run', { press: true });
  const pathLines = (it) => JSON.stringify(it.out.filter((l) => l.origin === 'path').map((l) => l.id).sort());
  expect('asked about its paths and no card could be read: its path lines stay, and it is asked again next time', `${pathLines(sa).length > 2} ${pathLines(await call('map.item', { id: place.id })) === pathLines(sa)} ${unread.state.failed} ${(await call('map.jobs')).map((j) => `${j.name}:${j.step}`)}`, 'true true 1 svc-a:paths');
  rmSync(join(rec, 'bad'));
  const mark = runsNow().length;
  expect('the run after the route ends done', (await call('map.run', { press: true })).ended, 'done');
  expect('the routes changed: the place sorted already waits for its paths, nothing else of it', /\[map\] paths checked: \d+ places, 1 to ask about their paths/.test(log), true);
  const again = runsNow().slice(mark).filter((r) => r.input.startsWith('# 가려낼 것: svc-a\n')).map((r) => r.input);
  expect('svc-a is asked about the new path only: not one its line says in a line already, nor one answered before', again.flatMap((c) => [...c.matchAll(/^## 묶음 \d+ · (.*)$/gm)].map((m) => m[1])).sort(), ["이름 묶음: '/audit' (1곳)"]);
  const sb = await call('map.item', { id: place.id });
  expect('its other lines stay as they were decided (the same lines, not made again)', `${kept.length > 0} ${JSON.stringify(sb.out.filter((l) => l.origin === 'ai' || l.origin === 'shape').map((l) => l.id).sort()) === JSON.stringify(kept)}`, 'true true');
  expect('its path lines are made again', sb.out.filter((l) => l.origin === 'path').map((l) => `${l.other?.kind} ${l.other?.name}`).sort(), ['Service audit-api', 'Service fx-api', 'Service ledger-api']);
  expect('path lines are counted apart', (await call('map.state')).lines.path >= 2, true);
  expect('the routes are read by the program: the core says only counts', /\[map\] routes read: \d+ rules in \d+ files, \d+ paths used, \d+ shared, \d+ hosts, \d+ places with their own services/.test(log), true);

  {
    // An item goes away (12-25: with it went the lines of repos nobody read
    // again): the other repo's line stays, tied to nothing, and is tied again
    // when the item comes back.
    const ends = () => {
      const d = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
      const rows = d.prepare("SELECT l.id, l.to_item AS item, l.to_count AS n, i.name, l.origin FROM map_lines l LEFT JOIN items i ON i.id = l.to_item WHERE l.source_id = ? AND l.to_name LIKE '%payments-api%' ORDER BY l.id").all(svcId);
      d.close();
      return { ids: rows.map((r) => `${r.id} ${r.origin}`).join(', '), tied: rows.filter((r) => r.name === 'payments-api').length, loose: rows.filter((r) => r.item === null && r.n === 0).length, all: rows.length };
    };
    const doc = readFileSync(join(ops, 'apps/payments.yaml'));
    const words2 = async (words) => {
      git(ops, 'add', '-A');
      git(ops, 'commit', '-q', '-m', words);
      await call('ssot.readAll');
    };
    const whole = ends();
    rmSync(join(ops, 'apps/payments.yaml'));
    await words2('without payments');
    const without = ends();
    expect('an item gone: the other repo keeps every line that pointed to it, tied to no item', `${whole.tied > 1} ${without.ids === whole.ids} ${without.tied} ${without.loose === whole.tied}`, 'true true 0 true');
    writeFileSync(join(ops, 'apps/payments.yaml'), doc);
    await words2('payments again');
    await call('map.run', { press: true });
    const returned = ends();
    expect('the item came back: the same lines are tied to it again', `${returned.ids === whole.ids} ${returned.tied === whole.tied} ${returned.loose}`, 'true true 0');
  }

  // ---- The map for a board's agent (J-73, 12-23): what map_find and
  // map_item answer, worded by the core's agent.ts (bundled here as it is) from
  // what the core gives. A second place with services of the same names (one
  // per environment, say): the lines that write those names keep no end, and
  // each service lists them as lines that only name it. A helper script line
  // is marked, and so is a line read from an older commit of its repo.
  const bundle = (from, to) => execFileSync(join('node_modules', '.bin', 'esbuild'), [from, '--bundle', '--platform=node', '--format=cjs', `--outfile=${to}`, '--log-level=warning']);
  bundle('src/core/map/agent.ts', join(root, 'agent.cjs'));
  bundle('src/core/map/tooldefs.ts', join(root, 'tooldefs.cjs'));
  const A = require(join(root, 'agent.cjs'));
  const { MAP_TOOLS } = require(join(root, 'tooldefs.cjs'));
  expect('two map tools, find a word and read one item', MAP_TOOLS.map((t) => `${t.name}:${t.inputSchema.required.join(',')}`), ['map_find:query', 'map_item:id']);
  expect('find says the places it looks in, the files too, and what it does not search', ['the names of items', "the names the map's lines point to", "the paths of the repos' files", 'the evidence lines', 'every repo it is in', 'Then it searches the text of the files in every repo Royal holds', 'by file and line number only', 'Files Royal leaves unread'].every((w) => MAP_TOOLS[0].description.includes(w)), true);
  expect('item is for what reaches a thing from outside the files at hand, and before a change; not before every search', `${['from outside the files you have', 'before you change a thing', 'confirm in the files'].every((w) => MAP_TOOLS[1].description.includes(w))} ${MAP_TOOLS[1].description.includes('before searching files')}`, 'true false');
  expect('item says what each of the seven origins means, and the marks', ['file (', 'doc (', 'ai (', 'shape (', 'path (', 'host (', 'program (', "'test or helper script'", "'repo changed since'", "'Lines that only name it'", 'through shared packages'].every((w) => MAP_TOOLS[1].description.includes(w)), true);
  const svcDoc = (name) => `apiVersion: v1\nkind: Service\nmetadata:\n  name: ${name}\nspec:\n  ports:\n    - port: 8080\n`;
  writeFileSync(join(ops, 'apps/seed.yaml'), svcDoc('seed-api'));
  git(ops, 'add', '-A');
  git(ops, 'commit', '-q', '-m', 'seed service');
  const staging = repo('gitops-staging', { 'apps/payments.yaml': svcDoc('payments-api'), 'apps/seed.yaml': svcDoc('seed-api') });
  await call('ssot.add', { kind: 'repo', location: staging });
  // The line of a path written another way: asked about again, and answered '여럿' now.
  writeFileSync(join(svc, 'src/paths.ts'), readFileSync(join(svc, 'src/paths.ts'), 'utf8').replace("entries = '/ledger", "entries = () => '/ledger"));
  writeFileSync(join(rec, 'many'), '1');
  mkdirSync(join(svc, 'scripts'), { recursive: true });
  writeFileSync(join(svc, 'scripts/seed.ts'), "await fetch('http://seed-api:8080/seed');\n");
  writeFileSync(join(svc, 'README.md'), '# svc-a\nCalls payments-api to charge.\nSeeds the store through seed-api.\n');
  git(svc, 'add', '-A');
  git(svc, 'commit', '-q', '-m', 'a seed script');
  await call('ssot.readAll');
  expect('the run with the second place ends done', (await call('map.run', { press: true })).ended, 'done');
  // A second code repo names seed-api in running code, drawn after svc-a's script line.
  const svcB = repo('svc-b', { 'src/seed-client.ts': "export const seed = 'http://seed-api:8080';\n" });
  await call('ssot.add', { kind: 'repo', location: svcB });
  await call('ssot.readAll');
  expect('the run with the second code repo ends done', (await call('map.run', { press: true })).ended, 'done');
  const built2 = await call('map.built');
  const services = async (q) => (await call('map.find', { q })).filter((f) => f.kind === 'Service' && f.name === q);
  const payFound = await services('payments-api');
  expect('a service of that name in each place', payFound.map((f) => f.where).sort(), ['gitops', 'gitops-staging']);
  const payCards = [];
  for (const f of payFound) payCards.push(await call('map.item', { id: f.id }));
  const namedOf = (c) => c.named.lines.map((l) => `${l.other?.where} ${l.evidence.part}:${l.evidence.line} ${l.name} ${l.count}`).sort();
  const svcLines = payCards.map((c) => namedOf(c).filter((s) => s.startsWith('svc-a ')));
  expect("svc-a's lines that write the name are listed by both services as only naming them, the same lines", `${svcLines[0].length > 0} ${JSON.stringify(svcLines[0]) === JSON.stringify(svcLines[1])}`, 'true true');
  expect('they include its README (a document) and its code', ['README.md', 'src/'].map((p) => svcLines[0].some((s) => s.includes(` ${p}`))), [true, true]);
  expect("the README's is a document's line", payCards[0].named.lines.some((l) => l.other?.where === 'svc-a' && l.evidence.part === 'README.md' && l.origin === 'doc'), true);
  expect('and are no line that leans on either service', payCards.every((c) => !c.in.some((l) => l.other?.where === 'svc-a')), true);
  const seedFound = await services('seed-api');
  const seedCard = await call('map.item', { id: seedFound[0].id });
  expect('a helper script line that only names a service is marked, and comes after the running lines (svc-b\'s line, drawn after it, comes first)', seedCard.named.lines.map((l) => `${l.other?.where}:${l.evidence.part}:${!!l.test}`), ['svc-a:README.md:false', 'svc-b:src/seed-client.ts:false', 'svc-a:scripts/seed.ts:true']);
  const fresh = A.describeItem(payCards[0], built2);
  expect("map_item's answer has the lines that only name it, with how many items have the name", /Lines that only name it[^\n]*\n(- ← [^\n]*\n)*- ← #\d+ Repository svc-a \[svc-a: \(the repo itself\)\] writes 'payments-api' \(2 items have that name; the map did not choose which\)/.test(fresh), true);
  expect('and says when the map was made and what each origin it shows means', `${/^Map: last made \d{4}-\d\d-\d\d \d\d:\d\d UTC, every repo read at the version Royal holds now\.$/m.test(fresh)} ${/Where the lines came from: [^\n]*doc = a document says so/.test(fresh)}`, 'true true');
  expect('a test or helper script line says so', A.describeItem(seedCard, built2).includes('marks: test or helper script'), true);
  // svc-a moves on after the map read it: its lines say so until the map reads it again.
  writeFileSync(join(svc, 'README.md'), '# svc-a\nCalls payments-api to charge, now and then.\n');
  git(svc, 'add', '-A');
  git(svc, 'commit', '-q', '-m', 'readme');
  await call('ssot.readAll');
  const later = await call('map.item', { id: payFound[0].id });
  const fromSvc = later.named.lines.filter((l) => l.other?.where === 'svc-a');
  expect("a line read from an older commit of its repo than Royal holds now is marked; the service's own place is not", `${fromSvc.length > 0} ${fromSvc.every((l) => l.stale)} ${later.in.some((l) => l.stale)}`, 'true true false');
  expect('and the map says one repo waits to be read, not that every repo is read', A.stateLine(await call('map.built')).includes('1 repo not read yet at the version Royal holds now'), true);
  expect('the answer says so', A.describeItem(later, built2).includes('marks: repo changed since'), true);
  const svcPlace = await call('map.item', { id: place.id });
  const placeText = A.describeItem(svcPlace, built2);
  expect("a place's answer: its layout, its lines, those through shared packages apart", ['Its layout', 'What it leans on', 'What it may call through shared packages', 'from path', '⇢ '].map((w) => placeText.includes(w)), [true, true, true, true, true]);
  expect("a line tied to no item though one item has the name says so (not that no item has it)", `${placeText.includes("'ledger-api' (one item has that name; the map did not tie the line to it)")} ${placeText.includes('no item in Royal')}`, 'true false');
  const ledgerText = A.describeItem(await call('map.item', { id: (await services('ledger-api'))[0].id }), built2);
  expect('and its service lists it as writing a path a route sends to it', /- ← #\d+ Repository svc-a \[svc-a: \(the repo itself\)\] writes a path a route sends to 'ledger-api' \(one item has that name; the map did not tie the line to it\)/.test(ledgerText), true);
  // Where a word is (12-25): the app's own data with made-up repos beside it.
  // Thirty repos call one shared workflow; the map wrote its end as the
  // workflow's whole path for twenty of them and as the repo's name for ten.
  // The core's own code answers, on a copy the running core never opens.
  bundle('src/core/map/map.ts', join(root, 'mapw.cjs'));
  bundle('src/core/iris/maptools.ts', join(root, 'maptools.cjs'));
  const { MapWork } = require(join(root, 'mapw.cjs'));
  const { mapToolsNoting } = require(join(root, 'maptools.cjs'));
  const copy = join(root, 'find.db');
  const live = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
  live.exec(`VACUUM INTO '${copy}'`);
  live.close();
  const db = new DatabaseSync(copy);
  const now = '2026-01-02T03:04:05.000Z';
  // At a start: an empty reading an older Royal kept as done is a failed one; the others stay as they are.
  const readings = () => db.prepare("SELECT state, count(*) AS n FROM map_runs WHERE step = 'browse' GROUP BY state ORDER BY state").all().map((r) => `${r.state} ${r.n}`).join(', ');
  const wasDone = db.prepare("SELECT count(*) AS n FROM map_runs WHERE step = 'browse' AND state = 'done'").get().n;
  const wasFailed = db.prepare("SELECT count(*) AS n FROM map_runs WHERE step = 'browse' AND state = 'failed'").get().n;
  const hollow = db.prepare("INSERT INTO map_runs (source_id, step, version, started_at, ended_at, state, summary) VALUES (?, 'browse', 'v0', ?, ?, 'done', ?)");
  hollow.run(svcId, now, now, '');
  hollow.run(opsId, now, now, null);
  MapWork.prototype.unfinished.call({ db });
  const told = { missed: new Set(), st: {}, closeRun: () => undefined };
  const say = console.error;
  console.error = () => undefined;
  for (const [id, why] of [[7, 'stopped'], [8, 'timeout'], [8, 'limited']]) MapWork.prototype.lost.call(told, 1, { id }, 'a step', new Error(why));
  console.error = say;
  expect('a step held before it was done is no failure, and a place is told once', `${told.st.failed} ${[...told.missed]}`, '1 8');
  expect('at a start, readings kept as done with nothing in them are failed ones, no other changed', readings(), `done ${wasDone}, failed ${wasFailed + 2}`);
  const source = (name, kind = 'remote') => Number(db.prepare("INSERT INTO sources (kind, location, name, added_at, version) VALUES (?, ?, ?, ?, 'v2')").run(kind, `made-up/${name}`, name, now).lastInsertRowid);
  const itemOf = (src, part, kind, name) => Number(db.prepare('INSERT INTO items (source_id, part, kind, name, checked_at) VALUES (?, ?, ?, ?, ?)').run(src, part, kind, name, now).lastInsertRowid);
  const lineOf = (src, from, to, name, quote, more = {}) => db.prepare("INSERT INTO map_lines (source_id, from_item, to_item, to_name, to_count, rel, part, line, quote, origin, at, why, checked_at, version) VALUES (?, ?, ?, ?, ?, 'calls', ?, 7, ?, ?, ?, '', ?, 'v2')").run(src, from, to, name, to ? 1 : 0, more.part ?? '.ci/ship.yaml', quote, more.origin ?? 'file', more.at ?? '', now);
  const fileOf = (src, part, state = 'listed') => db.prepare('INSERT INTO parts (source_id, part, state) VALUES (?, ?, ?)').run(src, part, state);
  const shared = source('shared-ci');
  const sharedItem = itemOf(shared, '', 'Repository', 'shared-ci');
  fileOf(shared, 'flows/release-train.yaml');
  const USES = 'uses: team/shared-ci/flows/release-train.yaml@main';
  const callers = Array.from({ length: 30 }, (_, k) => `caller-${String(k + 1).padStart(2, '0')}`);
  callers.forEach((name, k) => {
    const src = source(name);
    const it = itemOf(src, '', 'Repository', name);
    // The first one drawn is a helper script's; caller-02 has a second line, of the other kind.
    lineOf(src, it, sharedItem, k < 20 ? 'team/shared-ci/flows/release-train.yaml@main' : 'shared-ci', USES, k === 0 ? { at: '시험이나 보조 스크립트' } : {});
    if (k === 1) lineOf(src, it, sharedItem, 'shared-ci', USES, { part: '.ci/again.yaml' });
    if (k === 2) lineOf(src, it, null, 'http://ledger.internal.example.invalid', "const host = 'http://ledger.internal.example.invalid';", { part: 'src/host.ts' });
    if (k === 3) lineOf(src, it, null, 'rate_100%', 'rate_100%', { part: 'src/rate.ts' });
    if (k === 4) lineOf(src, it, null, 'rateX1000', 'rateX1000', { part: 'src/rate.ts' });
    if (k === 5) fileOf(src, 'config/closed-values.yaml', 'unread');
  });
  fileOf(source('made-up account', 'aws'), 'release-train.yaml', 'parsed');
  // Repos whose files write a host the map knows nothing of (12-25: a host's
  // name in a settings file is on the map only when a reader took it for a
  // relation). Real git repos; the made-up ones above have no copy to search.
  bundle('src/core/ssot/catalog.ts', join(root, 'catalog.cjs'));
  bundle('src/core/ssot/repo.ts', join(root, 'repo.cjs'));
  const { Catalog } = require(join(root, 'catalog.cjs'));
  const { RepoSource } = require(join(root, 'repo.cjs'));
  bundle('src/core/ssot/written.ts', join(root, 'written.cjs'));
  const { TextSearch } = require(join(root, 'written.cjs'));
  const QUIET = 'quiet.internal.example.invalid';
  const held = (name, files, states = {}) => {
    const dir = repo(name, files);
    const src = Number(db.prepare("INSERT INTO sources (kind, location, name, added_at, read_at, version) VALUES ('repo', ?, ?, ?, ?, ?)").run(dir, name, now, name === 'texts-b' ? '2025-12-31T23:59:58.000Z' : now, execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()).lastInsertRowid);
    for (const f of Object.keys(files)) db.prepare('INSERT INTO parts (source_id, part, state, reason, generated) VALUES (?, ?, ?, ?, ?)').run(src, f, states[f]?.[0] ?? 'listed', states[f]?.[1] ?? null, f.startsWith('a-made/') ? 1 : 0);
    return dir;
  };
  held('texts-a', {
    'a-made/out.yaml': `host: ${QUIET}\n`,
    'conf/app.conf': `# upstream\n\nhost = ${QUIET} alias ${QUIET} password=${SECRETMARK}\nback = ${QUIET}\n`,
    'conf/closed.tfvars': `host = "${QUIET}"\n`,
  }, { 'conf/closed.tfvars': ['unread', 'value file'] });
  const textsB = held('texts-b', { '한글 이름.md': `Calls ${QUIET.toUpperCase()}.\n` });
  // Not committed, and committed after the version Royal holds.
  writeFileSync(join(textsB, 'later.md'), QUIET);
  writeFileSync(join(textsB, '한글 이름.md'), `One line more.\nCalls ${QUIET}.\n`);
  git(textsB, 'add', '-A');
  git(textsB, 'commit', '-q', '-m', 'later');
  writeFileSync(join(textsB, 'draft.md'), QUIET);
  held('texts-c', { 'closed.env': `HOST=${QUIET}\n` }, { 'closed.env': ['unread', 'value file'] });
  held('texts-d', { 'near.txt': 'quietXinternalXexample.invalid\n' });
  const catalogWith = (plugins) => Object.assign(Object.create(Catalog.prototype), { db, plugins: new Map(plugins), texts: new TextSearch() });
  const cat = catalogWith([['repo', new RepoSource()]]);
  const mw = Object.create(MapWork.prototype);
  Object.defineProperty(mw, 'db', { value: db });
  Object.defineProperty(mw, 'catalog', { value: cat });
  const reader = { built: () => built2, search: (q, n, m) => mw.search(q, n, m), written: (q) => mw.written(q), item: (id) => { if (id === payFound[0].id) return later; if (id === sharedItem) return mw.item(id); throw new Error(`no item ${id}`); } };
  const tools = A.mapTools(() => reader);
  expect('map_find lists what it found, and with a shorter list the repos of all of it', `${(await tools.map_find({ query: 'payments-api' })).includes(`#${payFound[0].id} Service payments-api [gitops: apps/payments.yaml]`)} ${/All of these items by repo \(2 repos\): gitops 1 · gitops-staging 1$/m.test((await tools.map_find({ query: 'payments-api', limit: 1 })))}`, 'true true');
  expect('the items it finds by name are those the screen finds, in that order', JSON.stringify(mw.search('payments', 20, 5).names.rows), JSON.stringify(mw.find('payments', 20)));
  const train = (await tools.map_find({ query: 'release-train.yaml' }));
  const rowsAfter = (text, title) => { const ls = text.split('\n'); const i = ls.findIndex((l) => l.startsWith(title)); const out = []; for (let j = i + 1; i >= 0 && j < ls.length && ls[j].startsWith('- '); j++) out.push(ls[j]); return out; };
  const byEnd = rowsAfter(train, 'Lines that point to a name that holds it (3 of 20):');
  const byQuote = rowsAfter(train, 'Lines found by their evidence only');
  expect('a word in the names lines point to: three rows of twenty', byEnd.length, 3);
  expect('a line whose end has another name is found by its evidence, with the name the map wrote', `${train.includes('(3 of 11):')} ${byQuote.length} ${byQuote.every((l) => l.includes(`→ #${sharedItem} Repository shared-ci · calls`) && l.includes(`"${USES}"`))}`, 'true 3 true');
  const everyRepo = /^Every repo with a line of either kind, 31 lines in all \(30 repos\): (.*)$/m.exec(train)?.[1].split(' · ') ?? [];
  expect('every repo with a line is in the answer, a line counted once', `${everyRepo[0]} ${callers.filter((c) => !everyRepo.some((e) => e.replace(/ \d+$/, '') === c)).length} ${everyRepo.length}`, 'caller-02 2 0 30');
  expect('a helper script line comes after the running ones, and says so when shown', `${byEnd.some((l) => l.includes('Repository caller-01 '))} ${rowsAfter((await tools.map_find({ query: 'release-train.yaml', limit: 20 })), 'Lines that point to a name').at(-1)?.includes('Repository caller-01 ')} ${/Repository caller-01 .*marks: test or helper script/.test((await tools.map_find({ query: 'release-train.yaml', limit: 20 })))}`, 'false true true');
  expect('the file itself is listed, said to be no item; a part of an account is no file', `${rowsAfter(train, 'Files whose path holds it (1):').join()} ${train.includes('What leans on a file that is not an item is not known, except where a line here writes its name.')}`, '- shared-ci: flows/release-train.yaml · not an item of the map true');
  expect('a file that defines items gives their numbers', rowsAfter((await tools.map_find({ query: 'apps/payments.yaml' })), 'Files whose path holds it').some((l) => l.includes(`defines #${payFound[0].id} Service payments-api`)), true);
  expect('a file Royal does not read says so', rowsAfter((await tools.map_find({ query: 'closed-values' })), 'Files whose path holds it').join(), '- caller-06: config/closed-values.yaml · Royal does not read this file · not an item of the map');
  const host = (await tools.map_find({ query: 'ledger.internal.example' }));
  expect('a host no item has is found where a line points to it, with its evidence', rowsAfter(host, 'Lines that point to a name').map((l) => `${l.includes('Repository caller-03 ')} ${l.includes("'http://ledger.internal.example.invalid' (the map tied it to no item)")} ${l.includes('evidence src/host.ts:7 ')} ${l.includes('checked 2026-01-02')}`), ['true true true true']);
  expect('a list shown whole has no list of repos; the places with nothing are named', `${host.includes('Every repo with a line')} ${host.includes('Nothing in: item names; file paths; evidence lines of other ends.')}`, 'false true');
  expect('% and _ are taken as they are', [mw.search('rate_', 20, 5).ends.total, mw.search('100%', 20, 5).ends.total], [1, 1]);
  const nothing = (await tools.map_find({ query: 'nothing-like-it' }));
  expect('an empty find says where it looked, the files too', `${nothing.includes('Nothing on the map has "nothing-like-it": no item\'s name, no name a line points to, no file\'s path, no evidence line.')} ${/^No file's text has it either \(\d+ repos searched\)\.$/m.test(nothing)} ${nothing.split('\n').length}`, 'true true 5');
  const asked = [];
  const noting = mapToolsNoting(() => reader, (a) => asked.push(a));
  for (const q of ['release-train.yaml', 'nothing-like-it', 'p', QUIET]) await noting.map_find({ query: q });
  expect('each question is noted with how much each place held; empty only when none did', asked.map((a) => `${a.empty} ${Object.values(a.by).join(',')}`), ['false 0,20,1,11,0', 'true 0,0,0,0,0', 'true 0,0,0,0,0', 'false 0,0,0,0,2']);
  // The text of the files.
  const quiet = await tools.map_find({ query: QUIET });
  expect('a word only the files write: the repos, a hand-written file of each with its first line, case aside', quiet.split('\n').filter((l) => l.startsWith('- ')), ['- texts-a: conf/app.conf:3', '- texts-b: 한글 이름.md:1']);
  expect('how many repos and files write it: not the unread ones, not another commit, not the folder, nor a dot read as any letter', /^Written in the files of 2 repos \(3 files\)\. None of them is in a list above: /m.test(quiet), true);
  expect('and never what the line says', `${quiet.includes(SECRETMARK)} ${quiet.includes('alias')}`, 'false false');
  expect('the lines of each file are counted once each', JSON.stringify((await cat.findText(QUIET, 5000)).repos[0].files.map((f) => [f.part, f.lines, f.first])), JSON.stringify([['a-made/out.yaml', 1, 1], ['conf/app.conf', 2, 3]]));
  expect('when the files were taken is said, the copy taken longest ago', quiet.includes('These files are as Royal last took them (the oldest 2025-12-31 23:59 UTC); a line of the map is from the day it was checked.'), true);
  const known = await tools.map_find({ query: 'payments-api' });
  expect('when a list above has every repo that writes it, that is said', /^Written in the files of \d+ repos \(\d+ files\): every one of them is in a list above\.$/m.test(known), true);
  expect('a word that looks like an option, or has a line break, is a word', `${(await tools.map_find({ query: '--output=x' })).includes("No file's text has it either")} ${(await tools.map_find({ query: `${QUIET}\nCalls` })).includes("No file's text has it either")}`, 'true true');
  const cannot = await catalogWith([['remote', { findText: () => Promise.reject(new Error('no copy')) }], ['repo', new RepoSource()]]).findText(QUIET, 5000);
  expect('a repo that cannot be searched is named, the others are searched', `${cannot.failed.length} ${cannot.late.length} ${cannot.repos.map((x) => x.where)}`, '31 0 texts-a,texts-b');
  let busy = 0;
  let most = 0;
  const slow = { findText: async (l, w, v, stop) => { most = Math.max(most, ++busy); await new Promise((go) => { const t = setTimeout(go, w === 'never' ? 60_000 : 20); stop.addEventListener('abort', () => { clearTimeout(t); go(); }); }); busy--; if (stop.aborted) throw new Error('stopped'); return new Map(); } };
  const slowly = catalogWith([['remote', slow]]);
  const both = await Promise.all([slowly.findText('one', 5000), slowly.findText('two', 5000)]);
  expect('eight repos at a time, two questions together too', `${most} ${both.map((x) => x.of - x.late.length - x.failed.length)}`, '8 31,31');
  const t0 = Date.now();
  const late = await slowly.findText('never', 200);
  expect('a search that takes too long stops, and names what it did not search', `${late.late.length} ${late.failed.length} ${late.late.includes('caller-30')} ${Date.now() - t0 < 2000} ${busy}`, '31 0 true true 0');
  most = 0;
  expect('and the next question is searched again, eight at a time as before', `${(await slowly.findText('one', 5000)).late.length} ${most}`, '0 8');
  const said = (t) => A.describeFound('w', mw.search('no-such-word', 20, 3), t, built2);
  expect('an answer that is not whole says so, with the repos left', `${said({ repos: [], of: 9, late: ['x-1', 'x-2'], failed: ['x-3'], oldest: null }).includes("No file's text has it in the 6 repos searched.")} ${said({ repos: [], of: 9, late: ['x-1', 'x-2'], failed: [], oldest: null }).includes('search these yourself: x-1 · x-2 (2 of 9 repos not searched)')} ${said({ repos: [], of: 9, late: [], failed: ['x-3'], oldest: null }).includes('the files of x-3 could not be searched (1 of 9 repos)')}`, 'true true true');
  const wide = said({ repos: Array.from({ length: 12 }, (_, k) => ({ where: `w-${k}`, files: [{ part: 'a', generated: false, lines: 1, first: 1 }] })), of: 12, late: [], failed: [], oldest: null });
  expect('more repos than rows: all of them are named', `${wide.includes('(3 of 12):')} ${/^All of these repos, with how many files \(12\): (.*)$/m.exec(wide)?.[1].split(' · ').length}`, 'true 12');
  const sharedCard = tools.map_item({ id: sharedItem });
  expect('an item with more lines than shown ends them with every repo they are in', `${sharedCard.includes('What leans on it (30 of 31):')} ${callers.every((c) => /^All 31 of these lines by repo \(30 repos\): (.*)$/m.exec(sharedCard)?.[1].split(' · ').some((e) => e.replace(/ \d+$/, '') === c))} ${tools.map_item({ id: sharedItem, limit: 40 }).includes('of these lines by repo')}`, 'true true false');
  db.close();
  expect('a find of one letter asks for more', (await tools.map_find({ query: 'p' })), 'Give at least two characters of a name, as {"query": "ledger"}.');
  expect('an item that is gone says to find it again', tools.map_item({ id: 999999 }).startsWith('No item #999999: Royal has read its records again since, and that number is gone. Find it again with map_find.'), true);
  let thrown = '';
  try {
    A.mapTools(() => ({ ...reader, item: () => { throw new Error('database is locked'); } })).map_item({ id: 5 });
  } catch (e) {
    thrown = e.message;
  }
  expect('another failure than a gone item is not called gone', thrown, 'database is locked');
  bundle('src/core/map/prep.ts', join(root, 'prep.cjs'));
  const P = require(join(root, 'prep.cjs'));
  const { lineCandidates } = P;
  const T = (id, kind, name) => ({ id, source: id, where: 'w', part: 'p', kind, name, generated: false });
  const four = [T(1, 'Deployment', 'svc-x'), T(2, 'Service', 'svc-x'), T(3, 'Service', 'svc-x'), T(4, 'Repository', 'svc-x')];
  const ids = (c) => (c ? c.map((t) => t.id) : null);
  expect('a line drawn among all a name finds: all of them', ids(lineCandidates(four, 4)), [1, 2, 3, 4]);
  expect('a sorting that chose a kind left fewer: those of that kind', ids(lineCandidates(four, 2)), [2, 3]);
  expect('two namespaces each with one: cannot be told', ids(lineCandidates([T(5, 'Service', 'shop/ledger'), T(6, 'Service', 'audit/ledger')], 1)), null);
  expect('a count no group fits: cannot be told', ids(lineCandidates(four, 3)), null);
  // Lines past the limit, a long quote and a long reason are cut.
  const prog = (n) => ({ id: 0, other: { id: 90 + n, kind: 'Deployment', name: 'web', where: 'gitops', part: `apps/web-${n}.yaml` }, name: 'web', count: 0, rel: '배포함', origin: 'program', at: '', why: '배포 문서의 이미지 이름', evidence: null, checkedAt: null, version: null });
  const long = { ...later, inRepos: [{ where: 'web', n: 45 }, { where: 'gitops', n: 2 }], in: [prog(1), prog(2), ...Array.from({ length: 45 }, (_, k) => ({ id: k + 1, other: { id: 7, kind: 'Repository', name: 'web', where: 'web', part: '' }, name: 'payments-api', count: 0, rel: '부름', origin: 'ai', at: '도는 코드', why: 'w'.repeat(400), evidence: { where: 'web', part: 'src/made-up.ts', line: k + 1, quote: 'q'.repeat(500) }, checkedAt: '2026-01-02T03:04:05.000Z', version: 'v1' }))], inTotal: 45 };
  const longText = A.describeItem(long, built2);
  const firstIn = longText.split('\n').find((l) => l.includes('src/made-up.ts:1 '));
  expect('thirty lines a part by default, with how many there are (the deploy documents counted)', `${/What leans on it \(30 of 47\):/.test(longText)} ${longText.split('\n').filter((l) => l.includes('src/made-up.ts:')).length}`, 'true 28');
  expect('a quote is cut at 200 characters and a reason at 300', `${firstIn?.match(/"(q+…)"/)?.[1].length} ${firstIn?.match(/why: (w+…)/)?.[1].length}`, '200 300');
  {
    // The net (ai/net.ts): values an address's query gives to names that mean a secret.
    bundle('src/core/ai/net.ts', join(root, 'net.cjs'));
    const { net } = require(join(root, 'net.cjs'));
    const v = 'made' + 'up0123456789';
    const cut = (t) => net(t).text;
    expect('a key, a token or a signature in an address is masked, and the rest of the address stays', [`https://a.example.test/x?key=${v}&page=2`, `https://a.example.test/x?page=2&access_token=${v}'`, `https://a.example.test/f?X-Amz-Signature=${v}&X-Amz-Date=20260102`, `/x?api_key=${v}#top`, `/x?serviceKey=${v}`].map(cut), ['https://a.example.test/x?key=‹가림›&page=2', "https://a.example.test/x?page=2&access_token=‹가림›'", 'https://a.example.test/f?X-Amz-Signature=‹가림›&X-Amz-Date=20260102', '/x?api_key=‹가림›#top', '/x?serviceKey=‹가림›']);
    const same = ['/x?key=${key}&page=2', '/x?token={token}', '/x?key=:key', `/x?startKey=${v}`, `/x?monkey=${v}`, '/x?key=a'];
    expect('a place to fill in, a page mark and another word stay as they are', same.map(cut), same);
  }
  // ---- Hosts (주소 읽기): who receives a host, and where an address with a path goes.
  {
    let n = 100;
    const at = { source: 1, where: 'ops', part: 'a.yaml' };
    // Each document an item of its own; its Services are what the rules send to.
    const world = (docs) => {
      const [hosts, sends, rows] = [[], [], []];
      for (const d of docs) {
        const where = { ...at, ...d.at };
        const id = n++;
        const name = d.ns ? `${d.ns}/${d.name}` : d.name;
        rows.push({ id, source_id: where.source, part: where.part, kind: d.kind, name, generated: d.generated ? 1 : 0, skind: 'repo', sname: where.where });
        const read = P.readRoutes(JSON.stringify({ kind: d.kind, metadata: { name: d.name, ...(d.ns ? { namespace: d.ns } : {}) }, spec: d.spec ?? {} }));
        for (const h of read.hosts) hosts.push({ ...h, item: { id, source: where.source, where: where.where, part: where.part, kind: d.kind, name, generated: !!d.generated } });
        for (const r of read.sends) sends.push({ ...r, ...where });
      }
      return P.buildHosts(hosts, sends, P.buildIndex(rows));
    };
    const gate = (name, hosts, more = {}) => ({ kind: 'Gateway', name, spec: { servers: [{ hosts }] }, ...more });
    const vs = (name, hosts, http, more = {}, gateways = []) => ({ kind: 'VirtualService', name, spec: { hosts, http, gateways }, ...more });
    const to = (host) => [{ destination: { host } }];
    const svcOf = (name, more = {}) => ({ kind: 'Service', name, ...more });
    const end = (w, host, path = '') => {
      const e = P.hostEnd(w.get(host), path);
      return `${e.service ?? '-'} ${e.to ? `${e.to.kind} ${e.to.name}` : `none of ${e.targets.length}`}`;
    };
    const w1 = world([
      gate('exact', ['shop/a.example.invalid']), gate('wide', ['*.example.invalid']), gate('closer', ['*.b.example.invalid']), gate('all', ['*']),
      vs('one', ['a.example.invalid', 'x.example.invalid', 'y.b.example.invalid'], [], {}, ['wide', 'shop/closer']), vs('apart', ['z.example.invalid'], [], {}, ['elsewhere']),
      vs('only', ['lone.example.test'], [], {}, ['all']), vs('only', ['lone.example.test'], [], { generated: true, at: { part: 'out/only.yaml' } }),
      vs('bridge', ['far.example.test'], []), vs('made', ['far.example.test'], [], { generated: true, at: { part: 'out/made.yaml' } }), gate('out', ['far.example.test']), gate('in', ['far.example.test']), vs('two', ['many.example.test'], []), vs('three', ['many.example.test'], []),
      gate('kept', ['copy.example.test']), gate('kept', ['copy.example.test'], { generated: true, at: { part: 'out/kept.yaml' } }),
      vs('inner', ['pay', 'pay.shop.svc.cluster.local', '192.0.2.7', '${host}.example.test'], []),
    ]);
    expect('who receives a host: the gateway that writes it, else the one whose pattern comes closest', ['a.example.invalid', 'x.example.invalid', 'y.b.example.invalid'].map((h) => end(w1, h)), ['- Gateway exact', '- Gateway wide', '- Gateway closer']);
    expect('a pattern of a gateway no route of the host is attached to says nothing (another cluster\'s): the route that writes it', end(w1, 'z.example.invalid'), '- VirtualService apart');
    expect('no gateway writes it (one for every host says nothing): the one route that does, a copy of it aside; several: none is chosen', [end(w1, 'lone.example.test'), end(w1, 'many.example.test')], ['- VirtualService only', '- none of 2']);
    expect('two gateways, and a route a person wrote beside one a machine made of something else: none is chosen', end(w1, 'far.example.test'), '- none of 2');
    expect('a gateway and the copy a machine made of it are one', end(w1, 'copy.example.test'), '- Gateway kept');
    expect('a cluster\'s own names and templates are no hosts; an address in numbers is', ['pay', 'pay.shop.svc.cluster.local', '${host}.example.test', '192.0.2.7'].map((h) => w1.has(h)), [false, false, false, true]);
    const w2 = world([
      gate('g', ['s.example.test']), svcOf('cart'), svcOf('site'), svcOf('files'),
      vs('r', ['s.example.test'], [
        { match: [{ uri: { prefix: '/cart' } }], route: to('cart') },
        { match: [{ uri: { prefix: '/old' } }], redirect: { uri: '/new' } },
        { match: [{ uri: { exact: '/only' } }], route: to('files') },
        { match: [{ uri: { regex: '/doc/.*[.]pdf' } }], route: to('files') },
        { match: [{ uri: { prefix: '/gone' } }], route: to('no-such') },
        { route: to('site') },
      ]),
    ]);
    expect('an address with a path: the service of the longest prefix, the root rule for the rest', ['/cart/v1/items', '/cartoon', '/only', '/only/more'].map((p) => end(w2, 's.example.test', p)), ['cart Service cart', 'site Service site', 'files Service files', 'site Service site']);
    expect('a path a rule redirects, one a pattern may send elsewhere, and one to a service nobody holds: who receives the host', ['/old/a', '/doc/a.pdf', '/gone/a', '', '/'].map((p) => end(w2, 's.example.test', p)), Array(5).fill('- Gateway g'));
    const w3 = world([
      gate('g', ['h.example.test', 'e.example.test']), svcOf('book', { ns: 'one' }), svcOf('book', { ns: 'two', at: { part: 'b.yaml' } }), svcOf('other'),
      vs('r1', ['h.example.test'], [{ match: [{ uri: { prefix: '/v1' } }], route: to('book') }], { ns: 'one' }),
      vs('r2', ['h.example.test'], [{ match: [{ uri: { prefix: '/v1' } }], route: to('book') }], { ns: 'two', at: { part: 'b.yaml' } }),
      vs('r3', ['e.example.test'], [{ match: [{ headers: { beta: { exact: '1' } } }], route: to('other') }, { route: to('book.one.svc.cluster.local') }]),
    ]);
    expect('the same service in two namespaces is one service, tied to none; a rule for a header that sends elsewhere leaves the host', [end(w3, 'h.example.test', '/v1/x'), end(w3, 'e.example.test', '/v1/x')], ['book none of 2', '- Gateway g']);
    const scanOf = (file, text, selfIds, hosts = w2) => P.scan(new Map([[file, text]]), new Map(), new Map(), new Set(), undefined, selfIds, hosts).cands;
    const namesOf = (cands) => cands.flatMap((c) => c.names.map((x) => `${c.line} ${x.name}`));
    expect('addresses in code: a port aside, upper case, a path; not a longer name, a mail address, a comment or a key', namesOf(scanOf('a.ts', [
      "const a = 'https://S.example.test:8443/cart/v1';", "const b = 's.example.test:443';", "const c = 'https://user:pw@s.example.test/only';",
      "const d = 'https://my.s.example.test/cart';", "const e = 'help@s.example.test';", '// https://s.example.test/cart', "const f = { 's.example.test': 1 };",
    ].join('\n'))), ['1 s.example.test/cart', '2 s.example.test', '3 s.example.test/only']);
    const cartId = w2.get('s.example.test').sends.find((r) => r.path === '/cart').targets[0].id;
    expect('an address of the place\'s own Service is asked about by its host alone', namesOf(scanOf('a.ts', "const a = 'https://s.example.test/cart/v1';", new Set([cartId]))), ['1 s.example.test']);
    const own = "hosts:\n  - s.example.test\nother: https://s.example.test/cart\n";
    const drawn = (kind) => namesOf(P.scan(new Map([['g.yaml', own]]), new Map([['g.yaml', [{ id: 9, kind, name: 'g', from: 1, to: 2 }]]]), new Map(), new Set(), undefined, undefined, w2).cands);
    expect('a line of a route or a gateway itself defines the host, it does not lean on it; the same line of another object does', ['Gateway', 'VirtualService', 'ServiceEntry'].map((k) => drawn(k).join(', ')), ['3 s.example.test/cart', '3 s.example.test/cart', '2 s.example.test, 3 s.example.test/cart']);
    const envs = new Map([['d.yaml', 'kind: Deployment\nspec:\n  env:\n    - name: API_URL\n      value: https://s.example.test\n    - name: CORS\n      value: https://s.example.test\n    - value: https://s.example.test\n      name: LAST\n']]);
    expect('settings of different names are asked about apart', P.units(P.scan(envs, new Map(), new Map(), new Set(), undefined, undefined, w2).cands, envs, new Map()).map((u) => `${u.by} ${u.key}`), ['API_URL', 'CORS', 'LAST'].map((x) => `host host yaml Deployment spec.env[].value ${x} → host`));
  }
  {
    // End to end: addresses svc-a writes already, and the gateways that receive them come later.
    writeFileSync(join(svc, 'src/addresses.ts'), ["export const cart = 'https://shop.example.invalid:8443/cart/v1/items';", "export const shop = 'https://shop.example.invalid';", "export const origins = ['https://both.example.invalid'];", "export const pair = ['left.example.invalid', 'right.example.invalid'];", ''].join('\n'));
    git(svc, 'add', '-A');
    git(svc, 'commit', '-q', '-m', 'addresses');
    await call('ssot.readAll');
    await call('map.run', { press: true });
    // The reading agent named one of these hosts and tied it to nothing: that
    // says less than a line that reaches who receives it, which is drawn all
    // the same beside it (12-25: such lines had taken the place of two).
    const live = new DatabaseSync(join(data, 'royal.db'));
    live.prepare("INSERT INTO map_lines (source_id, from_item, to_item, to_name, to_count, rel, part, line, quote, origin, checked_at) VALUES (?, ?, NULL, 'left.example.invalid', 0, '부름', 'src/addresses.ts', 4, 'q', 'file', '2026-01-02T03:04:05.000Z')").run(svcId, place.id);
    live.close();
    const was = await call('map.item', { id: place.id });
    const others = (it) => JSON.stringify(it.out.filter((l) => !['host', 'program'].includes(l.origin)).map((l) => l.id).sort((a, b) => a - b));
    const hostLines = (it) => it.out.filter((l) => l.origin === 'host').map((l) => `${l.name} → ${l.other ? `${l.other.kind} ${l.other.name}` : `none of ${l.count}`} ${l.rel}`).sort();
    const gw = (name, ...hosts) => `apiVersion: networking.istio.io/v1\nkind: Gateway\nmetadata:\n  name: ${name}\nspec:\n  servers:\n    - hosts:\n${hosts.map((h) => `        - ${h}\n`).join('')}`;
    const shop = gw('shop-gate', 'shop.example.invalid', 'left.example.invalid', 'right.example.invalid');
    const web = 'apiVersion: networking.istio.io/v1\nkind: VirtualService\nmetadata:\n  name: shop-web\n  namespace: shop\nspec:\n  hosts:\n    - shop.example.invalid\n  http:\n' + rule('/cart', 'cart-api');
    const cart = 'apiVersion: v1\nkind: Service\nmetadata:\n  name: cart-api\n  namespace: shop\nspec:\n  ports:\n    - port: 80\n';
    const gates = async (words, ...docs) => {
      writeFileSync(join(ops, 'apps/gates.yaml'), docs.join('---\n'));
      git(ops, 'add', '-A');
      git(ops, 'commit', '-q', '-m', words);
      await call('ssot.readAll');
      const from = runsNow().length;
      const ended = (await call('map.run', { press: true })).ended;
      return { ended, cards: runsNow().slice(from).filter((r) => r.input.startsWith('# 가려낼 것: svc-a\n')) };
    };
    const both = gw('both-two', 'both.example.invalid');
    {
      // Through a shared package: the address it calls, not one it only allows.
      const d = new DatabaseSync(':memory:');
      d.exec(`ATTACH '${join(data, 'royal.db')}' AS live`);
      for (const t of d.prepare("SELECT name, sql FROM live.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all()) d.exec(`${t.sql}; INSERT INTO main.${t.name} SELECT * FROM live.${t.name}`);
      d.exec('DETACH live');
      const through = new MapWork(d, { mapPlaces: () => [] }, null, () => [], root, root, { browse: [], sort: [], hosts: [] }, () => undefined, true);
      const at = d.prepare("SELECT l.source_id AS s, l.from_item AS f, l.part FROM map_reach r JOIN map_lines l ON l.source_id = r.pkg_source AND l.part = r.part WHERE r.source_id = ? AND l.part = 'lib/charge.js' LIMIT 1").get(svcId);
      const put = d.prepare("INSERT INTO map_lines (source_id, from_item, to_item, to_name, to_count, rel, part, line, quote, origin, at, why, checked_at, version) VALUES (?, ?, NULL, ?, 2, ?, ?, 1, 'q', 'host', '', '', '2026-01-02T03:04:05.000Z', NULL)");
      for (const [name, rel] of [['called.example.test', '부름'], ['allowed.example.test', '허용 목록']]) put.run(at.s, at.f, name, rel, at.part);
      expect('through a package: the address it calls, not one it only allows', through.item(place.id).via.out.map((v) => v.name).filter((x) => x.endsWith('.example.test')), ['called.example.test']);
      d.close();
    }
    const first = await gates('gateways', shop, gw('both-one', 'both.example.invalid'), both, web, cart);
    expect('new hosts: the place sorted already is asked about its addresses only, on a card of their own, with words of their own', `${first.ended} ${first.cards.length} ${first.cards.flatMap((r) => [...r.input.matchAll(/^## 묶음 \d+ · (.*)$/gm)].map((m) => m[1])).sort().join(' / ')} ${first.cards.every((r) => r.args.join(' ').includes('이 주소가 바뀌거나 없어지면'))}`, "done 1 주소 묶음: 'both.example.invalid' (1곳) / 주소 묶음: 'left.example.invalid' (1곳) / 주소 묶음: 'right.example.invalid' (1곳) / 주소 묶음: 'shop.example.invalid' (1곳) / 주소 묶음: 'shop.example.invalid/cart' (1곳) true");
    expect('the card says who receives the host, or which rule sends the path on', [/주소 'shop\.example\.invalid': Gateway shop-gate \[gitops: apps\/gates\.yaml:\d+\]이 이 주소를 받는다\./, /주소 'shop\.example\.invalid\/cart': VirtualService shop-web \[gitops: apps\/gates\.yaml:\d+\]이 이 길을 서비스 'cart-api'로 보낸다\./, /주소 'both\.example\.invalid': .*이 주소를 받는다\(이런 항목이 2곳\)\./].map((re) => re.test(first.cards[0]?.input ?? '')), [true, true, true]);
    const now = await call('map.item', { id: place.id });
    expect('an address line: with a path its service, a host alone who receives it, a host several receive stays by its name; two hosts of one line each have theirs', hostLines(now), ['both.example.invalid → none of 2 부름', 'cart-api → Service shop/cart-api 부름', 'left.example.invalid → Gateway shop-gate 부름', 'right.example.invalid → Gateway shop-gate 부름', 'shop.example.invalid → Gateway shop-gate 부름']);
    expect('a line that only names the host stands beside the one that reaches its receiver', now.out.filter((l) => l.name === 'left.example.invalid').map((l) => `${l.origin} ${l.other?.name ?? 'nothing'}`).sort(), ['file nothing', 'host shop-gate']);
    expect('its other lines stay as they were, the path lines among them', `${others(was).length > 9} ${others(now) === others(was)}`, 'true true');
    expect('they are counted apart', (await call('map.state')).lines.host >= 3, true);
    const gateCard = A.describeItem(now, built2);
    expect('the item says how the line leans on it and that no one receiver was chosen', `${gateCard.includes("'both.example.invalid' (2 routes or gateways take that address; the map did not choose which) · 부름 · from host")} ${gateCard.includes('host = the line writes an address')}`, 'true true');
    const second = await gates('one gateway less', shop, gw('both-one', 'both.example.invalid'), web, cart);
    const tied = await call('map.item', { id: place.id });
    const idOf = (it) => it.out.find((l) => l.name === 'both.example.invalid')?.id;
    expect('one receiver left: the same line is tied to it by the program, with nothing asked', `${second.ended} ${second.cards.length} ${hostLines(tied)[0]} ${idOf(tied) === idOf(now)}`, 'done 0 both.example.invalid → Gateway both-one 부름 true');
    const third = await gates('no gateways', cart);
    expect('the hosts gone from the routes: their lines go, the others stay', `${third.ended} ${third.cards.length} ${hostLines(await call('map.item', { id: place.id })).length} ${others(await call('map.item', { id: place.id })) === others(was)}`, 'done 0 0 true');
  }
  {
    // An answer stands while its line does (12-25 사용자: 줄이 그대로면 앞 답을
    // 둔다): asked again, the same line got another answer, and lines of the
    // map came and went with every commit.
    const yaml = (tag, more = '') => `apiVersion: v1\nkind: Service\nmetadata:\n  name: keep-svc\n  labels:\n    app: payments-api\nspec:\n  selector:\n    app: payments-api\n---\napiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: keep-svc\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          image: registry.example.invalid/team/notice-api:${tag}\n${more}`;
    const pay = "export const pay = 'http://payments-api:8080/charge';\n";
    const word = "export const label = 'seed-api';\n";
    const keep = repo('svc-keep', { 'src/pay.ts': pay, 'src/word.ts': word, 'src/rates.ts': "export const rates = '/rates/now';\n", 'k8s/app.yaml': yaml('1.0') });
    const keepId = await call('ssot.add', { kind: 'repo', location: keep });
    const sql = (q, ...a) => {
      const d = new DatabaseSync(join(data, 'royal.db'));
      const rows = d.prepare(q).all(...a);
      d.close();
      return rows;
    };
    const lines = () => sql("SELECT part || ':' || line || ' ' || to_name || ' ' || origin AS l FROM map_lines WHERE source_id = ? AND origin IN ('ai', 'shape', 'path', 'host') ORDER BY part, line, to_name", keepId).map((r) => r.l);
    const whole = () => JSON.stringify(sql("SELECT part, to_name, to_item, to_count, rel, at, why, quote, origin FROM map_lines WHERE source_id = ? AND origin IN ('ai', 'shape', 'path', 'host') ORDER BY part, line, to_name", keepId));
    const last = () => {
      const r = sql("SELECT asked, yes, no, state, notes FROM map_runs WHERE source_id = ? AND step = 'sort' ORDER BY id DESC LIMIT 1", keepId)[0];
      return `${r.state} asked ${r.asked} kept ${JSON.parse(r.notes ?? '{}').kept} yes ${r.yes} no ${r.no}`;
    };
    // The files written, committed and read; then the map run: what it asked about svc-keep.
    const turn = async (files) => {
      for (const [f, body] of Object.entries(files)) {
        if (body === null) rmSync(join(keep, f));
        else writeFileSync(join(keep, f), body);
      }
      git(keep, 'add', '-A');
      git(keep, 'commit', '-q', '--allow-empty', '-m', 'turn');
      await call('ssot.readAll');
      const from = runsNow().length;
      const r = await call('map.run', { press: true });
      const cards = runsNow().slice(from).filter((x) => x.input.startsWith('# 가려낼 것: svc-keep\n')).map((x) => x.input);
      return { ended: r.ended, asked: cards.flatMap((c) => c.split('## 묶음 ').slice(1).map((b) => b.match(/^보기 가: (\S+)/m)[1])).sort() };
    };
    writeFileSync(join(rec, 'no'), 'label');
    const first = await turn({});
    expect('a place sorted for the first time: every unit is asked about, and those that point at nothing draw no line', `${first.ended} ${first.asked.join(' ')} | ${lines().join(' | ')}`, 'done k8s/app.yaml:20 k8s/app.yaml:6 k8s/app.yaml:9 src/pay.ts:1 src/rates.ts:1 src/word.ts:1 | k8s/app.yaml:9 payments-api ai | k8s/app.yaml:20 notice-api ai | src/pay.ts:1 payments-api ai | src/rates.ts:1 fx-api path');
    // From here the model would say 'points at it' to everything it is asked.
    rmSync(join(rec, 'no'));
    const moved = await turn({ 'src/pay.ts': `// charges\n\n${pay}`, 'k8s/app.yaml': yaml('1.1'), 'src/other.ts': 'export const nothing = 1;\n' });
    expect('a new commit that moves a line, changes a tag and adds a file: nothing is asked', `${moved.ended} ${moved.asked.length} ${last()}`, 'done 0 done asked 0 kept 6 yes 4 no 2');
    expect('its lines are the same, at their numbers now', lines().join(' | '), 'k8s/app.yaml:9 payments-api ai | k8s/app.yaml:20 notice-api ai | src/pay.ts:3 payments-api ai | src/rates.ts:1 fx-api path');
    expect('and say the version read now', sql("SELECT DISTINCT l.version = s.version AS now FROM map_lines l JOIN sources s ON s.id = l.source_id WHERE l.source_id = ? AND l.origin IN ('ai', 'path')", keepId).map((r) => r.now).join(), '1');
    const changed = await turn({ 'src/word.ts': "export const base = 'http://seed-api:8080';\n" });
    expect('a line that says something else is asked about again, and only that', `${changed.asked.join(' ')} ${last()} ${lines().includes('src/word.ts:1 seed-api ai')}`, 'src/word.ts:1 done asked 1 kept 5 yes 5 no 1 true');
    const notes = (k) => JSON.parse(sql("SELECT notes FROM map_runs WHERE source_id = ? AND step = 'sort' ORDER BY id DESC LIMIT 1", keepId)[0].notes)[k];
    writeFileSync(join(rec, 'skip'), 'payments');
    const skipped = await turn({ 'src/a-new.ts': "export const second = 'http://payments-api:8080/refund';\n", 'src/z-last.ts': "export const audit = 'http://audit-api/log';\n" });
    expect('a unit asked about and left out of the answer: the line it had stays, and it is counted', `${skipped.asked.join(' ')} ${notes('unanswered')} ${lines().includes('src/pay.ts:3 payments-api ai')} ${lines().includes('src/z-last.ts:1 audit-api ai')}`, 'src/a-new.ts:1 src/z-last.ts:1 1 true true');
    rmSync(join(rec, 'skip'));
    const more = await turn({ 'src/z-last.ts': null });
    expect('a name written in one more place is asked about with that place', `${more.asked.join(' ')} ${last()}`, 'src/a-new.ts:1 done asked 1 kept 5 yes 5 no 1');
    const less = await turn({ 'src/a-new.ts': null, 'src/word.ts': null });
    expect('the line an answer was decided on is gone: asked about what is left, and the answer of a name written nowhere is dropped', `${less.asked.join(' ')} ${last()} ${sql('SELECT count(*) AS n FROM map_answers WHERE source_id = ?', keepId)[0].n}`, 'src/pay.ts:3 done asked 1 kept 4 yes 4 no 1 5');
    const shape = await turn({ 'k8s/b.yaml': yaml('1.0').replace(/keep-svc/g, 'keep-b').replaceAll('payments-api', 'seed-api') });
    expect('one more file of a shape decided before follows it, as the lines of a shape do', `${shape.asked.length} ${last()} ${lines().filter((l) => l.startsWith('k8s/b.yaml')).join(' | ')}`, '0 done asked 0 kept 5 yes 4 no 1 k8s/b.yaml:9 seed-api shape | k8s/b.yaml:20 notice-api shape');
    // A long list in one line (services in one expression): a word added far from the name is no other question.
    const long = (op, tail) => `export const seen = 'service${op}"^(${Array.from({ length: 12 }, (_, k) => `alpha-word-${'abcdefghijkl'[k]}`).join('|')}|audit-api|${Array.from({ length: 12 }, (_, k) => `omega-word-${'abcdefghijkl'[k]}`).join('|')}${tail})$"';\n`;
    await turn({ 'src/list.ts': long('=~', '') });
    expect('a word added at the far end of a long list: nothing is asked', `${(await turn({ 'src/list.ts': long('=~', '|one-more-word') })).asked.length}`, '0');
    expect('its start changed (the same list, now left out): asked about', (await turn({ 'src/list.ts': long('!~', '|one-more-word') })).asked.join(' '), 'src/list.ts:1');
    await turn({ 'src/list.ts': null });
    // The items a name may be are part of the question.
    writeFileSync(join(staging, 'apps/notice.yaml'), svcDoc('notice-api'));
    git(staging, 'add', '-A');
    git(staging, 'commit', '-q', '-m', 'one more notice-api');
    const wider = await turn({});
    expect('one more item of the name: the unit is asked about again', `${wider.asked.join(' ')} ${last()}`, 'k8s/app.yaml:20 done asked 1 kept 4 yes 4 no 1');
    // A card that could not be read: the answers of the others are kept, so only its units are asked next time.
    writeFileSync(join(rec, 'bad'), 'cards svc-keep');
    const off = await turn({ 'src/rates.ts': "export const rates = () => '/rates/now';\n" });
    expect('the only card asked could not be read: the place waits, its lines as they were', `${off.asked.length > 0} ${last().split(' ')[0]} ${lines().includes('src/rates.ts:1 fx-api path')}`, 'true failed true');
    rmSync(join(rec, 'bad'));
    expect('and the next run asks about that alone', `${(await turn({})).asked.join(' ')} ${last()}`, 'src/rates.ts:1 done asked 1 kept 4 yes 4 no 1');
    // Other instructions: answers given under the old ones do not stand.
    sql("UPDATE map_answers SET told = 'before' WHERE source_id = ? AND by = 'name' RETURNING key", keepId);
    expect('instructions changed: what was asked under the old ones is asked anew, the rest stays; the answers that turned are counted', `${(await turn({})).asked.length} ${last().replace(/ yes.*/, '')} turned ${notes('turned')}`, '4 done asked 4 kept 1 turned 1');
    // Data from before the answers were kept (layout 18): its lines are the answers known.
    writeFileSync(join(rec, 'no'), 'labels:');
    sql("UPDATE map_answers SET told = 'before' WHERE source_id = ? RETURNING key", keepId);
    await turn({});
    const old = whole();
    const oldAt = lines().join(' | ');
    sql('DELETE FROM map_answers WHERE source_id = ? RETURNING key', keepId);
    writeFileSync(join(rec, 'no'), 'payments|notice|rates');
    const seeded = await turn({ 'src/other.ts': 'export const nothing = 2;\n' });
    expect('answers not kept yet: the units with lines are not asked, the others once', `${seeded.asked.join(' ')} ${last()}`, 'k8s/app.yaml:6 done asked 1 kept 4 yes 4 no 1');
    expect('the lines are the same, each at its place though its text stands there twice', `${lines().join(' | ') === oldAt} ${whole() === old}`, 'true true');
    sql('DELETE FROM map_answers WHERE source_id = ? RETURNING key', keepId);
    const shifted = await turn({ 'k8s/app.yaml': `# the app\n${yaml('1.1')}`, 'k8s/b.yaml': null });
    expect('the file moved under them: a text that stands there twice is asked about, not guessed', `${shifted.asked.join(' ')} ${last().replace(/ yes.*/, '')}`, 'k8s/app.yaml:10 k8s/app.yaml:7 done asked 2 kept 3');
    rmSync(join(rec, 'no'));
    // Decided on a line that is gone, for a name in several places: not carried to another line by itself.
    writeFileSync(join(rec, 'several'), 'seed-api');
    await turn({ 'src/a-seed.ts': "export const a = 'http://seed-api:8080/a';\n", 'src/b-seed.ts': "export const b = 'http://seed-api:8080/b';\n" });
    expect('the line decided on is gone and another is left: asked about that one', (await turn({ 'src/a-seed.ts': null })).asked.join(' '), 'src/b-seed.ts:1');
    rmSync(join(rec, 'several'));
    expect('the same line in a file of another name: asked about there', (await turn({ 'src/b-seed.ts': null, 'src/c-seed.ts': "export const b = 'http://seed-api:8080/b';\n" })).asked.join(' '), 'src/c-seed.ts:1');
    // A shape decided on two files, one of them gone: the other still says it. And
    // a shape whose example points inside this repo does not reach a same-named
    // item of another source, asked just now or kept.
    const job = (n, key) => `apiVersion: batch/v1\nkind: Job\nmetadata:\n  name: job-${n}\nspec:\n  template:\n    spec:\n      containers:\n        - name: run\n          envFrom:\n            - secretRef:\n                name: ${key}\n`;
    const secret = (n) => `apiVersion: v1\nkind: Secret\nmetadata:\n  name: ${n}\n`;
    const jobs2 = await turn({ 'k8s/key.yaml': secret('keep-key'), 'k8s/job-a.yaml': job('a', 'keep-key'), 'k8s/job-b.yaml': job('b', 'shop-key') });
    const ends = () => sql("SELECT l.part, coalesce(i.name, '-') AS item, l.to_count AS n FROM map_lines l LEFT JOIN items i ON i.id = l.to_item WHERE l.source_id = ? AND l.part LIKE 'k8s/job-%' ORDER BY l.part", keepId).map((x) => `${x.part} → ${x.item} ${x.n}`).join(' | ');
    expect('two files of one shape are one question; the one naming an item of another source is tied to nothing', `${jobs2.asked.join(' ')} ${ends()}`, 'k8s/job-a.yaml:12 k8s/job-a.yaml → keep-key 0 | k8s/job-b.yaml → - 0');
    const kept2 = await turn({ 'k8s/job-a.yaml': `# job a\n${job('a', 'keep-key')}` });
    expect('kept, the same', `${kept2.asked.length} ${ends()}`, '0 k8s/job-a.yaml → keep-key 0 | k8s/job-b.yaml → - 0');
    const one = await turn({ 'k8s/job-a.yaml': null });
    expect('one of the two files is gone: nothing is asked, the line of the other stays', `${one.asked.length} ${ends()}`, '0 k8s/job-b.yaml → - 0');
  }
  // A place taken out: the lines of the others that pointed into it stay, tied to nothing. Last here: it takes the place apart.
  const into = (where) => {
    const d = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
    const rows = d.prepare(`SELECT l.id, l.to_name AS name, l.to_item AS item, l.to_count AS n FROM map_lines l WHERE l.source_id <> ? AND ${where} ORDER BY l.id`).all(opsId);
    d.close();
    return rows;
  };
  const pointed = into(`l.to_item IN (SELECT id FROM items WHERE source_id = ${opsId})`);
  await call('ssot.remove', { id: opsId });
  const left = into(`l.id IN (${pointed.map((r) => r.id).join(', ')})`);
  expect('a place taken out: the lines of the others that pointed into it stay, by name only', `${pointed.length > 3} ${left.length === pointed.length} ${left.every((r, k) => r.item === null && r.n === 0 && r.name === pointed[k].name)}`, 'true true true');
  void svcId;
} catch (e) {
  failed++;
  console.log(`FAIL ${e.stack ?? e}`);
} finally {
  proc.stdin.end();
  await new Promise((r) => proc.on('exit', r));
  rmSync(root, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : 'map check passed');
process.exit(failed ? 1 : 0);
