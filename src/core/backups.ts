// A copy of Royal's data once a day (J-182, 12-30, user via planning: "응
// 그렇게하자"). The boards' records and the schedules cannot be made again, and a
// copy was made only as a new app was put in (tools/install-local.sh): with no
// new app for weeks there would be none of those weeks. The copies stand beside
// the installer's, under names like theirs, and are kept as it keeps them.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { dayOf } from './boards/tally';

const NAME = /^royal-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)\.db$/;
const KEEP_NEWEST = 2;
const KEEP_DAYS = 7;
// One that failed is tried again after this long.
const AGAIN = 3600_000;

export interface BackupState {
  last: { at: string; bytes: number } | null;
  failed: { at: string; why: string } | null;
}

const two = (n: number): string => String(n).padStart(2, '0');
const stamp = (d: Date): string => `${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;

// A copy, read as a file that does not change: a plain open would leave files of its own beside it.
function read(file: string): DatabaseSync {
  const url = pathToFileURL(file);
  url.search = '?immutable=1';
  return new DatabaseSync(url, { readOnly: true });
}

// How many lines each board's record has.
const held = (db: DatabaseSync): Map<number, number> =>
  new Map((db.prepare('SELECT b.id AS id, count(l.id) AS n FROM boards b LEFT JOIN board_log l ON l.board_id = b.id GROUP BY b.id').all() as unknown as { id: number; n: number }[]).map((r) => [Number(r.id), Number(r.n)]));

export class Backups {
  private busy = false;
  private failed: BackupState['failed'] = null;

  constructor(
    private readonly db: DatabaseSync,
    // The folder of the data. null: there is none on the disk.
    private readonly dataDir: string | null,
    private readonly changed: () => void,
  ) {}

  private get dir(): string {
    return path.join(this.dataDir!, 'backups');
  }

  // The copies there, the newest first.
  private files(): { name: string; at: Date }[] {
    if (!this.dataDir || !fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir)
      .sort()
      .reverse()
      .flatMap((name) => {
        const m = NAME.exec(name)?.slice(1).map(Number);
        return m ? [{ name, at: new Date(m[0]!, m[1]! - 1, m[2]!, m[3]!, m[4]!, m[5]!) }] : [];
      });
  }

  state(): BackupState {
    const f = this.files()[0];
    return { last: f ? { at: f.at.toISOString(), bytes: fs.statSync(path.join(this.dir, f.name)).size } : null, failed: this.failed };
  }

  // Looked at now and then (main.ts): made when this day has none yet, whoever made it.
  async look(now = new Date()): Promise<void> {
    if (!this.dataDir || this.busy || (this.failed && now.getTime() - Date.parse(this.failed.at) < AGAIN)) return;
    if (this.files().some((f) => dayOf(f.at) === dayOf(now))) return;
    this.busy = true;
    const made = path.join(this.dir, `making-${process.pid}.db`);
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      // One that a kill cut off, with what stood beside it.
      for (const f of fs.readdirSync(this.dir)) if (f.startsWith('making-')) fs.rmSync(path.join(this.dir, f), { force: true });
      const had = held(this.db);
      await backup(this.db, made);
      this.check(made, had);
      fs.renameSync(made, path.join(this.dir, `royal-${stamp(now)}.db`));
      this.failed = null;
      this.prune(now);
    } catch (e) {
      this.failed = { at: now.toISOString(), why: (e as Error).message.slice(0, 200) };
      console.error(`[backup] ${this.failed.why}`);
    } finally {
      fs.rmSync(made, { force: true });
      this.busy = false;
    }
    this.changed();
  }

  // Whole, of the same layout, and with every line the data had as it was begun.
  private check(file: string, had: Map<number, number>): void {
    const db = read(file);
    try {
      const whole = (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check;
      if (whole !== 'ok') throw new Error(`the copy is not whole: ${whole}`);
      const v = (d: DatabaseSync): number => (d.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
      if (v(db) !== v(this.db)) throw new Error('the copy has another layout');
      const has = held(db);
      for (const [id, n] of had) if ((has.get(id) ?? -1) < n) throw new Error('the copy does not hold what the data holds');
    } finally {
      db.close();
    }
  }

  // As the installer keeps them: the newest two, the last of each of the past
  // seven days, the one from before the app of now was put in
  // (backup-before-install: a roll back is about it), and one that holds a board or lines the data no longer has.
  private prune(now: Date): void {
    const note = path.join(this.dataDir!, 'backup-before-install');
    const before = fs.existsSync(note) ? fs.readFileSync(note, 'utf8').trim() : '';
    const from = stamp(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (KEEP_DAYS - 1))).slice(0, 8);
    const days = new Set<string>();
    const ours = held(this.db);
    this.files().forEach((f, i) => {
      const day = stamp(f.at).slice(0, 8);
      const keep = i < KEEP_NEWEST || f.name === before || (day >= from && !days.has(day));
      if (keep) return void days.add(day);
      try {
        const db = read(path.join(this.dir, f.name));
        const more = [...held(db)].some(([id, n]) => n > (ours.get(id) ?? -1));
        db.close();
        if (!more) fs.rmSync(path.join(this.dir, f.name));
      } catch (e) {
        console.error(`[backup] ${f.name} stays: ${(e as Error).message.slice(0, 120)}`);
      }
    });
  }
}
