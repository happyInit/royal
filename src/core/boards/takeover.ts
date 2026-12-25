// A long board goes on in a new session (J-120, 12-24 user 16:42 via planning:
// "우리 판이 좀 길어져서 토큰 많이 먹으면 백그라운드에서 알아서 새롭게
// 열어주는걸로 기획하지 않았었나?"). Each call to the model reads the whole
// conversation, so a board that runs for a day reads more and more of what is
// long done. When a report waits for the person and the conversation is past
// TAKEOVER_AT, its session writes a note, and the person's next word starts a
// new session with that note and the board's own record. The card stays as it
// is, with one line that says so.
//
// What is carried whole and what is written: the request, the person's words
// and the last report go as they are, by Royal; the session writes only what
// no record holds (what it checked, what it tried). Decisions are thus never
// in a summary's hands, unlike when the agent shortens a conversation itself.

// The size of a conversation (tokens read in one call) past which it is handed
// on. Counted on boards of 12-20 ~ 12-24: 200 ~ 300 thousand cost about the
// same, 150 thousand more (it changes too often), and the largest single
// reply added 110 thousand, which stays under where the agent shortens it.
export const TAKEOVER_AT = 250_000;
// On a model whose whole window is small, this part of it when that is less.
const WINDOW_PART = 0.6;
// The net under it, for one reply that grows past all this before it ends:
// Claude Code shortens the conversation by itself (at about 367 thousand for
// this window, code.claude.com/docs/en/model-config).
export const COMPACT_AT = 400_000;
// How long the note may take (a check gives a shorter time from the shell).
export const TAKEOVER_WAIT = Number(process.env.ROYAL_TAKEOVER_WAIT_MS) || 300_000;
// Notes Royal sends back at most, and tries that came to nothing in a row
// before the board stays with its session.
export const NOTE_TRIES = 2;
export const FAILS_MAX = 3;

// A line of a board's takeovers: a new session took it over, the person took
// it back to the earlier one, or a try that came to nothing. before and after:
// what one call to the model read (after: at the new session's first report).
export interface TakeoverLine {
  at: string;
  kind: 'new' | 'back' | 'failed';
  before: number;
  after: number | null;
  ms: number;
}

// How a board stands with it, kept in settings (board.<id>.takeover) and not
// in the board's record: an earlier Royal draws every line of the record it
// does not know as the person's words.
export interface Takeover {
  // The next message starts a new session (new), or goes to the earlier one
  // the person took the board back to (back), with what it has to know.
  next: 'new' | 'back' | null;
  // The session before this one, while the person may go back to it.
  prev: string | null;
  // The earlier session's note.
  note: Note | null;
  // The last line of the board's record the earlier session has seen (its last report).
  since: number;
  // The person took it back: it stays with that session.
  held: boolean;
  fails: number;
  lines: TakeoverLine[];
}

export const NO_TAKEOVER: Takeover = { next: null, prev: null, note: null, since: 0, held: false, fails: 0, lines: [] };

export function readTakeover(value: string | undefined): Takeover {
  try {
    const t = JSON.parse(value ?? 'null') as Partial<Takeover> | null;
    return t && typeof t === 'object' ? { ...NO_TAKEOVER, ...t, lines: Array.isArray(t.lines) ? t.lines : [] } : { ...NO_TAKEOVER, lines: [] };
  } catch {
    return { ...NO_TAKEOVER, lines: [] };
  }
}

// Where a conversation is handed on: the setting (or Royal's own), less on a small window.
export function takeoverAt(setting: string | undefined, window: number | null): number {
  const n = Number(process.env.ROYAL_TAKEOVER_AT ?? setting);
  const at = Number.isFinite(n) && n > 0 ? n : TAKEOVER_AT;
  return window ? Math.min(at, Math.floor(window * WINDOW_PART)) : at;
}

// ---- The note

