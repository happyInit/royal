// Which repos write a word in their files, by the program alone (12-25): the
// map keeps what its readers took for a relation, so a host's name in a
// settings file may be in no line of it. Files and line numbers only, never
// what a line says. The catalog searches the versions Royal holds; the rerun
// tool (rerun/) the commits a question fixes.
import type { Written } from './types';

// One repo to search: its name, the search itself, and the parts whose text
// may be read (the others' hits are left out).
export interface TextPlace {
  name: string;
  find: (stop: AbortSignal) => Promise<Map<string, Written>>;
  parts: () => { part: string; generated: boolean }[];
}

// Where a word is written: the files of each repo. late: repos not searched
// before the time was up; failed: those git could not search; of: how many in
// all; oldest: when the copy taken longest ago was taken (null: at fixed commits).
export interface TextFound {
  repos: { where: string; files: ({ part: string; generated: boolean } & Written)[] }[];
  of: number;
  late: string[];
  failed: string[];
  oldest: string | null;
}

// Repos searched at once, every question's together, first come first served.
const AT_ONCE = 8;

export class TextSearch {
  private busy = 0;
  private readonly waiting: (() => void)[] = [];

  // ms: when to stop, for a word that is everywhere. What was not searched is named.
  async run(places: TextPlace[], ms: number, oldest: string | null = null): Promise<TextFound> {
    const out: TextFound = { repos: [], of: places.length, late: [], failed: [], oldest };
    const stop = AbortSignal.timeout(ms);
    await Promise.all(
      places.map((p) =>
        this.inTurn(async () => {
          if (stop.aborted) return void out.late.push(p.name);
          let hits: Map<string, Written>;
          try {
            hits = await p.find(stop);
          } catch {
            (stop.aborted ? out.late : out.failed).push(p.name);
            return;
          }
          if (!hits.size) return;
          const files = p.parts().flatMap((f) => {
            const w = hits.get(f.part);
            return w ? [{ part: f.part, generated: f.generated, ...w }] : [];
          });
          if (files.length) out.repos.push({ where: p.name, files });
        }),
      ),
    );
    out.repos.sort((a, b) => (a.where < b.where ? -1 : 1));
    return out;
  }

  private async inTurn(run: () => Promise<void>): Promise<void> {
    // A place in line is handed on, so busy stays as it is.
    if (this.busy >= AT_ONCE) await new Promise<void>((go) => this.waiting.push(go));
    else this.busy++;
    try {
      await run();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.busy--;
    }
  }
}
