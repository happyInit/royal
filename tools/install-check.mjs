// Checks tools/install-local.sh in a throwaway layout: no real app, no real data.
//   node tools/install-check.mjs
// A copy of the script runs from a throwaway repo folder whose out/ holds a
// stand-in app; the apps folder and the data folder are throwaway too, and the
// data is a small WAL database made here. Every run is --no-open. Cases: a
// whole backup goes on and keeps the app before; a copy that holds other rows,
// or that is not whole, stops before the app is changed; a dry run changes
// nothing; older backups go (the newest two and the last of each of the past
// seven days stay, and one that holds a board or record lines the data no
// longer has stays, named), a dry run only says which, and none go when the new
// copy fails its check.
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
// A stand-in sqlite3 that takes a row out of each copy right after making it.
const breakCopies = (L) => {
  writeFileSync(
    join(L.bin, 'sqlite3'),
    `#!/bin/bash
"${sqlite}" "$@"; code=$?
for a in "$@"; do case "$a" in ".backup '"*"'") p=\${a#".backup '"}; p=\${p%"'"}; "${sqlite}" "$p" "PRAGMA journal_mode=DELETE; DELETE FROM items WHERE id = 1;" >/dev/null ;; esac; done
exit $code
`,
  );
  chmodSync(join(L.bin, 'sqlite3'), 0o755);
};

