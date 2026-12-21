// The refresh button (J-75 ①, 12-21 user: "최신화 버튼을 만들고 그거 한번 누르면
// 전부 다 진행되면 좋겠는데"). One press brings what Royal knows up to date, a
// step at a time: every source fetched and read again where it changed → the
// repos new under the chosen accounts read → the new places described → the
// places new or changed mapped again → the items inside described.
//
// After the first SSOT build, and after a source is added or read again, the
// last three steps follow by themselves (the first build goes on to the map
// without a press). Nothing runs when the app starts, and nothing starts again
// by itself after a stop for the week's usage: the button says why, and a
// press goes on. The person can hold it (멈춤); the hold is kept across
// restarts, and 이어 하기 goes on from the step it stopped at.
import type { DatabaseSync } from 'node:sqlite';

export type RefreshStep = 'fetch' | 'new' | 'places' | 'map' | 'items';
export const PRESS_STEPS: RefreshStep[] = ['fetch', 'new', 'places', 'map', 'items'];
export const FOLLOW_STEPS: RefreshStep[] = ['places', 'map', 'items'];

// How a step ended: done, held by the person, or it could not run and why.
// A step done can still say what it left (for example places it could not
// describe, which the next press tries again).
export interface StepEnd {
  ended: 'done' | 'paused' | 'blocked';
  why?: string;
  note?: string;
}

// A step of the run going now or of the last one, and how it went.
export interface StepRow {
  step: RefreshStep;
  state: 'wait' | 'run' | 'done' | 'missed' | 'paused';
  why?: string;
  note?: string;
}

export interface RefreshState {
  running: boolean;
  // The person held it: nothing follows by itself until a press.
  held: boolean;
  // A press (all five steps) or a follow (the last three).
  pressed: boolean;
  steps: StepRow[];
  // The step running now, or the one a stopped run goes on from; null when none.
  step: RefreshStep | null;
  // How far that step is, and what it is on.
  done: number;
  total: number;
  name: string | null;
  // When a press last went through every step (one that could not run is gone through too).
  lastAt: string | null;
  startedAt?: string;
  endedAt?: string;
}

// What a step is given.
export interface StepRun {
  // Says how far the step is.
  note(done: number, total: number, name?: string | null): void;
  // A person pressed (the button or 이어 하기): a part's own hold is lifted
  // and what failed before is tried again (once in a run: runId says which).
  press: boolean;
  runId: string;
  // True once the person holds it: the step stops as soon as it can.
  stopped(): boolean;
}

export type Steps = Record<RefreshStep, (run: StepRun) => Promise<StepEnd>> & {
  // Holds the part a step runs, so that step returns soon.
  pause(step: RefreshStep): void;
};

const HELD = 'refresh.held';
const LAST = 'refresh.last';
// The run going or stopped (its steps, and the one to go on from): kept so
// that after a restart the button says where it stopped.
const KEPT = 'refresh.stopped';

export class Refresh {
  private st: RefreshState;
  private stopping = false;
  // A follow asked for while a run went: one more after it.
  private again = false;
  private working: Promise<void> | null = null;

  constructor(
    private readonly db: DatabaseSync,
    private readonly steps: Steps,
    private readonly emit: (s: RefreshState) => void,
  ) {
    const kept = this.kept();
    this.st = {
      running: false,
      held: this.isHeld(),
      pressed: kept?.pressed ?? false,
      // A step that was going when the app closed shows as stopped there.
      steps: (kept?.steps ?? []).map((r) => (r.state === 'run' ? { ...r, state: 'paused' } : r)),
      step: kept?.step ?? null,
      done: 0,
      total: 0,
      name: null,
      lastAt: this.get(LAST),
    };
  }

  state(): RefreshState {
    this.st.held = this.isHeld();
    return this.st;
  }

  // The button: every step from the first. A press while a run goes changes nothing.
  start(): RefreshState {
    if (this.st.running) return this.state();
    this.setHeld(false);
    this.go(true, PRESS_STEPS, true, []);
    return this.state();
  }

  // 이어 하기: the stopped run, from the step it stopped at; with none, a press.
  resume(): RefreshState {
    if (this.st.running) return this.state();
    const from = this.st.step;
    if (!from) return this.start();
    this.setHeld(false);
    const all = this.st.pressed ? PRESS_STEPS : FOLLOW_STEPS;
    this.go(this.st.pressed, all.slice(Math.max(0, all.indexOf(from))), true, this.st.steps);
    return this.state();
  }

  // 멈춤: held (kept across restarts); the step going stops as soon as it can.
  pause(): RefreshState {
    this.setHeld(true);
    if (this.st.running && this.st.step && !this.stopping) {
      this.stopping = true;
      this.steps.pause(this.st.step);
    }
    this.emit(this.state());
    return this.st;
  }

