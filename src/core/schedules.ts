// Schedules (J-182 · J-183, 12-30, user via planning: "응 그렇게하자" · "응 둘 다
// 넣자"): a request written once, which Royal opens as a new board at its
// times: every day, on weekdays, each week, or once. The person writes one in
// the window (ui/schedules.ts), or asks Iris in words, who writes it down for
// them to set. Boards themselves get no such tool (plugins/claude.ts).
//
// Royal opens the board itself: its words are settled, so there is nothing for
// Iris to judge, and no turn of hers is waited for. The board works as any
// other, but for its first report: the plan was settled when the schedule was
// set, so it is the result (flow.ts, withSchedule in boards.ts).
//
// The rules are those of the agent's own scheduled tasks
// (code.claude.com/docs/en/desktop-scheduled-tasks): the times are looked at
// while the app is open; what was missed while it was closed or the computer
// slept is made up for once, the latest time only; none is opened while the
// board before is not over, and that is said where the person sees it.
import type { DatabaseSync } from 'node:sqlite';
import type { Boards } from './boards/boards';
import { cleanName, NameError, nameKey, nameWhy } from './boards/names';
import type { ChatEvent } from './types';

export const WHEN_KINDS = ['daily', 'weekdays', 'weekly', 'once'] as const;
export type WhenKind = (typeof WHEN_KINDS)[number];
// By the calendar and the clock of this computer. time: 'HH:MM'. day (weekly):
// 0 is Sunday. date (once): 'YYYY-MM-DD'.
export interface When {
  kind: WhenKind;
  time: string;
  day?: number;
  date?: string;
}

// What came of a time (at: when that time was; when: when Royal dealt with it).
// waits: its only time has come, and it opens once the board before is over.
interface Last {
  at: string;
  when: string;
  what: 'opened' | 'skipped' | 'waits' | 'failed';
  board: number | null;
  why?: string;
}

export interface Schedule {
  id: number;
  // What each board it opens is called.
  name: string;
  request: string;
  // null: of a kind this Royal does not know (a later one wrote it). It opens nothing.
  when: When | null;
  // asking: Iris wrote it down, and the person has not answered yet.
  state: 'asking' | 'on' | 'off';
  // Who wrote it: Iris for the person, from their words in her window (iris) or with a tag in Slack (slack).
  by: 'person' | 'iris' | 'slack';
  // When it comes round next. null: it is not on, or its time is over.
  next: string | null;
  // called: what that board is called now; null: it is gone, or there is none.
  last: (Last & { called: string | null }) | null;
}

type Row = { id: number; name: string; request: string; when_kind: string; when_value: string; state: Schedule['state']; by: Schedule['by']; seen: string; last: string | null };

const REQUEST_MAX = 20_000;
// How many may wait for the person's answer at once.
const ASKING_MAX = 5;
// Letters that do not show, in what Iris writes: it can come from words others
// wrote, and the person is to see all of what they set (names.ts says the same
// of names). Not the joiner some pictures are made with, line breaks or tabs.
// (The last ones pick how a letter looks, or fill the place of a Korean one.)
const UNSEEN = /[\p{Cc}\p{Cf}\u2028\u2029\ufe00-\ufe0e\u{e0100}-\u{e01ef}\u115f\u1160\u3164\uffa0]/gu;
const unseen = (t: string): boolean => (t.match(UNSEEN) ?? []).some((c) => !'\n\r\t\u200d'.includes(c));

const two = (n: number): string => String(n).padStart(2, '0');
const ymd = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

const timeOn = (w: When, d: Date, days = 0): Date => {
  const [h, m] = w.time.split(':').map(Number);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h, m);
};
const comes = (w: When, d: Date): boolean => w.kind === 'daily' || (w.kind === 'weekdays' && d.getDay() % 6 !== 0) || (w.kind === 'weekly' && d.getDay() === w.day);
const onceAt = (w: When): Date => timeOn(w, new Date(`${w.date}T00:00`));

// The last time it came round up to a moment, and the first after it.
export function lastTime(w: When, now: Date): Date | null {
  if (w.kind === 'once') return onceAt(w) <= now ? onceAt(w) : null;
  for (let i = 0; i <= 7; i++) {
    const t = timeOn(w, now, -i);
    if (comes(w, t) && t <= now) return t;
  }
  return null;
}
export function nextTime(w: When, now: Date): Date | null {
  if (w.kind === 'once') return onceAt(w) > now ? onceAt(w) : null;
  for (let i = 0; i <= 7; i++) {
    const t = timeOn(w, now, i);
    if (comes(w, t) && t > now) return t;
  }
  return null;
}

