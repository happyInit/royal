// Pictures of the Iris window with a stand-in claude (no real agent, no network).
//   node tools/iris-shot.mjs <folder for the pictures>
// The app runs with a throwaway home whose login shell finds the stand-in
// first (tools/fake-claude.mjs) and a throwaway data folder.
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeFakeClaude } from './fake-claude.mjs';

const require = createRequire(import.meta.url);
const electron = require('electron');
const out = resolve(process.argv[2] ?? 'iris-shots');
mkdirSync(out, { recursive: true });
const root = mkdtempSync(join(tmpdir(), 'royal-irisshot-'));
const home = join(root, 'home');
const bin = join(root, 'bin');
const data = join(root, 'data');
const work = join(root, 'work');
const rec = join(root, 'rec');
for (const d of [home, bin, data, work, rec]) mkdirSync(d, { recursive: true });
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\n`);
writeFakeClaude(bin, rec);
// ROYAL_APP=<a packaged app's executable>: the same check on a release candidate
// (tools/release-mac.sh) instead of the work tree.
const shot = `--smoke-shot=${join(out, 'royal.png')}`;
const p = spawn(process.env.ROYAL_APP || electron, process.env.ROYAL_APP ? [shot] : ['.', shot], { env: { ...process.env, HOME: home, ROYAL_SMOKE_DATA: data, ROYAL_SMOKE_IRIS: work }, stdio: ['ignore', 'pipe', 'inherit'] });
p.stdout.on('data', (d) => {
  for (const line of String(d).split('\n')) if (line.startsWith('smoke')) console.log(line);
});
p.on('exit', (code) => {
  // K-84: the commands the check left running in shell tabs (sleep 31 · 32) end
  // with the app. Its core closes the terminals as it goes, a moment after.
  setTimeout(() => {
    let left = '';
    try {
      left = execFileSync('/usr/bin/pgrep', ['-f', '^sleep 3[12]$']).toString().trim();
    } catch {
      // pgrep found none.
    }
    console.log(`smoke: no command left running after the app quit=${left === ''}`);
    rmSync(root, { recursive: true, force: true });
    process.exitCode = code ?? 1;
    if (left) process.exitCode = 1;
  }, 1500);
});
