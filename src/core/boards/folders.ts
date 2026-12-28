// A folder of its own for each board (J-119, 12-25): where the by-products of
// its work go (copies of repositories, test results), so they gather in one
// place a board and stay out of the work folder. The agent gets it as one more
// directory beside the work folder, whose rules and hooks hold as before.
// Royal makes the folder and says where it is; once the board has ended, what
// can be had again goes from it (clean.ts). In it is one more, for what is made
// only to try something out: that one goes whole then (J-160, clean-trial.ts).
//
// The place is a setting ('boards.folder'), ~/.royal/boards until the person
// picks another: a hidden folder of the home folder, outside the work folder
// an editor watches, and not the app's data folder, where large files are not
// recommended (electronjs.org/docs/latest/api/app, userData: "some
// environments may backup this directory to cloud storage").
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { userEnv } from '../env';
import { type FolderMark, MARK } from './clean-said';

const PLACE = 'boards.folder';
const INSTALL = 'royal.install';
// How long git may take to say whether it has a name for the folder.
const GIT_WAIT = 5000;
// Names tried when b<n> is there already and is not this board's.
const NAMES_MAX = 50;
// The folder for trials in it.
const TRIAL = 'trial';

export interface BoardFolder {
  path: string;
  // Whether git has a name and email for a repository in it; null: not known.
  git: boolean | null;
  // The folder in it for trials (null: there is none).
  trial: string | null;
}

// What is in a board's folder for trials: how many things, and those at its top
// by name and when each was made, the oldest first (of more than LEFT_MAX, some).
// Its size is not known: see clean-said.ts.
export interface TrialLeft {
  n: number;
  list: { name: string; made: string }[];
}
const LEFT_MAX = 500;
export function leftIn(trial: string | null): TrialLeft {
  try {
    const names = fs.readdirSync(trial ?? '').filter((name) => name !== '.DS_Store');
    // A copy may bring the dates of what it was made from (cp -p, tar): nothing
    // in the folder is older than the folder.
    const since = fs.lstatSync(trial!).birthtimeMs;
    const list = names.slice(0, LEFT_MAX).map((name) => {
      const s = fs.lstatSync(path.join(trial!, name));
      return { name, made: new Date(s.birthtimeMs >= since ? s.birthtimeMs : s.ctimeMs).toISOString() };
    });
    return { n: names.length, list: list.sort((a, b) => a.made.localeCompare(b.made)) };
  } catch {
    return { n: 0, list: [] };
  }
}

export interface BoardPlace {
  folder: string;
  // Whether the person picked it (else Royal's own).
  picked: boolean;
}

const defaultPlace = (): string => path.join(os.homedir(), '.royal', 'boards');

const within = (dir: string, parent: string): boolean => dir === parent || dir.startsWith(parent.endsWith(path.sep) ? parent : parent + path.sep);

const isFolder = (p: string): boolean => !!fs.lstatSync(p, { throwIfNoEntry: false })?.isDirectory();

const real = (p: string): string => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

export class BoardFolders {
  constructor(
    private readonly db: DatabaseSync,
    private readonly dataDir: string,
  ) {}

