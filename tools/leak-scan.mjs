#!/usr/bin/env node
// Blocks commits and pushes that contain words from a private list.
//
// The list lives outside this repository. Point to it once per clone:
//   git config core.hooksPath .githooks
//   git config royal.scanList /path/to/private-list.txt
// List format: one entry per line. "# ..." is a comment. "re:<pattern>" is a
// case-insensitive regular expression; any other line is a case-insensitive
// literal. A few common secret patterns are always checked.
// A list made from the Royal map (tools/scan-list.mjs, a few thousand rules) is
// read the same way. Each rule's text gives a piece every match of it must hold
// ('internal' for ledger[-_.]?internal); all the pieces are looked for in one
// pass over a line (Aho-Corasick), and only the rules whose piece is there are
// tried on it, with the rules that give no piece. The findings are the same as
// trying every rule on every line (tools/leak-scan-check.mjs compares them).
//
// Modes:
//   --staged          staged files, their paths and the author identity (pre-commit)
//   --message <file>  the commit message (commit-msg)
//   --push            every commit about to be pushed (pre-push, reads stdin)
//   --tree            every tracked and untracked, not ignored file in the work tree
//   --dir <folder>    every file under a folder that is no repository, such as a
//                     packaged app (tools/release-mac.sh), binary files too; also
//                     this computer's home folder and user name in a path, which a
//                     build step can leave behind
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';

const BUILT_IN = [
  ['AWS access key id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['GitHub fine-grained token', /\bgithub_pat_[A-Za-z0-9_]{40,}\b/],
  ['Slack token', /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/],
  // An app-level token (Socket Mode, J-112): xapp-<n>-…, which the rule above misses.
  ['Slack app-level token', /\bxapp-\d-[A-Za-z0-9-]{10,}\b/],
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
  const list = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const source = line.startsWith('re:') ? line.slice(3) : escapeRe(line);
    try {
      list.push({ name: `list line ${i + 1}`, re: new RegExp(source, 'i'), source });
    } catch (e) {
      fail(`bad pattern on list line ${i + 1}: ${e.message}`);
    }
  });
  if (list.length === 0) fail('the scan list has no entries');
  return list;
}

// The piece of plain text every match of a case-insensitive pattern holds,
// lowercase: the longest run of plain characters, leaving out what is optional
// (? * {0,}), a class, an escape such as \d and a lookaround at either end.
// null when there is no run of 3 or more, or the pattern has a group or an
// alternative this reading does not follow: such a rule is tried on every line.
function mustHold(source) {
  const s = source.replace(/^\(\?<[!=](?:\[(?:\\.|[^\]])*\]|\\.|[^()[\]\\])*\)/, '').replace(/\(\?[!=](?:\[(?:\\.|[^\]])*\]|\\.|[^()[\]\\])*\)$/, '');
  if (/[()|]/.test(s.replace(/\\./g, '').replace(/\[(?:\\.|[^\]])*\]/g, ''))) return null;
  const runs = [];
  let run = '';
  const cut = () => {
    if (run) runs.push(run);
    run = '';
  };
  for (let i = 0; i < s.length; i++) {
    let atom = null; // a plain character, or null for anything else
    let end = i;
    const c = s[i];
    if (c === '\\') {
      const n = s[i + 1];
      if (n === undefined) return null;
      end = i + 1;
      atom = /[A-Za-z0-9]/.test(n) ? null : n;
    } else if (c === '[') {
      let j = i + 1;
      while (j < s.length && s[j] !== ']') j += s[j] === '\\' ? 2 : 1;
      if (j >= s.length) return null;
      end = j;
    } else if ('?*+{'.includes(c)) {
      return null; // a quantifier this reading did not place
    } else if (!'.^$'.includes(c)) {
      atom = c;
    }
    const q = s[end + 1];
    let optional = q === '?' || q === '*';
    let more = q === '+';
    let skip = optional || more ? 1 : 0;
    if (q === '{') {
      const m = /^\{(\d+)(,\d*)?\}/.exec(s.slice(end + 1));
      if (!m) return null;
      optional = Number(m[1]) === 0;
      more = !optional;
      skip = m[0].length;
    }
    if (skip && s[end + 1 + skip] === '?') skip++; // lazy
    if (atom === null || optional) cut();
    else {
      run += atom;
      if (more) cut();
    }
    i = end + skip;
  }
  cut();
  const best = runs.sort((a, b) => b.length - a.length)[0] ?? '';
  return best.length >= 3 ? best.toLowerCase() : null;
}

