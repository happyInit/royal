// Pictures of the Iris window with a stand-in claude (no real agent, no network).
//   node tools/iris-shot.mjs <folder for the pictures>
// The app runs with a throwaway home whose login shell finds the stand-in
// first (tools/fake-claude.mjs) and a throwaway data folder, and a stand-in
// Slack on this computer (tools/fake-slack.mjs, J-112) that tags Iris once the
// app connects (the check sets it up from the login list).
// At the end, what the app printed is held against tools/iris-shot.lines
// (tools/smoke-lines.mjs): a false, a line missing or a line not in the list
// fails the check. A new scene adds its lines and pictures to the list.
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { writeFakeClaude } from './fake-claude.mjs';
import { fakeSlack } from './fake-slack.mjs';
import { compare, report } from './smoke-lines.mjs';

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
// Claude Code's temp folder for the stand-in, where a watch's output goes (12-24).
const cctmp = join(root, 'cctmp');
mkdirSync(cctmp, { recursive: true });
writeFileSync(join(home, '.zshrc'), `export PATH="${bin}:$PATH"\nexport CLAUDE_CODE_TMPDIR="${cctmp}"\n`);
writeFakeClaude(bin, rec);
// A stand-in tool with a sign-in of its own (J-148): who is in by a file. It
// reads that first and then takes a moment; beta's sign-in takes longer, so of
// two started together one ends while the list is being read for the other.
const signed = join(root, 'signed');
mkdirSync(signed);
writeFileSync(
  join(bin, 'signer'),
  `#!/bin/bash
case "$1" in
  whoami) [ -f '${signed}/'"$2" ]; said=$?; sleep 0.6; exit $said ;;
  login) echo "signing $2 in"; [ "$2" = beta ] && sleep 0.5; sleep 0.5; touch '${signed}/'"$2" ;;
  slow) echo "waiting for the browser for $2"; sleep 4; touch '${signed}/'"$2" ;;
  slower) echo "waiting longer for the browser for $2"; sleep 6; touch '${signed}/'"$2" ;;
  refused) echo "the page said no to $2"; exit 1 ;;
  refused-late) sleep 2; echo "the page said no to $2 in the end"; exit 1 ;;
esac
`,
  { mode: 0o755 },
);
// A program that serves a tool and has commands of its own (J-166): Royal finds them in its help.
writeFileSync(
  join(bin, 'acme'),
  `#!/bin/bash
case "$1" in
  --help) printf 'Usage: acme <command>\\n\\n  login    Sign in\\n  whoami   Who is signed in\\n  mcp      Serve\\n' ;;
  whoami) [ -f '${signed}/acme' ] ;;
  login) echo "acme opens its page"; sleep 1; touch '${signed}/acme' ;;
esac
`,
  { mode: 0o755 },
);
// A stand-in gh for one scene of it (gh-on): its answer takes longer than its
// sign-in, which so ends while the list is being read.
writeFileSync(
  join(bin, 'gh'),
  `#!/bin/bash
[ -f '${signed}/gh-on' ] || exit 1
case "$1 $2" in
  "auth status") [ -f '${signed}/gh' ]; said=$?; sleep 2
    if [ $said = 0 ]; then echo '  ✓ Logged in to github.com account octo (keyring)'; else echo '  X Failed to log in to github.com account octo (keyring)'; exit 1; fi ;;
  "auth login") sleep 1.2; touch '${signed}/gh' ;;
esac
`,
  { mode: 0o755 },
);
// The stand-in Slack: made-up tokens (of pieces, so the leak scan finds none
// here) and a made-up thread; one tag a moment after the first connection.
const slackApp = ['xa', `pp-1-A0SHOT-${Date.now()}-notarealtoken`].join('');
const slackBot = ['xo', `xb-0000-2222-notarealbottoken${Date.now()}`].join('');
let tagged = false;
const slack = fakeSlack({
  appToken: slackApp,
  botToken: slackBot,
  botUser: 'UBOT001',
  onConnection: () => {
    if (tagged) return;
    tagged = true;
    setTimeout(() => slack.mention({ user: 'UME0001', channel: 'CHELP01', ts: '1766480000.000400', thread_ts: '1766480000.000100', text: '<@UBOT001> 이 이슈 확인해줘' }), 1500);
  },
});
// An app that may read public channels and their names, not private ones.
slack.s.scopes = ['app_mentions:read', 'channels:history', 'channels:read'];
slack.s.channels = { CHELP01: { name: 'help' } };
slack.thread('CHELP01', [
  { ts: '1766480000.000100', user: 'UOTHER1', text: '배포가 멈췄어요. <https://example.invalid/run/1|실행 기록> 참고' },
  { ts: '1766480000.000200', user: 'UOTHER2', text: '저도 같은 증상입니다', files: [{ name: 'deploy.log' }] },
  { ts: '1766480000.000400', user: 'UME0001', text: '<@UBOT001> 이 이슈 확인해줘' },
]);
const slackApi = await slack.start();
// ROYAL_APP=<a packaged app's executable>: the same check on a release candidate
// (tools/release-mac.sh) instead of the work tree.
const shot = `--smoke-shot=${join(out, 'royal.png')}`;
const p = spawn(process.env.ROYAL_APP || electron, process.env.ROYAL_APP ? [shot] : ['.', shot], { env: { ...process.env, HOME: home, ROYAL_TAIL_MS: '500', ROYAL_CLEAN_AFTER_MS: '500', ROYAL_SCHEDULE_LOOK_MS: '500', ROYAL_SMOKE_DATA: data, ROYAL_SMOKE_REC: rec, ROYAL_SMOKE_IRIS: work, ROYAL_SMOKE_TOOL: signed, ROYAL_SLACK_API: slackApi, ROYAL_SMOKE_SLACK: JSON.stringify({ app: slackApp, bot: slackBot, user: 'UME0001', channel: 'CHELP01' }) }, stdio: ['ignore', 'pipe', 'inherit'] });
// Whole lines only: a line the pipe hands over in two pieces is kept until
// its end comes.
const printed = [];
let piece = '';
const take = (line) => {
  if (!line.startsWith('smoke')) return;
  console.log(line);
  printed.push(line);
};
p.stdout.on('data', (d) => {
  const lines = (piece + String(d)).split('\n');
  piece = lines.pop() ?? '';
  for (const line of lines) take(line);
});
p.on('exit', (code) => {
  take(piece);
  // K-84: the commands the check left running in shell tabs (sleep 31 · 32) end
  // with the app. Its core closes the terminals as it goes, a moment after.
  setTimeout(() => {
    let left = '';
    try {
      left = execFileSync('/usr/bin/pgrep', ['-f', '^sleep 3[12]$']).toString().trim();
    } catch {
      // pgrep found none.
    }
    take(`smoke: no command left running after the app quit=${left === ''}`);
    const r = compare(printed);
    console.log(report(r));
    slack.close();
    rmSync(root, { recursive: true, force: true });
    process.exitCode = code ?? 1;
    if (left || !r.ok) process.exitCode = 1;
  }, 1500);
});
