// The steps of a large board (J-159, 12-28 user via planning: "응 그렇게 정하고
// 바로 깔자"). Work whose parts are each put in place on their own went round
// the stages once a part, and Royal could not tell the next part from a fix:
// both were an option that "goes back to Turn". So the report with the plan
// gives the list of its steps, the person's Call settles it, and an option
// says so when it starts the next one. Each step goes through the stages once.
// A board that gave no list goes as it always did.
//
// A report is about one step, and not always the one the board is in: a watch
// left by an earlier step reports late, and the answer to a Raise may repeat
// the options of the report before it. "The next step" is the one after the
// step its report is about: counted from where the board was, a step was
// skipped and shown as done (12-28, a review that ran it).
import { type Stage, STAGES } from './flow';

export interface WorkStep {
  name: string;
  // What shows that it is over.
  end: string;
  // When it started. null: not yet.
  since: string | null;
  // The board that took it on, for when a step can be a board of its own. None can yet.
  board: number | null;
}

export interface Standing {
  list: WorkStep[];
  // The one the board is in, by its place in the list.
  at: number;
  // How many have started here: tells a word of the person's said in an earlier step.
  started: number;
  // The stage it started at, while no report has shown that it went on from
  // there: it cannot be over yet. null: one has.
  fresh: Stage | null;
  // The last report (its line in the record), when it is about an earlier step, and which.
  about: { report: number; at: number } | null;
}

// Kept in settings (board.<id>.steps) and not in the board's record, whose
// every unknown line an earlier Royal draws as the person's words.
export interface WorkSteps extends Standing {
  // How the board stood before a Call moved it, and on which report that was.
  // An option of the same report Called again (after 멈춤, or when the message
  // did not go) goes from there, not one step further.
  before: { report: number; steps: Standing | null; stage: Stage | null } | null;
}

// The list as a report's block gives it: a name each, and when it is over.
// null: it gives none. Empty: nothing is to do after the step the board is in.
const STEPS_MAX = 50;
export function readList(v: unknown): [string, string][] | null {
  if (!Array.isArray(v)) return null;
  const line = (x: unknown, max: number): string => (typeof x === 'string' ? x.trim().split('\n')[0]!.slice(0, max) : '');
  return v
    .map((x): [string, string] => (Array.isArray(x) ? [line(x[0], 80), line(x[1], 300)] : [line(x, 80), '']))
    // Royal numbers them ('3. …' goes, '3.1 …' is part of a name).
    .map(([name, end]): [string, string] => [name.replace(/^\d{1,2}[.)]\s+/, ''), end])
    .filter(([name]) => !!name)
    .slice(0, STEPS_MAX);
}

export function readSteps(value: string | undefined): WorkSteps | null {
  try {
    const s = JSON.parse(value ?? 'null') as WorkSteps | null;
    if (!s || !Array.isArray(s.list) || !Number.isInteger(s.at) || !s.list[s.at]) return null;
    return { ...s, started: s.started ?? 0, fresh: s.fresh ?? null, about: s.about ?? null, before: s.before ?? null };
  } catch {
    return null; // unreadable: as if it had none
  }
}

const plain = (s: string): string => s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const same = (a: string, b: string): boolean => plain(a) === plain(b);

// The step of the work a report's header names: "스텝 3/8".
export interface HeaderStep {
  n: number;
  of: number;
}

// An option that is Called. given: the list its report offers; next: it starts
// the next step. stage: where the board stood then. under: the person went on
// with a list offered before in words of their own, so its steps may be under
// way though none was settled.
export interface Called {
  report: number;
  given: [string, string][] | null;
  step: HeaderStep | null;
  next: boolean;
  stage: Stage | null;
  under: boolean;
}

// Where the steps stand after it. settled: the list is another than before;
// starts: a step starts.
export type After = Standing & { starts: boolean; settled: boolean };

const fromList = (list: [string, string][]): WorkStep[] => list.map(([name, end]) => ({ name, end, since: null, board: null }));
const begin = (list: WorkStep[], at: number, started: number, now: string, from: Stage | null): Standing => ({ list: list.map((s, i) => (i === at ? { ...s, since: now } : s)), at, started: started + 1, fresh: from ?? 'Preflop', about: null });

// The first list of a board: its Call starts the first step, wherever the board
// stood (a large one already open gets its first list late). Only when the
// person had gone on with that list in words of their own is a step of it
// under way: the one the report's header names.
function first(c: Called, now: string): After | null {
  // One step alone is no list of steps.
  if (!c.given || c.given.length < 2) return null;
  const list = fromList(c.given);
  const n = c.under && c.step?.of === list.length && c.step.n <= list.length ? c.step.n : 0;
  if (n && (!c.next || n === list.length)) return { ...begin(list, n - 1, 0, now, null), fresh: null, starts: false, settled: true };
  return { ...begin(list, n, 0, now, stageAtStart(c.stage, n > 0)), starts: true, settled: true };
}

// Whether "the next step" of a report is one the board has not come to: not
// when that report is about an earlier step, nor while the step the board is
// in has done nothing that was reported.
export const isNext = (had: Standing, report: number): boolean => had.fresh === null && had.about?.report !== report;

