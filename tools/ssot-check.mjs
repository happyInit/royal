// Checks SSOT counting with the built core.
//   node tools/ssot-check.mjs              builds a small example repo in a temp
//                                          folder, counts it, changes it, counts again,
//                                          then turns secret references on and off;
//                                          then the first-run steps: what this computer
//                                          has, and the model window
//   node tools/ssot-check.mjs --repo <dir or address>
//                                          counts a repo once (numbers only: no item
//                                          names, no paths); an address is fetched into
//                                          a temp copy that is removed afterwards
//     --bundle <dir>                       with that user bundle on top of the example rules
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const require = createRequire(import.meta.url);
const electron = require('electron');
const argv = process.argv.slice(2);
const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const real = arg('--repo');
const bundleArg = arg('--bundle');

// The example run gets its own data folder with a user bundle; a real repo is
// counted in memory with the example rules, or with --bundle in a temp data folder.
const data = real && !bundleArg ? undefined : mkdtempSync(join(tmpdir(), 'royal-data-'));
const bundleDir = data && !real ? join(data, 'bundle') : undefined;
const setRules = (rules) => writeFileSync(join(bundleDir, 'ssot.json'), JSON.stringify(rules));
if (data && bundleArg) writeFileSync(join(data, 'settings.json'), JSON.stringify({ bundles: [bundleArg] }));
else if (bundleDir) {
  mkdirSync(bundleDir);
  setRules({ generatedPaths: ['*-rendered/'] });
  writeFileSync(join(data, 'settings.json'), JSON.stringify({ bundles: [bundleDir] }));
}

// One core process. It reads the bundle rules once, so a rule change needs a new one.
function startCore(dataDir = data, extraEnv = {}) {
  const proc = spawn(electron, ['dist/core/main.js'], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ...(dataDir ? { ROYAL_DATA_DIR: dataDir } : {}), ...extraEnv }, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = new Promise((res) => proc.on('exit', res));
  // What the core writes to its log, to check that no sign-in token ever reaches it.
  let log = '';
  proc.stderr.on('data', (d) => {
    log += String(d);
  });
  const pending = new Map();
  let nextId = 1;
  // How many of each event the core sent (what the screen is told).
  const events = new Map();
  // The refresh button's steps in the order the screen was told them, and the most each one counted.
  const refreshSteps = [];
  const refreshTotals = {};
  createInterface({ input: proc.stdout }).on('line', (line) => {
    const msg = JSON.parse(line);
    if (msg.event) events.set(msg.event, (events.get(msg.event) ?? 0) + 1);
    if (msg.event === 'refresh.progress' && msg.params.running) {
      if (refreshSteps.at(-1) !== msg.params.step) refreshSteps.push(msg.params.step);
      refreshTotals[msg.params.step] = Math.max(refreshTotals[msg.params.step] ?? 0, msg.params.total);
    }
    if (msg.event || !pending.has(msg.id)) return;
    const { resolve, reject } = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
  });
  return {
    call: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        proc.stdin.write(JSON.stringify({ id, method, params }) + '\n');
      }),
    stop: () => {
      proc.stdin.end();
      return exited;
    },
    log: () => log,
    events: (name) => events.get(name) ?? 0,
    refreshSteps: () => [...refreshSteps],
    refreshTotals: () => ({ ...refreshTotals }),
  };
}

const refused = async (label, location, want) => {
  try {
    await core.call('ssot.add', { location });
    console.log(`FAIL ${label}: accepted`);
    failed++;
  } catch (e) {
    expect(label, e.message.includes(want), true);
  }
};

// How many times a string appears in what the core stored (the database and its log).
function storedHits(word) {
  let hits = 0;
  for (const f of ['royal.db', 'royal.db-wal']) {
    if (!existsSync(join(data, f))) continue;
    const body = readFileSync(join(data, f));
    for (let i = body.indexOf(word); i !== -1; i = body.indexOf(word, i + 1)) hits++;
  }
  return hits;
}

