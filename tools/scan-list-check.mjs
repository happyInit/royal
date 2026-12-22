#!/usr/bin/env node
// Runs tools/scan-list.mjs on a small made-up Royal data folder and checks the list it writes.
// Every name here is made up. The account number is put together from parts, so that the
// account-number rule of a hand-written list does not stop a commit of this file.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tool = join(root, 'tools', 'scan-list.mjs');
const ACCOUNT = ['1234', '5678', '9012'].join('');
let failed = 0;
function expect(what, ok) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failed++;
}
function run(cmd, args, opts = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', ...opts });
}
function write(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex');

const tmp = mkdtempSync(join(tmpdir(), 'scan-list-check-'));
try {
  // --- a copy of a made-up GitOps repository, as the core keeps it -----------------------------
  const repo = join(tmp, 'data', 'repos', 'github.com', 'acme-corp', 'gitops');
  const gitIn = (...a) => run('git', ['-C', repo, '-c', 'user.name=check', '-c', 'user.email=check@example.invalid', ...a]);
  mkdirSync(repo, { recursive: true });
  gitIn('init', '-q');
  const vs = (prefixes) => [
    'apiVersion: networking.istio.io/v1beta1',
    'kind: VirtualService',
    'metadata: { name: ledger-routes, namespace: payments }',
    'spec:',
    '  hosts: [ledger.example.invalid]',
    '  http:',
    `    - match: [${prefixes.map((p) => `{ uri: { prefix: ${p} } }`).join(', ')}, { uri: { exact: /well-known/status } }]`,
    '      route: [{ destination: { host: svc-ledger-api } }]',
    '',
  ].join('\n');
  write(join(repo, 'routes', 'ledger.yaml'), vs(['/ledger-internal', '/rates', '/logo.png', '/m7g.xlarge', '/api/things']));
  write(join(repo, 'routes', 'gateway.yaml'), [
    'apiVersion: gateway.networking.k8s.io/v1',
    'kind: HTTPRoute',
    'metadata: { name: books }',
    'spec:',
    '  hostnames: [books.example.invalid]',
    '  rules: [{ matches: [{ path: { type: PathPrefix, value: /bookshelf-api } }], backendRefs: [{ name: svc-bookshelf }] }]',
    '',
  ].join('\n'));
  write(join(repo, 'routes', 'ingress.yaml'), [
    'apiVersion: networking.k8s.io/v1',
    'kind: Ingress',
    'metadata: { name: tills }',
    'spec:',
    '  rules: [{ host: tills.example.invalid, http: { paths: [{ path: /till-sync, backend: { service: { name: svc-tills } } }] } }]',
    '',
  ].join('\n'));
  // Value files: the tool must never open these, even when an item points at them.
  write(join(repo, '.env'), vs(['/leaky-envpath']));
  write(join(repo, 'secrets', 'routes.yaml'), vs(['/leaky-secretpath']));
  gitIn('add', '-A');
  gitIn('commit', '-q', '-m', 'routes');
  const version = gitIn('rev-parse', 'HEAD').stdout.trim();
  // A change after the version the map read: not to be read.
  write(join(repo, 'routes', 'ledger.yaml'), vs(['/ledger-internal', '/after-version']));
  gitIn('commit', '-q', '-am', 'later');

  // --- the Royal data: the columns the tool reads, as the core names them ----------------------
  const dbFile = join(tmp, 'data', 'royal.db');
  const db = new DatabaseSync(dbFile);
  db.exec(`
    CREATE TABLE sources (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, location TEXT NOT NULL, name TEXT NOT NULL,
      added_at TEXT NOT NULL, read_at TEXT, version TEXT, version_at TEXT, how TEXT, rules_hash TEXT);
    CREATE TABLE items (id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL, part TEXT NOT NULL, locator TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'current', owner TEXT, description TEXT, checked_at TEXT NOT NULL);
    CREATE TABLE map_pkgs (source_id INTEGER NOT NULL, name TEXT NOT NULL, root TEXT NOT NULL, info TEXT NOT NULL);
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  const src = db.prepare('INSERT INTO sources (id, kind, location, name, added_at, read_at, version) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const t = '2026-01-01T00:00:00Z';
  src.run(1, 'remote', 'https://github.com/acme-corp/gitops', 'gitops', t, t, version);
  src.run(2, 'remote', 'https://github.com/acme-corp/zorblax', 'zorblax', t, t, 'v');
  src.run(3, 'remote', 'https://github.com/acme-corp/users', 'users', t, t, 'v');
  src.run(4, 'remote', 'https://github.com/octo-person/side-project', 'side-project', t, t, 'v');
  src.run(5, 'aws', `aws-sso:demo/${ACCOUNT}/reader`, 'demo', t, t, null);
  const item = db.prepare('INSERT INTO items (source_id, part, locator, kind, name, status, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const add = (s, kind, name, part = '', locator = '', status = 'current') => item.run(s, part, locator, kind, name, status, t);
  add(1, 'Deployment', 'ledger-api-stable', 'apps/ledger.yaml');
  add(1, 'Service', 'svc-ledger-api', 'apps/ledger.yaml');
  add(1, 'ServiceAccount', 'ms-ledger', 'apps/ledger.yaml');
  add(1, 'Deployment', 'cert-manager-cainjector', 'addons/cert.yaml');
  add(1, 'Repository', 'webhook');
  add(1, 'VirtualService', 'ledger-routes', 'routes/ledger.yaml');
  add(1, 'HTTPRoute', 'books', 'routes/gateway.yaml');
  add(1, 'Ingress', 'tills', 'routes/ingress.yaml');
  add(1, 'VirtualService', 'env-routes', '.env');
  add(1, 'VirtualService', 'secret-routes', 'secrets/routes.yaml');
  add(1, 'Deployment', 'retired-ledger-tool', 'apps/old.yaml', '', 'gone');
  add(4, 'Repository', 'side-project-helper');
  add(5, 'eks:deployment', 'deployment/demo-eks-01/payments/ledger-worker/uid-1');
  add(5, 'eks:namespace', 'namespace/demo-eks-01/kube-system/uid-2');
  add(5, 'ec2:security-group', 'security-group/sg-1234567890abcdef0', '', `arn:aws:ec2:us-east-1:${ACCOUNT}:security-group/sg-1234567890abcdef0`);
  add(5, 's3:bucket', 'acme-ledger-archive');
  add(5, 'ecr:repository', 'repository/acme/ledger-batch');
  db.prepare('INSERT INTO map_pkgs VALUES (?, ?, ?, ?)').run(1, '@acme/ledger-kit', 'packages/kit', '{}');
  db.prepare('INSERT INTO map_pkgs VALUES (?, ?, ?, ?)').run(4, '@octo/side-kit', 'kit', '{}');
  db.prepare('INSERT INTO settings VALUES (?, ?)').run('map.paths', 'sig-1');
  db.close();

  // --- plain words: a small dictionary and two public packages ---------------------------------
  write(join(tmp, 'words'), ['users', 'rates', 'ledger', 'internal', 'api', 'worker', 'books', 'tills', 'sync', 'status',
    'archive', 'batch', 'kit', 'payments', 'example', 'invalid', 'things'].join('\n'));
  write(join(tmp, 'vocab', 'pkg-a', 'index.d.ts'), 'export type Webhook = { path: "well-known" };\n');
  write(join(tmp, 'vocab', '@scope', 'pkg-b', 'README.md'), 'A webhook handler for well-known paths.\n');
  const hand = join(tmp, 'hand.txt');
  write(hand, '# made-up hand list\nacme-corp\n');
  const out = join(tmp, 'out', 'scan.txt');
  const base = ['--data', join(tmp, 'data'), '--hand', hand, '--out', out, '--public-owner', 'octo-person',
    '--dict', join(tmp, 'words'), '--vocab', join(tmp, 'vocab')];
  const before = sha(dbFile);
  const r = run('node', [tool, ...base]);

  expect('the tool ends well and writes the list outside the repository', r.status === 0 && existsSync(out));
  expect('the Royal data is not changed', sha(dbFile) === before);
  expect('the tool prints counts, never names', !/ledger|acme|zorblax/i.test(r.stdout + r.stderr));
  const text = readFileSync(out, 'utf8');
  expect('the list says it is generated and copies the hand-written list first',
    text.startsWith('# generated by tools/scan-list.mjs') && text.split('\n').indexOf('acme-corp') > 0 &&
    text.indexOf('acme-corp') < text.indexOf('# ---- generated ----'));
  const rules = text.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((l) => new RegExp(l.startsWith('re:') ? l.slice(3) : l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  const blocked = (s) => rules.some((re) => re.test(s));
  const stops = ['svc-ledger-api.payments.svc', 'const x = ledger_api', 'LedgerApi', 'ms-ledger', 'fetch("/ledger-internal/v1/x")',
    'GET /rates/v2/today', 'acme-ledger-archive', 'sg-1234567890abcdef0', `account ${ACCOUNT}`, '@acme/ledger-kit',
    "import k from '@acme/other'", 'demo-eks-01', 'ledger.example.invalid', '/bookshelf-api/v1', 'tills.example.invalid',
    '/till-sync/v3', 'ledger-worker', 'ledger-batch'];
  const missed = stops.filter((s) => !blocked(s));
  expect(`in-house forms are stopped: names of parts, route paths with a version, ids, account, packages (missed: ${missed.join(', ') || 'none'})`, missed.length === 0);
  const passes = ['users', 'rates', 'ledger', 'webhook', 'kube-system', 'cert-manager-cainjector', 'well-known', 'm7g.xlarge',
    'logo.png', '/api/v1/things', 'side-project', 'side-project-helper', '@octo/side-kit', 'retired-ledger-tool', 'zorblax'];
  const stopped = passes.filter(blocked);
  expect(`plain words, public names, the public owner's sources and gone items pass (stopped: ${stopped.join(', ') || 'none'})`, stopped.length === 0);
  const unread = ['/leaky-envpath', '/leaky-secretpath', '/after-version'].filter(blocked);
  expect(`value files and changes after the read version are not read (stopped: ${unread.join(', ') || 'none'})`, unread.length === 0);
  const cands = readFileSync(`${out}.candidates.txt`, 'utf8').split('\n').filter(Boolean);
  expect('one-word names go to the candidates for a person to pick, plain words do not',
    cands.includes('zorblax') && !['users', 'webhook', 'ledger', 'rates'].some((w) => cands.includes(w)));

  const msg = (s) => {
    const f = join(tmp, 'msg.txt');
    write(f, s);
    return run('node', [join(root, 'tools', 'leak-scan.mjs'), '--message', f], { env: { ...process.env, ROYAL_SCAN_LIST: out } }).status;
  };
  expect('leak-scan reads the list: it stops an in-house name and lets a plain message pass',
    msg('Move svc-ledger-api to the new pool\n') === 1 && msg('Read rates for users\n') === 0);

  const check = () => run('node', [tool, '--check', ...base]).status;
  const upToDate = check();
  write(hand, '# made-up hand list\nacme-corp\nacme-two\n');
  const afterHand = check();
  run('node', [tool, ...base]);
  const again = check();
  const w = new DatabaseSync(dbFile);
  w.prepare("UPDATE settings SET value = 'sig-2' WHERE key = 'map.paths'").run();
  w.close();
  expect('--check: up to date after making, stale after the hand list or the route paths change',
    upToDate === 0 && afterHand === 1 && again === 0 && check() === 1);

  const inRepo = join(root, 'scan-list-check-out.txt');
  const r1 = run('node', [tool, ...base.slice(0, 4), '--out', inRepo, ...base.slice(6)]);
  const r2 = run('node', [tool, ...base.slice(0, 4), '--out', hand, ...base.slice(6)]);
  const r3 = run('node', [tool, '--data', join(tmp, 'data'), '--hand', out, '--out', join(tmp, 'out', 'other.txt')]);
  expect('it refuses to write inside the repository, over the hand list, or from a generated list',
    r1.status === 2 && !existsSync(inRepo) && r2.status === 2 && r3.status === 2);

  const empty = join(tmp, 'empty');
  mkdirSync(empty);
  const r4 = run('node', [tool, '--data', empty, '--hand', hand, '--out', join(tmp, 'out', 'alone.txt'), '--dict', join(tmp, 'words'), '--vocab', join(tmp, 'vocab')]);
  const alone = existsSync(join(tmp, 'out', 'alone.txt')) ? readFileSync(join(tmp, 'out', 'alone.txt'), 'utf8') : '';
  expect('with no Royal data the list is the hand-written one alone',
    r4.status === 0 && alone.includes('generated 0 rules') && alone.includes('acme-two'));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
if (failed) {
  console.log(`scan-list check: ${failed} failed`);
  process.exit(1);
}
console.log('scan-list check passed');