// What of a list given again is still to do: it may begin with steps that are
// done (the whole list, or from the step a late report is about). Not so for
// steps named alike, when it is no longer than what is left.
function toDo(given: [string, string][], done: WorkStep[], left: WorkStep[]): [string, string][] {
  if (given[0] && left[0] && same(given[0][0], left[0].name) && given.length <= left.length) return given;
  const k = given.findIndex(([name]) => !done.some((d) => same(d.name, name)));
  return k < 0 ? [] : given.slice(k);
}

// What a Call of an option makes of the steps. What is done stays, whatever a
// new list says: it is of those still to do, from the one the board is in.
// null: the Call changes nothing.
export function called(had: Standing | null, c: Called, now: string): After | null {
  if (!had) return first(c, now);
  const next = c.next && isNext(had, c.report);
  const current = had.list[had.at]!;
  const done = had.list.slice(0, had.at + (next ? 1 : 0));
  const left = had.list.slice(done.length);
  let todo = c.given && toDo(c.given, done, left);
  // No list, or one with nothing after the step the board is in while the
  // option goes on to the next (it is for the report's other options).
  if (!todo || (next && !todo.length)) return next && left.length ? { ...begin(had.list, done.length, had.started, now, 'Preflop'), starts: true, settled: false } : null;
  // The one the board is in is not over unless the option starts the next.
  // Checked already, or alone, it stays though the list leaves it out; before
  // its check, the first of the list is what it has become (split, or named anew).
  if (!next && (!todo.length || ((c.stage === 'River' || c.stage === 'Showdown') && !todo.some(([name]) => same(name, current.name))))) todo = [[current.name, current.end], ...todo];
  const list = [...done, ...fromList(todo)];
  const at = done.length;
  const settled = list.length !== had.list.length || list.some((s, i) => s.name !== had.list[i]!.name || s.end !== had.list[i]!.end);
  if (next || !same(list[at]!.name, current.name)) return { ...begin(list, at, had.started, now, stageAtStart(c.stage, next)), starts: true, settled };
  return settled ? { ...had, list: list.map((s, i) => (i === at ? { ...s, since: current.since } : s)), starts: false, settled } : null;
}

// A report's header that names the next step, after a Call that did not say
// where it goes: the board goes there, as its stage goes forward (the person
// may have sent it on in words of their own, or the option did not say so).
// One step at a time: a number further on is a slip as a rule, and would show
// steps as done that are not.
export const reached = (had: Standing, step: HeaderStep | null, now: string): Standing | null => (step?.n === had.at + 2 && step.n <= had.list.length ? begin(had.list, had.at + 1, had.started, now, 'Preflop') : null);

const later = (a: Stage, b: Stage): boolean => STAGES.indexOf(a) > STAGES.indexOf(b);

// A report has come (its line in the record): which step it is about, and
// whether the one the board is in has done something by it. late: it is of work
// an earlier step left, as far as is known without a number in its header;
// answers: it is what a Call led to, not the answer to a Raise (which may only
// say again what stood there).
export function reported(s: WorkSteps, report: number, h: { stage: Stage | null; step: HeaderStep | null } | null, late: boolean, answers: boolean): WorkSteps {
  const step = h?.step ?? null;
  const earlier = step ? step.n - 1 < s.at : late;
  // (A number further on is a slip: the step the board is in has reported.)
  const its = step ? step.n - 1 >= s.at : !late && answers;
  const did = !!s.fresh && its && (h?.stage ? later(h.stage, s.fresh) || (answers && h.stage !== 'Preflop') : answers);
  return { ...s, fresh: did ? null : s.fresh, about: earlier ? { report, at: step ? step.n - 1 : Math.max(0, s.at - 1) } : null };
}

// The stage of a board as a step starts. The next step has done nothing yet
// but its plan. The first of a list goes on from the look at the real state
// that the plan was made from.
export const stageAtStart = (stage: Stage | null, next: boolean): Stage | null => (stage === null ? null : next || (stage !== 'Preflop' && stage !== 'Flop') ? 'Preflop' : stage);

// How many come after the one the board is in.
export const stepsLeft = (s: { list: unknown[]; at: number } | null): number => (s ? s.list.length - 1 - s.at : 0);

// ---- What a session is told

const over = (s: { end: string }): string => (s.end ? ` It is over when: ${s.end}` : '');

// The line Royal ends the person's word with, so that the session and the card
// never count differently.
export function stepLine(s: Standing, how: { starts?: boolean; settled?: boolean } = {}): string {
  const now = s.list[s.at]!;
  const n = `${s.at + 1} of ${s.list.length}`;
  return `[Royal] ${how.settled ? 'The steps are settled as your report gave them. ' : ''}${how.starts ? `Step ${n} starts: ${now.name}.` : `The board is in step ${n}: ${now.name}.`}${over(now)}`;
}
// A list was offered, and the Call is in words of the person's own.
export const NOT_SETTLED = '[Royal] The steps your report gave are not settled: the person goes on in words of their own. Give the whole list again in your next report, changed as they say, and name in its header the step that report is about.';

// The whole list, for a session that takes the board over and for Iris.
export function stepsText(s: { list: { name: string; end: string }[]; at: number }): string {
  return s.list.map((x, i) => `${i + 1}. ${x.name}: ${i < s.at ? 'done' : `${i === s.at ? 'the one the board is in' : 'to do'}.${over(x)}`}`).join('\n');
}