// Many pieces of text looked for in one pass (Aho-Corasick): the ids of those in a text.
function automaton(words) {
  const next = [new Map()];
  const fail = [0];
  const out = [[]];
  words.forEach((w, id) => {
    let st = 0;
    for (let k = 0; k < w.length; k++) {
      const c = w.charCodeAt(k);
      let t = next[st].get(c);
      if (t === undefined) {
        t = next.length;
        next.push(new Map());
        fail.push(0);
        out.push([]);
        next[st].set(c, t);
      }
      st = t;
    }
    out[st].push(id);
  });
  const queue = [...next[0].values()];
  for (let h = 0; h < queue.length; h++) {
    const st = queue[h];
    for (const [c, t] of next[st]) {
      let f = fail[st];
      while (f && !next[f].has(c)) f = fail[f];
      const g = next[f].get(c);
      fail[t] = g !== undefined && g !== t ? g : 0;
      if (out[fail[t]].length) out[t] = out[t].concat(out[fail[t]]);
      queue.push(t);
    }
  }
  return (text) => {
    const found = new Set();
    let st = 0;
    for (let k = 0; k < text.length; k++) {
      const c = text.charCodeAt(k);
      while (st && !next[st].has(c)) st = fail[st];
      st = next[st].get(c) ?? 0;
      for (const id of out[st]) found.add(id);
    }
    return found;
  };
}

const args = process.argv.slice(2);
const mode = args[0];
// --dir: what this computer is called in its own paths (read here, never written down).
const home = homedir();
const HERE =
  mode === '--dir' && home
    ? [
        // The whole folder name: '/Users/ab' is not found in '/Users/abc/…' (someone else's).
        ["this computer's home folder", new RegExp(`${escapeRe(home)}(?![A-Za-z0-9_.-])`)],
        ["this computer's user name in a path", new RegExp(`[\\\\/](?:Users|home)[\\\\/]${escapeRe(basename(home))}(?:[\\\\/]|$)`, 'i')],
      ]
    : [];
const list = loadRules();
// Every rule, in the order the findings name them: the built-in ones (they are
// case-sensitive and give no piece), then the list.
const rules = [...[...BUILT_IN, ...HERE].map(([name, re]) => ({ name, re, piece: null })), ...list.map((r) => ({ ...r, piece: mustHold(r.source) }))];
// ROYAL_SCAN_ONE_BY_ONE=1: every rule on every line, the way it was before (tools/leak-scan-check.mjs compares the two).
const byPiece = process.env.ROYAL_SCAN_ONE_BY_ONE ? [] : rules.filter((r) => r.piece);
const pieceOf = new Set(byPiece);
const always = rules.filter((r) => !pieceOf.has(r));
const look = byPiece.length ? automaton(byPiece.map((r) => r.piece)) : null;
const findings = [];

function scan(where, text) {
  const lines = text.split(/\r?\n/);
  lines.forEach((line, i) => {
    let tried = always;
    if (look) {
      const ids = look(line.toLowerCase());
      if (ids.size) {
        const more = new Set([...ids].map((id) => byPiece[id]));
        tried = rules.filter((r) => !pieceOf.has(r) || more.has(r));
      }
    }
    for (const rule of tried) {
      const m = rule.re.exec(line);
      if (m) findings.push(`${where}:${i + 1}  ${rule.name}  "${m[0]}"`);
    }
  });
}

function showBlob(spec) {
  // Binary files are scanned as text too; literals still match.
  return execFileSync('git', ['cat-file', '-p', spec], { maxBuffer: 256 << 20 }).toString('utf8');
}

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
} else if (mode === '--dir') {
  const root = args[1] ?? fail('--dir needs a folder');
  let files = 0;
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const f = join(dir, name);
      const st = lstatSync(f);
      // A link points at a file seen in its own place (an app's Frameworks/Versions/Current).
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(f);
      else if (st.isFile()) {
        const rel = relative(root, f);
        scan(`path ${rel}`, rel);
        scan(rel, readFileSync(f).toString('utf8'));
        files++;
      }
    }
  };
  walk(root);
  console.error(`leak-scan: ${files} files under ${basename(root)}`);
} else {
  fail('usage: leak-scan.mjs --staged | --message <file> | --push | --tree | --dir <folder>');
}

if (findings.length) {
  console.error(`leak-scan: blocked, ${findings.length} finding(s):`);
  // ROYAL_SCAN_ALL=1: every finding, for a log to count from (tools/release-mac.sh).
  const shown = process.env.ROYAL_SCAN_ALL ? findings : findings.slice(0, 50);
  for (const f of shown) console.error(`  ${f}`);
  if (findings.length > shown.length) console.error(`  ... and ${findings.length - shown.length} more`);
  process.exit(1);
}
console.error(`leak-scan: ok (${mode})`);
