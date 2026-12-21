#!/usr/bin/env node
// Blocks commits and pushes that contain words from a private list.
//
// The list lives outside this repository. Point to it once per clone:
//   git config core.hooksPath .githooks
//   git config royal.scanList /path/to/private-list.txt
// List format: one entry per line. "# ..." is a comment. "re:<pattern>" is a
// case-insensitive regular expression; any other line is a case-insensitive
// literal. A few common secret patterns are always checked.
//
// Modes:
//   --staged          staged files, their paths and the author identity (pre-commit)
//   --message <file>  the commit message (commit-msg)
//   --push            every commit about to be pushed (pre-push, reads stdin)
//   --tree            every tracked and untracked, not ignored file in the work tree
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const BUILT_IN = [
  ['AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
];
const ZERO = /^0+$/;

function git(args, input) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 << 20, input, stdio: ['pipe', 'pipe', 'pipe'] });
}

function fail(message) {
  console.error(`leak-scan: ${message}`);
  process.exit(1);
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function loadRules() {
  let listPath = process.env.ROYAL_SCAN_LIST;
  if (!listPath) {
    try {
      listPath = git(['config', '--get', 'royal.scanList']).trim();
    } catch {
      listPath = '';
    }
  }
  if (!listPath) fail('no scan list. Set one with: git config royal.scanList <file>');
  let text;
  try {
    text = readFileSync(listPath, 'utf8');
  } catch (e) {
    fail(`cannot read the scan list (${e.message})`);
  }
  const rules = BUILT_IN.map(([name, re]) => ({ name, re }));
  let count = 0;
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    count++;
    const source = line.startsWith('re:') ? line.slice(3) : escapeRe(line);
    try {
      rules.push({ name: `list line ${i + 1}`, re: new RegExp(source, 'i') });
    } catch (e) {
      fail(`bad pattern on list line ${i + 1}: ${e.message}`);
    }
  });
  if (count === 0) fail('the scan list has no entries');
  return rules;
}

const rules = loadRules();
const findings = [];

function scan(where, text) {
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    for (const rule of rules) {
      const m = rule.re.exec(line);
      if (m) findings.push(`${where}:${i + 1}  ${rule.name}  "${m[0]}"`);
    }
  });
}

function showBlob(spec) {
  // Binary files are scanned as text too; literals still match.
  return execFileSync('git', ['cat-file', '-p', spec], { maxBuffer: 256 << 20 }).toString('utf8');
}

const args = process.argv.slice(2);
const mode = args[0];

if (mode === '--staged') {
  const files = git(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']).split('\0').filter(Boolean);
  for (const f of files) {
    scan(`path ${f}`, f);
    scan(f, showBlob(`:${f}`));
  }
  for (const v of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    try {
      scan(v, git(['var', v]));
    } catch {
      // No identity yet; git itself will stop the commit.
    }
  }
} else if (mode === '--message') {
  const file = args[1] ?? fail('--message needs a file');
  const text = readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => !l.startsWith('#')).join('\n');
  scan('commit message', text);
} else if (mode === '--push') {
  const input = readFileSync(0, 'utf8');
  for (const line of input.split(/\r?\n/).filter(Boolean)) {
    const [, localOid, , remoteOid] = line.split(' ');
    if (!localOid || ZERO.test(localOid)) continue;
    const range = remoteOid && !ZERO.test(remoteOid) ? [`${remoteOid}..${localOid}`] : [localOid, '--not', '--remotes'];
    const commits = git(['rev-list', ...range]).split('\n').filter(Boolean);
    for (const c of commits) {
      scan(`commit ${c.slice(0, 10)}`, git(['show', '--no-color', '--no-ext-diff', '--text', '--format=%an <%ae>%n%cn <%ce>%n%B', c]));
    }
  }
} else if (mode === '--tree') {
  const files = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);
  for (const f of files) {
    scan(`path ${f}`, f);
    try {
      scan(f, readFileSync(f).toString('utf8'));
    } catch {
      // Deleted in the work tree.
    }
  }
} else {
  fail('usage: leak-scan.mjs --staged | --message <file> | --push | --tree');
}

if (findings.length) {
  console.error(`leak-scan: blocked, ${findings.length} finding(s):`);
  for (const f of findings.slice(0, 50)) console.error(`  ${f}`);
  if (findings.length > 50) console.error(`  ... and ${findings.length - 50} more`);
  process.exit(1);
}
console.error(`leak-scan: ok (${mode})`);
