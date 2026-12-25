// The folder a try reads: the problem's repos at their fixed commits, made as
// the map makes its reading folders (map/prep.ts: secret values blanked, value
// files and an agent's own settings left out), and each repo's commit messages
// as one text file, since a try has no shell to ask git with.
import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { net } from '../ai/net';
import { userEnv } from '../env';
import { prepare, type ItemRow, type PartRow } from '../map/prep';
import { looksRemote } from '../ssot/address';
import type { RepoSource } from '../ssot/repo';
import type { ItemRules } from '../ssot/types';
import type { TextPlace } from '../ssot/written';
import type { ProblemRepo } from './problems';

export const COMMITS_FILE = 'COMMIT-MESSAGES.txt';
// Newest first, those that say something past their first line, up to this many characters.
const COMMITS_MAX = 6_000_000;

function git(dir: string, args: string[], timeout = 600_000): Promise<string> {
  return userEnv().then(
    (env) =>
      new Promise((resolve, reject) => {
        execFile('git', ['-C', dir, ...args], { env, timeout, maxBuffer: 512 << 20, encoding: 'utf8' }, (err, out, stderr) => {
          if (err) reject(new Error(`git ${args[0]}: ${String(stderr).trim().split('\n')[0] || err.message}`));
          else resolve(out);
        });
      }),
  );
}

// Where a repo is read from, with its commit there: the person's own folder as
// it is (nothing in it changes, nothing is fetched into it), or for an address
// a copy with its whole history, kept for the next time.
async function placeOf(r: ProblemRepo, copies: string): Promise<{ dir: string; commit: string }> {
  const whole = (dir: string): Promise<string> => git(dir, ['rev-parse', '--verify', `${r.commit}^{commit}`]).then((s) => s.trim());
  if (!looksRemote(r.from)) {
    if (!path.isAbsolute(r.from) || !fs.statSync(r.from, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`${r.name}: 레포 폴더가 없습니다: ${r.from}`);
    return { dir: r.from, commit: await whole(r.from).catch(() => Promise.reject(new Error(`${r.name}: 그 폴더에 커밋 ${r.commit}이 없습니다`))) };
  }
  const dir = path.join(copies, `${r.name}.git`);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(copies, { recursive: true, mode: 0o700 });
    await git(copies, ['clone', '--quiet', '--bare', r.from, dir]);
  }
  const has = await whole(dir).catch(() => '');
  if (has) return { dir, commit: has };
  await git(dir, ['fetch', '--quiet', r.from, '+refs/heads/*:refs/heads/*']);
  return { dir, commit: await whole(dir).catch(() => Promise.reject(new Error(`${r.name}: 커밋 ${r.commit}을 찾지 못했습니다`))) };
}

// The messages that say something past their first line, each with its commit's
// number and day: what a person would find with git log.
async function commitMessages(dir: string, commit: string): Promise<{ text: string; commits: number }> {
  const out: string[] = [];
  let size = 0;
  for (const rec of (await git(dir, ['log', commit, '--format=%h%x1f%cs%x1f%s%x1f%b%x1e'])).split('\x1e')) {
    const [id, day, subject, body] = rec.replace(/^\n/, '').split('\x1f');
    // Trailers alone (Co-authored-by and the like) say nothing more.
    const said = (body ?? '').split('\n').filter((l) => l.trim() && !/^[A-Z][A-Za-z-]+: /.test(l)).join('\n');
    if (!id || !said.trim()) continue;
    const one = `commit ${id} ${day}\n${subject}\n${said}\n`;
    if (size + one.length > COMMITS_MAX) break;
    size += one.length;
    out.push(one);
  }
  return { text: out.join('\n'), commits: out.length };
}

export interface Prepared {
  repos: { name: string; commit: string; files: number; unread: number; masked: number; commits: number }[];
  // The same repos for map_find's search of the files, at the same commits:
  // the answer is the same another day, and says no more than the folder holds.
  texts: (word: string) => TextPlace[];
}

export async function prepareFolder(dir: string, repos: ProblemRepo[], source: RepoSource, rules: ItemRules, copies: string): Promise<Prepared> {
  const done: Prepared['repos'] = [];
  const texts: { name: string; dir: string; commit: string; parts: ReturnType<TextPlace['parts']> }[] = [];
  for (const r of repos) {
    const at = await placeOf(r, copies);
    const list = await source.list(at.dir, rules, undefined, at.commit);
    // The files the map would hand over (catalog.mapFiles): not those left unread on purpose, links or submodules.
    const give = list.parts.filter((p) => ((p.state === 'parsed' || p.state === 'listed') && !['link', 'submodule'].includes(p.reason ?? '')) || (p.state === 'failed' && ['template', 'YAML error', 'JSON error', 'HCL error'].includes(p.reason ?? '')));
    const files = new Map<string, Buffer>();
    for (let k = 0; k < give.length; k += 400) for (const [f, b] of await source.readFiles(at.dir, give.slice(k, k + 400).map((p) => p.part), at.commit)) files.set(f, b);
    const parts: PartRow[] = list.parts.map((p) => ({ part: p.part, state: p.state, reason: p.reason ?? null, generated: p.generated ? 1 : 0 }));
    const items: ItemRow[] = list.items.map((it, i) => ({ id: i + 1, part: it.part, locator: it.locator, kind: it.kind, name: it.name, generated: it.generated ? 1 : 0, name_only: it.nameOnly ?? null }));
    const f = prepare(path.join(dir, r.name), files, parts, items);
    const said = await commitMessages(at.dir, at.commit);
    const masked = net(said.text);
    fs.writeFileSync(path.join(dir, r.name, COMMITS_FILE), masked.text);
    texts.push({ name: r.name, dir: at.dir, commit: at.commit, parts: give.map((p) => ({ part: p.part, generated: !!p.generated })) });
    done.push({ name: r.name, commit: at.commit, files: f.stats.written, unread: f.stats.unread, masked: f.stats.masked + masked.masked, commits: said.commits });
  }
  return { repos: done, texts: (word) => texts.map((t) => ({ name: t.name, find: (stop) => source.findText(t.dir, word, t.commit, stop), parts: () => t.parts })) };
}
