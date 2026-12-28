// What a board leaves behind when it has ended (J-119, J-137; 12-26 user via
// planning: "끝날 때 정리를 미리 먼저 만드는게 좋을거같아. 작업이 완전히 완료된
// 부분에서는"): from its own folder Royal deletes only what it has seen can be
// had again, and all else stays where it is. Not sure of a thing: it stays.
//
// Two kinds go:
// - what can be installed or downloaded again (clean-packs.ts);
// - copies of repositories with nothing in them that is not elsewhere too
//   (clean-copies.ts). git removes a worktree by the same rule ("Only clean
//   worktrees (no untracked files and no modification in tracked files) can be
//   removed", git-scm.com/docs/git-worktree); here its commits are asked for
//   from its remote besides.
// Scripts, results and sources unpacked without git are not told from what
// cannot be had again, so they stay, at the paths a record may name.
//
// A third goes without a look at what it is: the folder for trials, whole but
// for what one outside it leans on (clean-trial.ts).
//
// An earlier plan looked for names that may hold something (.env, *.bak) and
// kept the whole folder when it found one: tried on a real board, nearly all
// were in sources unpacked for a trial, and nothing would ever have gone.
//
// It runs as a program of its own (cleaner.ts): a folder may hold millions of
// files, and the app goes on meanwhile.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { type Answer, ask, each, entries, git, isDir, LONG, real, within } from './clean-ask';
import { asker, askRemotes, bare, type Copy, find, FINDER, judge, settle } from './clean-copies';
import { type Pack, touched } from './clean-packs';
import { ASIDE, type Cleaned, type FolderMark, GONE, MARK, NOT_YET, TRIAL_GONE } from './clean-said';
import { clearTrial, freeAt, type Hands, keptIn, openUp, type Trial, trialAt } from './clean-trial';
import { inUse } from './clean-use';

// ---- The run

// Neither goes into a disk that is mounted in the folder.
const size = async (p: string): Promise<number> => (Number((await ask('du', ['-skx', p], { wait: LONG })).out.split('\t')[0]) || 0) * 1024;
const RM = process.platform === 'darwin' ? ['-rfx'] : ['-rf', '--one-file-system'];

// Lets its folders be written to. Files stay as they are: one may be the same file as another outside (a hard link).
const open = (dir: string): Promise<Answer> => ask('find', [dir, '-xdev', '-type', 'd', '!', '-perm', '-700', '-exec', 'chmod', 'u+rwx', '{}', ';'], { wait: LONG });

// Deletes a folder whole, and says whether it is gone.
async function wipe(dir: string): Promise<boolean> {
  const rm = (): Promise<Answer> => ask('rm', [...RM, dir], { wait: 12 * LONG });
  if ((await rm()).code !== 0) {
    await open(dir);
    await rm();
  }
  return !fs.existsSync(dir);
}

