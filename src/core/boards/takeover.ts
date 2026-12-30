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
//
// Work under way is finished and put in order first (12-25 user, via
// planning: "정해둔 토큰 양을 넘더라도 진행중인 일이 있을 땐 그 이후에 그 일을
// 마치고 정리한뒤에 세션이 바뀌면 위험도가 줄어들거같은데"): a reply that grows
// past finishAt is told once to finish what is in its hands and report, and the
// agent's own shortening, which cuts in the middle of a reply, is put off to
// the end of the window. What lives on is kept in the board's progress file.

import type { TrialLeft } from './folders';

// The size of a conversation (tokens read in one call) past which it is handed
// on. Counted on boards of 12-20 ~ 12-24: 200 ~ 300 thousand cost about the
// same, 150 thousand more (it changes too often).
export const TAKEOVER_AT = 250_000;
// On a model whose whole window is small, this part of it when that is less.
const WINDOW_PART = 0.6;
// Past this much of it (350 thousand for 250), a reply under way is told to
// finish what is in its hands and report; a session that has just taken a board
// over keeps it past its first report up to here. Counted on board 21
// (12-25, 43 replies): half of them added 71 thousand or less, one in ten
// more than 190, the largest 538; told at 250 it would be 16 of them, at 350 6.
const FINISH_PART = 1.4;
// The same on a small window: before the agent shortens the conversation itself.
const FINISH_WINDOW_PART = 0.8;
// The net under it: Claude Code shortens the conversation by itself only when
// the model's window is all but full ("Claude Code caps it at the model's
// context window", code.claude.com/docs/en/model-config). It was 400 thousand
// until 12-25, when five replies of board 21 were cut into at about 367.
export const COMPACT_AT = 1_000_000;
// For a board that is not handed on any more (brought back, or no note came
// of it): the agent's own shortening is all that keeps it from growing.
export const COMPACT_STAYS = 400_000;
// How long the note may take (a check gives a shorter time from the shell).
// The longest took 199 seconds, a first one sent back for its length (12-25).
export const TAKEOVER_WAIT = Number(process.env.ROYAL_TAKEOVER_WAIT_MS) || 480_000;
// How long its turn may go on once Royal has the note: nothing more is needed
// of it (one went on for 101 seconds, 12-25).
export const NOTE_END_WAIT = Number(process.env.ROYAL_NOTE_END_MS) || 10_000;
// And when it is to write its progress file anew then (12-30): what is left of
// that file to read, and PROGRESS_LONG characters to write, about two minutes.
export const FILE_WAIT = Number(process.env.ROYAL_FILE_WAIT_MS) || 240_000;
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

// Where a reply under way is told to finish what is in its hands.
export function finishAt(setting: string | undefined, window: number | null): number {
  const at = Math.round(takeoverAt(setting, window) * FINISH_PART);
  return window ? Math.min(at, Math.floor(window * FINISH_WINDOW_PART)) : at;
}

// ---- The board's progress file

// What lives on in a long piece of work, kept by its sessions in the board's
// own folder (J-119): the note repeated it from one session to the next and
// grew by 600 characters each time, to its limit at the fourteenth (12-25).
export const PROGRESS = 'progress.md';
// Where the details of what is over go from it (J-160): a new session starts
// with the whole of the first, and it only grew.
export const PROGRESS_STEPS = 'progress-steps.md';
// Given whole to a new session up to this many characters. Past it, it is
// written anew as the board is handed on (12-30, progress.ts), down to
// PROGRESS_LONG: with room to grow again, since each time it is written anew
// something can be left out that still holds.
export const PROGRESS_MAX = 24_000;
// Past this, the next step starts with a word to put it in order.
export const PROGRESS_LONG = PROGRESS_MAX / 2;

// Told once to a reply that has grown past finishAt. It is to end soon, at a
// clean place: told to finish "the piece you are on", sessions took that for all
// the person had approved, and many went on for long after (12-27).
export const finishAsk = (progress: string | null): string =>
  [
    '[Royal] This conversation has grown long, so after your next report Royal hands the board to a new session. This is from Royal, not the person, and it is no stop: nothing is wrong with the work.',
    'Finish only what is in your hands now: the command that runs, or the one change you are making, with the check of that change. A change is whole with every command it takes, and with what was switched off or taken out for it put back: what you leave must be able to stand as it is for hours. Do that much whole: do not cut it short, skip its check or settle for less to end sooner.',
    `Then start nothing more of what was approved, however much or little of it is left (the rest of a step too): ${progress ? `bring ${progress} up to date, and ` : ''}report as you always do. Say what is done and checked and what is left, exactly enough to go on from, with going on with the rest as your first option.`,
  ].join('\n');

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