// Its parts, and what each is for. The first four cannot be empty.
export const NOTE_PARTS = [
  ['decided', 'Decided, and why'],
  ['checked', 'Checked, and where it was seen'],
  ['done', 'Done'],
  ['next', 'To do next'],
  ['tried', 'Tried, and did not work'],
  ['careful', 'To be careful of'],
] as const;
const NEEDED: readonly string[] = ['decided', 'checked', 'done', 'next'];
export type Note = Record<(typeof NOTE_PARTS)[number][0], string>;
const NOTE_MAX = 16_000;

// The note as the session gave it, or why Royal sends it back. Royal sees
// that its parts are there; what they say is the session's.
export function takeNote(args: Record<string, unknown>): Note {
  const part = (k: string): string => (typeof args[k] === 'string' ? (args[k] as string).trim() : '');
  const note = Object.fromEntries(NOTE_PARTS.map(([k]) => [k, part(k)])) as Note;
  const empty = NEEDED.filter((k) => !note[k as keyof Note]);
  if (empty.length) throw new Error(`The note is missing ${empty.join(', ')}: write ${empty.length > 1 ? 'them' : 'it'} and call take_over_note again. When there is nothing to say for one, say that in words.`);
  const all = Object.values(note).join('').length;
  if (all > NOTE_MAX) throw new Error(`The note is ${all} characters: keep it to ${NOTE_MAX}. Leave out what the request, the person's words and your last report say already, since Royal gives those whole.`);
  return note;
}

export const TAKEOVER_ASK = [
  "[Royal] This board's conversation has grown long, so its next message goes to a new session, which goes on with the board in your place. The person does not see this message or your reply. Do no work now and write no report: call take_over_note once, then end your reply with one word.",
  "The new session knows nothing of this conversation. Royal gives it, whole and as they are: the request, every word the person sent, your last report with its options, and the list of the files you changed. Do not repeat those. Write what only you know, so that it can go on without asking the person again and without doing over what is done:",
  '- decided: what was settled and why, the choices that were turned down too.',
  '- checked: what you found to be so, each with where you saw it (the file and line, the command, the page). Keep apart what you saw and what you take to be so.',
  '- done: what is done and where it stands now (branches, files, pull requests, runs), with exact names, paths and numbers.',
  '- next: what comes next, in order, and what the board waits for.',
  '- tried: what did not work, so that it is not tried again.',
  "- careful: what the person asked for that holds from here on, what must not be touched, and what a picture the person sent showed (the new session does not get pictures). When the work folder's instructions had you write something down under this session (a line on a session board, a task it owns), say what and where: the new session has the same name but is another session, and has to make it its own.",
  "If you took this board over yourself, put in what still holds of the note you were given. Never write a secret's value in it: say where it is kept.",
].join('\n');

export const TAKEOVER_AGAIN = '[Royal] Royal has no note yet, and the board cannot go to a new session without one. Call take_over_note now with decided, checked, done and next filled in, then end your reply with one word. The person does not see this.';

// ---- What a session is given

// A line of a board's record, numbered as board_record numbers them.
export interface RecordRow {
  id: number;
  at: string;
  kind: string;
  text: string;
}

// The lines of the record a session may read: the request, reports, buttons and Raises.
export const RECORD_KINDS = ['task', 'report', 'button', 'raise'];
const WORDS_MAX = 8000;
const KIND: Record<string, string> = { task: 'Request', report: 'Report', button: 'Button', raise: 'Raise' };

