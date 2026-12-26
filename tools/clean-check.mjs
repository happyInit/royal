// Checks what Royal deletes from the folder of a board that has ended (J-119,
// src/core/boards/clean.ts): the program alone, on folders with one thing in
// each copy for each way work could be lost, then through the core.
//   node tools/clean-check.mjs          (or one part alone: copies, packs, use, during, core)
// Everything is under a throwaway folder: the repositories, their remote (a git
// server of this check's own, tools/fake-remote.mjs) and the home folder. No
// real agent runs, and nothing goes over the network but the question where
// names lead that no computer may have (.invalid).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { writeFakeClaude } from './fake-claude.mjs';

const part = process.argv[2] ?? 'all';
const electron = createRequire(import.meta.url)('electron');
const root = realpathSync(mkdtempSync(join(tmpdir(), 'royal-clean-')));
let failed = 0;
let passed = 0;
const expect = (label, got, want) => {
  const ok = got === want;
  ok ? passed++ : failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}: ${String(got).slice(0, 300)}${ok ? '' : ` (want ${want})`}`);
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, cond, ms = 12000) => {
  const t = Date.now();
  while (!(await cond())) {
    if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`);
    await wait(40);
  }
};
// What the check starts by itself, ended with it whatever happens.
const started = [];
const start = (...a) => (started.push(spawn(...a)), started.at(-1));
const put = (f, text = 'x\n') => (mkdirSync(dirname(f), { recursive: true }), writeFileSync(f, text), f);
// When a file was written, and when the system last noted a change of it (of
// all in a folder: aged). No one can set the second, so the program is shown it.
const noted = {};
const written = (f, seconds) => (utimesSync(f, new Date(), new Date(Date.now() - seconds * 1000)), f);
const note = (f, seconds) => ((noted[f] = Date.now() - seconds * 1000), f);
const aged = (f, seconds) => {
  for (const e of lstatSync(f).isDirectory() ? readdirSync(f) : []) aged(join(f, e), seconds);
  return note(written(f, seconds), seconds);
};

// No git setting or variable of this computer reaches the check.
const [home, served, tools, outside, temp] = ['home', 'served', 'tools', 'outside', 'tmp'].map((d) => join(root, d));
for (const d of [home, served, tools, outside, temp]) mkdirSync(d);
const shown = join(root, 'noted.cjs');
writeFileSync(shown, `const fs = require('fs');
const at = JSON.parse(fs.readFileSync(${JSON.stringify(join(root, 'noted.json'))}, 'utf8'));
const { lstatSync } = fs;
fs.lstatSync = (f, o) => { const s = lstatSync(f, o); const k = String(f).replace(/\\/\\.royal-aside\\/\\d+/, (m) => { try { return '/' + require('path').relative('..', fs.readlinkSync(String(f).slice(0, String(f).indexOf(m)) + m + '.from')); } catch { return m; } }); if (s && at[k]) s.ctimeMs = at[k]; return s; };
`);
const clean = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && !/^(ROYAL_BOARD_DIR|(https?|all|no)_proxy)$/i.test(k))), HOME: home, GIT_CONFIG_NOSYSTEM: '1', PATH: `${tools}:${process.env.PATH}`, TMPDIR: temp };
// The empty helper: git's own settings on a Mac name the keychain, and the one of
// this home is not there. Asked for a login, git would put a window before the
// person. The one after it writes down each time it is asked, and has a login for one host.
const helped = join(root, 'helped');
writeFileSync(join(tools, 'login'), `#!/bin/sh\nh=$(sed -n 's/^host=//p')\necho "$1 $h" >> '${helped}'\n[ "$1" = get ] || exit 0\n[ "$h" = mixed.check.invalid ] && echo username=me && echo password=mine\nexit 0\n`, { mode: 0o755 });
writeFileSync(join(home, '.gitconfig'), `[user]\n\tname = t\n\temail = t@example.invalid\n[init]\n\tdefaultBranch = main\n[advice]\n\taddEmbeddedRepo = false\n[protocol "file"]\n\tallow = always\n[credential]\n\thelper =\n\thelper = ${join(tools, 'login')}\n`);
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env: clean, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tried = (dir, ...args) => spawnSync('git', ['-C', dir, ...args], { env: clean, stdio: 'ignore' }).status;