  // After the first build, and after a source is added or read again: the
  // last three steps, unless the person holds it. While a run goes, once more
  // after it, so what came in meanwhile is not left.
  follow(): void {
    if (this.isHeld()) return;
    if (this.st.running) {
      this.again = true;
      return;
    }
    this.go(false, FOLLOW_STEPS, false, []);
  }

  // How far the step going is, from its part's own progress.
  note(step: RefreshStep, done: number, total: number, name: string | null = null): void {
    if (!this.st.running || this.st.step !== step) return;
    if (done === this.st.done && total === this.st.total && name === this.st.name) return;
    Object.assign(this.st, { done, total, name });
    this.emit(this.state());
  }

  // Ends when the run going now ends (at once when none goes).
  settled(): Promise<void> {
    return this.working ?? Promise.resolve();
  }

  private go(pressed: boolean, list: RefreshStep[], byPerson: boolean, before: StepRow[]): void {
    const all = pressed ? PRESS_STEPS : FOLLOW_STEPS;
    // Steps before the one it goes on from keep how they went.
    const rows: StepRow[] = all.map((step): StepRow => (list.includes(step) ? { step, state: 'wait' } : (before.find((r) => r.step === step) ?? { step, state: 'wait' })));
    Object.assign(this.st, { running: true, pressed, steps: rows, step: list[0] ?? null, done: 0, total: 0, name: null, startedAt: new Date().toISOString(), endedAt: undefined });
    this.stopping = false;
    this.again = false;
    this.working = this.run(list, byPerson).finally(() => {
      this.working = null;
    });
  }

  private async run(list: RefreshStep[], byPerson: boolean): Promise<void> {
    let stoppedAt: RefreshStep | null = null;
    for (let i = 0; i < list.length; i++) {
      const step = list[i]!;
      const row = this.st.steps.find((r) => r.step === step)!;
      Object.assign(row, { state: 'run', why: undefined, note: undefined });
      Object.assign(this.st, { step, done: 0, total: 0, name: null });
      this.keep();
      this.emit(this.state());
      let end: StepEnd;
      try {
        end = await this.steps[step]({ note: (d, t, n) => this.note(step, d, t, n ?? null), press: byPerson, runId: this.st.startedAt ?? '', stopped: () => this.stopping });
      } catch (e) {
        // The kind of failure only; a part's own log has the rest.
        end = { ended: 'blocked', why: (e as Error).message.slice(0, 200) };
      }
      if (end.ended === 'paused') {
        row.state = 'paused';
        stoppedAt = step;
        break;
      }
      row.state = end.ended === 'done' ? 'done' : 'missed';
      if (end.why) row.why = end.why;
      if (end.note) row.note = end.note;
      if (this.stopping) {
        stoppedAt = list[i + 1] ?? null;
        break;
      }
    }
    const ended = new Date().toISOString();
    Object.assign(this.st, { running: false, done: 0, total: 0, name: null, endedAt: ended });
    if (stoppedAt) {
      // Held: a part held on its own is the person's hold too, so the button says 이어 하기.
      this.setHeld(true);
      this.st.step = stoppedAt;
      this.keep();
    } else {
      this.st.step = null;
      this.db.prepare('DELETE FROM settings WHERE key = ?').run(KEPT);
      if (this.st.pressed) {
        this.st.lastAt = ended;
        this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(LAST, ended);
      }
    }
    this.stopping = false;
    this.emit(this.state());
    if (!stoppedAt && this.again) this.follow();
  }

  private keep(): void {
    const value = JSON.stringify({ pressed: this.st.pressed, step: this.st.step, steps: this.st.steps });
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(KEPT, value);
  }

  private kept(): { pressed: boolean; step: RefreshStep | null; steps: StepRow[] } | null {
    const v = this.get(KEPT);
    if (!v) return null;
    try {
      const o = JSON.parse(v) as { pressed?: unknown; step?: unknown; steps?: unknown };
      const isStep = (s: unknown): s is RefreshStep => typeof s === 'string' && (PRESS_STEPS as string[]).includes(s);
      const steps = Array.isArray(o.steps) ? (o.steps as StepRow[]).filter((r) => isStep(r?.step)) : [];
      return { pressed: o.pressed === true, step: isStep(o.step) ? o.step : null, steps };
    } catch {
      return null;
    }
  }

  private get(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r ? r.value : null;
  }

  private isHeld(): boolean {
    return this.get(HELD) !== null;
  }

  private setHeld(on: boolean): void {
    if (on) this.db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING").run(HELD);
    else this.db.prepare('DELETE FROM settings WHERE key = ?').run(HELD);
  }
}