// A time as it was given, or why it is not taken.
export function readWhen(v: unknown): When {
  const w = (v && typeof v === 'object' ? v : {}) as Partial<Record<keyof When, unknown>>;
  if (!WHEN_KINDS.includes(w.kind as WhenKind)) throw new Error(`schedule kind: one of ${WHEN_KINDS.join(', ')}`);
  const kind = w.kind as WhenKind;
  if (typeof w.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(w.time)) throw new Error('schedule time: HH:MM, from 00:00 to 23:59');
  if (kind === 'weekly') {
    if (!Number.isInteger(w.day) || (w.day as number) < 0 || (w.day as number) > 6) throw new Error('schedule day: the day of the week it comes round on');
    return { kind, time: w.time, day: w.day as number };
  }
  if (kind === 'once') {
    if (typeof w.date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(w.date) || ymd(new Date(`${w.date}T00:00`)) !== w.date) throw new Error('schedule date: a day of the calendar, YYYY-MM-DD');
    return { kind, time: w.time, date: w.date };
  }
  return { kind, time: w.time };
}

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
// A moment, and a schedule's times, for an agent.
const spoken = (d: Date): string => `${ymd(d)} (${DAYS[d.getDay()]!.slice(0, 3)}) ${two(d.getHours())}:${two(d.getMinutes())}`;
const times = (w: When): string =>
  w.kind === 'daily' ? `every day at ${w.time}` : w.kind === 'weekdays' ? `Monday to Friday at ${w.time}` : w.kind === 'weekly' ? `every ${DAYS[w.day!]} at ${w.time}` : `once, on ${spoken(onceAt(w))}`;

export class Schedules {
  private looking = false;

  constructor(
    private readonly db: DatabaseSync,
    private readonly boards: () => Boards,
    // They are not as they were: the screen reads them again.
    private readonly changed: () => void,
    // A line in Iris's window, with no turn of hers.
    private readonly say: (ev: ChatEvent) => void,
  ) {}

  // Those that wait for the person's answer first, then in the order they were made.
  list(now = new Date()): Schedule[] {
    const rows = this.db.prepare("SELECT * FROM schedules ORDER BY state <> 'asking', id").all() as unknown as Row[];
    return rows.map((r) => this.of(r, now));
  }

  private of(r: Row, now = new Date()): Schedule {
    const when = whenOf(r);
    const last = r.last ? (JSON.parse(r.last) as Last) : null;
    return {
      id: r.id, name: r.name, request: r.request, when, state: r.state, by: r.by,
      next: (r.state === 'on' && when && nextTime(when, now)?.toISOString()) || null,
      last: last && { ...last, called: last.board ? this.boards().label(last.board) : null },
    };
  }

  private row(id: number): Row {
    const r = this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(id) as unknown as Row | undefined;
    if (!r) throw new Error('no such schedule');
    return r;
  }

  // One written by the person in the window, new or changed. What they save is
  // set: also one that Iris wrote down, and one whose only time was over. Its
  // times count from now on.
  save(p: { id?: number; name?: unknown; request?: unknown; when?: unknown }): Schedule {
    const asked = p.id !== undefined && this.row(p.id).state === 'asking';
    const s = this.write(p, 'person', 'on');
    this.changed();
    if (asked) this.say({ type: 'schedule', id: s.id, name: s.name, what: 'set' });
    return s;
  }

  // One Iris wrote down for the person: not set until they answer.
  propose(p: { name?: unknown; request?: unknown; when?: unknown }, by: 'iris' | 'slack' = 'iris'): { schedule: Schedule; text: string } {
    const n = this.db.prepare("SELECT count(*) AS n FROM schedules WHERE state = 'asking'").get() as unknown as { n: number };
    if (Number(n.n) >= ASKING_MAX) throw new Error(`${ASKING_MAX} schedules wait for the person's answer already: ask about those first.`);
    if (typeof p.request === 'string' && unseen(p.request)) throw new Error('schedule request: it holds letters that do not show. Write it in plain letters: the person is to see all of it.');
    const s = this.write(p, by, 'asking');
    this.changed();
    this.say({ type: 'schedule', id: s.id, name: s.name, what: 'asking' });
    return { schedule: s, text: `${times(s.when!)}, the first time ${spoken(nextTime(s.when!, new Date())!)}` };
  }

