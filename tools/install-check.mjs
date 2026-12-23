// Checks tools/install-local.sh in a throwaway layout: no real app, no real data.
//   node tools/install-check.mjs
// A copy of the script runs from a throwaway repo folder whose out/ holds a
// stand-in app; the apps folder and the data folder are throwaway too, and the
// data is a small WAL database made here. Every run is --no-open. Cases: a
// whole backup goes on and keeps the app before; a copy that holds other rows,
// or that is not whole, stops before the app is changed; a dry run changes
// nothing.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, closeSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const here = resolve(import.meta.dirname, '..');
const sqlite = execFileSync('/bin/sh', ['-c', 'command -v sqlite3']).toString().trim();
const arch = execFileSync('/usr/bin/uname', ['-m']).toString().trim() === 'x86_64' ? 'x64' : 'arm64';
let ok = 0;
let failed = 0;
const expect = (what, got, want) => {
  const g = typeof got === 'string' ? got : JSON.stringify(got);
  const w = typeof want === 'string' ? want : JSON.stringify(want);
  if (g === w) {
    ok++;
    console.log(`ok   ${what}: ${g}`);
  } else {
    failed++;
    console.log(`FAIL ${what}: ${g} (want ${w})`);
  }
};

const roots = [];
function layout() {
  const root = mkdtempSync(join(tmpdir(), 'royal-install-'));
  roots.push(root);
  const L = { repo: join(root, 'repo'), apps: join(root, 'apps'), data: join(root, 'data'), bin: join(root, 'bin') };
  mkdirSync(join(L.repo, 'tools'), { recursive: true });
  cpSync(join(here, 'tools/install-local.sh'), join(L.repo, 'tools/install-local.sh'));
  const app = (dir, mark) => {
    mkdirSync(join(dir, 'Contents/MacOS'), { recursive: true });
    writeFileSync(join(dir, 'Contents/MacOS/Royal'), '');
    writeFileSync(join(dir, 'mark'), mark);
  };
  app(join(L.repo, `out/Royal-darwin-${arch}/Royal.app`), 'new');
  app(join(L.apps, 'Royal.app'), 'old');
  mkdirSync(L.data, { recursive: true });
  mkdirSync(L.bin);
  // A small database as Royal keeps one: WAL, layout version 14, tables over many pages,
  // one with a name that needs quoting.
  execFileSync(sqlite, [join(L.data, 'royal.db')], {
    input: `PRAGMA journal_mode=WAL; PRAGMA user_version=14;
CREATE TABLE boards(id INTEGER PRIMARY KEY, state TEXT);
INSERT INTO boards(state) VALUES ('done'), ('mine'), ('later');
CREATE TABLE items(id INTEGER PRIMARY KEY, name TEXT);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000) INSERT INTO items(name) SELECT printf('item %d %s', i, hex(randomblob(40))) FROM n;
CREATE TABLE "odd ""name"""(x);
INSERT INTO "odd ""name"""(x) VALUES (1);
`,
  });
  return L;
}
const install = (L, ...args) =>
  spawnSync('/bin/bash', [join(L.repo, 'tools/install-local.sh'), '--no-open', ...args], {
    env: { ...process.env, ROYAL_APPS_DIR: L.apps, ROYAL_USER_DATA: L.data, PATH: `${L.bin}:${process.env.PATH}` },
    encoding: 'utf8',
  });
const mark = (dir) => (existsSync(join(dir, 'mark')) ? readFileSync(join(dir, 'mark'), 'utf8') : 'none');
const backups = (L) => (existsSync(join(L.data, 'backups')) ? readdirSync(join(L.data, 'backups')).map((n) => n.replace(/\d{8}-\d{6}/, 'TIME')).sort().join(' ') : 'none');

try {
  // 1. A whole backup: the new app goes in, the one before is kept.
  {
    const L = layout();
    const r = install(L);
    expect('a whole backup: done', `${r.status} ${/install-local: done/.test(r.stdout)}`, '0 true');
    expect('said so, with what it compared', r.stdout.match(/the backup is whole: .*/)?.[0], 'the backup is whole: layout version 14, 3 tables with as many rows as the data');
    expect('the new app in, the one before kept', `${mark(join(L.apps, 'Royal.app'))} ${mark(join(L.apps, 'Royal.prev.app'))}`, 'new old');
    expect('the backup kept as made', backups(L), 'royal-TIME.db');
  }

  // 2. A copy that holds other rows (a stand-in sqlite3 takes a row out of the copy
  //    right after making it): stopped before the app is changed.
  {
    const L = layout();
    writeFileSync(
      join(L.bin, 'sqlite3'),
      `#!/bin/bash
"${sqlite}" "$@"; code=$?
for a in "$@"; do case "$a" in ".backup '"*"'") p=\${a#".backup '"}; p=\${p%"'"}; "${sqlite}" "$p" "PRAGMA journal_mode=DELETE; DELETE FROM items WHERE id = 1;" >/dev/null ;; esac; done
exit $code
`,
    );
    chmodSync(join(L.bin, 'sqlite3'), 0o755);
    const r = install(L);
    expect('other rows: stopped', `${r.status} ${/install-local: done/.test(r.stdout)}`, '1 false');
    expect('said what differs', `${/the backup does not hold what the data holds/.test(r.stdout)} ${/< items:3000/.test(r.stdout)} ${/> items:2999/.test(r.stdout)}`, 'true true true');
    expect('said the app is as it was', /stopped before changing the app/.test(r.stdout), true);
    expect('the app not changed, none moved aside', `${mark(join(L.apps, 'Royal.app'))} ${mark(join(L.apps, 'Royal.prev.app'))}`, 'old none');
    // The stand-in's own change leaves a -shm beside the copy: it goes aside with it.
    expect('the copy kept under a name the roll back does not take, its own files with it', backups(L), 'failed-royal-TIME.db failed-royal-TIME.db-shm');
  }

  // 3. A copy that is not whole (the data has a page broken by hand; a backup copies pages
  //    as they are): stopped before the app is changed.
  {
    const L = layout();
    const fd = openSync(join(L.data, 'royal.db'), 'r+');
    writeSync(fd, Buffer.alloc(200, 0xff), 0, 200, 9 * 4096);
    closeSync(fd);
    const r = install(L);
    expect('not whole: stopped', `${r.status} ${/the backup is not whole/.test(r.stdout)} ${/stopped before changing the app/.test(r.stdout)}`, '1 true true');
    expect('the app not changed', `${mark(join(L.apps, 'Royal.app'))} ${mark(join(L.apps, 'Royal.prev.app'))}`, 'old none');
    expect('the copy kept aside', backups(L), 'failed-royal-TIME.db');
  }

  // 4. A dry run says it would check, and changes nothing.
  {
    const L = layout();
    const r = install(L, '--dry-run');
    expect('a dry run: says it would check', `${r.status} ${/would check the backup/.test(r.stdout)}`, '0 true');
    expect('and changes nothing', `${mark(join(L.apps, 'Royal.app'))} ${mark(join(L.apps, 'Royal.prev.app'))} ${backups(L)}`, 'old none none');
  }
} finally {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
console.log(`install-check: ${ok} ok, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
