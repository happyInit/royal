// The numbers a week of work is judged by (12-25, PLAN 262 · 267): how often
// the person had to correct a board, how long one reply and one board took,
// how often a board needed the person, how much one call to the model read, and
// whether a change was taken back. Counted by the program from the boards'
// record and two small tables of its own; no text of the work is kept here
// but the one line that says what was corrected or taken back.
//
// The rules, the same as the count of the way of working before Royal, so the
// two can be laid side by side:
// - one reply: from the person's last word to the last report before their next.
// - one call: all the model read in it, new and cached; a message id once.
// - a correction: "that was wrong" or "not like that, like this", as the
//   session marks it (flow.ts) and the person may change. Not a question back.
import type { DatabaseSync } from 'node:sqlite';

// fixed: the person's word (its line in the record) corrected the board.
// undone: a real change of the board was taken back.
export type MarkKind = 'fixed' | 'undone';
export interface Mark {
  on: boolean;
  by: 'session' | 'person';
  text: string;
}

// One day. null: not counted then (before Royal kept it), or nothing to count.
export interface DayRow {
  day: string;
  fixed: number | null;
  raises: number;
  // Replies, and the middle one's time.
  replies: number;
  replyMs: number | null;
  // Boards that went through to the end that day: the middle one's time from
  // its opening, the time its session worked, and the person's answers to it.
  boards: number;
  boardMs: number | null;
  workMs: number | null;
  answers: number | null;
  // Calls to the model, and what the middle one read. No goal is drawn here:
  // what to lay it beside is each person's own way of working before.
  calls: number;
  read: number | null;
  undone: number | null;
}

// A day of work goes on past midnight: it changes at four in the morning.
export const DAY_STARTS = 4;
const SINCE = 'tally.since';

// The day a time belongs to, on this computer's clock.
export function dayOf(at: Date): string {
  const d = new Date(at.getFullYear(), at.getMonth(), at.getDate() - (at.getHours() < DAY_STARTS ? 1 : 0));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function middle(v: number[]): number | null {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b);
  const h = s.length >> 1;
  return s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
}

type Line = { board: number; at: string; kind: string; head: string };

export class Tally {
  private readonly since: string;

  constructor(private readonly db: DatabaseSync) {
    const had = db.prepare('SELECT value FROM settings WHERE key = ?').get(SINCE) as unknown as { value: string } | undefined;
    this.since = had?.value ?? new Date().toISOString();
    if (!had) db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(SINCE, this.since);
  }

  // One call to the model of a board's session.
  read(board: number, tokens: number): void {
    this.db.prepare('INSERT INTO board_calls (board_id, at, tokens) VALUES (?, ?, ?)').run(board, new Date().toISOString(), tokens);
  }

  // The person answered an approval or a question of the board's session: the record has no line for it.
  answered(board: number): void {
    this.db.prepare("INSERT INTO board_marks (board_id, at, kind, by) VALUES (?, ?, 'answer', 'person')").run(board, new Date().toISOString());
  }

  // The session's mark. What the person said of the same thing before stays.
  // word: the line of the record a correction is; at: when it was said.
  fromSession(board: number, kind: MarkKind, text: string, word = 0, at = new Date().toISOString()): void {
    this.db.prepare("INSERT OR IGNORE INTO board_marks (board_id, at, kind, by, text, word) VALUES (?, ?, ?, 'session', ?, ?)").run(board, at, kind, text, word);
  }

  // The person's, which wins.
  fromPerson(board: number, kind: MarkKind, on: boolean, word = 0, at = new Date().toISOString()): void {
    this.db
      .prepare("INSERT INTO board_marks (board_id, at, kind, by, word, off) VALUES (?, ?, ?, 'person', ?, ?) ON CONFLICT (board_id, kind, word) DO UPDATE SET by = 'person', off = excluded.off")
      .run(board, at, kind, word, on ? 0 : 1);
  }