  // When it was written down: what the person sent before then is no answer to it.
  madeAt(id: number): number {
    const r = this.db.prepare('SELECT made_at FROM schedules WHERE id = ?').get(id) as unknown as { made_at: string } | undefined;
    if (!r) throw new Error('no such schedule');
    return Date.parse(r.made_at);
  }

  private write(p: { id?: number; name?: unknown; request?: unknown; when?: unknown }, by: Schedule['by'], state: Schedule['state']): Schedule {
    const was = p.id === undefined ? null : this.row(p.id);
    const raw = typeof p.name === 'string' ? p.name : '';
    const why = nameWhy(raw);
    if (why) throw new NameError(why);
    const name = cleanName(raw);
    const same = (this.db.prepare('SELECT id, name FROM schedules').all() as unknown as { id: number; name: string }[]).find((r) => r.id !== was?.id && nameKey(r.name) === nameKey(name));
    if (same) throw new Error(`schedule name: there is a schedule called "${same.name}" already`);
    const request = typeof p.request === 'string' ? p.request.trim() : '';
    if (!request) throw new Error('schedule request: what the board is to do');
    if (request.length > REQUEST_MAX) throw new Error(`schedule request: at most ${REQUEST_MAX} characters`);
    const when = readWhen(p.when);
    const now = new Date();
    notOver(when, now);
    const { kind, ...value } = when;
    // Changed, it stays on or off as it is; but for one whose only time was over, that got a new one.
    const old = was && whenOf(was);
    const off = was?.state === 'off' && !(old?.kind === 'once' && !nextTime(old, now));
    const set = [name, request, kind, JSON.stringify(value), now.toISOString()] as const;
    let id = was?.id;
    if (was) this.db.prepare("UPDATE schedules SET name = ?, request = ?, when_kind = ?, when_value = ?, seen = ?, state = ? WHERE id = ?").run(...set, off ? 'off' : 'on', was.id);
    else id = Number(this.db.prepare('INSERT INTO schedules (name, request, when_kind, when_value, seen, state, by, made_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(...set, state, by, now.toISOString()).lastInsertRowid);
    return this.of(this.row(id!));
  }

  // On or off. Turned on, what it missed while it was off is not made up for.
  turn(id: number, on: boolean): Schedule {
    const r = this.row(id);
    if (r.state === 'asking') throw new Error('it waits for the person to set it');
    const when = whenOf(r);
    if (on && when) notOver(when, new Date());
    this.db.prepare('UPDATE schedules SET state = ?, seen = ? WHERE id = ?').run(on ? 'on' : 'off', new Date().toISOString(), id);
    this.changed();
    return this.of(this.row(id));
  }

  // The person's answer to one Iris wrote down: set, or gone (null).
  answer(id: number, yes: boolean): Schedule | null {
    const r = this.row(id);
    if (r.state !== 'asking') throw new Error('that schedule is set already');
    if (!yes) {
      this.remove(id);
      return null;
    }
    notOver(whenOf(r)!, new Date());
    this.db.prepare("UPDATE schedules SET state = 'on', seen = ? WHERE id = ?").run(new Date().toISOString(), id);
    this.changed();
    this.say({ type: 'schedule', id, name: r.name, what: 'set' });
    return this.of(this.row(id));
  }

  // The boards it opened stay as they are.
  remove(id: number): void {
    const r = this.row(id);
    this.db.prepare('DELETE FROM schedules WHERE id = ?').run(id);
    this.changed();
    if (r.state === 'asking') this.say({ type: 'schedule', id, name: r.name, what: 'dropped' });
  }

  // What Iris reads of them.
  status(): string {
    const all = this.list();
    const clock = `It is now ${spoken(new Date())}.`;
    if (!all.length) return `${clock} There is no schedule.`;
    const each = all.map((s) => {
      const last = s.last && `last, for ${spoken(new Date(s.last.at))}: ${s.last.what === 'opened' ? `a board was opened${s.last.why ? `, and could not be started (${s.last.why})` : ''}` : s.last.what === 'skipped' ? 'none was opened, since the board before was not over' : s.last.what === 'waits' ? 'its board opens once the board before is over' : `none could be opened (${s.last.why})`}${s.last.called ? ` ("${s.last.called}")` : ''}`;
      const state = s.state === 'asking' ? 'written down, not set: it waits for the person' : s.state;
      return [`schedule ${s.id} · "${s.name}" · ${state} · ${s.when ? times(s.when) : 'at times this Royal does not know'}${s.next ? ` · next ${spoken(new Date(s.next))}` : ''}`, `  asks: ${s.request.split('\n')[0]!.slice(0, 200)}`, ...(last ? [`  ${last}`] : [])].join('\n');
    });
    return [clock, ...each].join('\n');
  }

  // Looked at while the app is open and the computer awake (main.ts): the
  // boards of those whose time has come are opened, one after another. A look
  // that comes while one still opens leaves it to that one (said twice otherwise).
  async look(): Promise<void> {
    if (this.looking) return;
    this.looking = true;
    try {
      for (const { id } of this.db.prepare("SELECT id FROM schedules WHERE state = 'on' ORDER BY id").all() as unknown as { id: number }[]) {
        // As it is now: the person may have changed it while the board of one before it opened.
        const r = this.db.prepare("SELECT * FROM schedules WHERE id = ? AND state = 'on'").get(id) as unknown as Row | undefined;
        if (!r) continue;
        const now = new Date();
        // The clock was ahead as that was written, and has been set right since: from now on.
        if (r.seen > now.toISOString()) {
          this.db.prepare('UPDATE schedules SET seen = ? WHERE id = ?').run(now.toISOString(), id);
          continue;
        }
        const when = whenOf(r);
        const at = when && lastTime(when, now);
        if (at && at.toISOString() > r.seen) await this.open(r, when, at);
      }
    } finally {
      this.looking = false;
    }
  }

  private async open(r: Row, when: When, at: Date): Promise<void> {
    const once = when.kind === 'once';
    const before = this.boards().ofSchedule(r.id);
    // Its board is there, and the app was closed before that was kept.
    // (One of a time yet to come was made with the clock ahead: it is of an earlier time.)
    const there = before.find((b) => b.createdAt >= at.toISOString() && b.createdAt <= new Date().toISOString());
    if (there) return this.came(r, at, { what: 'opened', board: there.id }, true, once);
    const still = before.find((b) => !b.endedAt);
    // Its only time is not given up for the board before (one of an earlier date): it opens once that is over.
    if (still) return this.came(r, at, { what: once ? 'waits' : 'skipped', board: still.id }, !once);
    try {
      // The lists hold one board of it: those that ended go to the archive.
      for (const b of before) if (!b.archivedAt) this.boards().archive(b.id);
      const open = (name?: string): Promise<{ id: number }> => this.boards().open(r.request, 'schedule', { name, schedule: r.id });
      // A board of the person's own has that name on the lists: this one is named by its session.
      const b = await open(r.name).catch((e: unknown) => (e instanceof NameError ? open() : Promise.reject(e as Error)));
      this.came(r, at, { what: 'opened', board: b.id }, true, once);
    } catch (e) {
      const why = (e as Error).message.slice(0, 200);
      // The board is there, and its session could not be started: it waits for the person, with why.
      const made = this.boards().ofSchedule(r.id).find((b) => !before.some((x) => x.id === b.id));
      if (made) return this.came(r, at, { what: 'opened', board: made.id, why }, true, once);
      // None there: tried again at the next look, and said once.
      this.came(r, at, { what: 'failed', board: null, why }, false);
    }
  }

  // What came of a time, kept and said. done: that time is dealt with. over: it comes round no more.
  private came(r: Row, at: Date, what: Pick<Last, 'what' | 'board' | 'why'>, done: boolean, over = false): void {
    const last: Last = { at: at.toISOString(), when: new Date().toISOString(), ...what };
    const was = r.last ? (JSON.parse(r.last) as Last) : null;
    // The same as at the last look: kept and said already.
    if (was && was.at === last.at && was.what === last.what && was.board === last.board && was.why === last.why) return;
    // Changed or deleted by the person while the board was opening: what they did stands.
    this.db.prepare(`UPDATE schedules SET last = ?${done ? ', seen = ?' : ''}${over ? ", state = 'off'" : ''} WHERE id = ? AND seen = ?`).run(JSON.stringify(last), ...(done ? [last.at] : []), r.id, r.seen);
    this.changed();
    this.say({ type: 'schedule', id: r.id, name: r.name, what: last.what, board: last.board, why: last.why });
  }
}

function whenOf(r: Row): When | null {
  try {
    return readWhen({ kind: r.when_kind, ...(JSON.parse(r.when_value) as object) });
  } catch {
    return null;
  }
}

function notOver(w: When, now: Date): void {
  if (w.kind === 'once' && !nextTime(w, now)) throw new Error(`schedule past: that time is over already (it is now ${spoken(now)})`);
}
