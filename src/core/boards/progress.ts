// A board's progress file grown long (12-30). A new session is given the first
// PROGRESS_MAX characters of it, and the sessions of a long board added to it
// for days and took little out, so each new one began with only a part. It was
// put in order only as a step started, and a board can go on for days without
// one. Now it is as the board is handed on: Royal keeps the whole of it, as it
// stands, in the file beside it, and the session then writes it anew, short.
// Royal does the keeping: no line is lost whatever the session leaves out, and
// a session that wrote a long file out again would need longer than a hand-over
// may take. The agent keeps its own memory so: an index loaded up to a size,
// the details in files beside it (code.claude.com/docs/en/memory, "How it works").
import * as fs from 'node:fs';
import * as path from 'node:path';
import { PROGRESS, PROGRESS_MAX, PROGRESS_STEPS, when } from './takeover';

// The line that stands above each copy Royal puts there. A line of the
// progress file itself can begin like it, so it is known by all its words.
const AS_THEN = `: ${PROGRESS} as it stood then. Where the two differ, ${PROGRESS} is right.`;
const COPY = new RegExp(String.raw`^# \[Royal\] \d{4}-\d\d-\d\d \d\d:\d\d${AS_THEN.replace(/\./g, String.raw`\.`)}$`, 'gm');

// A file of the board's folder as it stands ('' when there is none). Not
// through a link: that is a file somewhere else.
function own(file: string): string {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return '';
  if (!st.isFile()) throw new Error('not a file of its own');
  return fs.readFileSync(file, 'utf8');
}

// How much stands in the file beside it. null: nothing, or it cannot be read.
export function besideOf(dir: string | null): number | null {
  try {
    return (dir && own(path.join(dir, PROGRESS_STEPS)).trim().length) || null;
  } catch {
    return null;
  }
}

// Keeps a progress file that is longer than a new session is given, whole and
// with the time, at the end of the file beside it. The progress file stays as
// it is. Gives how long it is; null: a new session gets it whole, or it could
// not be kept, and then nothing is asked of the session.
export function setAside(dir: string, now = new Date()): number | null {
  try {
    const text = own(path.join(dir, PROGRESS));
    const was = text.trim().length;
    if (was <= PROGRESS_MAX) return null;
    const beside = path.join(dir, PROGRESS_STEPS);
    const had = own(beside);
    const copy = `# [Royal] ${when(now.toISOString())}${AS_THEN}\n\n${text}${text.endsWith('\n') ? '' : '\n'}`;
    // The last copy, when the file was only added to since (it was not written
    // anew): every line of it is in this one too, in the same order, so this
    // one takes its place. The same words do not pile up from one time to the next.
    const at = [...had.matchAll(COPY)].at(-1)?.index;
    if (at !== undefined) {
      const last = had.slice(at).split('\n').slice(1).filter((l) => l.trim());
      let n = 0;
      for (const l of text.split('\n')) if (n < last.length && l === last[n]) n++;
      if (n === last.length) {
        const made = `${beside}.${process.pid}`;
        try {
          fs.writeFileSync(made, had.slice(0, at) + copy, { flag: 'wx' });
          fs.renameSync(made, beside);
        } finally {
          fs.rmSync(made, { force: true }); // one that could not be finished
        }
        return was;
      }
    }
    fs.appendFileSync(beside, `${!had ? '' : had.endsWith('\n') ? '\n' : '\n\n'}${copy}`);
    return was;
  } catch (e) {
    console.error(`[progress] ${(e as Error).message.slice(0, 120)}`);
    return null;
  }
}