  mark(board: number, kind: MarkKind, word = 0): Mark | null {
    const r = this.db.prepare('SELECT by, text, off FROM board_marks WHERE board_id = ? AND kind = ? AND word = ?').get(board, kind, word) as unknown as { by: Mark['by']; text: string; off: number } | undefined;
    return r ? { on: !r.off, by: r.by, text: r.text } : null;
  }

  // The last n days, today first, each with a row.
  days(n: number, now = new Date()): DayRow[] {
    const names: string[] = [];
    // Noon, so an hour put on or off the clock never skips a day.
    const today = new Date(`${dayOf(now)}T12:00:00`);
    for (let i = 0; i < n; i++) names.push(dayOf(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i, 12)));
    const rows = new Map(names.map((d) => [d, { replies: [] as number[], raises: 0, boards: [] as { ms: number; work: number; answers: number }[], calls: [] as number[], fixed: 0, undone: 0 }]));
    const on = (iso: string) => rows.get(dayOf(new Date(iso)));

    const work = new Map<number, number>();
    const answers = new Map<number, number>();
    const add = (m: Map<number, number>, id: number, x: number): void => void m.set(id, (m.get(id) ?? 0) + x);
    let board = -1;
    let asked: string | null = null;
    let told: string | null = null;
    const close = (): void => {
      if (asked && told) {
        const ms = Date.parse(told) - Date.parse(asked);
        on(asked)?.replies.push(ms);
        add(work, board, ms);
      }
      asked = told = null;
    };
    const lines = this.db.prepare("SELECT board_id AS board, at, kind, substr(text, 1, 5) AS head FROM board_log WHERE kind IN ('task', 'raise', 'button', 'report') ORDER BY board_id, id").all() as unknown as Line[];
    for (const l of lines) {
      if (l.board !== board) {
        close();
        board = l.board;
      }
      if (l.kind === 'report') {
        if (asked) told = l.at;
        continue;
      }
      close();
      if (l.kind !== 'task') add(answers, board, 1);
      if (l.kind === 'raise') {
        const d = on(l.at);
        if (d) d.raises++;
      }
      // Check and Fold ask for no reply.
      if (l.kind !== 'button' || l.head.startsWith('Call')) asked = l.at;
    }
    close();

    for (const m of this.db.prepare('SELECT board_id AS board, at, kind, off FROM board_marks').all() as unknown as { board: number; at: string; kind: MarkKind | 'answer'; off: number }[]) {
      if (m.kind === 'answer') add(answers, m.board, 1);
      else if (!m.off) {
        const d = on(m.at);
        if (d) d[m.kind]++;
      }
    }
    for (const b of this.db.prepare("SELECT id, created_at, ended_at FROM boards WHERE state = 'done' AND ended_at IS NOT NULL").all() as unknown as { id: number; created_at: string; ended_at: string }[])
      on(b.ended_at)?.boards.push({ ms: Date.parse(b.ended_at) - Date.parse(b.created_at), work: work.get(b.id) ?? 0, answers: answers.get(b.id) ?? 0 });
    const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - n, 0).toISOString();
    for (const c of this.db.prepare('SELECT at, tokens FROM board_calls WHERE at >= ?').all(from) as unknown as { at: string; tokens: number }[]) on(c.at)?.calls.push(c.tokens);

    const first = dayOf(new Date(this.since));
    return names.map((day) => {
      const d = rows.get(day)!;
      const kept = day >= first;
      return {
        day, raises: d.raises, fixed: kept ? d.fixed : null, undone: kept ? d.undone : null,
        replies: d.replies.length, replyMs: middle(d.replies),
        boards: d.boards.length, boardMs: middle(d.boards.map((b) => b.ms)), workMs: middle(d.boards.map((b) => b.work)), answers: middle(d.boards.map((b) => b.answers)),
        calls: d.calls.length, read: middle(d.calls),
      };
    });
  }
}