  private get(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as unknown as { value: string } | undefined)?.value;
  }

  private set(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  // Which Royal this is (one data folder): two on one computer may share the place.
  private install(): string {
    const kept = this.get(INSTALL);
    if (kept) return kept;
    const id = randomUUID();
    this.set(INSTALL, id);
    return id;
  }

  // ---- Where the folders go

  place(): BoardPlace {
    const kept = this.get(PLACE);
    return kept ? { folder: kept, picked: true } : { folder: defaultPlace(), picked: false };
  }

  // The person picks another place, or goes back to Royal's own (null). It
  // holds for the folders made from then on: a board that has one keeps it.
  setPlace(folder: string | null): BoardPlace {
    if (folder === null) {
      this.db.prepare('DELETE FROM settings WHERE key = ?').run(PLACE);
      return this.place();
    }
    if (!path.isAbsolute(folder)) throw new Error('전체 경로가 아닙니다');
    let dir: string;
    try {
      dir = fs.realpathSync(folder);
      if (!fs.statSync(dir).isDirectory()) throw new Error('not a folder');
    } catch {
      throw new Error('그 폴더를 찾을 수 없습니다');
    }
    if (dir === path.parse(dir).root || dir === real(os.homedir())) throw new Error('판 폴더만 모을 폴더를 따로 골라 주세요');
    const work = this.get('workFolder');
    if (work && within(dir, real(work))) throw new Error('작업 폴더 안에는 둘 수 없습니다. 레포 복사본이 작업 폴더에 섞입니다');
    if (within(dir, real(this.dataDir))) throw new Error('Royal 자료 폴더 안에는 둘 수 없습니다');
    try {
      fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK);
    } catch {
      throw new Error('그 폴더에 쓸 수 없습니다');
    }
    this.set(PLACE, dir);
    return this.place();
  }

  // ---- A board's own folder

  private kept(id: number): BoardFolder | null {
    try {
      const k = JSON.parse(this.get(`board.${id}.folder`) ?? 'null') as { path?: unknown; git?: unknown } | null;
      const trial = this.trialName(id);
      return typeof k?.path === 'string' ? { path: k.path, git: typeof k.git === 'boolean' ? k.git : null, trial: trial && isFolder(path.join(k.path, trial)) ? path.join(k.path, trial) : null } : null;
    } catch {
      return null;
    }
  }

  // Which folder in it is the one for trials, as Royal's record says: its name.
  trialName(id: number): string | null {
    return this.get(`board.${id}.trial`) || null;
  }

  // That folder, made when it is not there. One of its name that this record
  // does not name (the board made it before Royal had one) stays as it is, and
  // is not taken for it: what is in the one for trials goes unseen at the end.
  private trialIn(id: number, dir: string): string {
    const had = this.trialName(id);
    if (had && isFolder(path.join(dir, had))) return had;
    for (const name of [...(had ? [had] : []), TRIAL, ...Array.from({ length: NAMES_MAX }, (_, i) => `${TRIAL}-${i + 2}`)]) {
      try {
        fs.mkdirSync(path.join(dir, name), { mode: 0o700 });
        return name;
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      }
    }
    throw new Error('no free name');
  }

  // Whether a folder is the one this Royal made for this board: a real folder
  // (no link) that holds its mark.
  private ours(dir: string, id: number, opened: string): boolean {
    try {
      if (!fs.lstatSync(dir).isDirectory()) return false;
      const m = JSON.parse(fs.readFileSync(path.join(dir, MARK), 'utf8')) as Partial<FolderMark>;
      return m.royal === this.install() && m.board === id && m.opened === opened;
    } catch {
      return false;
    }
  }

  // The mark in it: which Royal made it, for which board, opened when.
  markOf(id: number, opened: string): FolderMark {
    return { royal: this.install(), board: id, opened };
  }

  // The board's folder as it stands, null when it has none (or it is gone).
  of(id: number, opened: string): BoardFolder | null {
    const k = this.kept(id);
    return k && this.ours(k.path, id, opened) ? k : null;
  }

  // The board's folder, made when it has none: asked each time its session
  // starts, so a board opened before this has one from its next start, and one
  // the person deleted is made again.
  async ensure(id: number, opened: string): Promise<BoardFolder> {
    const dir = this.of(id, opened)?.path ?? this.make(id, opened);
    // Without that one the board goes on: its own folder is what it needs.
    let trial: string | null = null;
    try {
      trial = this.trialIn(id, dir);
    } catch (e) {
      console.error(`[board ${id}] folder for trials: ${(e as NodeJS.ErrnoException).code ?? 'not made'}`);
    }
    const now = { path: dir, git: await gitNamed(dir) };
    // Deleted while git was asked: its settings are gone, and stay so.
    if (this.db.prepare('SELECT 1 FROM boards WHERE id = ?').get(id)) {
      this.set(`board.${id}.folder`, JSON.stringify(now));
      if (trial) this.set(`board.${id}.trial`, trial);
    }
    return { ...now, trial: trial && path.join(dir, trial) };
  }

  // b<n> in the place, the person's only. One there already that is not this
  // board's (another Royal's, the person's own) stays as it is: another name.
  private make(id: number, opened: string): string {
    const { folder, picked } = this.place();
    // A place the person picked is not made anew: gone, it may be a drive that is not connected.
    if (!picked) fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    const base = fs.realpathSync(folder);
    for (let n = 1; n <= NAMES_MAX; n++) {
      const dir = path.join(base, n === 1 ? `b${id}` : `b${id}-${n}`);
      try {
        fs.mkdirSync(dir, { mode: 0o700 });
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        if (this.ours(dir, id, opened)) return dir;
        continue;
      }
      fs.writeFileSync(path.join(dir, MARK), `${JSON.stringify({ ...this.markOf(id, opened), made: new Date().toISOString() })}\n`, { flag: 'wx', mode: 0o600 });
      return dir;
    }
    throw new Error('no free name');
  }
}

// Whether git has a name and email for a repository in a folder: the person's
// settings may give one by where the repository is (git-config, includeIf
// gitdir), so git is asked in an empty repository made there for the question
// and removed after. With user.useConfigOnly git does not make one up from
// the computer's name, and says no instead. Only yes or no is kept, never the name.
async function gitNamed(dir: string): Promise<boolean | null> {
  let probe = '';
  try {
    const env = Object.fromEntries(Object.entries(await userEnv()).filter(([k]) => !/^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|CEILING_DIRECTORIES)$/.test(k)));
    const git = (args: string[]): Promise<number> =>
      new Promise((resolve, reject) => {
        execFile('git', ['-C', probe, ...args], { env, timeout: GIT_WAIT }, (err) => {
          if (!err) return resolve(0);
          typeof err.code === 'number' && !err.killed ? resolve(err.code) : reject(err);
        });
      });
    probe = fs.mkdtempSync(path.join(dir, '.royal-git-'));
    if ((await git(['init', '-q', '--template='])) !== 0) return null;
    return (await git(['-c', 'user.useConfigOnly=true', 'var', 'GIT_COMMITTER_IDENT'])) === 0;
  } catch {
    return null;
  } finally {
    if (probe) fs.rmSync(probe, { recursive: true, force: true });
  }
}

// A path as the person reads it: ~ for the home folder (which may be a link
// itself, while a board's path is the real one).
export const homeShort = (p: string): string => {
  const home = [os.homedir(), real(os.homedir())].find((h) => within(p, h));
  return home ? `~${p.slice(home.length)}` : p;
};