// A day as the script names its copies (local time), k days ago.
const day = (k) => {
  const d = new Date();
  d.setDate(d.getDate() - k);
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
};
// Older backups as earlier runs left them: copies of the data with its board
// record, two of them changed by hand (one holds a board the data no longer has,
// one more record lines for a board), beside a failed copy and a file that is no backup.
const OLD = [
  [0, '000001'],
  [0, '000002'],
  [0, '000003'],
  [1, '100000'],
  [1, '200000'],
  [3, '120000'],
  [8, '120000'],
  [9, '120000'],
  [10, '120000'],
];
const oldName = (k, t) => `royal-${day(k)}-${t}.db`;
function oldBackups(L) {
  const db = join(L.data, 'royal.db');
  execFileSync(sqlite, [db], {
    input: `CREATE TABLE board_log(id INTEGER PRIMARY KEY, board_id INTEGER, kind TEXT);
INSERT INTO board_log(board_id, kind) VALUES (1, 'task'), (1, 'report'), (2, 'task');`,
  });
  const dir = join(L.data, 'backups');
  mkdirSync(dir);
  for (const [k, t] of OLD) execFileSync(sqlite, ['-readonly', db, `.backup '${join(dir, oldName(k, t))}'`]);
  const change = (name, sql) => {
    execFileSync(sqlite, [join(dir, name)], { input: `PRAGMA journal_mode=DELETE; ${sql}` });
    for (const x of ['-wal', '-shm']) rmSync(join(dir, name + x), { force: true });
  };
  change(oldName(9, '120000'), "INSERT INTO boards(id, state) VALUES (99, 'done');");
  change(oldName(10, '120000'), "INSERT INTO board_log(board_id, kind) VALUES (1, 'report'), (1, 'button'), (1, 'report');");
  writeFileSync(join(dir, `failed-${oldName(10, '120000')}`), '');
  writeFileSync(join(dir, 'notes.txt'), '');
}
// The backups folder by name: each day as how many days ago, a copy made by this run as NEW.
const named = (L) => {
  const days = new Map(Array.from({ length: 12 }, (_, k) => [day(k), `d${k}`]));
  const old = new Set(OLD.map(([k, t]) => oldName(k, t)));
  return readdirSync(join(L.data, 'backups'))
    .map((n) => (/^royal-\d{8}-\d{6}\.db$/.test(n) && !old.has(n) ? 'royal-NEW.db' : n.replace(/\d{8}/, (d) => days.get(d) ?? d)))
    .sort()
    .join(' ');
};
const said = (out, what) => [...out.matchAll(new RegExp(`${what} (royal-\\d{8}-\\d{6}\\.db)`, 'g'))].map((m) => m[1].replace(/\d{8}/, (d) => `d${[...Array(12).keys()].find((k) => day(k) === d)}`)).sort().join(' ');
const ALL_OLD = 'failed-royal-d10-120000.db notes.txt royal-d0-000001.db royal-d0-000002.db royal-d0-000003.db royal-d1-100000.db royal-d1-200000.db royal-d10-120000.db royal-d3-120000.db royal-d8-120000.db royal-d9-120000.db';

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
    breakCopies(L);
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

  // 5. Older backups go once the new copy has passed its check: the newest two and
  //    the last of each of the past seven days stay, and so does one that holds a
  //    board or record lines the data no longer has (named); other files stay.
  {
    const L = layout();
    oldBackups(L);
    const r = install(L);
    expect('older backups: done', `${r.status} ${/install-local: done/.test(r.stdout)}`, '0 true');
    expect(
      'what stays: the new copy and the one before it, the last of yesterday and of 3 days ago, the two that hold more, the failed copy and the other file',
      named(L),
      'failed-royal-d10-120000.db notes.txt royal-NEW.db royal-d0-000003.db royal-d1-200000.db royal-d10-120000.db royal-d3-120000.db royal-d9-120000.db',
    );
    expect('said which went', said(r.stdout, 'removed the older backup'), 'royal-d0-000001.db royal-d0-000002.db royal-d1-100000.db royal-d8-120000.db');
    expect(
      'named the two kept for what they hold',
      `${r.stdout.includes(`kept the older backup ${oldName(9, '120000')}: board 99 gone from the data`)} ${r.stdout.includes(`kept the older backup ${oldName(10, '120000')}: more record lines for board 1 (5 > 2)`)}`,
      'true true',
    );
    expect('and how many', r.stdout.match(/backups: .*/)?.[0], 'backups: kept 6, removed 4');
  }

  // 6. A dry run says which older backups would go, and removes none.
  {
    const L = layout();
    oldBackups(L);
    const r = install(L, '--dry-run');
    expect('a dry run: the same ones would go', `${r.status} ${said(r.stdout, 'would remove the older backup')}`, '0 royal-d0-000001.db royal-d0-000002.db royal-d1-100000.db royal-d8-120000.db');
    expect('said how many', r.stdout.match(/backups: .*/)?.[0], 'backups: would keep 6, remove 4');
    expect('and none went', named(L), ALL_OLD);
  }

  // 7. A new copy that fails its check: stopped, and no older backup goes.
  {
    const L = layout();
    oldBackups(L);
    breakCopies(L);
    const r = install(L);
    expect('the new copy failed: stopped, none said to go', `${r.status} ${/stopped before changing the app/.test(r.stdout)} ${/older backup/.test(r.stdout)}`, '1 true false');
    expect('every older backup stays', named(L).split(' ').filter((n) => !n.startsWith('failed-royal-d0-')).join(' '), ALL_OLD);
  }

  // 8. The app has copied its data by itself since (12-30): the roll back names
  // the copy from before the app it takes out, not the newest.
  {
    const L = layout();
    install(L);
    const ours = readdirSync(join(L.data, 'backups')).find((n) => n.startsWith('royal-'));
    cpSync(join(L.data, 'backups', ours), join(L.data, 'backups', 'royal-29991231-000000.db'));
    const r = install(L, '--rollback');
    expect('a roll back names the copy the installer made', `${r.status} ${r.stdout.includes(`copy ${join(L.data, 'backups', ours)} over`)} ${r.stdout.includes('29991231')}`, '0 true false');
    install(L);
    // The next install fails as it copies the app: the roll back is about that one's copy then.
    writeFileSync(join(L.bin, 'ditto'), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
    spawnSync('sleep', ['1.1']);
    const failing = install(L);
    const last = readdirSync(join(L.data, 'backups')).filter((n) => /^royal-2\d{7}-\d{6}\.db$/.test(n) && !n.startsWith('royal-2999')).sort().at(-1);
    expect('an install that failed on the way: its own copy is the one named', `${failing.status !== 0} ${last !== ours} ${install(L, '--rollback').stdout.includes(`backups/${last} over`)}`, 'true true true');
  }
  {
    const L = layout();
    install(L);
    cpSync(join(L.data, 'backups', readdirSync(join(L.data, 'backups')).find((n) => n.endsWith('.db'))), join(L.data, 'backups', 'royal-29991231-000000.db'));
    rmSync(join(L.data, 'backup-before-install'));
    expect('with no note of it, the newest as before', install(L, '--rollback').stdout.includes('backups/royal-29991231-000000.db over'), true);
  }
} finally {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
}
console.log(`install-check: ${ok} ok, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