const show = (s) => `${s.parts} files · ${s.items} items · machine-made ${s.generated} · name only ${s.nameOnly} · unread ${s.unread} · failed ${s.failed} · described ${s.described} · ${s.how}`;
const reasons = (list) => list.map((r) => `${r.reason} ${r.n}`).sort().join(' · ');
let failed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${got}${ok ? '' : ` (want ${want})`}`);
};

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { stdio: 'pipe' });
// Fake AWS account numbers, built when the checks run: the repo's word scan
// blocks any twelve-digit number in a file, as real account numbers look like that.
const ACCT = (d) => String(d).repeat(12);
const put = (dir, file, body) => {
  mkdirSync(join(dir, file, '..'), { recursive: true });
  writeFileSync(join(dir, file), body);
};
// A made-up kind that only says where a secret is kept. Every field but kind
// and name carries a marker that must never be stored.
const pointer = (name, ns) =>
  `apiVersion: example.com/v1\nkind: SecretPointer\nmetadata:\n  name: ${name}\n${ns ? `  namespace: ${ns}\n` : ''}  labels: { note: leakmark-label }\nspec:\n  store: leakmark-store\n  path: leakmark/path/${name}\n  keys: [leakmark-key]\n`;

let core = startCore();
try {
  console.log('kinds:', JSON.stringify(await core.call('ssot.kinds')));
  if (real) {
    const t0 = Date.now();
    const id = await core.call('ssot.add', { location: real });
    const s = (await core.call('ssot.summary')).sources.find((x) => x.id === id);
    console.log(`counted in ${((Date.now() - t0) / 1000).toFixed(1)}s: ${show(s)} · version from ${s.versionAt}`);
    const d = await core.call('ssot.detail', { id });
    console.log('top kinds:', d.kinds.slice(0, 12).map((k) => `${k.kind} ${k.n}`).join(' · '));
    console.log('unread by reason:', JSON.stringify(d.unread), '· failed by reason:', JSON.stringify(d.failed));
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'royal-ssot-'));
    try {
      git(dir, 'init', '-q', '-b', 'main');
      git(dir, 'config', 'user.email', 'check@example.invalid');
      git(dir, 'config', 'user.name', 'check');
      put(dir, 'README.md', '# example\n');
      put(dir, 'k8s/app.yaml', 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n---\napiVersion: v1\nkind: Service\nmetadata:\n  name: web\n  namespace: shop\n');
      put(dir, 'k8s/values.yaml', 'replicas: 2\n');
      put(dir, 'k8s/db-secret.yaml', 'password: never-read\n');
      put(dir, 'k8s/creds.yaml', 'apiVersion: v1\nkind: Secret\nmetadata:\n  name: creds\ndata:\n  token: bmV2ZXI=\n');
      put(dir, 'k8s/chart.yaml', 'metadata:\n  name: {{ .Values.name }}\n  labels: {{ include "x" . }}\n');
      put(dir, 'k8s/alerts.yaml', 'kind: PrometheusRule\nmetadata:\n  name: alerts\nspec:\n  description: "{{ $value }} is high"\n');
      put(dir, 'k8s/cm.json', '{"kind":"ConfigMap","metadata":{"name":"cfg"}}');
      put(dir, 'package.json', '{"name":"example"}');
      put(dir, 'infra/main.tf', [
        'terraform { required_version = ">= 1.5" }',
        'variable "region" { default = "us-east-1" }',
        'resource "aws_s3_bucket" "logs" {',
        '  bucket = "example-${var.region}-logs"',
        '  tags   = { Name = "logs {not a brace}" }',
        '}',
        'data "aws_caller_identity" "me" {}',
        'module "net" {',
        '  source = "./net"',
        '  policy = <<EOF',
        '{ "Statement": [ { "Effect": "Allow" } ] }',
        'EOF',
        '}',
        '/* a comment { */',
        '# another {',
        'output "bucket" { value = aws_s3_bucket.logs.id }',
        'locals { a = 1 }',
        '',
      ].join('\n'));
      put(dir, 'infra/prod.tfvars', 'secret = "never-read"\n');
      put(dir, '.env', 'TOKEN=never-read\n');
      put(dir, 'web-rendered/deploy.yaml', 'kind: Deployment\nmetadata:\n  name: web\n');
      // Names that may hold secrets.
      put(dir, 'k8s/app-secret-ref.yaml', `${pointer('db', 'shop')}---\n# only a comment\n---\n${pointer('api')}`);
      put(dir, 'k8s/mixed-secret.yaml', `${pointer('mixed')}---\napiVersion: v1\nkind: Secret\nmetadata:\n  name: mixed\ndata:\n  token: never-read\n`);
      put(dir, 'k8s/other-secret.yaml', `${pointer('other')}---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: other\ndata:\n  password: never-read\n`);
      put(dir, 'infra/secrets.tf', 'resource "x_secret" "a" {\n  value = "never-read"\n}\n');
      put(dir, 'k8s/pointer.tfvars.json', '{"kind":"SecretPointer","metadata":{"name":"never-read"}}');
      put(dir, 'web-rendered/web-secret.yaml', pointer('web'));
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'first');

      const id = await core.call('ssot.add', { kind: 'repo', location: dir });
      let s = (await core.call('ssot.summary')).sources[0];
      console.log('first read:', show(s));
      expect('files', s.parts, 19);
      // Each repo is one item of its own too (J-55), on top of what it holds.
      expect('items (the repo itself + what it holds)', s.items, 18);
      expect('machine-made items', s.generated, 2);
      expect('name only (Secret documents, values dropped)', s.nameOnly, 2);
      expect('unread (value files)', s.unread, 3);
      expect('failed', s.failed, 1);
      let d = await core.call('ssot.detail', { id });
      console.log('kinds:', d.kinds.map((k) => `${k.kind} ${k.n}`).join(' · '));
      console.log('unread:', JSON.stringify(d.unread), '· failed:', JSON.stringify(d.failed));

      put(dir, 'k8s/app.yaml', 'kind: Deployment\nmetadata:\n  name: web\n---\nkind: Service\nmetadata:\n  name: web\n  namespace: shop\n---\nkind: Deployment\nmetadata:\n  name: worker\n');
      put(dir, 'infra/extra.tf', 'resource "aws_sqs_queue" "jobs" {}\n');
      git(dir, 'rm', '-q', 'README.md');
      git(dir, 'add', '-A');
      git(dir, 'commit', '-q', '-m', 'second');
      await core.call('ssot.read', { id });
      s = (await core.call('ssot.summary')).sources[0];
      console.log('read again:', show(s));
      expect('files after change', s.parts, 19);
      expect('items after change', s.items, 20);

      await core.call('ssot.read', { id });
      s = (await core.call('ssot.summary')).sources[0];
      expect('items when nothing changed', s.items, 20);
      try {
        await core.call('ssot.add', { kind: 'repo', location: join(dir, 'k8s') });
        console.log('FAIL a sub folder was accepted');
        failed++;
      } catch (e) {
        console.log(`ok   a sub folder is refused (${e.message.split(':')[0]})`);
      }
      // The same repo as a person may type, paste or drop it is the same source.
      const forms = { 'a quoted path with spaces around': `  "${dir}" `, 'a file:// address': pathToFileURL(dir).href, 'a path from ~': `~/${relative(homedir(), dir)}` };
      for (const [label, location] of Object.entries(forms)) expect(`same source from ${label}`, await core.call('ssot.add', { kind: 'repo', location }), id);
      for (const location of ['https://example.invalid/team/app.git', 'git@example.invalid:team/app.git']) {
        try {
          await core.call('ssot.add', { kind: 'repo', location });
          console.log(`FAIL a remote address was accepted: ${location}`);
          failed++;
        } catch (e) {
          expect(`a remote address is refused (${location.split(':')[0]})`, e.message.includes('remote address'), true);
        }
      }
      expect('still one source', (await core.call('ssot.summary')).sources.length, 1);

      // The bundle names a secret reference kind and a place holding values. No
      // commit changed, so only a full read with the new rules can find them.
      setRules({ generatedPaths: ['*-rendered/'], secretRefKinds: ['SecretPointer'], valuePaths: ['k8s/db-secret.yaml'] });
      await core.stop();
      core = startCore();
      await core.call('ssot.read', { id });
      s = (await core.call('ssot.summary')).sources[0];
      console.log('with secret references:', show(s));
      expect('files', s.parts, 19);
      expect('items', s.items, 20);
      expect('machine-made items', s.generated, 2);
      expect('name only (2 Secret documents, 5 references)', s.nameOnly, 7);
      expect('unread (3 value files, 1 value place)', s.unread, 4);
      d = await core.call('ssot.detail', { id });
      expect('reference items from source files', d.kinds.find((k) => k.kind === 'SecretPointer')?.n, 4);
      expect('name only by reason', reasons(d.nameOnly), 'reference 5 · secret 2');
      expect('unread by reason', reasons(d.unread), 'value file 3 · value place 1');
      expect('the same scan finds a stored file path', storedHits('app-secret-ref.yaml') > 0, true);
      expect('stored fields other than kind and name', storedHits('leakmark'), 0);
      expect('stored secret values', storedHits('never-read') + storedHits('bmV2ZXI'), 0);

      // Taken off again: the references are ordinary items again.
      setRules({ generatedPaths: ['*-rendered/'] });
      await core.stop();
      core = startCore();
      await core.call('ssot.read', { id });
      s = (await core.call('ssot.summary')).sources[0];
      console.log('references off again:', show(s));
      expect('name only', s.nameOnly, 2);
      expect('items', s.items, 20);
      expect('machine-made items', s.generated, 2);
      expect('unread', s.unread, 3);

      // A repo by its address: Royal keeps its own copy. git's insteadOf, set in a
      // throwaway home folder, points the example addresses at a bare copy of the
      // example repo, so nothing goes over the network.
      const remoteRoot = mkdtempSync(join(tmpdir(), 'royal-remote-'));
      try {
        const bare = join(remoteRoot, 'bare');
        const home = join(remoteRoot, 'home');
        const dataR = join(remoteRoot, 'data');
        for (const d of [join(bare, 'team'), home, dataR]) mkdirSync(d, { recursive: true });
        git(remoteRoot, 'clone', '-q', '--bare', dir, join(bare, 'team', 'app'));
        writeFileSync(join(home, '.zshrc'), '');
        writeFileSync(join(home, '.gitconfig'), `[url "${pathToFileURL(bare).href}/"]\n\tinsteadOf = https://example.invalid/\n\tinsteadOf = git@example.invalid:\n\tinsteadOf = https://github.com/\n`);
        writeFileSync(join(dataR, 'settings.json'), JSON.stringify({ bundles: [bundleDir] }));
        await core.stop();
        core = startCore(dataR, { HOME: home });
        const rid = await core.call('ssot.add', { location: 'https://example.invalid/team/app' });
        const byId = async (x) => (await core.call('ssot.summary')).sources.find((y) => y.id === x);
        let r = await byId(rid);
        console.log('by address:', show(r));
        expect('kind of an address', `${r.kind} ${r.label}`, 'remote 레포 주소');
        expect('files from the copy', r.parts, 19);
        expect('items from the copy', r.items, 20);
        expect('a copy was taken', existsSync(join(dataR, 'repos', 'example.invalid', 'team', 'app', '.git')), true);
        await refused('the same repo by its ssh address', 'git@example.invalid:team/app.git', 'already registered');
        await refused('the same repo with .git and other case', 'https://EXAMPLE.invalid/team/app.git/', 'already registered');
        git(dir, 'remote', 'add', 'origin', 'https://example.invalid/team/app.git');
        await refused('the same repo by its folder', dir, 'already registered');
        await refused('a password in the address', 'https://user:pw@example.invalid/team/app', 'credentials in address');
        await refused('a token in the address', 'https://token@example.invalid/team/app', 'credentials in address');
        await refused('a GitHub account page', 'https://github.com/team', 'an account page');

        // A new commit on the remote: the next read fetches it.
        put(dir, 'k8s/new.yaml', 'kind: ConfigMap\nmetadata:\n  name: fresh\n');
        git(dir, 'add', '-A');
        git(dir, 'commit', '-q', '-m', 'third');
        git(dir, 'push', '-q', join(bare, 'team', 'app'), 'main');
        await core.call('ssot.read', { id: rid });
        r = await byId(rid);
        expect('files after a fetch', r.parts, 20);
        expect('items after a fetch', r.items, 21);

        // A page inside a repo on GitHub is the repo itself; taking it out removes its copy.
        const gid = await core.call('ssot.add', { location: 'https://github.com/team/app/tree/main/k8s' });
        const g = await byId(gid);
        expect('a GitHub page address', `${g.name} ${g.location} ${g.parts}`, 'app https://github.com/team/app 20');
        await core.call('ssot.remove', { id: gid });
        expect('its copy goes with it', existsSync(join(dataR, 'repos', 'github.com', 'team', 'app')), false);

        // An address that cannot be fetched leaves nothing behind.
        await refused('an address that cannot be fetched', 'https://example.invalid/team/missing', 'cannot download');
        expect('sources after a failed add', (await core.call('ssot.summary')).sources.length, 1);
        expect('no copy left of it', existsSync(join(dataR, 'repos', 'example.invalid', 'team', 'missing')) || existsSync(join(dataR, 'repos', 'example.invalid', 'team', 'missing.part')), false);
      } finally {
        rmSync(remoteRoot, { recursive: true, force: true });
      }

      // What this computer has, found by name only, with stand-in tools: a
      // throwaway home folder whose login shell puts fake gh, aws, kubectl and
      // claude first on PATH. Nothing goes over the network.
      const findRoot = mkdtempSync(join(tmpdir(), 'royal-find-'));
      try {
        const home = join(findRoot, 'home');
        const bin = join(findRoot, 'bin');
        const dataF = join(findRoot, 'data');
        for (const d of [home, bin, dataF]) mkdirSync(d, { recursive: true });
        writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
        const tool = (name, body) => {
          writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
          chmodSync(join(bin, name), 0o755);
        };
        tool('gh', 'case "$1 $2" in\n  "auth status") echo "github.com"; echo "  ✓ Logged in to github.com account octo (keyring)";;\n  "api user/orgs") printf "team-a\\nteam-b\\n";;\n  *) exit 1;;\nesac');
        tool('aws', 'if [ "$1 $2" = "configure list-profiles" ]; then printf "dev-ro\\nprod-admin\\n"; exit 0; fi\nif [ "$1 $2" = "sts get-caller-identity" ]; then case "$*" in *dev-ro*) echo "{}"; exit 0;; *) echo expired >&2; exit 255;; esac; fi\nexit 1');
        // Two contexts reach one EKS cluster, whose full name (an ARN) holds an account number.
        tool('kubectl', `case "$*" in\n  "config view"*) printf "kind-dev\\tkind-dev\\nprod-ro\\tarn:aws:eks:us-east-1:${ACCT(1)}:cluster/prod\\nprod-admin\\tarn:aws:eks:us-east-1:${ACCT(1)}:cluster/prod\\n";;\n  "config current-context") echo kind-dev;;\n  *) exit 1;;\nesac`);
        tool('claude', `case "$1" in\n  --version) echo "2.1.0 (Claude Code)";;\n  mcp) echo "docs: npx -y docs-server - ✓ Connected"; if [ "$(pwd -P)" = "$(cd '${join(home, 'work')}' 2>/dev/null && pwd -P)" ]; then echo "tracker: https://example.invalid/mcp (HTTP) - ✗ Failed to connect"; fi;;\n  *) exit 1;;\nesac`);
        // Two levels down are found; hidden, guarded (Documents) and deeper ones are not.
        for (const r of ['solo', 'work/app2', 'Documents/kept', '.hidden/x', 'deep/a/b']) mkdirSync(join(home, r, '.git'), { recursive: true });
        const app1 = join(home, 'work', 'app1');
        mkdirSync(app1, { recursive: true });
        git(app1, 'init', '-q', '-b', 'main');
        git(app1, 'config', 'user.email', 'check@example.invalid');
        git(app1, 'config', 'user.name', 'check');
        put(app1, 'k8s/app.yaml', 'kind: Deployment\nmetadata:\n  name: one\n');
        git(app1, 'add', '-A');
        git(app1, 'commit', '-q', '-m', 'first');
        // Its address only (never fetched here): the repo sits under an organization found below.
        git(app1, 'remote', 'add', 'origin', 'https://github.com/Team-A/app1.git');

        await core.stop();
        core = startCore(dataF, { HOME: home });
        await core.call('plugins.attach', { plugin: 'claude' });
        const look = async () => Object.fromEntries((await core.call('ssot.find')).map((g) => [g.kind, g]));
        const names = (g) => g.items.map((i) => `${i.name}${i.state === 'signed-out' ? '(off)' : ''}${i.chosen ? '*' : ''}${i.added ? '+' : ''}`).join(' ');
        const repoCount = async () => (await core.call('ssot.summary')).sources.length;
        let f = await look();
        expect('found repo folders (two levels; hidden, guarded and deeper skipped)', names(f.repo), 'solo app1 app2');
        expect('found GitHub account and organizations', names(f.github), 'octo team-a team-b');
        expect('found AWS profiles and which are signed in', names(f.aws), 'dev-ro prod-admin(off)');
        const ways = (g) => g.items.map((i) => `${i.name}[${(i.ways ?? []).join(',')}]${i.chosen ? `*${i.way ?? ''}` : ''}`).join(' ');
        expect('found Kubernetes clusters, each with the contexts that reach it', ways(f.kube), 'kind-dev[kind-dev] prod[prod-admin,prod-ro]');
        expect('no account number in what is shown', JSON.stringify(f.kube.items.map((i) => [i.name, i.note])).includes(ACCT(1)), false);
        expect('found agent tools, asked in each folder', `${names(f.mcp)} | ${f.mcp.items.map((i) => i.note).join(' | ')}`, 'docs tracker | ~ · ~/work | ~/work');
        expect('nothing read before choosing', await repoCount(), 0);

        // A repo folder carries its repo, a GitHub account or organization its
        // place for repos: a folder whose repo is under a chosen one is read
        // from GitHub with it (the screen shows it so; cover.ts).
        expect('repo of each folder, by its origin address', f.repo.items.map((i) => i.identity ?? '-').join(' '), '- github.com/team-a/app1 -');
        expect('place for repos of each account and organization', f.github.items.map((i) => i.owner).join(' '), 'github.com/octo github.com/team-a github.com/team-b');
        const under = (i) => f.github.items.find((o) => i.identity?.startsWith(`${o.owner}/`))?.name ?? '-';
        expect('which folders sit under a found account or organization', f.repo.items.map(under).join(' '), '- team-a -');

        // Choosing only remembers, a repo folder too: nothing is read until the chosen things are read together.
        await core.call('ssot.choose', { kind: 'repo', name: 'app1', address: app1, on: true });
        await core.call('ssot.choose', { kind: 'github', name: 'team-a', on: true });
        f = await look();
        expect('chosen after choosing', `${names(f.repo)} | ${names(f.github)}`, 'solo app1* app2 | octo team-a* team-b');
        expect('choosing a repo folder reads nothing', await repoCount(), 0);
        await core.call('ssot.choose', { kind: 'repo', name: 'app1', address: app1, on: false });
        await core.call('ssot.choose', { kind: 'github', name: 'team-a', on: false });
        f = await look();
        expect('taken back', `${names(f.repo)} | ${names(f.github)} | ${await repoCount()}`, 'solo app1 app2 | octo team-a team-b | 0');

        // A cluster is chosen with the context it is reached by.
        const prod = f.kube.items.find((i) => i.name === 'prod');
        await core.call('ssot.choose', { kind: 'kube', name: prod.key, on: true, way: 'prod-ro' });
        f = await look();
        expect('a chosen cluster and its context', ways(f.kube), 'kind-dev[kind-dev] prod[prod-admin,prod-ro]*prod-ro');
        await core.call('ssot.choose', { kind: 'kube', name: prod.key, on: false });

        // A folder added by its address shows as in the SSOT; taking it back takes it out.
        await core.call('ssot.add', { location: app1 });
        f = await look();
        expect('a folder already in the SSOT', `${names(f.repo)} | ${await repoCount()}`, 'solo app1+ app2 | 1');
        const back = await core.call('ssot.choose', { kind: 'repo', name: 'app1', address: app1, on: false });
        f = await look();
        expect('taking it back takes it out', `${back.chosen} ${back.added} | ${names(f.repo)} | ${await repoCount()}`, 'false false | solo app1 app2 | 0');
        // Taking a chosen folder out of the SSOT (빼기) takes back its choice, so reading the chosen things does not bring it back.
        await core.call('ssot.choose', { kind: 'repo', name: 'app1', address: app1, on: true });
        const chosenIn = await core.call('ssot.add', { location: app1 });
        f = await look();
        expect('a chosen folder in the SSOT', `${names(f.repo)} | ${await repoCount()}`, 'solo app1*+ app2 | 1');
        await core.call('ssot.remove', { id: chosenIn });
        f = await look();
        expect('taking it out takes back its choice', `${names(f.repo)} | ${await repoCount()} | ${(await core.call('scan.plan')).targets.length}`, 'solo app1 app2 | 0 | 0');

        // The model window: the registered agent offers its models; Royal keeps
        // the pick for each kind of work and turns it into launch flags.
        const pickOf = (p) => (p ? `${p.agent}:${p.model ?? '-'}:${p.effort ?? '-'}${p.suggested ? '(suggested)' : ''}` : 'none');
        let w = await core.call('models.window');
        expect('agents that offer models (registered only)', w.agents.map((a) => `${a.id}:${a.menu.models.map((m) => m.id).join('/')}`).join(' '), 'claude:haiku/sonnet/opus/fable');
        expect('suggested before choosing', `${pickOf(w.picks.simple)} ${pickOf(w.picks.important)}`, 'claude:haiku:low(suggested) claude:opus:high(suggested)');
        expect('nothing fixes the effort level here', w.agents[0].menu.overriddenBy.length, 0);
        const flags = async (work) => (await core.call('models.launch', { work })).args.join(' ');
        expect('launch flags from the suggestion', await flags('simple'), '--model haiku --effort low');
        await core.call('models.set', { work: 'important', agent: 'claude', model: 'fable', effort: 'max' });
        await core.call('models.set', { work: 'simple', agent: 'claude', model: '', effort: '' });
        w = await core.call('models.window');
        expect('kept picks', `${pickOf(w.picks.simple)} ${pickOf(w.picks.important)}`, 'claude:-:- claude:fable:max');
        expect('launch flags from the picks', `[${await flags('simple')}] [${await flags('important')}]`, '[] [--model fable --effort max]');
        const refusedPick = async (label, params, want) => {
          try {
            await core.call('models.set', params);
            console.log(`FAIL ${label}: accepted`);
            failed++;
          } catch (e) {
            expect(label, e.message.includes(want), true);
          }
        };
        await refusedPick('a model the agent does not offer', { work: 'simple', agent: 'claude', model: 'nope' }, 'unknown model');
        await refusedPick('an effort level the model does not take', { work: 'simple', agent: 'claude', model: 'haiku', effort: 'extreme' }, 'unknown effort level');
        await refusedPick('an agent that is not registered', { work: 'simple', agent: 'codex', model: 'haiku' }, 'no models for agent');
        await refusedPick('a kind of work Royal does not have', { work: 'other', agent: 'claude' }, 'bad kind of work');

        // The picks stay after a restart. An environment variable that fixes
        // the effort level comes before any pick, so the window says so.
        writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\nexport CLAUDE_CODE_EFFORT_LEVEL=high\n`);
        await core.stop();
        core = startCore(dataF, { HOME: home });
        w = await core.call('models.window');
        expect('picks after a restart', `${pickOf(w.picks.simple)} ${pickOf(w.picks.important)}`, 'claude:-:- claude:fable:max');
        expect('the effort level fixed on this computer is shown', w.agents[0].menu.overriddenBy.join(' '), 'CLAUDE_CODE_EFFORT_LEVEL');

        // Reading what was chosen, all together. gh lists an organization's repos
        // (one archived, one empty); git's insteadOf points GitHub addresses at a
        // bare copy here, so nothing goes over the network.
        const bareF = join(findRoot, 'bare');
        mkdirSync(join(bareF, 'team-a'), { recursive: true });
        git(findRoot, 'clone', '-q', '--bare', app1, join(bareF, 'team-a', 'app1'));
        writeFileSync(join(home, '.gitconfig'), `[url "${pathToFileURL(bareF).href}/"]\n\tinsteadOf = https://github.com/\n`);
        writeFileSync(join(bin, 'team-a.json'), JSON.stringify([
          { name: 'app1', url: 'https://github.com/team-a/app1', isArchived: false, isEmpty: false, diskUsage: 12, pushedAt: '2026-12-01T00:00:00Z' },
          { name: 'old', url: 'https://github.com/team-a/old', isArchived: true, isEmpty: false, diskUsage: 5, pushedAt: '2025-01-01T00:00:00Z' },
          { name: 'blank', url: 'https://github.com/team-a/blank', isArchived: false, isEmpty: true, diskUsage: 0, pushedAt: null },
        ]));
        tool('gh', `case "$1 $2" in\n  "auth status") echo "github.com"; echo "  ✓ Logged in to github.com account octo (keyring)";;\n  "api user/orgs") printf "team-a\\nteam-b\\n";;\n  "repo list") if [ "$3" = team-a ]; then cat "${join(bin, 'team-a.json')}"; else echo "[]"; fi;;\n  *) exit 1;;\nesac`);
        await core.call('ssot.choose', { kind: 'github', name: 'team-a', on: true });
        const flagsOf = (r) => `${r.name}${r.archived ? '(archived)' : ''}${r.empty ? '(empty)' : ''}${r.on ? '' : '-off'}${r.added ? '+' : ''}`;
        let repos = await core.call('ssot.repos', { login: 'team-a' });
        expect('repos under a chosen organization (archived and empty ones off)', repos.map(flagsOf).join(' '), 'app1 blank(empty)-off old(archived)-off');
        const old = repos.find((r) => r.name === 'old');
        await core.call('ssot.chooseRepo', { identity: old.identity, on: true });
        repos = await core.call('ssot.repos', { login: 'team-a' });
        expect('an archived repo turned on', repos.map(flagsOf).join(' '), 'app1 blank(empty)-off old(archived)');
        await core.call('ssot.chooseRepo', { identity: old.identity, on: false });

        // A folder that is not a readable repo, and a folder read through the organization instead.
        await core.call('ssot.choose', { kind: 'repo', name: 'solo', address: join(home, 'solo'), on: true });
        await core.call('ssot.choose', { kind: 'repo', name: 'app1', address: app1, on: true });
        let plan = await core.call('scan.plan');
        const planText = (pl) => `${pl.targets.map((t) => `${t.name}:${t.kind}`).join(' ')} | ${pl.owners.map((o) => `${o.login} read ${o.read} off ${o.off} added ${o.added}`).join(' ')}`;
        expect('what will be read (the folder under the organization is read from GitHub)', planText(plan), 'solo:repo app1:remote | team-a read 1 off 2 added 0');
        expect('nothing read before starting', await repoCount(), 0);
        await core.call('scan.start');
        let g;
        for (let i = 0; i < 120; i++) {
          g = await core.call('scan.state');
          if (!g.running) break;
          await new Promise((r) => setTimeout(r, 250));
        }
        expect('the read of everything chosen', `${g.done}/${g.total} added ${g.added} already ${g.already} failed ${g.failed.map((f) => f.name).join(',')}`, '2/2 added 1 already 0 failed solo');
        const after = (await core.call('ssot.summary')).sources;
        expect('the repo read from GitHub', after.map((x) => `${x.name} ${x.kind} ${x.items}`).join(' | '), 'app1 remote 2');
        plan = await core.call('scan.plan');
        expect('read again: what is in already is left out', planText(plan), 'solo:repo | team-a read 0 off 2 added 1');
        // Taking a repo of the chosen organization out (빼기) turns it off there:
        // the organization's list says so and reading again does not bring it
        // back. The folder chosen for the same repo is taken back with it.
        await core.call('ssot.remove', { id: after[0].id });
        repos = await core.call('ssot.repos', { login: 'team-a' });
        plan = await core.call('scan.plan');
        expect('a repo taken out is off under its organization', `${repos.map(flagsOf).join(' ')} | ${planText(plan)}`, 'app1-off blank(empty)-off old(archived)-off | solo:repo | team-a read 0 off 3 added 0');
        expect('its copy goes with it', existsSync(join(dataF, 'repos', 'github.com', 'team-a', 'app1')), false);
        f = await look();
        expect('the folder of the same repo is no longer chosen', names(f.repo), 'solo* app1 app2');
        // Turned on again in the list, it is read again.
        await core.call('ssot.chooseRepo', { identity: repos[0].identity, on: true });
        plan = await core.call('scan.plan');
        expect('turned on again, it is read again', planText(plan), 'solo:repo app1:remote | team-a read 1 off 2 added 0');

        // An AWS sign-in (IAM Identity Center): the official SDK reads the
        // sign-in the aws tool keeps and lists the accounts and their roles. A
        // stand-in for AWS runs here; the SDK is pointed at it by its standard
        // AWS_ENDPOINT_URL_SSO, and the real ~/.aws is never read.
        const TOKEN = 'check-token-' + Math.random().toString(36).slice(2);
        const SECRET = 'check-secret-' + Math.random().toString(36).slice(2);
        const seen = [];
        const ACCOUNTS = [{ accountId: ACCT(1), accountName: 'dev', emailAddress: 'dev@example.invalid' }, { accountId: ACCT(2), accountName: 'prod', emailAddress: 'prod@example.invalid' }, { accountId: ACCT(3), accountName: 'prod', emailAddress: 'prod2@example.invalid' }];
        const ROLES = { [ACCT(1)]: ['ReadOnly', 'Admin'], [ACCT(2)]: ['Admin'], [ACCT(3)]: ['ReadOnly'] };
        const sso = createServer((req, res) => {
          const token = req.headers['x-amz-sso_bearer_token'];
          seen.push(token === TOKEN);
          const u = new URL(req.url, 'http://x');
          res.setHeader('content-type', 'application/json');
          if (token !== TOKEN) {
            res.statusCode = 401;
            res.setHeader('x-amzn-errortype', 'UnauthorizedException');
            res.end(JSON.stringify({ message: 'Session token not found or invalid' }));
          } else if (u.pathname === '/assignment/accounts') res.end(JSON.stringify({ accountList: ACCOUNTS }));
          else if (u.pathname === '/assignment/roles') res.end(JSON.stringify({ roleList: (ROLES[u.searchParams.get('account_id')] ?? []).map((roleName) => ({ roleName })) }));
          // A role's temporary credentials, for the SDK to keep in memory (a key per account, so AWS can tell them apart).
          else if (u.pathname === '/federation/credentials') {
            const d = u.searchParams.get('account_id')[0];
            res.end(JSON.stringify({ roleCredentials: { accessKeyId: `AKIAFAKE${d}`, secretAccessKey: SECRET, sessionToken: `session-${d}`, expiration: Date.now() + 3600_000 } }));
          }
          else {
            res.statusCode = 404;
            res.end('{}');
          }
        });
        await new Promise((r) => sso.listen(0, '127.0.0.1', r));
        // Resource Explorer, answering by the key a request is signed with: the
        // first account gathers every Region in one, the second has it off, the
        // third's role may not look.
        const signedWith = [];
        // How the first account answers later on: as above ('fine'), its gathering
        // Region failing, or each Region answering for itself and one of them failing.
        let answers = 'fine';
        const rex = createServer((req, res) => {
          const auth = String(req.headers.authorization ?? '');
          const key = /Credential=AKIAFAKE(\d)\//.exec(auth)?.[1];
          const region = /Credential=[^/]+\/\d+\/([^/]+)\//.exec(auth)?.[1];
          signedWith.push(key ?? '-');
          res.setHeader('content-type', 'application/json');
          const arn = (rest) => `arn:aws:${rest.replace('ACCT', ACCT(1))}`;
          const own = key === '1' && answers.startsWith('each Region');
          const turnedAway = key === '1' && req.url === '/ListResources' && (answers === 'gathering fails' || (own && (region === 'eu-west-1' || answers.endsWith('all fail'))));
          if (own && req.url === '/ListIndexes') res.end(JSON.stringify({ Indexes: ['us-east-1', 'eu-west-1'].map((Region) => ({ Region, Type: 'LOCAL', Arn: arn(`resource-explorer-2:${Region}:ACCT:index/a`) })) }));
          else if (key === '1' && answers === 'off' && req.url === '/ListIndexes') res.end(JSON.stringify({ Indexes: [] }));
          else if (own && !turnedAway) res.end(JSON.stringify({ Resources: [{ Arn: arn('ec2:us-east-1:ACCT:instance/i-2'), ResourceType: 'ec2:instance', Region: 'us-east-1', Service: 'ec2' }] }));
          else if (key === '3' || turnedAway) {
            res.statusCode = 403;
            res.setHeader('x-amzn-errortype', 'AccessDeniedException');
            res.end(JSON.stringify({ message: `User: ${arn('iam::ACCT:role/x')} is not authorized` }));
          } else if (req.url === '/ListIndexes') res.end(JSON.stringify({ Indexes: key === '1' ? [{ Region: 'us-east-1', Type: 'AGGREGATOR', Arn: arn('resource-explorer-2:us-east-1:ACCT:index/a') }, { Region: 'eu-west-1', Type: 'LOCAL', Arn: arn('resource-explorer-2:eu-west-1:ACCT:index/b') }] : [] }));
          else if (req.url === '/ListResources')
            res.end(JSON.stringify({ Resources: [
              { Arn: 'arn:aws:s3:::bucket-a', ResourceType: 's3:bucket', Region: 'global', Service: 's3' },
              { Arn: arn('ec2:us-east-1:ACCT:instance/i-1'), ResourceType: 'ec2:instance', Region: 'us-east-1', Service: 'ec2' },
              { Arn: arn('ssm:eu-west-1:ACCT:parameter/app/db-password'), ResourceType: 'ssm:parameter', Region: 'eu-west-1', Service: 'ssm' },
            ] }));
          else {
            res.statusCode = 404;
            res.end('{}');
          }
        });
        await new Promise((r) => rex.listen(0, '127.0.0.1', r));
        try {
          const awsDir = join(home, '.aws');
          mkdirSync(join(awsDir, 'sso', 'cache'), { recursive: true });
          writeFileSync(join(awsDir, 'config'), '[sso-session corp]\nsso_start_url = https://start.example.invalid/start\nsso_region = us-east-1\nsso_registration_scopes = sso:account:access\n\n[profile dev]\nsso_session = corp\nsso_account_id = ' + ACCT(1) + '\nsso_role_name = ReadOnly\nregion = us-east-1\n');
          const cacheFile = join(awsDir, 'sso', 'cache', `${createHash('sha1').update('corp').digest('hex')}.json`);
          writeFileSync(cacheFile, JSON.stringify({ startUrl: 'https://start.example.invalid/start', region: 'us-east-1', accessToken: TOKEN, expiresAt: new Date(Date.now() + 3600_000).toISOString().replace(/\.\d+Z$/, 'Z') }));
          const awsEnv = { HOME: home, AWS_CONFIG_FILE: join(awsDir, 'config'), AWS_SHARED_CREDENTIALS_FILE: join(awsDir, 'credentials'), AWS_PROFILE: 'dev', AWS_ENDPOINT_URL_SSO: `http://127.0.0.1:${sso.address().port}`, AWS_ENDPOINT_URL_RESOURCE_EXPLORER_2: `http://127.0.0.1:${rex.address().port}` };
          await core.stop();
          core = startCore(dataF, awsEnv);
          f = await look();
          const awsText = (g) => g.items.map((i) => `${i.name} ${i.state}${i.login ? ' login' : ''}: ${(i.parts ?? []).map((a) => `${a.name}[${(a.ways ?? []).join(',')}]${a.chosen ? `*${a.way ?? ''}` : ''}`).join(' ')}`).join(' | ');
          expect('an AWS sign-in with every account it reaches and the roles in each (same names told apart)', awsText(f.aws), 'AWS 로그인 start.example.invalid ready login: dev[Admin,ReadOnly] prod (1)[Admin] prod (2)[ReadOnly]');
          expect('the sign-in went to AWS (the stand-in) on each call', `${seen.length} ${seen.every(Boolean)}`, '4 true');
          expect('no account number in what is shown', JSON.stringify(f.aws.items.map((i) => [i.name, i.note, (i.parts ?? []).map((a) => [a.name, a.note])])).includes(ACCT(1)), false);
          await core.call('ssot.choose', { kind: 'aws-account', name: `${f.aws.items[0].key}/${f.aws.items[0].parts[0].key}`, on: true, way: 'ReadOnly' });
          f = await look();
          expect('a chosen account and its role', awsText(f.aws), 'AWS 로그인 start.example.invalid ready login: dev[Admin,ReadOnly]*ReadOnly prod (1)[Admin] prod (2)[ReadOnly]');
          // An account chosen without a role waits; one with a role is read.
          await core.call('ssot.choose', { kind: 'aws-account', name: `${f.aws.items[0].key}/${f.aws.items[0].parts[1].key}`, on: true });
          plan = await core.call('scan.plan');
          expect('an account with a role is read, one without waits', `${plan.targets.filter((t) => t.kind === 'aws').map((t) => t.name).join(',')} | ${plan.later.map((l) => `${l.kind} ${l.n}`).join(' ')}`, 'dev | aws 1');
          try {
            await core.call('terminal.open', { id: 'x', kind: 'aws-login', plugin: '', login: 'nope', cols: 80, rows: 24 });
            console.log('FAIL a sign-in not in the config was opened');
            failed++;
          } catch (e) {
            expect('only a sign-in in the aws config can be opened', e.message, 'unknown AWS sign-in');
          }
          // The chosen accounts, read with their roles: list calls only, the role's
          // credentials held by the SDK (each request signed with that account's key).
          const parts = f.aws.items[0].parts;
          await core.call('ssot.choose', { kind: 'aws-account', name: `${f.aws.items[0].key}/${parts[1].key}`, on: true, way: 'Admin' });
          await core.call('ssot.choose', { kind: 'aws-account', name: `${f.aws.items[0].key}/${parts[2].key}`, on: true, way: 'ReadOnly' });
          plan = await core.call('scan.plan');
          expect('the chosen accounts in what will be read', plan.targets.filter((t) => t.kind === 'aws').map((t) => t.name).join(', '), 'dev, prod (1), prod (2)');
          await core.call('scan.start');
          for (let i = 0; i < 120; i++) {
            g = await core.call('scan.state');
            if (!g.running) break;
            await new Promise((r) => setTimeout(r, 250));
          }
          const sum = (await core.call('ssot.summary')).sources.filter((x) => x.kind === 'aws');
          const awsRead = await Promise.all(sum.map(async (x) => {
            const d = await core.call('ssot.detail', { id: x.id });
            return `${x.name}: ${x.parts} parts ${x.items} items ${x.nameOnly} name-only ${[...d.unread, ...d.failed].map((r) => r.reason).join(',')}`.trim();
          }));
          expect('each account read with its role', awsRead.join(' | '), 'dev: 3 parts 3 items 1 name-only | prod (1): 1 parts 0 items 0 name-only 못 봄: Resource Explorer가 꺼져 있음 | prod (2): 1 parts 0 items 0 name-only 못 봄: 이 역할로는 볼 권한이 없음');
          expect('every request signed with the role credentials the SDK got', [...new Set(signedWith)].sort().join(' '), '1 2 3');
          // An account's items are names and kinds only: nothing to hand an AI, so none waits for a description.
          const srcs = (await core.call('ssot.summary')).sources;
          const repoInner = srcs.filter((x) => x.kind !== 'aws').reduce((a, x) => a + x.items - x.nameOnly - 1, 0);
          expect('AWS items are not waiting for a description', `${(await core.call('describe.state')).items.total === repoInner} ${srcs.filter((x) => x.kind === 'aws').map((x) => x.toDescribe).join(',')} ${sum.reduce((a, x) => a + x.items, 0)}`, 'true 0,0,0 3');
          const shown = JSON.stringify(await Promise.all(sum.map(async (x) => [x.name, x.how, await core.call('ssot.detail', { id: x.id })])));
          expect('no account number in names, how it was read, or reasons', shown.includes(ACCT(1)) || shown.includes(ACCT(2)) || shown.includes(ACCT(3)), false);
          expect('the role credentials are never in the core log', core.log().includes(SECRET), false);
          // Not seen is not gone (12-25: a refresh while signed out took every
          // account for empty, and all that pointed there went with it).
          const dev = sum.find((x) => x.name === 'dev').id;
          const nowDev = async () => {
            const x = (await core.call('ssot.summary')).sources.find((y) => y.id === dev);
            const d = new DatabaseSync(join(dataF, 'royal.db'), { readOnly: true });
            const rows = d.prepare('SELECT id, name, checked_at AS at FROM items WHERE source_id = ? ORDER BY name').all(dev);
            d.close();
            return { x, ids: rows.map((r) => `${r.id} ${r.name}`).join(', '), names: rows.map((r) => r.name).join(' '), at: Object.fromEntries(rows.map((r) => [r.name, r.at])), why: (await core.call('ssot.detail', { id: dev })).failed.map((r) => r.reason).join(',') };
          };
          const was = await nowDev();
          const login = readFileSync(cacheFile);
          const missed = async (how) => {
            await core.call('ssot.readAll');
            const n = await nowDev();
            expect(`${how}: every item stays as it was, with the time and way it was read, and why it was not seen is noted`, `${n.ids === was.ids} ${n.x.readAt === was.x.readAt} ${n.x.version === was.x.version} ${n.x.how === was.x.how} ${JSON.stringify(n.at) === JSON.stringify(was.at)}`, 'true true true true true');
            return n;
          };
          rmSync(cacheFile);
          expect('signed out: the reason', (await missed('signed out')).why, '못 봄: AWS 로그인이 풀림');
          // The button's own step says it (nothing after it is waited for: the step's row is enough).
          // A repo that cannot be fetched is one of them: its items stay too.
          const app = srcs.find((x) => x.kind === 'remote');
          renameSync(bareF, `${bareF}-away`);
          // A press while the run that follows an added source still goes changes nothing: pressed once that ended.
          let row;
          for (let i = 0; i < 200 && row?.state !== 'done'; i++) {
            const st = await core.call('refresh.state');
            row = st.steps.find((r) => r.step === 'fetch');
            if (!row && !st.running) await core.call('refresh.start');
            await new Promise((r) => setTimeout(r, 50));
          }
          await core.call('refresh.pause');
          for (let i = 0; i < 200 && (await core.call('refresh.state')).running; i++) await new Promise((r) => setTimeout(r, 50));
          const noted = /^못 읽은 출처 (\d+)개, 전에 읽은 것은 그대로 둠\((.*)\)$/.exec(row.note ?? '');
          expect('the refresh button says how many sources it could not read (three accounts and the repo), that what was read before stays, and why', `${noted?.[1]} ${noted?.[2].split(' · ').sort().join(' · ')}`, '4 AWS 로그인이 풀림 · 받아 오지 못함');
          expect('the repo that could not be fetched keeps its items', (await core.call('ssot.summary')).sources.find((x) => x.id === app.id).items, app.items);
          renameSync(`${bareF}-away`, bareF);
          writeFileSync(cacheFile, login);
          answers = 'gathering fails';
          expect('the gathering Region fails: the reason (not the one before it), noted on that Region', await missed('the gathering Region fails').then((n) => `${n.why} | ${n.x.parts} parts`), '못 봄: 이 역할로는 볼 권한이 없음 | 3 parts');
          answers = 'off';
          await missed('Resource Explorer turned off since');
          answers = 'each Region, all fail';
          await missed('every Region fails');
          answers = 'each Region, one fails';
          await core.call('ssot.readAll');
          const one = await nowDev();
          expect('one Region fails: what it held and what belongs to no Region stay, what is gone from the Region that answered goes', one.names, 'bucket-a instance/i-2 parameter/app/db-password');
          expect('what was not seen keeps the time it was last seen', `${one.at['bucket-a'] === was.at['bucket-a']} ${one.at['parameter/app/db-password'] === was.at['parameter/app/db-password']} ${one.at['instance/i-2'] > was.at['bucket-a']} ${one.x.readAt > was.x.readAt}`, 'true true true true');
          answers = 'fine';
          await core.call('ssot.readAll');
          const back = await nowDev();
          expect('seen again: the list as it is, and nothing noted as not seen', `${back.names} | ${back.x.parts} parts ${back.x.failed} failed ${back.x.unread} unread`, 'bucket-a instance/i-1 parameter/app/db-password | 3 parts 0 failed 0 unread');
          // Taking an account out (빼기) takes back its choice: reading again does not bring it back.
          await core.call('ssot.remove', { id: sum.find((x) => x.name === 'prod (2)').id });
          f = await look();
          plan = await core.call('scan.plan');
          expect('an account taken out is no longer chosen nor read again', `${awsText(f.aws)} | ${plan.targets.filter((t) => t.kind === 'aws').length}`, 'AWS 로그인 start.example.invalid ready login: dev[Admin,ReadOnly]*ReadOnly prod (1)[Admin]*Admin prod (2)[ReadOnly] | 0');
          // Without a valid sign-in the AWS line says so, with a login button.
          rmSync(cacheFile);
          await core.stop();
          core = startCore(dataF, awsEnv);
          f = await look();
          expect('signed out', awsText(f.aws), 'AWS 로그인 start.example.invalid signed-out login: ');
          expect('the sign-in token is never in the core log', core.log().includes(TOKEN), false);
        } finally {
          sso.close();
          rex.close();
        }
      } finally {
        rmSync(findRoot, { recursive: true, force: true });
      }

      // Describing in the background (J-55 · J-56) with a stand-in claude. It
      // writes down each run's arguments, folder and the text it was handed,
      // answers with a description (one place fails), and reports the weekly
      // usage for /usage: 20% first, 23% after. Nothing goes over the network.
      const descRoot = mkdtempSync(join(tmpdir(), 'royal-desc-'));
      try {
        const home = join(descRoot, 'home');
        const bin = join(descRoot, 'bin');
        const dataD = join(descRoot, 'data');
        const rec = join(descRoot, 'rec');
        for (const d of [home, bin, dataD, rec]) mkdirSync(d, { recursive: true });
        writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
        // Made-up secrets, built when the checks run so the repo's word scan never sees them whole.
        const GH = 'gh' + 'p_' + 'Ab1'.repeat(12);
        const AK = 'AK' + 'IA' + 'QWERTYUIOPASDFGH';
        const PW = 'hunter' + '2022';
        const PEM = 'MIIEow' + 'IBAAKCAQEA'.repeat(3);
        const KEYLINE = (end) => `-----${end ? 'END' : 'BEGIN'} RSA ${'PRIVATE'} KEY-----`;
        const ENVMARK = 'envmark' + '-7731';
        const ANSWER = '{"what": "시험용 서비스", "where": "모름"}';
        writeFileSync(
          join(bin, 'claude'),
          [
            '#!/bin/sh',
            'case "$1" in',
            '  --version) echo "2.1.300 (Claude Code)"; exit 0;;',
            `  auth) echo '{"loggedIn": true, "authMethod": "claude.ai"}'; exit 0;;`,
            'esac',
            // Asked for its model list (the model window): no answer, so Royal keeps the names it knows.
            'case "$*" in *disableAllHooks*) exit 0;; esac',
            'if [ "$2" = "/usage" ]; then',
            `  n=$(cat '${rec}/usage-n' 2>/dev/null || echo 0); echo $((n+1)) > '${rec}/usage-n'`,
            '  if [ "$n" = "0" ]; then p=20; else p=23; fi',
            `  if [ -f '${rec}/usage-high' ]; then p=75; fi`,
            `  echo '{"type":"assistant","message":{"content":[]},"usage_report":{"rate_limits":{"limits":[{"kind":"weekly_all","group":"weekly","percent":'$p',"resets_at":"2026-12-27T06:00:00+00:00","is_active":true}]}}}'`,
            '  exit 0',
            'fi',
            `for a in "$@"; do printf '[%s]' "$a"; done >> '${rec}/args'; echo >> '${rec}/args'`,
            `printf '[%s]\\n' "$ENABLE_CLAUDEAI_MCP_SERVERS" >> '${rec}/connectors'`,
            `pwd -P >> '${rec}/cwd'`,
            'input=$(cat)',
            `printf '%s\\n=====\\n' "$input" >> '${rec}/prompts'`,
            'case "$input" in',
            `  *"# 레포: broken"*) echo '{"type":"result","subtype":"error_during_execution","is_error":true,"result":"","total_cost_usd":0}';;`,
            `  *"# 레포: slow-"*) sleep 2; echo '${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: ANSWER, total_cost_usd: 0.5, usage: { input_tokens: 100, output_tokens: 20 } })}';;`,
            `  "# 파일:"*) echo '${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '{"1": "시험용 배포", "2": "시험용 배포", "3": "시험용 배포"}', total_cost_usd: 0.25, usage: { input_tokens: 200, output_tokens: 10 } })}';;`,
            `  *) echo '${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: ANSWER, total_cost_usd: 0.5, usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 } })}';;`,
            'esac',
          ].join('\n') + '\n',
        );
        chmodSync(join(bin, 'claude'), 0o755);
        const repo = (name, files) => {
          const d = join(descRoot, name);
          mkdirSync(d, { recursive: true });
          git(d, 'init', '-q', '-b', 'main');
          git(d, 'config', 'user.email', 'check@example.invalid');
          git(d, 'config', 'user.name', 'check');
          for (const [f, body] of Object.entries(files)) put(d, f, body);
          git(d, 'add', '-A');
          git(d, 'commit', '-q', '-m', 'first');
          return d;
        };
        const svc = repo('svc-a', {
          'README.md': `# svc-a\nA test service.\ntoken ${GH}\nkey ${AK}\npassword: ${PW}\n${KEYLINE(false)}\n${PEM}\n${KEYLINE(true)}\n`,
          'package.json': JSON.stringify({ name: 'svc-a', description: 'test service', scripts: { start: 'node .' }, dependencies: { express: '4' } }),
          Dockerfile: `FROM node:20\nENV SECRET_KEY=${ENVMARK}\nEXPOSE 8080\nCMD ["node", "server.js"]\n`,
          '.github/workflows/deploy.yml': 'name: deploy\non: push\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n',
          '.env': `X=${ENVMARK}\n`,
        });
        git(svc, 'remote', 'add', 'origin', 'https://github.com/team/svc-a.git');
        const SECRETMARK = 'secretmark' + '-4410';
        const ops = repo('gitops', { 'apps/payments.yaml': 'apiVersion: argoproj.io/v1alpha1\nkind: Application\nmetadata:\n  name: payments\nspec:\n  source:\n    repoURL: https://github.com/team/svc-a.git\n', 'apps/worker.yaml': 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: svc-a-worker\nspec:\n  template:\n    spec:\n      containers:\n        - name: w\n          image: busybox:1\n', 'apps/svc-a.yaml': `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: svc-a\n  namespace: shop\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          image: registry.example.invalid/team/svc-a:1.0\n---\napiVersion: v1\nkind: Secret\nmetadata:\n  name: svc-a-key\ndata:\n  password: ${SECRETMARK}\n` });
        const broken = repo('broken', { 'README.md': '# broken\n' });

        // The map is checked on its own (map-check): kept out here, so its step says why it did not run.
        const descEnv = { HOME: home, ROYAL_MAP_WORK: 'off' };
        await core.stop();
        core = startCore(dataD, descEnv);
        await core.call('plugins.attach', { plugin: 'claude' });
        await core.call('models.set', { work: 'simple', agent: 'claude', model: 'haiku', effort: 'low' });
        const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
        const runsNow = () => (existsSync(join(rec, 'args')) ? readFileSync(join(rec, 'args'), 'utf8').trim().split('\n').length : 0);
        // Until the refresh button and describing both rest.
        const settle = async () => {
          await sleep(1500);
          for (let i = 0; i < 200; i++) {
            const r = await core.call('refresh.state');
            st = await core.call('describe.state');
            if (!r.running && !st.running && !st.starting) break;
            await sleep(100);
          }
        };
        // Nothing runs when the app starts (J-75): no refresh, no run.
        await sleep(1000);
        const r0 = await core.call('refresh.state');
        expect('at start nothing runs by itself (no refresh, no run)', `${r0.running} ${r0.step} ${r0.lastAt} ${runsNow()}`, 'false null null 0');
        // The refresh held first ('멈춤', kept), so the three sources come in before anything runs.
        await core.call('refresh.pause');
        for (const d of [svc, ops, broken]) await core.call('ssot.add', { kind: 'repo', location: d });
        await sleep(500);
        let st = await core.call('describe.state');
        expect('places before describing (one per repo)', `${st.places} ${st.described} ${st.left}`, '3 0 3');
        expect('held: an added source starts nothing', `${(await core.call('refresh.state')).held} ${runsNow()}`, 'true 0');
        // A press (최신화): every step in order, each saying how far it is; the
        // map is off in this check, so its step says why and the items go on after it.
        let seen = core.refreshSteps().length;
        await core.call('refresh.start');
        await settle();
        const r1 = await core.call('refresh.state');
        expect('a press goes through its steps in order', core.refreshSteps().slice(seen).join(' '), 'fetch new places map items');
        expect('each step and how it went', r1.steps.map((x) => `${x.step}:${x.state}`).join(' '), 'fetch:done new:done places:done map:missed items:done');
        expect('a step that could not run says why', r1.steps.find((x) => x.step === 'map').why, '점검 중이라 AI로 지도를 만들지 않습니다.');
        expect('how far a step is goes to the screen (fetch: every source)', core.refreshTotals().fetch, 3);
        expect('a press ends with when it went through, nothing held', `${r1.running} ${r1.step} ${typeof r1.lastAt} ${r1.held}`, 'false null string false');
        // A place that failed is left, and the places step says so (the next press tries it again).
        expect('described · left · what the places step left', `${st.described} ${st.left} ${r1.steps.find((x) => x.step === 'places').note}`, '2 1 못 단 것 1개(다음 최신화에서 다시)');
        expect('the items inside follow the places, not waiting for the map', `${st.running} ${st.held} ${st.items.total} ${st.items.left}`, 'false false 3 0');
        expect('summary counts the descriptions (2 places, 3 items)', (await core.call('ssot.summary')).totals.described, 5);
        // svc-a: an app whose source is svc-a's address and a workload running svc-a's image, both
        // confirmed by the document. A workload that only has svc-a in its name is not linked (J-60).
        expect('links: only those a deploy document confirms', `${st.links.confirmed} ${st.links.confirmedPlaces} ${st.links.places}`, '2 1 1');
        expect('places with no item of their own (code repos)', st.empty, 2);
        // Each describing step reads the week when it starts: the items step began at 23.
        expect('weekly usage at the start and now (the last step)', `${st.week.start} ${st.week.now} ${st.weekStop}`, '23 23 70');
        // Three place runs (one failed at no cost) cost 1 and three file cards 0.25 each; the week
        // moved 3% during the places and not after: a place run costs 1/3, a percent 1.75/3, one place left.
        expect('estimate from what was measured', `${st.estimate.basis} ${st.estimate.percent?.toFixed(2)}`, 'measured 0.57');
        const args = readFileSync(join(rec, 'args'), 'utf8').trim().split('\n');
        expect('one run per place and one per file of items (three), none about links', args.length, 6);
        const a0 = args[0];
        expect('headless, JSON answer, one turn', a0.startsWith('[-p][--output-format][json][--max-turns][1]'), true);
        expect('no tools, no MCP servers, not kept, nobody to ask', ['[--tools][]', '[--strict-mcp-config]', '[--no-session-persistence]', '[--permission-prompts][none]'].every((x) => a0.includes(x)), true);
        expect('no claude.ai connector is fetched either', [...new Set(readFileSync(join(rec, 'connectors'), 'utf8').trim().split('\n'))].join(' '), '[false]');
        expect('messages from other sessions are refused', a0.includes('[--settings][{"crossSessionInbound":"refuse"}]'), true);
        expect('the simple-work model and effort', a0.includes('[--model][haiku][--effort][low]'), true);
        const cwds = [...new Set(readFileSync(join(rec, 'cwd'), 'utf8').trim().split('\n'))];
        expect('runs in an empty folder of Royal’s', cwds.length === 1 && cwds[0].endsWith('/work'), true);
        expect('the folder stays empty', readdirSync(join(dataD, 'work')).length, 0);
        const prompts = readFileSync(join(rec, 'prompts'), 'utf8');
        expect('a card names the repo and its files', prompts.includes('# 레포: svc-a') && prompts.includes('## package.json') && prompts.includes('## .github/workflows/deploy.yml'), true);
        expect('the linked deploy items are on the card, with the reason', prompts.includes('Deployment shop/svc-a (gitops: apps/svc-a.yaml, 배포 문서가 이 레포를 가리킴)') && prompts.includes('Application payments (gitops: apps/payments.yaml, 배포 문서가 이 레포를 가리킴)'), true);
        expect('no card asks an AI about links', prompts.includes('# 배포 연결:'), false);
        expect('the net masked values', prompts.includes('‹가림›'), true);
        expect('made-up secrets never handed over', [GH, AK, PW, PEM].filter((x) => prompts.includes(x)).length, 0);
        expect('a value file and a Dockerfile ENV line never handed over', prompts.includes(ENVMARK), false);
        expect('handed-over text never in the core log', ['test service', 'svc-a', GH, PW].filter((x) => core.log().includes(x)).length, 0);
        // The person sees the links with their reasons and cuts the wrong one.
        const svcId = (await core.call('ssot.summary')).sources.find((x) => x.name === 'svc-a').id;
        const links = await core.call('ssot.links', { source: svcId });
        expect('the links of svc-a with their reasons', links.map((l) => `${l.name}:${l.evidence}`).sort().join(' '), 'payments:repo shop/svc-a:image');
        const wrong = links.find((l) => l.evidence === 'repo');
        await core.call('ssot.cutLink', { from: wrong.from, to: wrong.to });
        expect('a cut link is gone', (await core.call('ssot.links', { source: svcId })).length, 1);
        // After a restart nothing goes on by itself (J-75); a press tries the failed place once more.
        await core.stop();
        core = startCore(dataD, descEnv);
        await settle();
        const r2 = await core.call('refresh.state');
        expect('after a restart nothing runs by itself; when it went through is kept', `${runsNow()} ${r2.running} ${r2.lastAt === r1.lastAt}`, '6 false true');
        await core.call('refresh.start');
        await settle();
        expect('a press tries the failed place once more, nothing else', `${runsNow()} ${st.described} ${st.left} ${st.items.described}`, '7 2 1 3');
        const fileCards = readFileSync(join(rec, 'prompts'), 'utf8');
        expect('a file card: the file, the repo’s description, the item', fileCards.includes('# 파일: gitops/apps/svc-a.yaml') && fileCards.includes('레포 설명: 시험용 서비스') && fileCards.includes('## 1. Deployment shop/svc-a'), true);
        expect('a Secret document in the same file never handed over', fileCards.includes(SECRETMARK) || fileCards.includes('svc-a-key'), false);
        // The links are counted from what is stored.
        expect('after a restart: links counted from what is stored', st.links.confirmed, 1);
        expect('a cut link is not made again when links are made at start', (await core.call('ssot.links', { source: svcId })).map((l) => l.evidence).sort().join(' '), 'image');
        // A source added is described by itself (the refresh's last three steps,
        // not a press): its place, then its file (27 items in two cards).
        // Names alone link nothing (J-60): 27 workloads named many-w1 ... many-w27 run another image.
        const workload = (i) => `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: many-w${i}\nspec:\n  template:\n    spec:\n      containers:\n        - name: w\n          image: busybox:1\n`;
        const many = repo('many', { 'README.md': '# many\n' });
        const ops2 = repo('ops2', { 'apps/many.yaml': Array.from({ length: 27 }, (_, i) => workload(i + 1)).join('---\n') });
        let before = runsNow();
        const told = core.events('ssot.changed');
        const describedBefore = (await core.call('ssot.summary')).totals.described;
        const lastBeforeAdd = (await core.call('refresh.state')).lastAt;
        seen = core.refreshSteps().length;
        for (const d of [many, ops2]) await core.call('ssot.add', { kind: 'repo', location: d });
        await settle();
        const r3 = await core.call('refresh.state');
        expect('an added source follows: places, map, items, and is no press', `${core.refreshSteps().slice(seen).slice(0, 3).join(' ')} ${r3.pressed} ${r3.lastAt === lastBeforeAdd}`, 'places map items false true');
        const srcOf = async (name) => (await core.call('ssot.summary')).sources.find((x) => x.name === name);
        const manyId = (await srcOf('many')).id;
        expect('names alone link nothing', `${(await core.call('ssot.links', { source: manyId })).length} ${(await srcOf('many')).linksConfirmed}`, '0 0');
        // Two places (one run each) and the file in two cards (25 and 2); the stand-in answers three per card, so 3 + 2.
        const ops2Left = async () => (await srcOf('ops2')).toDescribe;
        expect('added sources described by themselves (runs · items described · left)', `${runsNow() - before} ${27 - (await ops2Left())} ${await ops2Left()}`, '4 5 22');
        // The screen is told of the two sources added, the links made at each start, and each description.
        const describedNow = (await core.call('ssot.summary')).totals.described;
        expect('the screen is told of each change', core.events('ssot.changed') - told >= 2 + (describedNow - describedBefore), true);
        // An answer that left items out is not asked again until the next start: describing does not go round.
        before = runsNow();
        await sleep(2000);
        expect('items an answer left out wait for the next start', `${runsNow() - before} ${await ops2Left()}`, '0 22');
        // A link made before by name (an older catalog) is dropped when links are made at the next start.
        await core.stop();
        {
          const { DatabaseSync } = await import('node:sqlite');
          const db = new DatabaseSync(join(dataD, 'royal.db'));
          const place = db.prepare("SELECT i.id FROM items i JOIN sources s ON s.id = i.source_id WHERE s.name = 'many' AND i.part = ''").get().id;
          const w1 = db.prepare("SELECT i.id FROM items i JOIN sources s ON s.id = i.source_id WHERE s.name = 'ops2' AND i.name = 'many-w1'").get().id;
          db.prepare("INSERT INTO links (from_item, to_item, kind, evidence) VALUES (?, ?, 'deployed-as', 'name ai:yes')").run(place, w1);
          // A run left open when the app closed (an older version kept one per press).
          db.prepare("INSERT INTO describe_runs (started_at, phase, scope) VALUES (?, 'items', ?)").run(new Date().toISOString(), String(manyId));
          db.close();
        }
        before = runsNow();
        core = startCore(dataD, descEnv);
        await settle();
        // Links are made again at start in the background: waited for, up to ten seconds.
        for (let i = 0; i < 50 && (await core.call('ssot.links', { source: manyId })).length > 0; i++) await sleep(200);
        expect('an old link by name is gone after a restart', (await core.call('ssot.links', { source: manyId })).length, 0);
        // After a restart nothing goes on by itself; a press goes on with what is
        // left: the broken place again, and the 22 items in one card (3 answered).
        expect('after a restart nothing goes on by itself', `${runsNow() - before} ${await ops2Left()}`, '0 22');
        await core.call('refresh.start');
        await settle();
        expect('a press goes on with what is left', `${runsNow() - before} ${await ops2Left()}`, '2 19');
        const openRuns = async () => {
          const { DatabaseSync } = await import('node:sqlite');
          const db = new DatabaseSync(join(dataD, 'royal.db'), { readOnly: true });
          const r = db.prepare('SELECT count(*) AS n, max(id) AS last FROM describe_runs WHERE ended_at IS NULL').get();
          const all = db.prepare('SELECT count(*) AS n FROM describe_runs').get().n;
          db.close();
          return { open: r.n, all };
        };
        expect('a run left open is closed at start', (await openRuns()).open, 0);
        // The week near its end: describing stops by itself and says why; nothing runs.
        writeFileSync(join(rec, 'usage-high'), '');
        const ops3 = repo('ops3', { 'apps/three.yaml': Array.from({ length: 3 }, (_, i) => workload(30 + i)).join('---\n') });
        before = runsNow();
        await core.call('ssot.add', { kind: 'repo', location: ops3 });
        await settle();
        expect('stopped for the week: why, and no run', `${st.blocked?.includes('이번 주 사용량이 75%라 멈췄습니다(70%에서 멈춤)')} ${runsNow() - before}`, 'true 0');
        const r4 = await core.call('refresh.state');
        expect('the steps that stopped for the week say why', `${r4.steps.map((x) => `${x.step}:${x.state}`).join(' ')} ${r4.steps.find((x) => x.step === 'places').why?.includes('75%')}`, 'places:missed map:missed items:missed true');
        // The person holds the refresh (멈춤): kept after a restart, nothing starts
        // by itself; quick presses of 최신화 start one run (a row per phase), not one each.
        rmSync(join(rec, 'usage-high'));
        await core.call('refresh.pause');
        await core.stop();
        core = startCore(dataD, descEnv);
        await settle();
        expect('held after a restart: nothing runs by itself', `${(await core.call('refresh.state')).held} ${runsNow() - before}`, 'true 0');
        const rowsBefore = (await openRuns()).all;
        await Promise.all([1, 2, 3].map(() => core.call('refresh.start')));
        await settle();
        const after3 = await openRuns();
        expect('three quick presses: one run, nothing left open', `${after3.all - rowsBefore <= 2} ${after3.open} ${(await core.call('refresh.state')).held}`, 'true 0 false');
        expect('the held source is described after going on', (await srcOf('ops3')).toDescribe, 0);
        // 멈춤 in the middle of a step: the step ends its runs going and stops,
        // held, and says where; after a restart it is still there and nothing ran;
        // 이어 하기 goes on from that step, not from the first.
        await core.call('refresh.pause');
        for (const nm of ['slow-a', 'slow-b', 'slow-c']) await core.call('ssot.add', { kind: 'repo', location: repo(nm, { 'README.md': `# ${nm}\n` }) });
        const lastBeforeSlow = (await core.call('refresh.state')).lastAt;
        await core.call('refresh.start');
        for (let i = 0; i < 100 && (await core.call('refresh.state')).step !== 'places'; i++) await sleep(50);
        await sleep(500);
        await core.call('refresh.pause');
        await settle();
        const r7 = await core.call('refresh.state');
        expect('멈춤 in a step: it stops there, held, and says where', `${r7.running} ${r7.held} ${r7.step} ${r7.steps.map((x) => x.state).join(',')}`, 'false true places done,done,paused,wait,wait');
        const leftAtPause = st.left;
        before = runsNow();
        await core.stop();
        core = startCore(dataD, descEnv);
        await settle();
        const r8 = await core.call('refresh.state');
        expect('after a restart: still held at that step, nothing ran', `${r8.held} ${r8.step} ${r8.steps.find((x) => x.step === 'places').state} ${runsNow() - before} ${st.left === leftAtPause}`, 'true places paused 0 true');
        seen = core.refreshSteps().length;
        await core.call('refresh.resume');
        await settle();
        const r9 = await core.call('refresh.state');
        expect('이어 하기 goes on from that step, not from the first', core.refreshSteps().slice(seen).join(' '), 'places map items');
        expect('then it has gone through: when, nothing held, the places left only the broken one', `${r9.step} ${r9.held} ${r9.lastAt !== lastBeforeSlow} ${st.left}`, 'null false true 1');
      } finally {
        rmSync(descRoot, { recursive: true, force: true });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
} catch (e) {
  console.error('check failed:', e.message);
  failed++;
} finally {
  await core.stop();
  if (data) rmSync(data, { recursive: true, force: true });
  process.exitCode = failed ? 1 : 0;
}