// long: the progress file is longer than a new session is given. It is written
// anew once the note is in (writeAnew): asked for before it, a file that takes
// too long would leave the board with no note, and with no new session.
export const takeoverAsk = (progress: string | null, long = false): string => [
  "[Royal] This board's conversation has grown long, so its next message goes to a new session, which goes on with the board in your place. The person does not see this message or your reply. Do no work now and write no report: " +
    (progress && !long ? `bring ${progress} up to date, then ` : '') +
    `call take_over_note once, ${long ? `do what its answer asks for ${progress}, ` : ''}then end your reply with one word.`,
  ...(progress
    ? [
        long
          ? `${progress} is what lives on: what was settled and why, what did not work, what to be careful of. It is longer by now than a new session is given of it, so you write it anew once Royal has your note: leave it as it is until then. The note is this session's stretch, whole, also what you mean to put in that file: what was settled, what you checked and did, and what comes next. What the file has from before, leave out of the note.`
          : `${progress} is what lives on: what was settled and why, what did not work, what to be careful of. The new session gets that file whole, so put there what will still hold in later sessions, take out what no longer does, and leave out of the note what the file says. The note is this session's stretch: what you checked and did, and what comes next. For a part the file says all of, write that it is in the file. When the file cannot be written, put all of it in the note.`,
      ]
    : []),
  "The new session knows nothing of this conversation. Royal gives it, whole and as they are: the request, every word the person sent, your last report with its options, and the list of the files you changed. Do not repeat those. Write what only you know, so that it can go on without asking the person again and without doing over what is done:",
  '- decided: what was settled and why, the choices that were turned down too.',
  '- checked: what you found to be so, each with where you saw it (the file and line, the command, the page). Keep apart what you saw and what you take to be so.',
  '- done: what is done and where it stands now (branches, files, pull requests, runs), with exact names, paths and numbers.',
  '- next: what comes next, in order, and what the board waits for.',
  '- tried: what did not work, so that it is not tried again.',
  "- careful: what the person asked for that holds from here on, what must not be touched, and what a picture the person sent showed (the new session does not get pictures). When the work folder's instructions had you write something down under this session (a line on a session board, a task it owns), say what and where: the new session has the same name but is another session, and has to make it its own.",
  `If you took this board over yourself, put in what still holds of the note you were given${progress ? ', in the file or here' : ''}. Never write a secret's value in it: say where it is kept.`,
  `Royal takes a note of up to ${NOTE_MAX} characters in all, and sends a longer one back.`,
].join('\n');