// ---- The remote: a repository with a branch, a tag on no branch and one with
// words of its own, and a commit that only a pull request has.
const src = join(root, 'from');
mkdirSync(src);
git(src, 'init', '-q');
put(join(src, '.gitignore'), 'node_modules/\ndist/\n.env\n.yarn/\nwork/\n__pycache__/\n.venv/\n.terraform/\n');
for (const [f, words] of [['a.txt', 'one\n'], ['pkg/b.txt', 'two\n'], ['pkg/말.txt', 'three\n'], ['package.json', '{"workspaces":["pkg"]}\n'], ['package-lock.json', '{}\n'], ['pkg/package.json', '{}\n'], ['requirements.txt', 'p\n']]) put(join(src, f), words);
git(src, 'add', '.');
git(src, 'commit', '-qm', 'one');
git(src, 'checkout', '-q', '--detach');
put(join(src, 'a.txt'), 'tagged\n');
git(src, 'commit', '-qam', 'tagged');
git(src, 'tag', 'v1');
git(src, 'tag', '-a', 'rel', '-m', 'said there');
git(src, 'checkout', '-q', '--detach', 'main');
put(join(src, 'a.txt'), 'asked for\n');
git(src, 'commit', '-qam', 'asked for');
git(src, 'update-ref', 'refs/pull/7/head', 'HEAD');
git(src, 'checkout', '-q', 'main');
// x: as it is. plain: it cannot leave files out. gone: it forgets what no branch has.
for (const [name, filter] of [['x', 'true'], ['plain', 'false'], ['gone', 'true']]) {
  git(root, 'clone', '-q', '--mirror', src, join(served, `${name}.git`));
  git(join(served, `${name}.git`), 'remote', 'remove', 'origin');
  git(join(served, `${name}.git`), 'config', 'http.receivepack', 'true');
  git(join(served, `${name}.git`), 'config', 'uploadpack.allowFilter', filter);
}
const remote = start(process.execPath, ['tools/fake-remote.mjs', served], { env: clean, stdio: ['ignore', 'pipe', 'inherit'] });
const proxy = await new Promise((r) => createInterface({ input: remote.stdout }).once('line', r));
Object.assign(clean, { http_proxy: proxy, https_proxy: proxy, no_proxy: '2130706433' });
const asked = () => (existsSync(join(served, 'asked')) ? readFileSync(join(served, 'asked'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
// What happens at the next question, while the copies are looked at.
const meanwhile = (...command) => writeFileSync(join(served, 'late.json'), JSON.stringify(command));
// ssh as git starts it: where a name leads (trial: this computer), and a command for the other side, run here.
writeFileSync(join(tools, 'ssh'), `#!/bin/sh
if [ "$1" = -G ]; then [ "$2" = trial ] && echo hostname 127.0.0.1 || echo hostname 198.51.100.7; exit; fi
while [ "\${1#-}" != "$1" ]; do [ "$1" = -o ] && shift; shift; done
shift; cd ${JSON.stringify(served)} && exec sh -c "git \${*#git-}"
`, { mode: 0o755 });

const AWAY = 'http://hub.check.invalid/x.git';
const mark = { royal: 'r-1', board: 7, opened: '2026-01-02T03:04:05.000Z' };
let place;
// A board's folder, as Royal makes it.
const folder = (name, m = mark) => {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, '.royal-board.json'), JSON.stringify({ ...m, made: 'x' }));
  return dir;
};
const copyOf = (from, name, ...args) => {
  const dir = join(place, name);
  mkdirSync(dirname(dir), { recursive: true });
  git(root, 'clone', '-q', ...args, from, dir);
  return dir;
};
const copy = (name, ...args) => copyOf(AWAY, name, ...args);
const commit = (dir, text = 'mine') => (put(join(dir, 'c.txt'), text), git(dir, 'add', 'c.txt'), git(dir, 'commit', '-qm', text), git(dir, 'rev-parse', 'HEAD'));
const push = (dir, to, ...how) => git(dir, 'push', '-q', ...how, 'origin', `HEAD:refs/heads/${to}`);
// Packages as an installer leaves them, beside what says what to install.
// And what each installer says there of what it put in (npm writes it last of all).
const nameAt = (place) => /(?:@[^/]+\/)?[^/]+$/.exec(place)[0];
const lists = {
  '.package-lock.json': (all, more) => JSON.stringify({ packages: Object.fromEntries(all.map(([p, v]) => [`node_modules/${p}`, { version: v, ...more }])) }),
  '.yarn-integrity': (all, more) => JSON.stringify({ lockfileEntries: { ...Object.fromEntries(all.map(([p, v]) => [`${nameAt(p)}@^1.0.0`, `https://registry.yarnpkg.com/${nameAt(p)}/-/${nameAt(p).split('/').at(-1)}-${v}.tgz#0a1b`])), ...more } }),
  '.yarn-state.yml': (all) => `__metadata:\n  version: 1\n\n${all.map(([p, v]) => `"${nameAt(p)}@npm:${v}":\n  locations:\n    - "node_modules/${p}"\n`).join('\n')}`,
  '.pnpm/lock.yaml': (all) => `lockfileVersion: '9.0'\n\npackages:\n\n${all.map(([p, v]) => `  '${nameAt(p)}@${v}':\n    resolution: {integrity: x}\n`).join('\n')}\nsnapshots:\n`,
};
const says = (dir, done, all = { p: '1.0.0' }, more = {}) => {
  if (done === '.modules.yaml') put(join(dir, 'node_modules', done), '{}');
  const f = done === '.modules.yaml' ? '.pnpm/lock.yaml' : done;
  return put(join(dir, 'node_modules', f), lists[f](Object.entries(all), more));
};
const npmMark = (dir, more, all) => says(dir, '.package-lock.json', all, more);
const installed = (dir, done = '.package-lock.json') => {
  put(join(dir, 'node_modules', 'p', 'package.json'), '{"version":"1.0.0"}');
  put(join(dir, 'node_modules', 'p', 'i.js'));
  says(dir, done);
  return join(dir, 'node_modules');
};
const project = (dir, lock = 'package-lock.json', done = '.package-lock.json') => (put(join(dir, 'package.json'), '{}'), put(join(dir, lock), '{}'), installed(dir, done));

const args = (dir, how) => ['dist/core/clean.js', dir, ...how];
const showing = (env) => (writeFileSync(join(root, 'noted.json'), JSON.stringify(noted)), { ...env, NODE_OPTIONS: `--require=${shown}` });
const look = (dir, env = clean) => {
  // Its questions go to the server, which is a program of its own: this may wait.
  const p = spawnSync(process.execPath, args(dir, ['--dry']), { env: showing(env), encoding: 'utf8' });
  return p.status === 0 ? JSON.parse(p.stdout) : { error: p.stderr.trim() };
};
// The program as the core starts it: its input stays open until it has answered.
const list = join(root, 'went.txt');
const cleanNow = (dir, m = mark, env = clean, to = list) =>
  new Promise((resolve) => {
    const p = spawn(process.execPath, args(dir, ['--mark', JSON.stringify(m), to]), { env: showing(env), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('exit', (code) => resolve(code === 0 ? JSON.parse(out) : { error: err.trim() }));
  });
const said = (r) => r.left?.map((l) => `${l.path}:${l.why}`).join(' ');
// A program at rest in a folder.
const sleeper = (cwd, env = {}, js = 'setTimeout(() => {}, 60000)', program = process.execPath) => start(program, ['-e', js], { cwd, env: { ...clean, ...env }, stdio: 'ignore' });
// Every path in a folder with its size and time: what a run that only looks may not change.
const listing = (dir) => {
  const out = [];
  const go = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      const s = lstatSync(p);
      out.push(`${relative(dir, p)} ${e.isDirectory() ? 'd' : s.size} ${s.mtimeMs}`);
      if (e.isDirectory() && (s.mode & 0o500) === 0o500) go(p);
    }
  };
  go(dir);
  return out.sort().join('\n');
};

try {
  for (const [name, check] of Object.entries({ copies, packs, use, during, core })) if (part === 'all' || part === name) await check();
} catch (err) {
  console.error('check failed:', err.stack ?? err.message);
  failed++;
} finally {
  for (const p of started) p.kill('SIGKILL');
  spawnSync('chmod', ['-R', 'u+rwX', root]);
  rmSync(root, { recursive: true, force: true });
  console.log(failed ? `clean-check: ${failed} failed (${passed} passed)` : `clean-check: ok (${passed})`);
  process.exitCode = failed ? 1 : 0;
}

async function copies() {
  // ---- 1. Copies of repositories, one for each way work could be in them.
  place = folder('one');
  const want = {};
  // goes: null; stays: why.
  const is = (name, why) => (want[name] = why);
  // Commits made in one that stays: in it still, afterwards.
  const mine = {};
  const own = (name, dir = join(place, name), text) => (mine[name] = [...(mine[name] ?? []), commit(dir, text)]).at(-1);
  const aside = (dir) => git(dir, 'checkout', '-q', '--detach');
  // No log and no loose file names what was made in it any more.
  const packed = (dir) => (git(dir, 'reflog', 'expire', '--expire=now', '--all'), rmSync(join(dir, '.git', 'ORIG_HEAD'), { force: true }), git(dir, 'repack', '-adkq'));

  // All of it is on the remote.
  copy('clone/clean');
  is('clone/clean', null);
  installed(copy('installed'));
  installed(join(place, 'installed', 'pkg'));
  put(join(place, 'installed', '.DS_Store'));
  is('installed', null);
  // Beside what was installed something of one's own, in a folder git ignores: that stays, and so does the copy.
  put(join(installed(copy('installed-more')), 'mine', 'note.md'));
  is('installed-more', 'ignored');
  const plain = copy('plain');
  git(plain, 'rm', '-q', '.gitignore');
  git(plain, 'commit', '-qm', 'no ignore');
  push(plain, 'plain');
  installed(plain);
  is('plain', null);
  put(join(outside, 'node_modules', 'kept.js'));
  symlinkSync(join(outside, 'node_modules'), join(copy('linkpkg'), 'node_modules'));
  is('linkpkg', null);
  const pushed = copy('pushed');
  git(pushed, 'checkout', '-qb', 'pushed');
  commit(pushed);
  push(pushed, 'pushed');
  is('pushed', null);
  const amended = copy('amended');
  git(amended, 'checkout', '-qb', 'amended');
  commit(amended, 'first');
  push(amended, 'amended');
  put(join(amended, 'c.txt'), 'second');
  git(amended, 'commit', '-qa', '--amend', '-m', 'second');
  push(amended, 'amended', '-f');
  is('amended', null);
  copy('attag', '--depth', '1', '--branch', 'v1');
  is('attag', null);
  git(copy('tag-here'), 'tag', 'here');
  is('tag-here', null);
  git(copy('tag-told'), 'tag', '-a', 'told', '-m', 'in my words');
  git(join(place, 'tag-told'), 'push', '-q', 'origin', 'told');
  is('tag-told', null);
  // A tag may name a file alone (a key kept in it), as sent, and not.
  for (const name of ['tag-file', 'tag-file-sent']) {
    put(join(outside, 'key'), name);
    git(copy(name), 'tag', name, git(join(place, name), 'hash-object', '-w', join(outside, 'key')));
  }
  git(join(place, 'tag-file-sent'), 'push', '-q', 'origin', 'tag-file-sent');
  is('tag-file', 'unpushed');
  is('tag-file-sent', null);
  git(copy('sparse'), 'sparse-checkout', 'set', 'pkg');
  is('sparse', null);
  // Its files never put in place: git calls them all deleted.
  copy('unopened', '--no-checkout');
  is('unopened', null);
  copy('이름에 공백/한글 레포');
  is('이름에 공백/한글 레포', null);
  const parts = '검토'.normalize('NFD');
  mkdirSync(join(place, parts));
  const spelt = copy(`${parts}/r`);
  rmSync(join(spelt, 'pkg', '말.txt'));
  put(join(spelt, 'pkg', '말.txt'.normalize('NFD')), 'three\n');
  is(`${parts}/r`, null);
  // Not made as a copy, but fetched.
  const fetched = join(place, 'fetched');
  mkdirSync(fetched);
  git(fetched, 'init', '-q');
  git(fetched, 'remote', 'add', 'origin', AWAY);
  git(fetched, 'fetch', '-q', 'origin');
  git(fetched, 'checkout', '-q', 'main');
  is('fetched', null);
  // At a commit no branch has: a pull request's, and that of a branch deleted since.
  git(copy('pull'), 'fetch', '-q', 'origin', 'refs/pull/7/head');
  git(join(place, 'pull'), 'checkout', '-q', '--detach', 'FETCH_HEAD');
  is('pull', null);
  const squashed = copy('squashed');
  git(squashed, 'checkout', '-qb', 'squashed');
  commit(squashed);
  push(squashed, 'squashed');
  git(squashed, 'push', '-q', 'origin', ':squashed');
  is('squashed', null);
  // The same, and no name for it here either: the list of what went says it.
  const nameless = copy('nameless');
  git(nameless, 'checkout', '-qb', 'nameless');
  const alone = commit(nameless);
  push(nameless, 'nameless');
  git(nameless, 'push', '-q', 'origin', ':nameless');
  git(nameless, 'checkout', '-q', 'main');
  git(nameless, 'branch', '-qD', 'nameless');
  packed(nameless);
  is('nameless', null);
  // Its first remote does not have it, the second does.
  git(copy('two-remotes'), 'remote', 'set-url', 'origin', 'http://shut.check.invalid/x.git');
  git(join(place, 'two-remotes'), 'remote', 'add', 'upstream', AWAY);
  is('two-remotes', null);
  // By ssh; from a server that cannot leave files out; from one that gives only what it lists.
  copyOf('http://hub.check.invalid/plain.git', 'all-files');
  is('all-files', null);
  for (const [name, url] of [['by-ssh', 'git@code.check.invalid:x.git'], ['old', 'http://old.check.invalid/x.git'], ['password', 'http://me:secret@hub.check.invalid/x.git']]) {
    git(copy(name), 'remote', 'set-url', 'origin', url);
    is(name, null);
  }

  // Files.
  put(join(copy('changed'), 'a.txt'), 'mine\n');
  is('changed', 'changed');
  git(put(join(copy('staged'), 'd.txt')) && join(place, 'staged'), 'add', 'd.txt');
  is('staged', 'changed');
  rmSync(join(copy('deleted'), 'a.txt'));
  is('deleted', 'changed');
  put(join(copy('new'), 'note.md'));
  is('new', 'new');
  put(join(copy('env'), '.env'), 'A=1\n');
  is('env', 'ignored');
  put(join(copy('built'), 'dist', 'x.js'));
  is('built', 'ignored');
  // Packages git ignores, but none that an installer left.
  put(join(copy('by-hand'), 'pkg', 'node_modules', 'p', 'i.js'));
  is('by-hand', 'ignored');
  const quiet = copy('quiet');
  git(quiet, 'update-index', '--assume-unchanged', 'a.txt');
  put(join(quiet, 'a.txt'), 'local\n');
  is('quiet', 'hidden');
  const skip = copy('skip');
  git(skip, 'update-index', '--skip-worktree', 'a.txt');
  put(join(skip, 'a.txt'), 'local\n');
  is('skip', 'hidden');
  // git keeps this one in another form (a notebook without its results).
  const form = copy('form');
  git(form, 'config', 'filter.short.clean', 'head -1');
  put(join(form, '.git', 'info', 'attributes'), 'a.txt filter=short\n');
  put(join(form, 'a.txt'), 'one\nsix hours of results\n');
  git(form, 'add', 'a.txt');
  is('form', 'hidden');
  const merge = copy('merge');
  git(merge, 'merge', '-q', '--no-commit', '--no-ff', 'v1');
  is('merge', 'changed');
  put(join(copy('unopened-more', '--no-checkout'), 'note.md'));
  is('unopened-more', 'changed');
  const sub = copy('sub');
  git(sub, 'submodule', '--quiet', 'add', AWAY, 'inner');
  git(sub, 'commit', '-qm', 'sub');
  push(sub, 'sub');
  is('sub', 'unknown');
  // Taken out of its place again, its commits are in the git folder.
  const subOut = copy('sub-out');
  git(subOut, 'submodule', '--quiet', 'add', AWAY, 'inner');
  git(subOut, 'commit', '-qm', 'sub');
  push(subOut, 'sub-out');
  commit(join(subOut, 'inner'), 'only in the submodule');
  git(subOut, 'submodule', '--quiet', 'deinit', '-f', 'inner');
  is('sub-out', 'unknown');
  // Another copy added to it as it was, by mistake; one made in a folder it keeps; a folder no one may read; what is no file.
  const held = copy('embedded');
  git(held, 'clone', '-q', AWAY, 'inner');
  mine.embedded = [];
  commit(join(held, 'inner'), 'only in the one inside');
  git(held, 'add', 'inner');
  git(held, 'commit', '-qm', 'embedded');
  push(held, 'embedded');
  is('embedded', 'unknown');
  const nested = copy('nested');
  git(join(nested, 'pkg'), 'init', '-q');
  git(join(nested, 'pkg'), 'add', '-A');
  git(join(nested, 'pkg'), 'commit', '-qm', 'one');
  is('nested', 'unknown');
  chmodSync(dirname(put(join(copy('closed'), 'shut', 'note.md'))), 0o000);
  is('closed', 'unknown');
  spawnSync('mkfifo', [join(copy('pipe'), 'pkg', 'pipe')]);
  is('pipe', 'unknown');
  // git is told to look at another folder, a clean one.
  const other = copyOf(AWAY, '../outside/other');
  git(put(join(copy('led-away'), 'a.txt'), 'mine\n') && join(place, 'led-away'), 'config', 'core.worktree', other);
  is('led-away', 'unknown');
  // Its git folder said to be behind a file; one no one may go into.
  put(join(place, 'lost', '.git'), 'gitdir: ../lost.txt/x\n');
  put(join(place, 'lost.txt'));
  is('lost', 'unknown');
  chmodSync(copy('barred'), 0o600);
  is('barred', 'unknown');
  // One inside what another ignores.
  const outer = copy('outer');
  copy('outer/work/inner');
  own('outer/work/mine', copy('outer/work/mine'));
  project(join(outer, 'work', 'tried'));
  is('outer', 'ignored');
  is('outer/work/inner', null);
  is('outer/work/mine', 'unpushed');
  // The same in a new folder: git names both the new folder and the one in it that it ignores.
  put(join(copy('twice'), 'out', 'note.md'));
  copy('twice/out/work/inner');
  project(join(place, 'twice', 'out'));
  is('twice', 'new');
  is('twice/out/work/inner', null);

  // In its git folder alone.
  git(put(join(copy('stash'), 'a.txt'), 'later\n') && join(place, 'stash'), 'stash', '-q');
  is('stash', 'stash');
  put(join(copy('hook'), '.git', 'hooks', 'pre-push'), '#!/bin/sh\n');
  is('hook', 'gitonly');
  put(join(copy('patches'), '.git', 'patches', '1.patch'));
  is('patches', 'gitonly');
  put(join(copy('noted'), '.git', 'info', 'note.md'));
  is('noted', 'gitonly');
  git(copy('told-of'), 'config', 'branch.main.description', 'what this branch is for');
  is('told-of', 'gitonly');
  const rebase = copy('rebase');
  git(rebase, 'checkout', '-qb', 'rebase', '--no-track', 'refs/tags/v1');
  put(join(rebase, 'pkg', 'b.txt'), 'an hour of edits\n');
  tried(rebase, 'rebase', '-q', '--autostash', '-x', 'false', '--root');
  is('rebase', 'gitonly');

  // Commits its remote does not have.
  own('commit', copy('commit'));
  is('commit', 'unpushed');
  git(copy('branch'), 'checkout', '-qb', 'side');
  own('branch');
  git(join(place, 'branch'), 'checkout', '-q', 'main');
  is('branch', 'unpushed');
  aside(copy('detached'));
  own('detached');
  is('detached', 'unpushed');
  // Left on no branch; made and put right, or away, before it was pushed.
  aside(copy('left'));
  own('left');
  git(join(place, 'left'), 'checkout', '-q', 'main');
  is('left', 'unpushed');
  git(copy('reset') && join(place, 'reset'), 'checkout', '-q', 'main');
  own('reset');
  git(join(place, 'reset'), 'reset', '-q', '--hard', 'origin/main');
  is('reset', 'unpushed');
  // The same with each of the names it has for one alone: where it stands, a
  // tag, its log, the place it stood before, what it last fetched. And none:
  // the commit as git made it, gathered with others, or packed away by its upkeep.
  for (const [name, how] of [
    ['by-head', (d) => packed(d)],
    ['by-tag', (d) => (git(d, 'tag', 'mine'), git(d, 'checkout', '-q', 'main'), packed(d))],
    ['by-ref', (d) => (git(d, 'update-ref', 'refs/backup/x', 'HEAD'), git(d, 'checkout', '-q', 'main'), packed(d))],
    ['by-log', (d) => (git(d, 'checkout', '-q', 'main'), rmSync(join(d, '.git', 'ORIG_HEAD'), { force: true }), git(d, 'repack', '-adkq'))],
    ['by-place', (d) => { const at = git(d, 'rev-parse', 'HEAD'); git(d, 'checkout', '-q', 'main'); packed(d); put(join(d, '.git', 'ORIG_HEAD'), `${at}\n`); }],
    ['by-fetch', (d) => { const at = git(d, 'rev-parse', 'HEAD'); git(d, 'checkout', '-q', 'main'); packed(d); put(join(d, '.git', 'FETCH_HEAD'), `${at}\t\tbranch 'side' of ../old\n`); }],
    ['by-file', (d) => (git(d, 'checkout', '-q', 'main'), git(d, 'reflog', 'expire', '--expire=now', '--all'), rmSync(join(d, '.git', 'ORIG_HEAD'), { force: true }))],
    ['upkeep', (d) => (git(d, 'checkout', '-q', 'main'), git(d, 'reflog', 'expire', '--expire=now', '--all'), rmSync(join(d, '.git', 'ORIG_HEAD'), { force: true }), git(d, 'repack', '-q', '-d', '-l', '--geometric=2', '--write-midx'))],
    ['gathered', (d) => (git(d, 'checkout', '-q', 'main'), git(d, 'reflog', 'expire', '--expire=now', '--all'), rmSync(join(d, '.git', 'ORIG_HEAD'), { force: true }), git(d, 'gc', '-q'))],
  ]) {
    aside(copy(name));
    own(name);
    how(join(place, name));
    is(name, 'unpushed');
  }
  git(copy('notes'), 'notes', 'add', '-m', 'measured here', 'HEAD');
  is('notes', 'unpushed');
  git(copy('tag-words'), 'tag', '-a', 'v2', '-m', 'written by hand, never pushed');
  packed(join(place, 'tag-words'));
  is('tag-words', 'unpushed');
  // Written in place of another (git replace): git shows the one for the other.
  const replaced = copy('replaced');
  git(replaced, 'replace', 'HEAD', git(replaced, 'commit-tree', '-m', 'why it was done', 'HEAD^{tree}'));
  packed(replaced);
  is('replaced', 'unpushed');
  own('attag-more', copy('attag-more', '--depth', '1', '--branch', 'v1'));
  is('attag-more', 'unpushed');
  own('unopened-commit', copy('unopened-commit'));
  rmSync(join(place, 'unopened-commit', '.git', 'index'));
  for (const f of readdirSync(join(place, 'unopened-commit'))) if (f !== '.git') rmSync(join(place, 'unopened-commit', f), { recursive: true });
  is('unopened-commit', 'unpushed');
  // Packages kept in git are the repository's own.
  const vendored = copy('vendored');
  put(join(vendored, 'pkg', 'node_modules', 'p', 'i.js'));
  git(vendored, 'add', '-f', 'pkg/node_modules');
  git(vendored, 'commit', '-qm', 'vendored');
  is('vendored', 'unpushed');
  installed(vendored);
  // What it calls its remote's branch is what was last sent somewhere: to a
  // folder that takes the pushes, to a remote it had for a while, or to its own
  // remote, which has forgotten it since.
  git(root, 'init', '-q', '--bare', join(outside, 'trial.git'));
  git(copy('push-aside'), 'remote', 'set-url', '--push', 'origin', join(outside, 'trial.git'));
  own('push-aside');
  push(join(place, 'push-aside'), 'one');
  is('push-aside', 'unpushed');
  git(copy('lent'), 'remote', 'set-url', 'origin', join(outside, 'trial.git'));
  own('lent');
  push(join(place, 'lent'), 'two');
  git(join(place, 'lent'), 'remote', 'set-url', 'origin', AWAY);
  is('lent', 'unpushed');
  own('forgotten', copyOf('http://hub.check.invalid/gone.git', 'forgotten'));
  push(join(place, 'forgotten'), 'side');
  git(join(place, 'forgotten'), 'push', '-q', 'origin', ':side');
  git(join(served, 'gone.git'), 'gc', '-q', '--prune=now');
  is('forgotten', 'unpushed');
  // Fetched from another copy here, which is gone.
  const old = copyOf(AWAY, '../outside/old');
  const taken = commit(old, 'days of work');
  git(copy('taken'), 'fetch', '-q', old, 'main:refs/remotes/old/main');
  packed(join(place, 'taken'));
  rmSync(old, { recursive: true });
  mine.taken = [taken];
  is('taken', 'unpushed');
  // Named by git's longer names, all on its remote and not.
  const longer = join(served, 'long.git');
  git(root, 'init', '-q', '--bare', '--object-format=sha256', longer);
  git(longer, 'config', 'http.receivepack', 'true');
  for (const name of ['long', 'long-more']) {
    const dir = join(place, name);
    mkdirSync(dir);
    git(dir, 'init', '-q', '--object-format=sha256');
    git(dir, 'remote', 'add', 'origin', 'http://hub.check.invalid/long.git');
    commit(dir, name);
    push(dir, name);
  }
  is('long', null);
  own('long-more', join(place, 'long-more'), 'not sent');
  is('long-more', 'unpushed');
  const never = join(place, 'never');
  mkdirSync(never);
  git(never, 'init', '-q');
  git(never, 'remote', 'add', 'origin', AWAY);
  own('never');
  is('never', 'unpushed');
  const empty = join(place, 'empty');
  mkdirSync(empty);
  git(empty, 'init', '-q');
  git(empty, 'remote', 'add', 'origin', AWAY);
  is('empty', 'unknown');

  // Nowhere to have it from again: no remote, one on this computer (by a path,
  // a number, a name that leads here, a name ssh or git's settings know), one
  // on its own network. The ones here do answer, and have it.
  git(copy('noremote'), 'remote', 'remove', 'origin');
  is('noremote', 'noremote');
  const port = new URL(proxy).port;
  for (const [name, url] of [['here-file', `file://${served}/x.git`], ['here-path', join(served, 'x.git')], ['here-number', `http://127.0.0.1:${port}/x.git`], ['here-local', `http://localhost:${port}/x.git`], ['here-name', `http://2130706433:${port}/x.git`], ['here-ssh', 'trial:x.git'], ['here-set', 'kept:x.git'], ['near-number', 'http://192.168.64.2:3000/x.git'], ['near-six', 'http://[fd00::1]:3000/x.git'], ['helper', 'ext::sh -c "git upload-pack x.git"']]) {
    git(copy(name), 'remote', 'set-url', 'origin', url);
    is(name, 'noremote');
  }
  git(join(place, 'here-set'), 'config', `url.file://${served}/.insteadOf`, 'kept:');
  // Not answered: a name that leads nowhere, a repository that is not there, a dead line.
  for (const [name, url] of [['unreal', 'ssh://git@nowhere.invalid/x.git'], ['shut', 'http://shut.check.invalid/x.git'], ['closed-line', 'https://hub.check.invalid/x.git'], ['login', 'http://login.check.invalid/x.git']]) {
    git(copy(name), 'remote', 'set-url', 'origin', url);
    is(name, 'silent');
  }
  // (login: a host that takes none. mixed: some of its repositories want one, which git's helper has.)
  for (let i = 0; i < 14; i++) {
    for (const host of ['dead', 'login']) {
      git(copy(`no/${host}-${i}`), 'remote', 'set-url', 'origin', `http://${host}.check.invalid/${i}.git`);
      is(`no/${host}-${i}`, 'silent');
    }
  }
  // (half: the same, but the login is not taken; what anyone may read there goes all the same.)
  for (const name of ['private-0', 'private-1', 'private-2', 'private-3', 'private-4', 'private-5', 'private-6', 'private-7', 'open']) {
    symlinkSync('x.git', join(served, `${name}.git`));
    for (const host of ['mixed', 'half']) {
      git(copy(`${host}/${name}`), 'remote', 'set-url', 'origin', `http://${host}.check.invalid/${name}.git`);
      is(`${host}/${name}`, host === 'half' && name !== 'open' ? 'silent' : null);
    }
  }

  // ---- Worktrees.
  const team = copyOf(AWAY, '../outside/team');
  const tree = (of, name, ...how) => (git(of, 'worktree', 'add', '-q', ...how), join(place, name));
  installed(tree(team, 'tree-clean', '-b', 'w1', join(place, 'tree-clean')));
  is('tree-clean', null);
  put(join(tree(team, 'tree-changed', '-b', 'w2', join(place, 'tree-changed')), 'a.txt'), 'mine\n');
  is('tree-changed', 'changed');
  own('tree-commit', tree(team, 'tree-commit', '--detach', join(place, 'tree-commit')));
  is('tree-commit', 'unpushed');
  const kept3 = commit(tree(team, 'tree-branch', '-b', 'w3', join(place, 'tree-branch')), 'kept by the branch');
  is('tree-branch', null);
  // A commit left behind in it, which only its log names; one the remote has, though the other repository has no name for it.
  own('tree-left', tree(team, 'tree-left', '--detach', join(place, 'tree-left')), 'left behind');
  git(join(place, 'tree-left'), 'checkout', '-q', '-b', 'w4', 'origin/main');
  is('tree-left', 'unpushed');
  git(tree(team, 'tree-pull', '--detach', join(place, 'tree-pull')), 'fetch', '-q', 'origin', 'refs/pull/7/head');
  git(join(place, 'tree-pull'), 'checkout', '-q', '--detach', 'FETCH_HEAD');
  is('tree-pull', null);
  put(join(tree(team, 'tree-rebase', '-b', 'w5', join(place, 'tree-rebase')), 'pkg', 'b.txt'), 'an hour of edits\n');
  tried(join(place, 'tree-rebase'), 'rebase', '-q', '--autostash', '-x', 'false', '--root');
  is('tree-rebase', 'gitonly');
  spawnSync('chmod', ['-R', 'a-w', tree(team, 'tree-shut', '-b', 'w6', join(place, 'tree-shut'))]);
  is('tree-shut', null);
  // Of one in the folder: outside, in it, in it with work, in its git folder, deleted or moved by hand, removed by git with a commit in it.
  tree(copy('main-out'), 'x', '-b', 'w', join(outside, 'elsewhere'));
  is('main-out', 'worktrees');
  tree(copy('main-in'), 'x', '--detach', join(place, 'main-in-tree'));
  is('main-in', null);
  is('main-in-tree', null);
  put(join(tree(copy('main-kept'), 'main-kept-tree', '--detach', join(place, 'main-kept-tree')), 'a.txt'), 'mine\n');
  is('main-kept', 'leaned');
  is('main-kept-tree', 'changed');
  tree(copy('main-within'), 'x', '-b', 'w', join(place, 'main-within', '.git', 'worktrees', 'kept', 'w'));
  put(join(place, 'main-within', '.git', 'worktrees', 'kept', 'w', 'a.txt'), 'mine\n');
  is('main-within', 'worktrees');
  tree(copy('main-deleted'), 'x', '-b', 'w', join(place, 'main-deleted-tree'));
  rmSync(join(place, 'main-deleted-tree'), { recursive: true });
  is('main-deleted', 'worktrees');
  tree(copy('main-moved'), 'x', '-b', 'w', join(place, 'main-moved-tree'));
  renameSync(join(place, 'main-moved-tree'), join(outside, 'moved'));
  is('main-moved', 'worktrees');
  own('main-removed', tree(copy('main-removed'), 'main-removed-tree', '--detach', join(place, 'main-removed-tree')));
  git(join(place, 'main-removed'), 'worktree', 'remove', join(place, 'main-removed-tree'));
  is('main-removed', 'unpushed');
  // git was told to keep this one.
  tree(copy('main-lock'), 'x', '--detach', join(place, 'main-lock-tree'));
  git(join(place, 'main-lock'), 'worktree', 'lock', join(place, 'main-lock-tree'));
  is('main-lock', 'leaned');
  is('main-lock-tree', 'cannot');

  // ---- Copies of copies on this computer: what they have is asked of a remote elsewhere too.
  const near = (name, of, ...how) => copyOf(join(place, of), name, ...how);
  copy('n1');
  near('n1-copy', 'n1');
  is('n1', null);
  is('n1-copy', null);
  copy('n2');
  git(near('n2-copy', 'n2'), 'checkout', '-qb', 'side');
  own('n2-copy');
  push(join(place, 'n2-copy'), 'side');
  is('n2', 'unpushed');
  is('n2-copy', 'unpushed');
  copy('n3');
  put(join(near('n3-copy', 'n3'), 'a.txt'), 'mine\n');
  is('n3', 'leaned');
  is('n3-copy', 'changed');
  // Two that name each other.
  copy('n4');
  own('n4-copy', near('n4-copy', 'n4'));
  push(join(place, 'n4-copy'), 'side');
  git(join(place, 'n4'), 'remote', 'set-url', 'origin', join(place, 'n4-copy'));
  is('n4', 'noremote');
  is('n4-copy', 'noremote');
  // Copied from one here and then given the address: what it calls the remote's branches are that one's own.
  git(copy('n5'), 'checkout', '-qb', 'side');
  own('n5');
  git(near('n5-copy', 'n5', '--branch', 'main'), 'remote', 'set-url', 'origin', AWAY);
  is('n5', 'unpushed');
  is('n5-copy', 'unpushed');
  // One that borrows the other's objects: with work in it, unknown to git, in a folder no one may move, by another case of letters.
  for (const [n, to] of [['n6', 'n6-copy'], ['n7', 'n7-copy'], ['n8', 'n8-shut/copy']]) git(near(to, copy(n) && n, '--shared'), 'remote', 'set-url', 'origin', AWAY);
  put(join(place, 'n6-copy', 'a.txt'), 'mine\n');
  is('n6', 'leaned');
  is('n6-copy', 'changed');
  git(join(place, 'n7-copy'), 'config', 'filter.big.required', 'true');
  git(join(place, 'n7-copy'), 'config', 'filter.big.clean', 'no-such-program');
  put(join(place, 'n7-copy', '.git', 'info', 'attributes'), 'a.txt filter=big\n');
  put(join(place, 'n7-copy', 'a.txt'), 'two\n');
  is('n7', 'leaned');
  is('n7-copy', 'unknown');
  chmodSync(join(place, 'n8-shut'), 0o555);
  is('n8', 'leaned');
  is('n8-shut/copy', 'cannot');
  // One that no one may write to can be moved all the same.
  chmodSync(copy('read-only'), 0o555);
  is('read-only', null);
  copy('Upper');
  if (existsSync(join(place, 'upper'))) {
    git(near('upper-copy', 'upper', '--shared'), 'remote', 'set-url', 'origin', AWAY);
    put(join(place, 'upper-copy', 'a.txt'), 'mine\n');
    is('Upper', 'leaned');
    is('upper-copy', 'changed');
  } else is('Upper', null);
  // A submodule that borrows them; one whose git folder is the other's.
  copy('n9');
  git(copy('n9-app'), 'submodule', '--quiet', 'add', '--reference', join(place, 'n9'), AWAY, 'inner');
  is('n9', 'leaned');
  is('n9-app', 'changed');
  // The same, taken out of its place: only its git folder tells.
  copy('n14');
  git(copy('n14-app'), 'submodule', '--quiet', 'add', '--reference', join(place, 'n14'), AWAY, 'inner');
  git(join(place, 'n14-app'), 'reset', '-q', '--hard');
  rmSync(join(place, 'n14-app', 'inner'), { recursive: true });
  is('n14', 'leaned');
  is('n14-app', 'unknown');
  // A repository added to another as it was, that borrows a third one's.
  copy('n13');
  git(join(copy('n13-app')), 'clone', '-q', '--shared', join(place, 'n13'), 'inner');
  git(join(place, 'n13-app'), 'add', 'inner');
  is('n13', 'leaned');
  is('n13-app', 'changed');
  copy('n10');
  put(join(place, 'n10-link', 'note.md'));
  symlinkSync('../n10/.git', join(place, 'n10-link', '.git'));
  is('n10', 'leaned');
  is('n10-link', 'changed');
  // One whose git folder has the other's parts by links (git-new-workdir).
  copy('n12');
  const parted = copy('n12-parts');
  for (const d of ['objects', 'refs', 'packed-refs']) {
    rmSync(join(parted, '.git', d), { recursive: true });
    symlinkSync(join(place, 'n12', '.git', d), join(parted, '.git', d));
  }
  put(join(parted, 'a.txt'), 'mine\n');
  is('n12', 'leaned');
  is('n12-parts', 'changed');
  // One without a work tree, and what was pushed to it.
  git(place, 'clone', '-q', '--bare', AWAY, join(place, 'mid.git'));
  is('mid.git', 'bare');
  near('mid-clean', 'mid.git');
  is('mid-clean', null);
  own('mid-copy', near('mid-copy', 'mid.git'));
  push(join(place, 'mid-copy'), 'side');
  is('mid-copy', 'unpushed');
  copy('n11');
  git(place, 'clone', '-q', '--bare', '--shared', join(place, 'n11'), join(place, 'n11.git'));
  is('n11', 'leaned');
  is('n11.git', 'bare');

  // ---- A look only: nothing changes.
  const before = listing(place);
  const seen = look(place);
  expect('a look changes nothing in the folder', listing(place) === before, true);
  // Only the real run finds the one that cannot be moved.
  const goes = Object.entries(want).filter(([n, w]) => !w || /^n8/.test(n)).map(([n]) => n).sort();
  expect('a look says which would go', seen.goes?.join(' ') ?? seen.error, goes.join(' '));
  expect('and how many stay, each once', `${seen.left?.length} ${seen.packages}`, `${Object.keys(want).length - goes.length} 8`);
  expect('a look needs a folder of Royal’s', look(outside).error, 'not the board folder of this mark');
  expect('a remote that does not answer is asked only a few times', asked().filter((a) => a.host === 'dead.check.invalid').length < 10, true);
  const helps = () => (existsSync(helped) ? readFileSync(helped, 'utf8').trim().split('\n') : []);
  expect('nor is git’s helper asked again and again for a login that is not taken', helps().filter((h) => h === 'get login.check.invalid').length, 3);
  expect('one that anyone may read is asked without a login, and the helper only read from', [...new Set(helps())].sort().join(', '), 'get half.check.invalid, get login.check.invalid, get mixed.check.invalid');
  expect('no password written in an address goes to a remote', [...new Set(asked().filter((a) => a.login).map((a) => a.host))].join(' '), 'mixed.check.invalid');

  // ---- The real thing.
  const [head, main, left] = [git(join(place, 'pushed'), 'rev-parse', 'HEAD'), git(join(place, 'pushed'), 'rev-parse', 'main'), git(join(place, 'squashed'), 'rev-parse', 'HEAD')];
  const done = await cleanNow(place);
  const why = Object.fromEntries((done.left ?? []).map((l) => [l.path, l.why]));
  expect('it ran', done.error ?? done.state, 'done');
  chmodSync(join(place, 'barred'), 0o755);
  for (const [name, w] of Object.entries(want)) expect(`${w ? `stays (${w})` : 'goes'}: ${name}`, `${existsSync(join(place, name))} ${why[name] ?? null}`, `${!!w} ${w}`);
  expect('it says how many went', done.repos, Object.values(want).filter((w) => !w).length);
  const went = readFileSync(list, 'utf8').trim().split('\n').map((l) => l.split('\t'));
  expect('each that went is in the list', went.map(([p]) => p).sort().join(' '), Object.entries(want).filter(([, w]) => !w).map(([n]) => n).sort().join(' '));
  expect('with who has it, and no password', ['password', 'two-remotes', 'tree-clean'].map((n) => went.find(([p]) => p === n)?.[1]).join(' '), [AWAY, AWAY, join(team, '.git')].join(' '));
  expect('and where it stood, its branches and what is on none', ['pushed', 'amended', 'squashed', 'nameless', 'pull'].map((n) => went.find(([p]) => p === n)?.[2]).join(' | '), [`pushed ${head}, main ${main}`, `amended ${git(served, '--git-dir=x.git', 'rev-parse', 'amended')}, main ${main}`, `squashed ${left}, main ${main}`, `main ${main}, ${alone}`, `HEAD ${git(src, 'rev-parse', 'refs/pull/7/head')}, main ${main}`].join(' | '));
  expect('what is said to stay is what stays', Object.keys(why).every((p) => existsSync(join(place, p))), true);
  chmodSync(join(place, 'n8-shut'), 0o755);
  expect('the ones that stay still work', Object.entries(want).filter(([n, w]) => w && !['empty', 'lost'].includes(n) && tried(join(place, n), 'log', '-1') !== 0).map(([n]) => n).join(' '), '');
  expect('with every commit made in them', Object.entries(mine).filter(([n, list]) => list.some((c) => tried(join(place, n), 'cat-file', '-e', c) !== 0)).map(([n]) => n).join(' '), '');
  expect('packages of one that stays go, those it keeps in git do not', `${existsSync(join(vendored, 'node_modules'))} ${existsSync(join(vendored, 'pkg', 'node_modules', 'p', 'i.js'))}`, 'false true');
  expect('beside something of one’s own too', `${existsSync(join(place, 'installed-more', 'node_modules', 'p'))} ${existsSync(join(place, 'installed-more', 'node_modules', 'mine', 'note.md'))}`, 'false true');
  expect('packages in what one ignores go, and what says what to install stays', `${existsSync(join(outer, 'work', 'tried', 'node_modules'))} ${existsSync(join(outer, 'work', 'tried', 'package.json'))}`, 'false true');
  expect('the other repository no longer lists the worktrees that went', git(team, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.split('/').at(-1)).sort().join(' '), 'team tree-changed tree-commit tree-left tree-rebase');
  expect('and has their branches and commits', `${git(team, 'branch', '--list', 'w1', 'w3', 'w6', '--format=%(refname:short)').replace(/\n/g, ' ')} ${git(team, 'rev-parse', 'w3') === kept3}`, 'w1 w3 w6 true');
  expect('nothing behind a link was touched', `${existsSync(join(outside, 'node_modules', 'kept.js'))} ${tried(other, 'log', '-1')}`, 'true 0');
  expect('nothing half deleted is left', existsSync(join(place, '.royal-gone')), false);
  expect('it says the disk it freed and what is left, and that it will look again', `${done.bytes > 0} ${done.rest > 0} ${done.gone} ${done.again}`, 'true true false true');
  const again = await cleanNow(place);
  // But for the three that could not be moved or looked into, and can now.
  expect('a second run finds nothing more to delete', `${again.repos} ${again.packages} ${again.left?.length}`, `3 0 ${done.left?.length - 3}`);
}

async function packs() {
  // ---- 2. What was installed or downloaded, and what only looks like it.
  place = folder('two');
  const at = join(place, 'tried');
  // An environment as pip leaves it: each package with a list of its files and their hashes.
  const python = (dir, needs = 'requirements.txt') => {
    const site = join(dir, 'lib', 'python3', 'site-packages');
    for (const f of ['pyvenv.cfg', 'bin/python', 'bin/activate']) put(join(dir, f));
    const hash = (f) => createHash('sha256').update(readFileSync(f)).digest('base64url');
    const files = [put(join(site, 'p', 'i.py'), 'x = 1\n'), put(join(dir, 'bin', 'p-run'), '#!python\n'), put(join(site, 'p-1.dist-info', 'METADATA'))];
    put(join(site, 'p-1.dist-info', 'RECORD'), [...files.map((f) => `${relative(site, f)},sha256=${hash(f)},9`), 'p/__pycache__/i.pyc,,', 'p-1.dist-info/RECORD,,'].join('\n'));
    if (needs) put(join(dirname(dir), needs));
    return site;
  };
  const download = (dir, name) => (put(join(dir, `npm-${name}-1.0.0-0a1b-integrity`, 'node_modules', name, 'i.js')), put(join(dir, `npm-${name}-1.0.0-0a1b-integrity`, 'node_modules', name, '.yarn-metadata.json')));
  const stored = (dir) => put(join(dir, 'files', '0a', '3f'.repeat(63)));
  const goes = [];
  const stays = [];
  const go = (p) => goes.push(relative(at, p));
  const stay = (...p) => stays.push(...p.map((x) => relative(at, x)));
  // Of one tree a part stays, and another package of it goes.
  const parts = [];
  const part = (tree, stays, goes = 'p') => (parts.push(join(tree, 'node_modules', goes)), stay(stays));

  const V1 = '{"version":"1.0.0"}';
  const HOUR = 3600;
  const TOOLS = { npm: ['package-lock.json', '.package-lock.json'], yarn1: ['yarn.lock', '.yarn-integrity'], berry: ['yarn.lock', '.yarn-state.yml'], pnpm: ['pnpm-lock.yaml', '.modules.yaml'] };
  // Installed an hour ago, by one of them; and other packages that its list has.
  const old = (name, tool = 'yarn1') => aged(project(join(at, name), ...TOOLS[tool]), HOUR);
  const has = (name, tool, all, more, seconds = HOUR) => aged(says(join(at, name), TOOLS[tool][1], { p: '1.0.0', ...Object.fromEntries(all.map((x) => [x, '1.0.0'])) }, more), seconds);
  const more = (tree, name, seconds = HOUR, about = V1) => aged(dirname(put(join(tree, name, 'package.json'), about)), seconds);
  // A file written anew in its place; or made anew under its name, as sed -i and many an editor do.
  const now = (f, text) => note(put(f, text), 0);
  const anew = (f, text) => (rmSync(f, { force: true }), now(f, text));
  const FIX = 'the fix';

  go(project(join(at, 'npm')));
  stay(put(join(at, 'npm', 'src', 'i.ts')), join(at, 'npm', 'package.json'), join(at, 'npm', 'package-lock.json'));
  go(project(join(at, 'yarn1'), ...TOOLS.yarn1));
  go(project(join(at, 'berry'), ...TOOLS.berry));
  const pnpm = project(join(at, 'pnpm'), ...TOOLS.pnpm);
  put(join(pnpm, '.pnpm', 'q@1.0.0', 'node_modules', 'q', 'package.json'), V1);
  put(join(pnpm, '.pnpm', 'q@1.0.0', 'node_modules', '.bin', 'q'));
  symlinkSync('.pnpm/q@1.0.0/node_modules/q', join(pnpm, 'q'));
  says(join(at, 'pnpm'), '.modules.yaml', { p: '1.0.0', q: '1.0.0' });
  go(pnpm);
  // The lock file of the workspace it is in; one that only stands above it.
  put(join(at, 'many', 'yarn.lock'), '{}');
  put(join(at, 'many', 'package.json'), '{"workspaces":["a"]}');
  put(join(at, 'many', 'a', 'package.json'), '{}');
  go(installed(join(at, 'many', 'a')));
  put(join(at, 'stray', 'yarn.lock'), '{}');
  put(join(at, 'stray', 'a', 'package.json'), '{}');
  stay(installed(join(at, 'stray', 'a')));

  // Installed an hour ago; since then only its tools wrote there.
  const cached = old('cached');
  put(join(cached, '.cache', 'tool', 'x'));
  put(join(cached, 'p', '__pycache__', 'x.pyc'));
  put(join(cached, 'p', '.DS_Store'));
  // Packages of its own (a second version), what an installer puts beside them last, and a test's files in a folder of that name.
  more(join(cached, 'p', 'node_modules'), 'q');
  now(join(cached, 'p', 'node_modules', '.bin', 'q'));
  aged(dirname(dirname(put(join(cached, 'p', 'test', 'node_modules', 'foo', 'package.json'), '{}'))), HOUR);
  // (The one of its own was put in later.)
  note(join(cached, 'p'), 10);
  // Another package installed since, made one that can be run a while after it was written.
  more(cached, 'later', 10, '{"version":"1.0.0","bin":{"run":"./run.sh"}}');
  note(written(put(join(cached, 'later', 'run.sh')), 10), -10);
  note(join(cached, 'later'), 10);
  has('cached', 'yarn1', ['q', 'later'], {}, 10);
  go(cached);
  // One it took half a minute to write, others meanwhile; one file twice (as Yarn does).
  for (const tool of ['pnpm', 'berry']) {
    const steady = old(`steady-${tool}`, tool);
    for (let i = 1; i < 20; i++) more(steady, `p${i}`, HOUR - 1.5 * i);
    written(note(join(steady, 'p', 'i.js'), HOUR - 29), HOUR - 29);
    aged(put(join(steady, 'p', 'late.js')), HOUR - 29);
    note(join(steady, 'p'), HOUR - 29);
    has(`steady-${tool}`, tool, Array.from({ length: 19 }, (_, i) => `p${i + 1}`));
    go(steady);
  }
  // As their lists have them: a version with a v, one that brings its own packages, one from a repository, one under another name.
  more(old('named-npm', 'npm'), 'p', HOUR, '{"version":"v1.0.0"}');
  has('named-npm', 'npm', []);
  go(join(at, 'named-npm', 'node_modules'));
  const brings = old('named-yarn');
  more(brings, 'p', HOUR, '{"version":"1.0.0","bundledDependencies":["b"]}');
  more(join(brings, 'p', 'node_modules'), 'b');
  more(brings, 'g', HOUR, '{"version":"3.0.0"}');
  has('named-yarn', 'yarn1', [], { 'g@o/g': 'git+ssh://git@code.check.invalid/o/g.git#0a1b' });
  go(brings);
  more(old('named-pnpm', 'pnpm'), 'q-old', HOUR, '{"name":"q","version":"1.0.0"}');
  has('named-pnpm', 'pnpm', ['q']);
  go(join(at, 'named-pnpm', 'node_modules'));

  // Changed since, a few seconds after the install and later: a file, what the
  // package says of itself, one of its tests' own packages, one in a package of its own.
  stay(aged(put(join(old('mended-soon'), 'p', 'i.js'), FIX), HOUR - 4));
  stay(now(join(old('mended'), 'p', 'i.js'), FIX));
  stay(now(join(old('mended-about'), 'p', 'package.json'), '{"version":"1.0.0","main":"mine.js"}'));
  stay(now(join(old('mended-test'), 'p', 'test', 'node_modules', 'foo', 'package.json'), V1));
  more(join(old('deep'), 'p', 'node_modules'), 'q');
  has('deep', 'yarn1', ['q']);
  stay(now(join(at, 'deep', 'node_modules', 'p', 'node_modules', 'q', 'i.js'), FIX));
  // The same whatever the tool, when it has an install script, and when all was made writable, or the like, after it.
  for (const tool of Object.keys(TOOLS))
    for (const [how, write] of [['in-place', put], ['anew', anew]]) {
      const tree = old(`fix-${tool}-${how}`, tool);
      more(tree, 'p', HOUR, '{"version":"1.0.0","scripts":{"install":"node-gyp rebuild"}}');
      more(tree, 'q');
      written(write(join(tree, 'p', 'i.js'), FIX), HOUR - 60);
      for (const f of ['p', 'p/i.js', 'p/package.json', 'q', 'q/package.json']) note(join(tree, f), 5);
      // (npm: something else installed since.)
      written(has(`fix-${tool}-${how}`, tool, ['q']), 0);
      part(`fix-${tool}-${how}`, join(tree, 'p', 'i.js'), 'q');
    }
  // And something installed after that: the installer's own mark is newer than the fix.
  const mended = old('mended-then-more');
  aged(put(join(mended, 'p', 'i.js'), FIX), HOUR / 2);
  more(mended, 'q', 0);
  has('mended-then-more', 'yarn1', ['q'], {}, 0);
  part('mended-then-more', join(mended, 'p', 'i.js'), 'q');
  // Put in the place of what was installed, with the times it had: one file; the package whole.
  stay(note(written(anew(join(old('copied-in'), 'p', 'i.js'), FIX), HOUR), HOUR / 2));
  const moved = old('moved-in');
  stay(put(join(moved, 'p', 'i.js'), 'my own') && aged(join(moved, 'p', 'i.js'), HOUR));
  note(join(moved, 'p'), HOUR / 2);
  const program = old('copied-program');
  more(program, 'p', HOUR, '{"version":"1.0.0","bin":"run.sh"}');
  stay(note(written(put(join(program, 'p', 'run.sh'), FIX), HOUR), HOUR / 2));
  // One someone keeps the changes of (git init in it).
  git(join(old('tracked'), 'p'), 'init', '-q');
  stay(join(aged(join(at, 'tracked', 'node_modules', 'p', '.git'), HOUR), 'HEAD'));
  // All of it copied from where the fix was made, with its times.
  const whole = old('copied-whole');
  stay(note(written(put(join(whole, 'p', 'i.js'), FIX), 1.5 * HOUR), HOUR));
  for (const f of ['p/package.json', '.yarn-integrity']) written(join(whole, f), 2 * HOUR);
  // Put in by hand, though in one go: npm has it on its list by place, the others by name; a version of one's own.
  for (const tool of Object.keys(TOOLS)) {
    const own = old(`own-${tool}`, tool);
    more(own, '@acme/logger');
    more(own, 'q', HOUR, '{"version":"1.0.1-mine"}');
    // The same version, put in after the last install.
    more(own, 'w', HOUR - 60);
    has(`own-${tool}`, tool, ['q', 'w']);
    part(`own-${tool}`, join(own, '@acme', 'logger', 'package.json'));
    stay(join(own, 'q', 'package.json'), join(own, 'w', 'package.json'));
  }
  // pnpm has each file once for all packages that have it: one may be from long before. Not from after it came here.
  const inStore = (name) => more(join(old(name, 'pnpm'), '.pnpm', 'p@1.0.0', 'node_modules'), 'p');
  written(note(put(join(inStore('store'), 'LICENSE')), HOUR), 900 * HOUR);
  go(join(at, 'store', 'node_modules'));
  part('mended-store', now(join(inStore('mended-store'), 'i.js'), FIX));
  // The same file in the store and here (a hard link): the system's note is of the last name it got. One that stands alone took another's place.
  const linked = (name) => {
    const dir = inStore(name);
    for (const [i, f] of ['package.json', 'a.js', 'b.js'].entries()) {
      const kept = aged(put(join(outside, name, f), V1), HOUR);
      rmSync(join(dir, f), { force: true });
      linkSync(kept, join(dir, f));
      note(join(dir, f), i * 600);
    }
    return dir;
  };
  linked('linked-store');
  go(join(at, 'linked-store', 'node_modules'));
  part('linked-mended', note(put(join(linked('linked-mended'), 'a.js'), FIX), 0));
  part('linked-anew', aged(anew(join(linked('linked-anew'), 'a.js'), FIX), HOUR));
  part('taken-out', put(join(old('taken-out', 'pnpm'), '.pnpm_patches', 'p@1.0.0', 'i.js'), FIX));
  // A note among them; and Yarn's own way to keep them apart.
  part('own-store', put(join(old('own-store', 'pnpm'), '.pnpm', 'note.md')));
  const berry = old('store-yarn', 'berry');
  for (const n of ['a', 'b']) more(join(berry, '.store', n), 'package');
  has('store-yarn', 'berry', ['.store/a/package', '.store/b/package']);
  part('store-yarn', now(join(berry, '.store', 'a', 'package', 'i.js'), FIX), '.store/b');
  // By npm, whose list is the last it writes: something written a moment after
  // it, or put in a package's place since with its old times.
  stay(put(join(project(join(at, 'npm-mended')), 'p', 'i.js'), FIX));
  stay(note(join(old('npm-put-in', 'npm'), 'p'), HOUR - 1) && join(at, 'npm-put-in', 'node_modules', 'p', 'i.js'));
  // Something put there that no installer puts there.
  part('own-folder', put(join(old('own-folder'), 'mine', 'i.js')));
  part('own-file', put(join(old('own-file'), 'note.md')));
  // Two copies of repositories among them: one with work in it, one that is all on its remote.
  part('cloned', join(old('cloned'), 'q', 'c.txt'));
  for (const n of ['q', 'r']) git(root, 'clone', '-q', AWAY, join(at, 'cloned', 'node_modules', n));
  commit(join(at, 'cloned', 'node_modules', 'q'));
  has('cloned', 'yarn1', ['q', 'r']);
  // One with nothing in it that is known to be as it was installed is looked into too.
  rmSync(join(old('cloned-alone'), 'p'), { recursive: true });
  git(root, 'clone', '-q', AWAY, join(at, 'cloned-alone', 'node_modules', 'q'));
  commit(join(at, 'cloned-alone', 'node_modules', 'q'));
  chmodSync(dirname(put(join(old('closed'), 'p', 'shut', 'i.js'))), 0o000);
  stay(join(at, 'closed', 'node_modules', 'p', 'shut'));
  // No installer's mark; nothing beside it says what to install, or which version.
  stay(put(join(at, 'layer', 'nodejs', 'node_modules', 'common', 'package.json'), '{}'));
  put(join(at, 'layer', 'nodejs', 'package.json'), '{}');
  put(join(at, 'layer', 'nodejs', 'package-lock.json'), '{}');
  stay(join(installed(join(at, 'evidence')), 'p', 'i.js'));
  put(join(at, 'evidence', 'package-lock.json'), '{}');
  stay(join(installed(join(at, 'nolock')), 'p', 'i.js'));
  put(join(at, 'nolock', 'package.json'), '{}');
  // Packages to be had from here alone: a registry of a trial, a packed file that is gone. One that is there.
  stay(project(join(at, 'registry')));
  put(join(at, 'registry', 'package-lock.json'), '{"resolved":"http://localhost:4873/p/-/p-1.0.0.tgz"}');
  stay(project(join(at, 'packed-gone')));
  npmMark(join(at, 'packed-gone'), { resolved: 'file:../my lib/p-1.0.0.tgz' });
  put(join(at, 'packed', 'my lib', 'p-1.0.0.tgz'));
  go(project(join(at, 'packed')));
  npmMark(join(at, 'packed'), { resolved: 'file:my lib/p-1.0.0.tgz' });
  // As the lock files of the others write it: a packed file, and a folder.
  for (const [lock, done, line] of [['yarn.lock', '.yarn-integrity', '"p@file:../LIB/p.tgz":\n  resolved "file:../LIB/p.tgz#0a1b"\n'], ['pnpm-lock.yaml', '.modules.yaml', 'p@file:../LIB/p.tgz:\n  resolution: {integrity: x, tarball: file:../LIB/p.tgz}\n  q@file:../LIB(r@1): y\n']]) {
    put(join(at, 'my lib', 'p.tgz'));
    go(project(join(at, `with-${lock}`), lock, done));
    put(join(at, `with-${lock}`, lock), line.replaceAll('LIB', 'my lib'));
    stay(project(join(at, `without-${lock}`), lock, done));
    put(join(at, `without-${lock}`, lock), line.replaceAll('LIB', 'her lib'));
  }
  // One that lets no one write to it.
  chmodSync(join(project(join(at, 'ro')), 'p'), 0o555);
  npmMark(join(at, 'ro'));
  go(join(at, 'ro', 'node_modules'));

  // Python: what its lists name, as they name it, with what it needs beside it.
  put(join(python(join(at, 'py', '.venv')), 'p', '__pycache__', 'i.pyc'));
  go(join(at, 'py', '.venv'));
  python(join(at, 'py2', 'env'), 'pyproject.toml');
  go(join(at, 'py2', 'env'));
  python(join(at, 'py-work'));
  put(join(at, 'requirements.txt'));
  stay(put(join(at, 'py-work', 'analyse.py')), join(at, 'py-work', 'bin', 'python'));
  python(join(at, 'py-bare', 'env'), null);
  stay(join(at, 'py-bare', 'env', 'bin', 'python'));
  stay(put(join(python(join(at, 'py-mended', 'env')), 'p', 'i.py'), 'x = 2\n'));
  stay(put(join(python(join(at, 'py-own', 'env')), 'mine.py')));
  python(join(at, 'py-bin', 'env'));
  stay(put(join(at, 'py-bin', 'env', 'bin', 'python_trial.py')));
  // What switches it on, with a line of someone's own; another tool's leavings, with nothing in them.
  python(join(at, 'py-switch', 'env'));
  stay(written(put(join(at, 'py-switch', 'env', 'bin', 'activate.fish'), 'set -x A 1\n'), -5));
  put(join(python(join(at, 'py-empty', 'env')), 'p-1.virtualenv'), '');
  go(join(at, 'py-empty', 'env'));
  put(join(at, 'py', 'a.py'));
  put(join(at, 'py', '__pycache__', 'a.cpython-314.pyc'));
  go(join(at, 'py', '__pycache__'));
  stay(put(join(at, 'py-notes', '__pycache__', 'note.md')), put(join(at, 'py-notes', '__pycache__', 'a.pyc')));
  put(join(at, 'py-notes', 'a.py'));
  // Its source is gone: it is all there is of it.
  stay(put(join(at, 'py-lost', '__pycache__', 'a.cpython-314.pyc')));
  put(join(at, 'py', '.pytest_cache', 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55\n');
  go(join(at, 'py', '.pytest_cache'));
  stay(put(join(at, 'py-notes', '.pytest_cache', 'x')));
  // A build's folder has the tag too, and results are kept there.
  put(join(at, 'rust', 'target', 'CACHEDIR.TAG'), 'Signature: 8a477f597d28d172789f06886806bc55\n');
  stay(put(join(at, 'rust', 'target', 'load-test.json')));

  // Downloads, by what is in them.
  put(join(at, 'dl', 'yarn', 'v6', '.tmp', 'x'));
  download(join(at, 'dl', 'yarn', 'v6'), 'p');
  put(join(at, 'dl', 'yarn', 'v6', 'npm-@s-q-1.0.0-0a1b-integrity', 'node_modules', '@s', 'q', '.yarn-metadata.json'));
  go(join(at, 'dl', 'yarn', 'v6'));
  download(join(at, 'dl2', 'v6'), 'p');
  stay(put(join(at, 'dl2', 'v6', 'mine', 'note.md')), join(at, 'dl2', 'v6', 'npm-p-1.0.0-0a1b-integrity'));
  for (const f of ['content-v2/sha512/00/x', 'index-v5/00/x', 'tmp/x']) put(join(at, 'dl', 'npm', '_cacache', f));
  go(join(at, 'dl', 'npm', '_cacache'));
  for (const f of ['content-v2/x', 'index-v5/x', 'note.md']) put(join(at, 'dl2', '_cacache', f));
  stay(join(at, 'dl2', '_cacache'));
  stored(join(at, 'dl', 'pnpm', 'v10'));
  for (const f of ['index/00/x', 'projects/x']) put(join(at, 'dl', 'pnpm', 'v10', f));
  go(join(at, 'dl', 'pnpm', 'v10'));
  stay(put(join(at, 'api', 'v2', 'files', 'report.csv')), put(join(at, 'api', 'v3', 'note.md')), put(join(at, 'api', 'v4', '.tmp', 'draft.md')), put(join(at, 'api', 'v5', 'layer', 'node_modules', 'common', 'i.js')), put(join(at, 'api', 'v6', 'files', '3f', 'report.csv')));
  put(join(at, 'berry', '.yarn', 'cache', 'p-npm-1.0.0-0a1b.zip'));
  go(join(at, 'berry', '.yarn', 'cache'));
  stay(put(join(at, 'berry', '.yarn', 'patches', 'p.patch')), put(join(at, 'berry', '.yarn', 'unplugged', 'p', 'i.js')));
  stay(put(join(at, 'zips', '.yarn', 'cache', 'p.zip')), put(join(at, 'zips', 'cache', 'p.zip')));
  put(join(at, 'tf', '.terraform.lock.hcl'));
  put(join(at, 'tf', '.terraform', 'providers', 'registry', 'x', 'p'));
  go(join(at, 'tf', '.terraform', 'providers'));
  stay(put(join(at, 'tf', '.terraform', 'environment'), 'prod'), put(join(at, 'tf', '.terraform', 'modules', 'm', 'main.tf')), put(join(at, 'tf', 'terraform.tfstate'), '{}'));
  stay(put(join(at, 'tf2', '.terraform', 'providers', 'p')));
  // Nothing of theirs: what is behind a link, and a folder that held only packages goes with them.
  project(join(outside, 'theirs'));
  symlinkSync(join(outside, 'theirs'), join(place, 'theirs'));
  stored(join(at, 'alone', 'deep', 'v10'));
  go(join(at, 'alone'));
  for (const f of ['progress.md', 'run.sh', 'out/result.json']) put(join(place, f));

  const before = listing(place);
  const seen = look(place);
  expect('a look changes nothing here either', listing(place) === before, true);
  expect('and says how many folders of packages would go', seen.packages, goes.length + parts.length);
  const done = await cleanNow(place);
  chmodSync(join(at, 'closed', 'node_modules', 'p', 'shut'), 0o755);
  for (const g of [...goes, ...parts]) expect(`goes: ${g}`, existsSync(join(at, g)), false);
  for (const s of stays) expect(`stays: ${s}`, existsSync(join(at, s)), true);
  for (const k of ['progress.md', 'run.sh', 'out/result.json', '.royal-board.json']) expect(`stays: ${k}`, existsSync(join(place, k)), true);
  expect('a repository among packages is looked at: it goes, or stays, by itself', `${said(done)} ${done.repos} ${existsSync(join(at, 'cloned', 'node_modules', 'r'))}`, 'tried/cloned-alone/node_modules/q:unpushed tried/cloned/node_modules/q:unpushed tried/tracked/node_modules/p:new 1 false');
  expect('a link stays, and nothing behind one is touched', `${lstatSync(join(place, 'theirs')).isSymbolicLink()} ${existsSync(join(outside, 'theirs', 'node_modules', 'p', 'i.js'))}`, 'true true');
  expect('it says how many', `${done.packages} ${done.again} ${done.bytes > 0}`, `${goes.length + parts.length} false true`);
}

async function use() {
  // ---- 3. Not Royal's folder, or not this board's.
  const three = folder('three');
  const theirs = join(project(three), 'p', 'i.js');
  for (const [what, m] of [['another Royal', { ...mark, royal: 'r-2' }], ['another board', { ...mark, board: 8 }], ['another opening', { ...mark, opened: 'x' }]])
    expect(`a mark that says ${what}: nothing is deleted`, `${(await cleanNow(three, m)).error} ${existsSync(theirs)}`, 'not the board folder of this mark true');
  symlinkSync(three, join(root, 'three-link'));
  expect('a link to the folder is not the folder', `${(await cleanNow(join(root, 'three-link'))).error} ${existsSync(theirs)}`, 'not the board folder of this mark true');
  rmSync(join(three, '.royal-board.json'));
  expect('no mark: nothing is deleted', `${(await cleanNow(three)).error} ${existsSync(theirs)}`, 'not the board folder of this mark true');
  // The folder reached through a link above it is the folder.
  place = folder('three-in');
  copy('a');
  mkdirSync(join(root, 'above'));
  renameSync(place, join(root, 'above', 'b'));
  symlinkSync(join(root, 'above'), join(root, 'above-link'));
  const linked = await cleanNow(join(root, 'above-link', 'b'));
  expect('one reached through a link above it is cleaned', `${linked.repos} ${linked.gone} ${existsSync(join(root, 'above', 'b'))}`, '1 true false');

  // ---- 4. In use, or not known.
  place = folder('four 이름');
  const by = { ROYAL_BOARD_DIR: place };
  // By the ways a path stands among a program's words: a volume, one of a list, an
  // address, an option (whole, or glued to its letter), through a link, from
  // elsewhere, in other letters.
  const ways = ['volume', 'listed', 'address', 'option', 'glued', 'linked', 'linked whole', 'from afar', 'LETTERS', 'line', 'particle', 'sentence'];
  const names = ['mine', 'theirs', 'reads', 'told', 'named', 'packed', 'free', 'tab\there', 'line\nhere', 'up^A', 'ctrl\u0001', 'back\\t', ...ways];
  const c = Object.fromEntries(names.map((n) => [n, copy(n)]));
  const stored = (dir) => put(join(dir, 'files', '0a', '3f'.repeat(63)));
  const quiet = 'setTimeout(() => {}, 60000)';
  const pk = project(join(place, 'p'));
  // A copy that ignores its packages, and a program at rest in it that has read them.
  installed(c.packed);
  symlinkSync('linked', join(place, 'current'));
  symlinkSync('linked whole', join(place, 'current whole'));
  // The same with projects, whose packages stay: names the system writes in another way.
  const odd = ['q\tp', 'q\u0001p', 'q\\p'];
  for (const n of odd) project(join(place, n));
  // Someone at rest where nothing but packages is left.
  stored(join(place, 'mono', 'a', 'v10'));
  put(join(c.told, 'server.js'), quiet);
  git(c.told, 'add', '.');
  git(c.told, 'commit', '-qm', 'server');
  push(c.told, 'told');
  put(join(outside, 'run.js'), quiet);
  const p = {
    // The board's own, and someone else's: neither is stopped.
    mine: sleeper(c.mine, by),
    theirs: sleeper(c.theirs),
    other: sleeper(join(place, 'p')),
    packed: sleeper(c.packed),
    mono: sleeper(join(place, 'mono')),
    idle: sleeper(root, by),
    // One that has only a file of it open, one started from the folder with a path, one told of a path from elsewhere.
    reads: sleeper(root, { OPENS: join(c.reads, 'a.txt') }, `require('fs').openSync(process.env.OPENS, 'r'); ${quiet}`),
    told: start(process.execPath, ['told/server.js'], { cwd: place, env: clean, stdio: 'ignore' }),
    named: start(process.execPath, [join(outside, 'run.js'), `--dir=${c.named}/pkg`], { cwd: outside, env: clean, stdio: 'ignore' }),
    whole: start(process.execPath, [join(outside, 'run.js'), '-v', `${c.volume}:/app`, `/x,${c.listed},ro`, `${c.address}/a.txt?raw=1`, join(place, 'current whole', 'a.txt'), relative(root, c['from afar']), existsSync(join(place, 'letters')) ? join(place, 'letters') : c.LETTERS], { cwd: root, env: clean, stdio: 'ignore' }),
    // What an agent is asked to do: the path before a line break, a Korean word that goes on after it, the end of a sentence.
    asked: start(process.execPath, [join(outside, 'run.js'), `Go on in ${c.line}\nand say how it went. ${c.particle}에서 서버를 켜 줘. Then look at ${c.sentence}. Thanks`], { cwd: root, env: clean, stdio: 'ignore' }),
    // From the folder; and a task given whole to an agent, thousands of words long.
    way: start(process.execPath, [join(outside, 'run.js'), '--prefix=option', '-Cglued', 'current/a.txt', 'and so on, '.repeat(3000)], { cwd: place, env: clean, stdio: 'ignore' }),
    tab: sleeper(c['tab\there']),
    line: sleeper(c['line\nhere']),
    up: sleeper(c['up^A']),
    ctrl: sleeper(c['ctrl\u0001']),
    back: sleeper(c['back\\t']),
    ...Object.fromEntries(odd.map((n) => [n, sleeper(join(place, n))])),
  };
  await wait(700);
  const lives = () => Object.keys(p).filter((x) => p[x].exitCode === null && p[x].signalCode === null).join(' ');
  const all = Object.keys(p).join(' ');
  look(place);
  // The system does not say what is open: nothing goes.
  const stub = join(root, 'stub');
  mkdirSync(stub);
  for (const program of ['lsof', 'ps']) {
    writeFileSync(join(stub, program), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    expect(`what is in use is not known (${program}): nothing is deleted`, `${(await cleanNow(place, mark, { ...clean, PATH: `${stub}:${clean.PATH}` })).error} ${[...Object.values(c), pk].every(existsSync)}`, 'the system did not say what is in use true');
    rmSync(join(stub, program));
  }
  // Not moved for a moment either: the folder it stands in was not written to.
  const stood = () => [place, join(place, 'p'), c.packed].map((d) => statSync(d).mtimeMs).slice(1).join(' ');
  const before = stood();
  const began = Date.now();
  const used = await cleanNow(place);
  expect('packages someone uses are not moved for a moment', stood() === before, true);
  expect('thousands of words are read in no time', Date.now() - began < 15000, true);
  await wait(100);
  expect('no program is stopped', lives(), all);
  expect('and what one uses stays', said(used), names.filter((n) => n !== 'free').sort((a, b) => a.localeCompare(b)).map((n) => `${n}:busy`).join(' '));
  expect('so do the packages of its project', `${existsSync(pk)} ${existsSync(join(c.packed, 'node_modules'))} ${odd.every((n) => existsSync(join(place, n, 'node_modules', 'p')))}`, 'true true true');
  expect('so does the folder someone is in, when all in it has gone', `${existsSync(join(place, 'mono'))} ${existsSync(join(place, 'mono', 'a'))}`, 'true false');
  expect('what was in use is to be tried again', `${used.again} ${existsSync(c.free)}`, 'true false');
  for (const x of Object.values(p)) x.kill('SIGKILL');
  await wait(100);
  for (const n of ['p', ...odd]) rmSync(join(place, n), { recursive: true });
  for (const l of ['current', 'current whole']) rmSync(join(place, l));
  const last = await cleanNow(place);
  expect('free again: all of it goes, and the folder with it', `${last.repos} ${last.gone} ${last.rest} ${existsSync(place)}`, `${names.length - 1} true 0 false`);
  // The program's own commands do not count, wherever it was started.
  place = folder('five-own');
  copy('a');
  const own5 = spawnSync(process.execPath, [join(process.cwd(), 'dist/core/clean.js'), place, '--dry'], { cwd: join(place, 'a'), env: clean, encoding: 'utf8' });
  expect('what it runs itself is not in use', JSON.parse(own5.stdout).goes?.join(' '), 'a');
  // As the person writes it, from the home folder. (A name of this run's own:
  // the words of every program count, those of a second run beside it too.)
  const mine = `b${process.pid}`;
  mkdirSync(join(home, '.royal', 'boards'), { recursive: true });
  place = folder(`home/.royal/boards/${mine}`);
  copy('a');
  copy('b');
  const asked4 = start(process.execPath, [join(outside, 'run.js'), `Go on in ~/.royal/boards/${mine}/a, please`], { cwd: root, env: clean, stdio: 'ignore' });
  await wait(400);
  expect('a path from the home folder (~/..) is read too', `${said(await cleanNow(place))} ${existsSync(join(place, 'b'))}`, 'a:busy false');
  asked4.kill('SIGKILL');
  // Someone is in the folder itself: it stays.
  place = folder('five');
  copy('a');
  const in5 = sleeper(place);
  await wait(400);
  const five = await cleanNow(place);
  expect('someone is in the folder itself: it stays', `${five.repos} ${five.gone} ${existsSync(place)}`, '1 false true');
  in5.kill('SIGKILL');
  // A file in a folder of its own is no empty folder.
  place = folder('five-kept');
  put(join(place, 'a', 'b', '.royal-board.json'), 'mine');
  expect('a file deep in it keeps the folder', `${(await cleanNow(place)).gone} ${existsSync(join(place, 'a', 'b', '.royal-board.json'))}`, 'false true');

  // git does not answer.
  place = folder('six');
  copy('a');
  const p6 = project(join(place, 'p'));
  writeFileSync(join(stub, 'git'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
  const nogit = await cleanNow(place, mark, { ...clean, PATH: `${stub}:${clean.PATH}` });
  expect('git does not answer: its copies stay, packages go', `${said(nogit)} ${existsSync(join(place, 'a', 'a.txt'))} ${existsSync(p6)}`, 'a:unknown true false');
  // A variable that points git at another repository, a clean one, does not reach it.
  put(join(place, 'a', 'a.txt'), 'mine\n');
  const led = await cleanNow(place, mark, { ...clean, GIT_DIR: join(src, '.git'), GIT_WORK_TREE: src });
  expect('git is asked about the copy itself', `${said(led)} ${existsSync(join(place, 'a', 'a.txt'))}`, 'a:changed true');

}

async function during() {
  // ---- 5. Something happens while it looks and asks.
  place = folder('seven');
  const a7 = copy('a');
  const team = copyOf(AWAY, '../outside/team7');
  git(team, 'worktree', 'add', '-q', '-b', 'w', join(place, 'w'));
  meanwhile('sh', '-c', `echo late > '${a7}/late.md'; echo A=1 > '${place}/w/.env'`);
  const late = await cleanNow(place);
  expect('a file written meanwhile: the copies stay as they are', `${said(late)} ${existsSync(join(a7, 'late.md'))} ${existsSync(join(place, 'w', '.env'))} ${late.again} ${late.repos}`, 'a:busy w:busy true true true 0');
  expect('and work', `${git(a7, 'status', '--porcelain')} ${git(join(place, 'w'), 'rev-parse', '--abbrev-ref', 'HEAD')}`, '?? late.md w');
  rmSync(join(a7, 'late.md'));
  meanwhile('sh', '-c', `cd '${a7}' && echo more > c.txt && git add c.txt && git commit -qm 'made meanwhile'`);
  const made = await cleanNow(place);
  expect('so with a commit made meanwhile', `${said(made)} ${git(a7, 'log', '-1', '--format=%s')}`, 'a:busy w:ignored made meanwhile');
  // Someone comes to it meanwhile, and writes a note there later: just now, and
  // longer ago than what was seen in use holds good.
  const comes = (seconds, then) => meanwhile(process.execPath, '-e', `const p = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => require("fs").writeFileSync("note.md", "mine"), ${then}); setTimeout(() => {}, 30000)'], { cwd: ${JSON.stringify(a7)}, detached: true, stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(join(root, 'came'))}, String(p.pid)); p.unref(); setTimeout(() => {}, ${seconds * 1000})`);
  for (const seconds of [0.3, 16]) {
    rmSync(a7, { recursive: true });
    copy('a');
    comes(seconds, seconds * 1000 + 4000);
    const stood7 = statSync(place).mtimeMs;
    expect(`so when someone came to it ${seconds} s ago: it is not moved for a moment either`, `${said(await cleanNow(place))} ${existsSync(join(place, '.royal-aside'))} ${statSync(place).mtimeMs === stood7}`, 'a:busy w:ignored false true');
    await until('the note', () => existsSync(join(a7, 'note.md')), 8000).catch(() => undefined);
    expect('and what they write there later is there', existsSync(join(a7, 'note.md')), true);
    process.kill(Number(readFileSync(join(root, 'came'), 'utf8')), 'SIGKILL');
  }
  const stub = join(root, 'stub-late');
  mkdirSync(stub);
  // Set aside to be looked at a last time (a git, and an lsof, of this check's own
  // do something just then): a file written by one who was in it, and left.
  const asides = () => (existsSync(join(place, '.royal-aside')) ? readdirSync(join(place, '.royal-aside')).sort().join(' ') : '');
  const real = spawnSync('which', ['git'], { env: clean, encoding: 'utf8' }).stdout.trim();
  const does = (program, script) => writeFileSync(join(stub, program), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  const stubbed = { ...clean, PATH: `${stub}:${clean.PATH}` };
  place = folder('seven-late');
  const l7 = copy('a');
  project(join(place, 'p'));
  does('git', `case "$*" in *.royal-aside*status*) for a; do case "$a" in */.royal-aside/*) echo late > "$a/late.md";; esac; done;; esac; exec ${real} "$@"`);
  const kept = await cleanNow(place, mark, stubbed);
  expect('a file written at the last moment: it goes back as it is', `${said(kept)} ${existsSync(join(l7, 'late.md'))} ${kept.packages} ${kept.again} ${asides()}`, 'a:busy true 1 true ');
  rmSync(join(l7, 'late.md'));
  rmSync(join(stub, 'git'));
  // Someone who had come into it just before it was set aside, and one who came to the project of packages.
  const comer = (at) => `(cd '${at}' && exec ${process.execPath} -e 'setTimeout(() => {}, 9000)' > /dev/null 2>&1 & echo $! > '${root}/comer'); sleep 0.5`;
  const gone = () => process.kill(Number(readFileSync(join(root, 'comer'), 'utf8')), 'SIGKILL');
  does('lsof', `[ -e '${place}/.royal-aside/0' ] && ${comer(join(place, '.royal-aside', '0'))}; exec /usr/sbin/lsof "$@"`);
  const kept6 = await cleanNow(place, mark, stubbed);
  gone();
  expect('someone was in it at the last moment: it goes back', `${said(kept6)} ${existsSync(join(l7, 'a.txt'))} ${asides()}`, 'a:busy true ');
  const near7 = project(join(place, 'near'));
  does('lsof', `[ -e '${place}/.royal-aside/0/p' ] && ${comer(dirname(near7))}; exec /usr/sbin/lsof "$@"`);
  const kept7 = await cleanNow(place, mark, stubbed);
  gone();
  expect('someone came to their project at the last moment: packages go back', `${kept7.packages} ${existsSync(join(near7, 'p', 'i.js'))} ${asides()}`, '0 true ');
  rmSync(dirname(near7), { recursive: true });
  if (!existsSync(l7)) copy('a');
  // The same with packages that change.
  const q7 = project(join(place, 'q'));
  does('lsof', `[ -e '${place}/.royal-aside/0' ] && echo late > '${place}/.royal-aside/0/p/i.js'; exec /usr/sbin/lsof "$@"`);
  const kept2 = await cleanNow(place, mark, stubbed);
  expect('so with packages', `${kept2.packages} ${kept2.again} ${readFileSync(join(q7, 'p', 'i.js'), 'utf8')}`, '0 true late\n');
  // And where a part was to stay: what was changed stays with it, the others go.
  for (const f of ['mine/note.md', 'r/package.json']) put(join(q7, f), '{"version":"1.0.0"}');
  // (Installed anew, whole: one file of a package written a while after the rest is a change.)
  installed(join(place, 'q'));
  npmMark(join(place, 'q'), {}, { p: '1.0.0', r: '1.0.0' });
  const kept3 = await cleanNow(place, mark, stubbed);
  expect('so where a part of them stays', `${kept3.packages} ${readFileSync(join(q7, 'p', 'i.js'), 'utf8').trim()} ${readdirSync(q7).sort().join(' ')} ${asides()}`, '1 late mine p ');
  rmSync(join(place, 'q'), { recursive: true });
  // A package someone changed and made read-only: it stays as it is, and the others go.
  const q8 = project(join(place, 'q8'));
  put(join(q8, 'r', 'package.json'), '{"version":"1.0.0"}');
  npmMark(join(place, 'q8'), {}, { p: '1.0.0', r: '1.0.0' });
  put(join(q8, 'p', 'i.js'), 'mine');
  for (const f of ['p/i.js', 'p/package.json', 'p']) chmodSync(join(q8, f), f === 'p' ? 0o555 : 0o444);
  rmSync(join(stub, 'lsof'));
  const kept4 = await cleanNow(place);
  expect('one that no one may write to stays too', `${kept4.error} ${kept4.packages} ${readdirSync(q8)} ${(lstatSync(join(q8, 'p')).mode & 0o777).toString(8)} ${readFileSync(join(q8, 'p', 'i.js'), 'utf8')}`, 'undefined 1 p 555 mine');
  chmodSync(join(q8, 'p'), 0o755);
  rmSync(join(place, 'q8'), { recursive: true });
  // A worktree made of it meanwhile: it stays, and the worktree works.
  if (!existsSync(l7)) copy('a');
  meanwhile('git', '-C', l7, 'worktree', 'add', '-q', '-b', 'w7', join(outside, 'w7'));
  const kept5 = await cleanNow(place);
  expect('a worktree made of a copy meanwhile keeps it', `${said(kept5)} ${git(join(outside, 'w7'), 'rev-parse', '--abbrev-ref', 'HEAD')}`, 'a:busy w7');
  git(l7, 'worktree', 'remove', join(outside, 'w7'));
  git(l7, 'branch', '-qD', 'w7');
  // Packages in packages (one's own library among them, with its own installed): each goes back into the other.
  // (Those of the library are set aside first, and someone in them is known at once, before the rest is looked at.)
  const app = project(join(place, 'app'));
  git(root, 'clone', '-q', AWAY, join(app, 'my-lib'));
  put(join(app, 'my-lib', 'a.txt'), 'mine');
  installed(join(app, 'my-lib'));
  does('lsof', `cd '${place}/.royal-aside' 2> /dev/null && [ -e 1/p/i.js ] && echo late > 1/p/i.js; /usr/sbin/lsof "$@"; code=$?; [ -e '${place}/.royal-aside/0/p' ] && printf 'p1\\nR0\\nfcwd\\nn%s\\n' '${place}/.royal-aside/0/p'; exit $code`);
  const kept8 = await cleanNow(place, mark, stubbed);
  expect('one in use and one changed at the last moment: both go back, one into the other', `${kept8.packages} ${['p/i.js', 'my-lib/node_modules/p/i.js'].map((f) => (existsSync(join(app, f)) ? readFileSync(join(app, f), 'utf8').trim() : '-'))} ${readdirSync(dirname(app)).filter((n) => n.endsWith('~'))}`, '0 late,x ');
  for (const d of [dirname(app), join(app, 'my-lib')]) installed(d);
  // Royal goes just then: all is back in its place. Killed just then: the next
  // run puts it back, beside what has come to stand there, and looks at it anew.
  does('lsof', `[ -e '${place}/.royal-aside/0' ] && sleep 4; exec /usr/sbin/lsof "$@"`);
  for (const how of ['ends', 'is told to end', 'is killed']) {
    if (!existsSync(l7)) copy('a');
    if (how === 'is killed') rmSync(dirname(app), { recursive: true });
    const run = spawn(process.execPath, args(place, ['--mark', JSON.stringify(mark), list]), { env: stubbed, stdio: ['pipe', 'pipe', 'pipe'] });
    const over = new Promise((r) => run.on('exit', r));
    await until('it to be set aside', () => asides().includes(how === 'is killed' ? '0.from' : '1.from'), 30000);
    await wait(300);
    how === 'ends' ? run.stdin.end() : run.kill(how === 'is killed' ? 'SIGKILL' : 'SIGTERM');
    await over;
    // Killed, it leaves its folder for what it needed meanwhile.
    if (how === 'is killed') for (const n of readdirSync(temp)) if (n.startsWith('royal-clean-')) rmSync(join(temp, n), { recursive: true });
    if (how !== 'is killed') {
      expect(`it ${how} while things are set aside: all is back`, `${asides()} ${git(l7, 'status', '--porcelain')} ${existsSync(join(l7, 'a.txt'))}`, '  true');
      expect('packages in packages too', `${['p/i.js', 'my-lib/a.txt', 'my-lib/node_modules/p/i.js'].every((f) => existsSync(join(app, f)))} ${readdirSync(dirname(app)).filter((n) => n.endsWith('~'))}`, 'true ');
    } else {
      expect('killed: a link says where it stood', `${asides()} ${existsSync(l7)} ${readlinkSync(join(place, '.royal-aside', '0.from'))}`, '0 0.from false ../a');
      put(join(place, '.royal-aside', '0', 'note.md'), 'mine');
      put(join(l7, 'other.md'));
      rmSync(join(stub, 'lsof'));
      const next = await cleanNow(place);
      expect('the next run puts it back beside what stands there now', `${said(next)} ${existsSync(join(place, 'a~', 'note.md'))} ${existsSync(join(l7, 'other.md'))} ${asides()}`, 'a~:new true true ');
    }
  }
  // What went cannot be written down: it does not go. (Packages do: nothing is said of them.)
  place = folder('seven-list');
  copy('a');
  const p7 = project(join(place, 'p'));
  const unlisted = await cleanNow(place, mark, clean, outside);
  expect('the list cannot be written: no copy goes', `${/EISDIR/.test(unlisted.error)} ${existsSync(join(place, 'a', 'a.txt'))} ${existsSync(p7)} ${existsSync(join(place, '.royal-gone'))} ${asides()}`, 'true true false false ');
  // What cannot go back where it stood waits, and is not taken for a part of the folder.
  place = folder('seven-waits');
  commit(copy('.royal-aside/0'));
  symlinkSync('../shut/a', join(place, '.royal-aside', '0.from'));
  mkdirSync(join(place, 'shut'));
  chmodSync(join(place, 'shut'), 0o555);
  const waits = await cleanNow(place);
  chmodSync(join(place, 'shut'), 0o755);
  expect('what cannot go back waits for the next run', `${said(waits)} ${waits.error} ${asides()} | ${said(await cleanNow(place))} ${asides()}`, ' undefined 0 0.from | shut/a:unpushed ');

  // ---- 6. Cut off in the middle: the next run goes on.
  place = folder('eight');
  put(join(place, '.royal-gone', '0', 'half', 'i.js'));
  put(join(place, 'keep.txt'));
  copy('a');
  const went = await cleanNow(place);
  expect('what was to be deleted goes with the rest', `${existsSync(join(place, '.royal-gone'))} ${existsSync(join(place, 'keep.txt'))} ${went.bytes > 0} ${went.repos} ${went.again}`, 'false true true 1 false');
  // The board's folder made a repository by the agent: it never goes whole.
  place = folder('nine');
  git(place, 'init', '-q');
  git(place, 'remote', 'add', 'origin', AWAY);
  put(join(place, '.gitignore'), '*\n');
  git(place, 'add', '-f', '.gitignore');
  git(place, 'commit', '-qm', 'x');
  push(place, 'nine');
  const p9 = project(place);
  const self = await cleanNow(place);
  expect('the folder itself a repository: it stays, its packages go', `${said(self)} ${existsSync(join(place, 'package.json'))} ${existsSync(p9)} ${self.gone}`, '.:new true false false');
  // Royal goes while it runs: it stops, and the next start goes on.
  place = folder('ten');
  copy('a');
  const cut = spawn(process.execPath, args(place, ['--mark', JSON.stringify(mark), list]), { env: clean, stdio: ['pipe', 'pipe', 'pipe'] });
  cut.stdin.end();
  expect('its input closed (Royal is gone): it ends', await new Promise((r) => cut.on('exit', r)), 3);
  expect('nothing of its own is left elsewhere', readdirSync(temp).filter((n) => n.startsWith('royal-clean-')).length, 0);
}

async function core() {
  // ---- 7. Through the core: a board that ends has its folder cleaned, and no other board does.
  const [bin, data, work, rec] = ['bin', 'data', 'work', 'rec'].map((d) => join(root, 'core', d));
  for (const d of [bin, data, work, rec]) mkdirSync(d, { recursive: true });
  // The person's shell also says the way to the remote, for this check.
  const shell = (first) => writeFileSync(join(home, '.zshrc'), `export PATH="${first}:$PATH"\nexport http_proxy=${proxy}\n`);
  shell(bin);
  writeFakeClaude(bin, rec);
  let app;
  let log = '';
  let nextId = 1;
  const pending = new Map();
  const events = [];
  const boot = (more = {}) => {
    app = start(electron, ['dist/core/main.js'], { env: { ...clean, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: data, ROYAL_STOP_WAIT_MS: '800', ROYAL_CLEAN_AFTER_MS: '600', ROYAL_CLEAN_START_MS: '300', ...more }, stdio: ['pipe', 'pipe', 'pipe'] });
    app.stderr.on('data', (d) => (log += d));
    createInterface({ input: app.stdout }).on('line', (line) => {
      const m = JSON.parse(line);
      if (m.event) return void events.push(m);
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.error ? reject(new Error(m.error.message)) : resolve(m.result);
    });
  };
  const quit = async () => {
    const over = new Promise((r) => app.on('exit', r));
    app.stdin.end();
    await over;
  };
  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      app.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  const view = (id) => call('boards.view', { id });
  const reports = async (id) => (await view(id)).records.filter((r) => r.kind === 'report').length;
  const say = async (id, text) => {
    const n = await reports(id);
    await call('boards.raise', { id, text });
    await until(`the report after ${text}`, async () => (await reports(id)) === n + 1);
  };
  const open = async (task) => {
    const b = await call('boards.open', { task });
    await until(`the first report of ${task}`, async () => (await reports(b.id)) === 1);
    return b.id;
  };
  const cleaned = async (id) => (await view(id)).cleaned;
  const settled = (id) => until(`the folder of board ${id} cleaned`, async () => ['done', 'failed'].includes((await cleaned(id))?.state), 20000);
  const fill = async (id) => {
    place = await call('boards.folder', { id });
    copy('a');
    commit(copy('b'));
    put(join(place, 't', 'v10', 'files', '0a', '3f'.repeat(63)), 'x'.repeat(5000));
    // Electron, which runs the program here, takes such a file for a folder.
    put(join(place, 'e', 'node_modules', 'p', 'app.asar'));
    project(join(place, 'e'));
    put(join(place, 'result.json'));
    return place;
  };
  const has = (dir) => ['a', 'b', 't', 'e/node_modules', 'result.json'].map((n) => (existsSync(join(dir, n)) ? n.split('/')[0] : '-')).join(' ');

  boot();
  await call('plugins.attach', { plugin: 'claude' });
  await call('models.set', { work: 'important', agent: 'claude', model: 'opus', effort: 'high' });
  await call('iris.folder', { folder: work });
  // (A place of this run's own: a second run beside it would have a ~/.royal/boards/b1 too, and be taken for its user.)
  const own = `.royal/boards-${process.pid}`;
  mkdirSync(join(home, own), { recursive: true });
  await call('boards.setPlace', { folder: join(home, own) });
  const going = await open('BOARD 하는 중인 판');
  const later = await open('BOARD 보류한 판');
  const fold = await open('BOARD 접는 판');
  const end = await open('BOARD 끝까지 가는 판');
  const dirs = {};
  for (const id of [going, later, fold, end]) dirs[id] = await fill(id);
  await call('boards.press', { id: later, button: 'check' });
  expect('a board at work has nothing said of its folder', `${(await view(going)).cleaned}`, 'null');
  const leftover = sleeper(dirs[fold], { ROYAL_BOARD_DIR: dirs[fold] });
  await call('boards.press', { id: fold, button: 'fold' });
  expect('it is said to be under way at once', (await cleaned(fold)).state, 'going');
  await settled(fold);
  const f = await view(fold);
  expect('a folded board: only what can be had again went', `${has(dirs[fold])} ${f.cleaned.state} ${f.cleaned.repos} ${f.cleaned.packages} ${f.cleaned.left.map((l) => `${l.path}:${l.why}`)} ${f.cleaned.bytes > 0} ${f.cleaned.rest > 0}`, '- b - - result.json done 1 2 b:unpushed true true');
  expect('its folder is still the board’s, and what it left running goes on', `${f.folder?.path} ${leftover.signalCode}`, `~/${own}/b${fold} null`);
  leftover.kill('SIGKILL');
  const listed = join(data, 'cleaned', `b${fold}.txt`);
  expect('what went is written down, and the card says where', `${readFileSync(listed, 'utf8').split('\t').slice(0, 2).join(' ')} ${f.cleaned.list.endsWith(`cleaned/b${fold}.txt`)} ${(statSync(dirname(listed)).mode & 0o777).toString(8)}`, `a ${AWAY} true 700`);
  await call('boards.press', { id: end, button: 'call' });
  await until('the Showdown report', async () => (await view(end)).stage === 'Showdown' && (await view(end)).state === 'mine');
  await wait(900);
  expect('at Showdown it is not cleaned yet', `${(await view(end)).cleaned} ${has(dirs[end])}`, 'null a b t e result.json');
  await call('boards.press', { id: end, button: 'call' });
  await settled(end);
  expect('a board that went through to the end: the same', `${(await view(end)).state} ${has(dirs[end])}`, 'done - b - - result.json');
  expect('a board at work and one put off keep all of theirs', `${has(dirs[going])} | ${has(dirs[later])}`, 'a b t e result.json | a b t e result.json');
  expect('the screen is told each time', events.filter((e) => e.event === 'board.changed' && e.params.id === end).length > 2, true);

  // What stayed is looked at again after a start; pushed since, it goes, and the counts add up.
  push(join(dirs[fold], 'b'), 'fold');
  // Two weeks after a board's end that is over.
  push(join(dirs[end], 'b'), 'end');
  await quit();
  const kept = new DatabaseSync(join(data, 'royal.db'));
  kept.prepare('UPDATE boards SET ended_at = ? WHERE id = ?').run(new Date(Date.now() - 15 * 24 * 3600_000).toISOString(), end);
  kept.close();
  boot();
  await until('the one that was pushed gone', async () => (await cleaned(fold)).left.length === 0, 20000);
  expect('pushed since: the next start takes it, and says what went in all', `${has(dirs[fold])} ${(await cleaned(fold)).repos} ${(await cleaned(fold)).packages}`, '- - - - result.json 2 2');
  expect('the others are as they were, one that ended weeks ago too', `${has(dirs[going])} | ${has(dirs[later])} | ${has(dirs[end])}`, 'a b t e result.json | a b t e result.json | - b - - result.json');
  expect('and nothing is said of the folders of those not over', `${await cleaned(going)} ${await cleaned(later)}`, 'null null');

  // Royal closed right after a board ended: the next start does it.
  await quit();
  boot({ ROYAL_CLEAN_AFTER_MS: '60000', ROYAL_CLEAN_START_MS: '60000' });
  const soon = await open('BOARD 끝나자마자 앱을 끄는 판');
  const ds = await fill(soon);
  await call('boards.press', { id: soon, button: 'fold' });
  await quit();
  expect('Royal closed before it began: nothing went yet', has(ds), 'a b t e result.json');
  boot();
  await settled(soon);
  expect('the next start did it', `${has(ds)} ${(await cleaned(soon)).state}`, '- b - - result.json done');

  // Killed while things were set aside, and not started again for weeks: they go back all the same.
  await quit();
  const weeks = new DatabaseSync(join(data, 'royal.db'));
  weeks.prepare('UPDATE boards SET ended_at = ? WHERE id = ?').run(new Date(Date.now() - 30 * 24 * 3600_000).toISOString(), soon);
  weeks.close();
  put(join(ds, '.royal-aside', '0', 'note.md'), 'mine');
  symlinkSync('../mine', join(ds, '.royal-aside', '0.from'));
  boot();
  await until('what was set aside back in its place', () => existsSync(join(ds, 'mine', 'note.md')) && !existsSync(join(ds, '.royal-aside')), 20000);
  expect('what a run that was killed had set aside goes back, weeks later too', has(ds), '- b - - result.json');
  await quit();
  const today = new DatabaseSync(join(data, 'royal.db'));
  today.prepare('UPDATE boards SET ended_at = ? WHERE id = ?').run(new Date().toISOString(), soon);
  today.close();
  boot();

  // It fails: said so, nothing went, and tried again at the next start.
  const bad = await open('BOARD 정리가 안 되는 판');
  const db = await fill(bad);
  const stubs = join(root, 'core', 'stubs');
  mkdirSync(stubs);
  writeFileSync(join(stubs, 'lsof'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  shell(`${stubs}:${bin}`);
  await quit();
  boot();
  await say(bad, '이어서');
  await call('boards.press', { id: bad, button: 'fold' });
  await settled(bad);
  expect('it could not be done: it says so, and nothing went', `${has(db)} ${(await cleaned(bad)).state} ${(await cleaned(bad)).error}`, 'a b t e result.json failed the system did not say what is in use');
  expect('one done before stays as it was said', `${(await cleaned(soon)).state} ${(await cleaned(soon)).left.length}`, 'done 1');
  shell(bin);
  await quit();
  boot();
  await until('the one that failed done', async () => (await cleaned(bad)).state === 'done', 20000);
  expect('and the next start does it', has(db), '- b - - result.json');

  // Nothing of the board's own is left: the folder goes, and the card says so.
  const bare = await open('BOARD 남길 것이 없는 판');
  place = await call('boards.folder', { id: bare });
  const dn = place;
  copy('a');
  await call('boards.press', { id: bare, button: 'fold' });
  await settled(bare);
  const n = await view(bare);
  expect('nothing was left: the folder is gone, and the card says it', `${existsSync(dn)} ${n.folder} ${n.cleaned.gone} ${n.cleaned.repos}`, 'false null true 1');
  // Deleted while it is cleaned: nothing of it comes back.
  const del = await open('BOARD 지우는 판');
  await fill(del);
  meanwhile('sleep', '3');
  await wait(400);
  await call('boards.press', { id: del, button: 'fold' });
  await wait(1500);
  expect('its folder is being cleaned', (await cleaned(del)).state, 'going');
  await call('boards.archive', { id: del });
  await call('boards.remove', { id: del });
  await until('its copy gone', () => !existsSync(join(place, 'a')), 15000);
  await wait(1200);
  await quit();
  const sq = new DatabaseSync(join(data, 'royal.db'), { readOnly: true });
  expect('a board deleted while its folder is cleaned leaves no setting and no list', `${sq.prepare('SELECT count(*) AS n FROM settings WHERE key LIKE ?').get(`board.${del}.%`).n} ${existsSync(join(data, 'cleaned', `b${del}.txt`))}`, '0 false');
  expect('no line of the record an earlier Royal does not know', sq.prepare('SELECT DISTINCT kind FROM board_log ORDER BY kind').all().map((x) => x.kind).join(','), 'button,name,raise,report,task');
  sq.close();
  expect('nothing else went wrong (core log)', [...new Set(log.split('\n').filter((l) => /clean|Error/.test(l)).map((l) => l.replace(/board \d+/, 'board')))].join(' | '), '[board] cleaning its folder: the system did not say what is in use');
}
