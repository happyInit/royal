// Pictures of the SSOT window: what was read folded in one line, and the
// deploy links of a repo (J-55 · J-60), with a stand-in claude that describes
// the repos (no real agent, no network).
//   node tools/links-shot.mjs <folder for the pictures>
// Three example repos: shop and shop-api (code) and deploys (deploy documents).
// shop-web runs shop's image and shop-api-worker runs shop-api's image (both
// linked by the document); shop-admin only has shop in its name (not linked).
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { writeFakeClaude } from './fake-claude.mjs';

const require = createRequire(import.meta.url);
const electron = require('electron');
const out = resolve(process.argv[2] ?? 'links-shots');
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), 'royal-linksshot-'));
const home = join(root, 'home');
const bin = join(root, 'bin');
const data = join(root, 'data');
const repos = join(root, 'repos');
const rec = join(root, 'rec');
for (const d of [home, bin, data, repos, rec]) mkdirSync(d, { recursive: true });
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
writeFakeClaude(bin, rec);

const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'ignore', env: { ...process.env, HOME: home, GIT_CONFIG_NOSYSTEM: '1' } });
const repo = (name, files) => {
  const d = join(repos, name);
  for (const [f, body] of Object.entries(files)) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), body);
  }
  git(d, 'init', '-q', '-b', 'main');
  git(d, 'add', '-A');
  git(d, '-c', 'user.email=check@example.invalid', '-c', 'user.name=check', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first');
};
const deploy = (name, image) => `apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: ${name}\nspec:\n  template:\n    spec:\n      containers:\n        - name: app\n          image: ${image}\n`;
repo('shop', { 'README.md': '# shop\n' });
repo('shop-api', { 'README.md': '# shop-api\n' });
repo('deploys', {
  'apps/web.yaml': deploy('shop-web', 'registry.example.invalid/team/shop:1.0'),
  'apps/admin.yaml': deploy('shop-admin', 'busybox:1'),
  'apps/worker.yaml': deploy('shop-api-worker', 'registry.example.invalid/team/shop-api:2.0'),
});

const p = spawn(electron, ['.', `--smoke-shot=${join(out, 'royal.png')}`], { env: { ...process.env, HOME: home, ROYAL_SMOKE_DATA: data, ROYAL_SMOKE_LINKS: repos, ROYAL_MAP_WORK: 'off' }, stdio: ['ignore', 'pipe', 'inherit'] });
p.stdout.on('data', (d) => {
  for (const line of String(d).split('\n')) if (line.startsWith('smoke')) console.log(line);
});
p.on('exit', (code) => {
  rmSync(root, { recursive: true, force: true });
  process.exitCode = code ?? 1;
});