// What the tool answers when it has the note.
export const NOTE_IN = 'Royal has the note, and the new session gets it. End your reply now with one word.';
// And when the progress file is longer than that session is given: Royal has
// just kept all of it beside it (progress.ts). The note is in, so the board is
// handed on whatever comes of this.
export const writeAnew = (progress: string, was: number): string =>
  [
    `Royal has the note, and the new session gets it. One thing is left: ${progress} is ${was} characters long, and that session is given only the first ${PROGRESS_MAX}. Royal has just put all of it, as it stands, in ${PROGRESS_STEPS} beside it, so nothing is lost by what you leave out.`,
    `Write ${PROGRESS} anew now, the whole file, in at most ${PROGRESS_LONG} characters: what was settled and why, what was turned down or did not work, what to be careful of, where the work stands and what comes next, all as far as it still holds, in fewer words and not copied over. Keep in it what your note says is in that file. If there is a part of it you have not read in this conversation, read that first.`,
    `Leave ${PROGRESS_STEPS} as it is, and do not give the note again. Then end your reply with one word.`,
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

export const when = (iso: string): string => {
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
// steps: the list of its steps, when it has them (J-159). beside: how much
// stands in the file beside its progress file (12-30): said, and not given.
export function carried(o: { request: string; rows: RecordRow[]; note: Note | null; files: string[]; stage: string | null; importance: string | null; steps?: string | null; trial?: { path: string; left: TrialLeft } | null; progress?: { path: string; text: string } | null; beside?: number | null }): string {
  const before = o.rows.slice(0, -1);
  const said = before.flatMap((r, i) => (r.kind === 'raise' || r.kind === 'button' ? [words(r, i + 1)] : []));
  const at = before.map((r) => r.kind).lastIndexOf('report');
  const note = o.note;
  const kept = o.progress;
  const long = !!kept && kept.text.length > PROGRESS_MAX;
  return [
    "[Royal] You take over this board from an earlier session of it, whose conversation had grown long. To the person it is one board that goes on: do not introduce yourself, do not ask again what is settled below, and do not do over what is done. The board's stage and importance stay as they are" + (o.stage ? ` (${[o.stage, o.importance].filter(Boolean).join(' · ')})` : '') + '.',
    `# The request\n${o.request}`,
    `# What the person has said since, oldest first, in their own words (${said.length})\n${said.join('\n') || '(nothing yet)'}`,
    at < 0 ? '' : `# The last report, as the person sees it: [${at + 1}] ${when(before[at]!.at)}\n${before[at]!.text}`,
    o.steps ? `# The steps of this work, as the person settled them\n${o.steps}` : '',
    `# Files the earlier session changed (${o.files.length})\n${o.files.map((f) => `- ${f}`).join('\n') || '(none by its file tools; what it changed with commands is in its note)'}`,
    kept ? `# The board's progress file (${kept.path}), kept by the sessions before you: go on keeping it\n${long ? kept.text.slice(0, PROGRESS_MAX) : kept.text}${long ? `\n(cut here at ${PROGRESS_MAX} of ${kept.text.length} characters: read the rest in the file)` : ''}` : '',
    o.beside ? `# ${PROGRESS_STEPS}, beside ${PROGRESS} in the board's folder (${o.beside} characters)\nWhat ${PROGRESS} held before it was made shorter, as it stood then. Where the two differ, ${PROGRESS} is right. What is only in ${PROGRESS_STEPS} is over, as a rule, but can have been left out by mistake: check it before you lean on it, and before you act against it. Look for what you need there by words; do not read it whole.` : '',
    o.trial ? trialText(o.trial) : '',
    note ? `# The earlier session's note\n${NOTE_PARTS.filter(([k]) => note[k]).map(([k, title]) => `## ${title}\n${note[k]}`).join('\n\n')}` : '',
    `# How to go on\nWhat the person said and decided holds. The note${kept ? ' and the progress file are the earlier sessions\'' : ' is the earlier session\'s'} own account: before your work leans on something in it, look at the real file or state. What is not here, do not guess: board_record gives any earlier report or word of this board, whole, by its number or by words in it.`,
    "The person's word now, which your reply answers:",
  ]
    .filter(Boolean)
    .join('\n\n');
}

// What stands in the board's folder for trials (J-160), by name and day. What a
// session left there, the next one does not know of: a line in the instructions
// had not one of them look (12-28), so Royal shows it the list.
// A name is what a trial wrote, not Royal's word: on one line, whatever is in it.
const TRIAL_LIST = 40;
export function trialText(t: { path: string; left: TrialLeft }, head = "# What earlier sessions left in the board's folder for trials"): string {
  const shown = t.left.list.slice(0, TRIAL_LIST);
  const word = (name: string): string => name.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, ' ').slice(0, 80);
  return `${head} (${t.path}), ${t.left.n}\n${shown.map((x) => `- ${word(x.name)} (made ${when(x.made)})`).join('\n')}${t.left.n > shown.length ? `\n- and ${t.left.n - shown.length} more` : ''}\nBefore you go on, look at what each is and whether something still runs in it, and delete there what the work ahead does not need.`;
}

// What the earlier session is given when the person takes the board back to it.
export function broughtBack(rows: RecordRow[], since: number, steps: string | null = null): string {
  const all = rows.slice(0, -1);
  const lines = all.flatMap((r, i) => (r.id <= since ? [] : r.kind === 'report' ? [`[${i + 1}] ${when(r.at)} · Report of the other session:\n${r.text}`] : [words(r, i + 1)]));
  return [
    '[Royal] The person brought this board back to you from the session that took it over from you. You go on with it, and it stays with you. This is what happened on the board since you left it; the reports are that session\'s, so look at the real state before you lean on them.',
    lines.join('\n\n') || '(nothing)',
    ...(steps ? [`The steps of this work, as the person settled them:\n${steps}`] : []),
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