// Whether nothing is in a board's folder but Royal's mark and folders with nothing in them.
const royals = (e: fs.Dirent): boolean => e.isFile() && (e.name === MARK || e.name === FINDER);
const hollow = (dir: string, top = true): boolean => entries(dir).every((e) => (e.isDirectory() ? hollow(path.join(dir, e.name), false) : top && royals(e)));
// Takes such a folder away, the mark last. Whatever else is in it after all stays, and all above it.
function raze(dir: string): boolean {
  const list = entries(dir);
  if (!list.every((e) => (e.isDirectory() ? raze(path.join(dir, e.name)) : royals(e)))) return false;
  try {
    for (const e of list) if (!e.isDirectory()) fs.rmSync(path.join(dir, e.name));
    fs.rmdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

// Whether a folder is the one the mark says: a real folder, not a link, with Royal's mark in it.
function ours(dir: string, mark: FolderMark | null): boolean {
  try {
    if (!path.isAbsolute(dir) || !isDir(dir)) return false;
    const m = JSON.parse(fs.readFileSync(path.join(dir, MARK), 'utf8')) as Partial<FolderMark>;
    return mark ? m.royal === mark.royal && m.board === mark.board && m.opened === mark.opened : typeof m.royal === 'string';
  } catch {
    return false;
  }
}

// ---- Set aside first, deleted after

// What is to go is first set aside, by name only on the same disk: whole or not
// at all. There nobody comes to it any more, so it is looked at a last time
// there, and what was seen is what goes. A link beside it says where it stood:
// until it has been looked at it can go back, and does when it is in use or no
// longer the same, or when the run ends before that. Cut off by force, the next
// run puts it back (all that is set aside then) and starts over.
const from = (at: string): string => `${at}.from`;
const there = (p: string): boolean => !!fs.lstatSync(p, { throwIfNoEntry: false });
// A folder no one may write to cannot be moved: it is opened for that moment.
function move(p: string, to: string): void {
  const s = fs.lstatSync(p);
  const shut = s.isDirectory() && !(s.mode & 0o200);
  if (shut) fs.chmodSync(p, (s.mode & 0o7777) | 0o200);
  try {
    fs.renameSync(p, to);
  } finally {
    if (shut) fs.chmodSync(there(p) ? p : to, s.mode & 0o7777);
  }
}
function back(at: string): void {
  if (there(at)) {
    let to = path.resolve(path.dirname(at), fs.readlinkSync(from(at)));
    fs.mkdirSync(path.dirname(to), { recursive: true });
    // Something else has come to stand there: beside it.
    while (there(to)) to += '~';
    move(at, to);
  }
  fs.rmSync(from(at));
}
// What was set aside last goes back first: one may have stood in it.
const lastFirst = (a: string, b: string): number => parseInt(path.basename(b), 10) - parseInt(path.basename(a), 10);
function allBack(root: string): void {
  const dir = path.join(root, ASIDE);
  const links = isDir(dir) ? entries(dir).filter((e) => e.isSymbolicLink() && e.name.endsWith('.from')) : [];
  for (const name of links.map((e) => e.name.slice(0, -'.from'.length)).sort(lastFirst)) {
    try {
      back(path.join(dir, name));
    } catch {
      // It stays there with its link; the next run tries again.
    }
  }
  drop(dir);
}
// Takes a folder away if nothing is in it.
function drop(dir: string): boolean {
  try {
    fs.rmdirSync(dir);
    return true;
  } catch {
    return false;
  }
}

// How long what was seen in use may be gone by: before a thing is set aside, and for a worktree, which git removes where it stands.
const FRESH = 15_000;
const NOW = 1000;

// Cleans the folder of a board that has ended. dry: only says how many would go
// and what would stay (nothing moved, deleted or measured). desk: a folder
// elsewhere for what it needs meanwhile. list: a file that gets a line for each
// copy as it goes: its path, who has it all, the commits it stood at. trial:
// the folder for trials, when Royal made one.
export async function clean(dir: string, o: { mark: FolderMark | null; desk: string; dry?: boolean; list?: string; trial?: Trial | null }): Promise<Cleaned> {
  const out: Cleaned = { ...NOT_YET, left: [], state: 'done', at: new Date().toISOString() };
  if (!ours(dir, o.mark)) throw new Error('not the board folder of this mark');
  const root = real(dir);

  let seen = { at: 0, paths: Promise.resolve<string[]>([]) };
  const look = (): Promise<string[]> => (seen = { at: Date.now(), paths: inUse(dir, root) }).paths;
  const busy = async (p: string, age = FRESH): Promise<boolean> => (await (Date.now() - seen.at > age ? look() : seen.paths)).some((x) => within(x, p));

  const [aside, gone] = [path.join(root, ASIDE), path.join(root, GONE)];
  // What is in gone goes, whatever run put it there. First after the packages:
  // a full disk has room again before a line is written of a copy.
  const empty = async (): Promise<void> => {
    if (!there(gone)) return;
    out.bytes += await size(gone);
    if (!(await wipe(gone))) out.again = true;
  };
  if (!o.dry) {
    process.on('exit', () => allBack(root));
    allBack(root);
  }
  // Not known what is in use: nothing goes.
  await look();
  const parents = new Set<string>();
  let n = 0;
  const spot = (dir: string): string => {
    fs.mkdirSync(dir, { mode: 0o700, recursive: true });
    if (!isDir(dir)) throw new Error('no place to put aside what goes');
    while (there(path.join(dir, String(n))) || there(from(path.join(dir, String(n))))) n++;
    return path.join(dir, String(n++));
  };
  const setAside = (p: string): string | null => {
    const at = spot(aside);
    try {
      fs.symlinkSync(path.join('..', path.relative(root, p)), from(at));
      move(p, at);
      return at;
    } catch {
      fs.rmSync(from(at), { force: true });
      return null;
    }
  };
  // The last look, at all that was set aside together. of: where nobody may be. Says which went.
  const lastLook = async <T extends { at: string; of: string }>(things: T[], same: (t: T) => Promise<boolean>, goes: (t: T) => void): Promise<void> => {
    const used = things.length ? await look() : [];
    const stays: string[] = [];
    await each(things, async (t) => {
      const p = path.resolve(aside, fs.readlinkSync(from(t.at)));
      if (used.some((x) => within(x, t.at) || within(x, t.of)) || !(await same(t))) return void stays.push(t.at);
      goes(t);
      move(t.at, spot(gone));
      fs.rmSync(from(t.at));
      parents.add(path.dirname(p));
    });
    for (const at of stays.sort(lastFirst)) back(at);
  };

  // The folder for trials, before all else. While something in it is in use all
  // waits, not that folder alone: what stands outside may be what it works on.
  const has = asker(o.desk);
  const trial = o.trial ? trialAt(root, o.trial.name) : null;
  const inTrial = (p: string): boolean => !!trial && within(p, trial);
  const parting = path.join(root, TRIAL_GONE);
  const where: string[] = [];
  const hands: Hands = {
    busy: (p) => busy(p, NOW),
    // (On a disk without any room a name cannot be moved: it goes where it stands.)
    take: (p) => {
      try {
        move(p, spot(parting));
      } catch {
        where.push(p);
      }
    },
    empty: async () => {
      let all = true;
      for (const p of [...where.splice(0), parting]) if (there(p) && !(await wipe(p))) all = false;
      return all;
    },
    desk: o.desk,
  };
  let stay: Cleaned['left'] = [];
  const lost = new Map<string, string>();
  const clearIt = async (): Promise<NonNullable<Cleaned['trial']>['why'] | null> => {
    const before = freeAt(root);
    let r: Awaited<ReturnType<typeof clearTrial>>;
    try {
      r = await clearTrial(trial!, root, o.trial!, has, hands, o.list);
    } catch (e) {
      // Something was not thought of, or did not answer. Nothing goes then: what is in there may lean on what stands beside it.
      out.error = `the folder for trials: ${(e as Error).message.slice(0, 200)}`;
      return 'error';
    }
    for (const [name, why] of r.lost) lost.set(name, why);
    if (r.waits) return r.waits;
    stay = r.left;
    out.trial = { state: 'gone', free: [out.trial?.free?.[0] ?? before, freeAt(root)], ...(r.whole ? {} : { stuck: true }), ...(r.stays ? { stays: r.stays } : {}) };
    return null;
  };
  if (o.trial && !o.dry) {
    // An earlier run was cut off as it deleted it.
    if (there(parting)) out.trial = { state: 'gone', ...((await hands.empty()) ? {} : { stuck: true }) };
    if (trial) openUp(trial);
    const why = trial && entries(trial).length ? await clearIt() : null;
    if (why) return { ...out, again: true, trial: { state: 'busy', why, ...keptIn(o.trial.keep, lost) } };
  }

  // Packages, each as soon as it is looked at. One is in use when anything in
  // its project is: a program reads its packages and closes them, or reads them later.
  const packs: { p: Pack; at: string; of: string; stays?: string[] | null }[] = [];
  const parts: Pack[] = [];
  let found = 0;
  const take = async (p: Pack): Promise<void> => {
    const of = path.dirname(p.dir);
    if (await busy(of)) return;
    const at = o.dry ? '' : setAside(p.dir);
    if (at) packs.push({ p, at, of });
    else if (o.dry) out.packages++;
  };
  // git may name a folder twice: in one it does not know, and as one it ignores.
  const met = new Set<string>();
  const first = (dir: string): boolean => !met.has(dir) && !!met.add(dir);
  // Where a part stays, that part is looked at first where it stands: a repository may be in it.
  const later = async (p: Pack): Promise<void> => {
    if (inTrial(p.dir) || !first(p.dir)) return;
    found++;
    if (p.part && !o.dry) parts.push(p);
    else await take(p);
  };
  // What is found inside a copy, in folders its git does not keep, is looked at in the next round.
  const copies: Copy[] = [];
  for (let next = await find(root, root, later, trial && path.basename(trial)); next.repos.length || next.bare.length; ) {
    const more = { repos: [] as string[], bare: [] as string[] };
    // (The board's folder may be a repository itself, and tell of what is in the one for trials.)
    await each(next.bare.filter((d) => !inTrial(d) && first(d)), async (d) => void copies.push(await bare(d)));
    await each(next.repos.filter((d) => !inTrial(d) && first(d)), async (d) => {
      const c = await judge(d, root, more, trial);
      copies.push(c);
      for (const p of c.packs) await later(p);
    });
    next = more;
  }
  for (const p of parts) await take(p);
  await lastLook(
    packs,
    async (t) => !!(t.stays = await touched({ ...t.p, dir: t.at })),
    (t) => {
      // What is not as it was installed stands where it stood.
      for (const x of t.stays ?? []) {
        fs.mkdirSync(path.dirname(path.join(t.p.dir, x)), { recursive: true });
        move(path.join(t.at, x), path.join(t.p.dir, x));
      }
      out.packages++;
    },
  );
  await empty();
  if (out.packages < found) out.again = true;

  settle(copies);
  await askRemotes(copies.filter((c) => !c.why), has);
  for (const c of copies) if (!c.why && (await busy(c.dir))) c.why = 'busy';
  settle(copies);

  const inside = (p: string): string => path.relative(root, p) || '.';
  // Someone may have worked in it, while the others were looked at and asked about.
  const same = async (c: Copy, at: string): Promise<boolean> => {
    const [now, asked] = [await judge(at, root, { repos: [], bare: [] }, trial), new Set(c.names)];
    // (Its worktrees have gone by then: one it has was made since.)
    return !now.why && !now.trees.length && now.names.every((x) => asked.has(x));
  };
  const goes = (c: Copy): void => {
    // Written down first: should that fail, it does not go.
    if (o.list) fs.appendFileSync(o.list, `${[inside(c.dir), c.from, c.at].join('\t')}\n`);
    c.gone = true;
  };
  const going = copies.filter((c) => !c.why);
  // Worktrees before the repositories they are of: git takes each away itself, with what it keeps of it there.
  for (const c of o.dry ? [] : going.filter((c) => !c.own)) {
    if (c.why) continue;
    if ((await busy(c.dir, NOW)) || !(await same(c, c.dir))) c.why = 'busy';
    else {
      await open(c.dir);
      await git('/', ['--git-dir', c.git, 'worktree', 'remove', c.dir], { wait: LONG });
      if (there(c.dir)) c.why = 'cannot';
      else goes(c);
      parents.add(path.dirname(c.dir));
    }
    settle(copies);
  }
  // One that borrows before the one it borrows from: should it stay after all, that one does too.
  for (let rest = o.dry ? [] : going.filter((c) => c.own); rest.length; ) {
    const free = rest.filter((c) => !rest.some((x) => x !== c && !x.why && x.leans.some((l) => within(l, c.dir))));
    const now = free.length ? free : rest.slice(0, 1);
    rest = rest.filter((c) => !now.includes(c));
    await look();
    const things: { c: Copy; at: string; of: string }[] = [];
    for (const c of now) {
      if (c.why) continue;
      // Until it is seen to go.
      c.why = 'busy';
      const at = (await busy(c.dir)) ? '' : setAside(c.dir);
      if (at) things.push({ c, at, of: c.dir });
      else if (at === null) c.why = 'cannot';
    }
    await lastLook(things, ({ c, at }) => same(c, at), ({ c }) => (goes(c), (c.why = null)));
    settle(copies);
  }

  const went = going.filter((c) => !c.why);
  out.repos = went.length;
  out.left = copies.filter((c) => c.why).map((c) => ({ path: inside(c.dir), why: c.why! })).sort((a, b) => a.path.localeCompare(b.path));
  out.again ||= copies.some((c) => ['busy', 'cannot', 'silent'].includes(c.why ?? ''));
  if (o.dry) return { ...out, goes: went.map((c) => inside(c.dir)).sort() };

  await empty();
  drop(aside);
  // What only copies that went leaned on goes from the folder for trials too.
  if (trial && out.trial?.stays && out.repos && (await clearIt())) out.again = true;
  if (trial) drop(trial);
  if (o.trial) {
    const kept = keptIn(o.trial.keep, lost);
    if (out.trial || kept.keep) out.trial = { state: 'gone', ...out.trial, ...kept };
    out.left = [...out.left, ...stay].sort((a, b) => a.path.localeCompare(b.path));
    out.again ||= !!out.trial?.stuck;
  }
  // Folders that held nothing else.
  for (let p of parents) while (p !== root && within(p, root) && !(await busy(p)) && drop(p)) p = path.dirname(p);
  if (!(await busy(root)) && hollow(root)) out.gone = raze(root);
  out.rest = out.gone ? 0 : await size(root);
  return out;
}