const when = (iso: string): string => {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// The person's words whole; very long ones (a log pasted in) up to
// WORDS_MAX, saying where the rest is.
const words = (r: RecordRow, n: number): string => {
  const cut = r.text.length > WORDS_MAX;
  return `[${n}] ${when(r.at)} · ${KIND[r.kind] ?? r.kind}: ${cut ? r.text.slice(0, WORDS_MAX) : r.text}${cut ? `\n(cut here at ${WORDS_MAX} of ${r.text.length} characters: board_record with n ${n} gives it whole)` : ''}`;
};

// What a new session is given before the person's word that starts it. rows:
// the board's record up to and with that word (the last line).
export function carried(o: { request: string; rows: RecordRow[]; note: Note | null; files: string[]; stage: string | null; importance: string | null }): string {
  const before = o.rows.slice(0, -1);
  const said = before.flatMap((r, i) => (r.kind === 'raise' || r.kind === 'button' ? [words(r, i + 1)] : []));
  const at = before.map((r) => r.kind).lastIndexOf('report');
  const note = o.note;
  return [
    "[Royal] You take over this board from an earlier session of it, whose conversation had grown long. To the person it is one board that goes on: do not introduce yourself, do not ask again what is settled below, and do not do over what is done. The board's stage and importance stay as they are" + (o.stage ? ` (${[o.stage, o.importance].filter(Boolean).join(' · ')})` : '') + '.',
    `# The request\n${o.request}`,
    `# What the person has said since, oldest first, in their own words (${said.length})\n${said.join('\n') || '(nothing yet)'}`,
    at < 0 ? '' : `# The last report, as the person sees it: [${at + 1}] ${when(before[at]!.at)}\n${before[at]!.text}`,
    `# Files the earlier session changed (${o.files.length})\n${o.files.map((f) => `- ${f}`).join('\n') || '(none by its file tools; what it changed with commands is in its note)'}`,
    note ? `# The earlier session's note\n${NOTE_PARTS.filter(([k]) => note[k]).map(([k, title]) => `## ${title}\n${note[k]}`).join('\n\n')}` : '',
    "# How to go on\nWhat the person said and decided holds. The note is the earlier session's own account: before your work leans on something in it, look at the real file or state. What is not here, do not guess: board_record gives any earlier report or word of this board, whole, by its number or by words in it.",
    "The person's word now, which your reply answers:",
  ]
    .filter(Boolean)
    .join('\n\n');
}

// What the earlier session is given when the person takes the board back to it.
export function broughtBack(rows: RecordRow[], since: number): string {
  const all = rows.slice(0, -1);
  const lines = all.flatMap((r, i) => (r.id <= since ? [] : r.kind === 'report' ? [`[${i + 1}] ${when(r.at)} · Report of the other session:\n${r.text}`] : [words(r, i + 1)]));
  return [
    '[Royal] The person brought this board back to you from the session that took it over from you. You go on with it, and it stays with you. This is what happened on the board since you left it; the reports are that session\'s, so look at the real state before you lean on them.',
    lines.join('\n\n') || '(nothing)',
    "The person's word now, which your reply answers:",
  ].join('\n\n');
}

// board_record: one line of the record whole (n), those with the words asked
// for (find), or a list of the latest (before: those ahead of a number).
const LIST = 60;
export function recordText(rows: RecordRow[], args: Record<string, unknown>): string {
  const n = Number(args.n);
  if (args.n !== undefined) {
    const r = Number.isInteger(n) ? rows[n - 1] : undefined;
    if (!r) throw new Error(`no line ${String(args.n)}: this board's record has lines 1 to ${rows.length}`);
    return `[${n}] ${when(r.at)} · ${KIND[r.kind] ?? r.kind}\n${r.text}`;
  }
  const find = typeof args.find === 'string' ? args.find.trim().toLowerCase() : '';
  const before = Number(args.before) > 0 ? Number(args.before) : Infinity;
  const hits = rows.map((r, i) => ({ r, n: i + 1 })).filter((x) => x.n < before && (!find || x.r.text.toLowerCase().includes(find)));
  if (!hits.length) return find ? `Nothing in this board's record has "${find}".` : 'No lines.';
  const line = ({ r, n: k }: { r: RecordRow; n: number }): string => {
    const at = find ? Math.max(0, r.text.toLowerCase().indexOf(find) - 60) : 0;
    return `[${k}] ${when(r.at)} · ${KIND[r.kind] ?? r.kind}: ${r.text.slice(at, at + 160).replace(/\s+/g, ' ').trim()}`;
  };
  const shown = hits.slice(-LIST);
  return [...(hits.length > shown.length ? [`(${hits.length - shown.length} earlier: before ${shown[0]!.n})`] : []), ...shown.map(line)].join('\n');
}
