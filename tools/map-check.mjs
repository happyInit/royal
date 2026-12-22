// Checks the map (J-69 ~ J-74) with the built core and a stand-in claude.
//   node tools/map-check.mjs
// Two example repos in a temp folder: a config repo (deploy documents, a
// Secret with a made-up value, a value file, the agent's own settings file)
// and a code repo that calls a service of the first. The stand-in answers the
// reading agent from the folder it was started in (citing real lines, plus one
// line that is not there) and says '가리킨다' to every sorting entry. It writes
// down each run's arguments, folder, what the folder held and what it was
// handed. Then two package repos, one importing the other, and the code repo
// importing them: what it may call through them (지도 ㉠). Nothing goes over
// the network.
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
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
  const done = (result) => console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 3, result: JSON.stringify(result), total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } }));
  if (input.startsWith('# 프로그램이 센 것:')) {
    // The reading agent: what the folder holds, then lines cited as they are.
    const files = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else files.push(path.relative(process.cwd(), f)); } };
    walk(process.cwd());
    files.sort();
    fs.appendFileSync(rec + '/folders', JSON.stringify({ cwd: process.cwd(), files, text: files.map((f) => fs.readFileSync(f, 'utf8')).join('\\n') }) + '\\n');
    const links = [];
    for (const f of files) fs.readFileSync(f, 'utf8').split('\\n').forEach((l, i) => {
      if (links.length < 3 && ((f.endsWith('.md') && l.includes('payments-api')) || l.includes('image:'))) links.push({ from: f, to: '상대', name: l.includes('payments-api') ? 'payments-api' : '', rel: '부름', file: './' + f, line: i + 1, quote: l.trim(), origin: f.endsWith('.md') ? '문서가 말함' : '파일에서 확인' });
      // An address made at run time from what a function is given, as a reading agent writes it down.
      if (l.includes('svc-\${')) links.push({ from: f, to: 'svc-\${ms}', name: 'svc-\${ms}', rel: '부름', file: './' + f, line: i + 1, quote: l.trim(), origin: '파일에서 확인' });
    });
    links.push({ from: 'x', to: 'y', name: '', rel: '부름', file: files[0], line: 1, quote: 'no such line anywhere', origin: '파일에서 확인' });
    const first = files[0];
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
    const n = [...input.matchAll(/^## 묶음 (\\d+) · /gm)].map((m) => m[1]);
    // The first card is answered keyed by example (one key too many), as a model sometimes does.
    const once = rec + '/keyed-past';
    if (!fs.existsSync(once)) {
      fs.writeFileSync(once, '1');
      n.push(String(n.length + 1));
    }
    done(Object.fromEntries(n.map((k) => [k, { v: '가리킨다', to: 1, ex: '가', rel: '가리킴', at: '설정', why: '시험' }])));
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

  // Shared packages (지도 ㉠): lib-pay imports lib-core; svc-a imports lib-pay.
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
  void opsId;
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
