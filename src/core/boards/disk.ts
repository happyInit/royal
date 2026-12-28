// How much room is left on the disk that holds the boards' folders (J-160;
// 12-28 user via planning: no limit on a board, only that it shows). A trial
// can fill a disk in a day while nobody looks. What a board's folder takes
// cannot be said cheaply nor truly (clean-said.ts, trial.free), but what the
// disk has free can: a reading a day is kept, and the day's briefing says when
// much of it went since the day before.
import { statfsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { freeAt } from './clean-trial';
import { dayOf } from './tally';

const KEY = 'disk.days';
// How large that disk is: another one (the boards' place was moved, or its drive
// is not connected) starts with no days.
const SIZE = 'disk.size';
const DAYS = 8;

export interface DiskSaid {
  free: number;
  // The first reading of the last day before today that has one.
  before: { day: string; free: number; yesterday: boolean } | null;
}

export class DiskWatch {
  constructor(
    private readonly db: DatabaseSync,
    // A folder on that disk (the boards' place; it may not be there yet).
    private readonly at: () => string,
  ) {}

  private get(key: string): string | undefined {
    return (this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as unknown as { value: string } | undefined)?.value;
  }

  private set(key: string, value: string): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  private days(): Record<string, number> {
    try {
      const v = JSON.parse(this.get(KEY) ?? '{}') as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, number>) : {};
    } catch {
      return {};
    }
  }

  // Reads it, and keeps the day's first reading. null: it cannot be read.
  look(now = new Date()): DiskSaid | null {
    let free: number;
    let size: string;
    try {
      const at = this.at();
      free = freeAt(at);
      const s = statfsSync(at);
      size = String(s.blocks * s.bsize);
    } catch {
      return null;
    }
    const today = dayOf(now);
    const other = (this.get(SIZE) ?? size) !== size;
    const days = other ? {} : this.days();
    if (this.get(SIZE) !== size) this.set(SIZE, size);
    if (typeof days[today] !== 'number') {
      const all: [string, number][] = [...Object.entries(days), [today, free]];
      const kept = Object.fromEntries(all.sort(([a], [b]) => a.localeCompare(b)).slice(-DAYS));
      this.set(KEY, JSON.stringify(kept));
    }
    const day = Object.keys(days).filter((d) => d < today && typeof days[d] === 'number').sort().at(-1);
    const yesterday = dayOf(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, now.getHours()));
    return { free, before: day === undefined ? null : { day, free: days[day]!, yesterday: day === yesterday } };
  }
}
