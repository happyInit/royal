// Describing the SSOT (step 3-나, J-55 · J-56). After the program's reading,
// an AI writes what each place is and where it is deployed, then the items
// inside the places, a file at a time, in the background, while work can
// already start. The refresh button runs it (J-75, refresh.ts): the places,
// then the map, then the items; after the first build and after a source is
// added or read again those steps follow without a press (12-21 사용자: "이런건
// 자동으로 구성이 되어야지"). The person can hold it, and it stops by itself
// when the week's usage reaches WEEK_STOP. The program picks and reads what is
// handed over and passes it through the net; the AI run gets that text only:
// no tools, no MCP servers, in an empty folder of Royal's (so no folder's
// settings, hooks or session board apply to it).
import { spawn } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import type { WorkModels } from '../models';
import { type Catalog, type LinkCounts, linkBasis } from '../ssot/catalog';
import { itemTexts } from '../ssot/formats';
import type { AgentPlugin, Command } from '../types';
import { net } from './net';

type Phase = 'places' | 'items';

export interface Estimate {
  // A share of the weekly usage, from what earlier runs measured; null until
  // at least two percent were measured.
  percent: number | null;
  basis: 'measured' | 'unmeasured' | 'no-usage';
}

export interface DescribeState {
  running: boolean;
  // Between going on and the first run (links are made, the week is read).
  starting: boolean;
  paused: boolean;
  // The person held it ('멈춤'): kept across restarts, so nothing starts by
  // itself until '이어 하기'.
  held: boolean;
  phase: Phase | null;
  // The source an items run is for (null: all).
  source: number | null;
  // Places (one per repo): all, described, left.
  places: number;
  described: number;
  left: number;
  // The items inside the places (not machine-made, not kept by name only,
  // in sources that can hand over their text): described after the places.
  items: { total: number; described: number; left: number; files: number; filesLeft: number };
  // Failed in this run (places and files).
  failed: number;
  // Places that hold no item besides their own (J-55: mostly code repos).
  empty: number;
  // Links between places and the deploy items that run them (J-55), by reason.
  links: LinkCounts;
  // Who writes: the agent and model of the simple work.
  agent: string | null;
  model: string | null;
  // The plan's weekly usage in whole percents, when this run started and now.
  // Other sessions' use on this computer is in it too.
  week: { start: number | null; now: number | null; resetsAt: string | null };
  // Describing stops by itself at this share of the week's usage.
  weekStop: number;
  // This run by the agent's own count (a local estimate in dollars), and how
  // many values the net masked in what was handed over.
  spent: { costUsd: number; runs: number; masked: number };
  // What the places left and the items left would take.
  estimate: Estimate;
  itemsEstimate: Estimate;
  // Why it does not run (no agent that works without a screen, repeated failures).
  blocked: string | null;
  startedAt?: string;
  endedAt?: string;
}

const AT_ONCE = 2;
const RUN_MS = 180_000;
// Describing stops by itself when the plan's weekly usage reaches this share,
// so the person's own work keeps its room (12-21); a press of the refresh button goes on.
export const WEEK_STOP = 70;
// Set by the map work (J-60 2) once every place went through both of its
// steps; the map work reads it to say the map is complete (MapWork.built).
// Describing no longer waits for it (12-21 12:55, J-64 changed).
export const MAP_READY = 'map.ready';
const HELD = 'describe.held';
const USAGE_EVERY = 10;
// The first runs of a start all failing at no cost means something is wrong for all (sign-in, the agent).
const FIRST_FAILS = 3;
// One run describes at most this many items of a file, from at most this much text.
const ITEMS_PER_RUN = 25;
const CARD_CHARS = 9000;
const ITEM_CHARS = 1500;

const PLACE_INSTRUCTIONS = [
  'You write one entry of a catalog a team uses to find its way around its systems.',
  'The message is a card about one repository, made by a program from a few of its files.',
  'Values that looked like secrets were replaced with ‹가림›.',
  'Answer only from the card. When the card does not show something, write 모름 instead of guessing.',
  'Reply with a single JSON object and nothing else: {"what": "...", "where": "..."}.',
  'what: what this repository is or does, one Korean sentence of at most 80 characters.',
  'where: where it is deployed or run, one Korean sentence naming the evidence on the card (a deploy item, a workflow, a chart), or 모름.',
].join(' ');

const ITEM_INSTRUCTIONS = [
  'You write entries of a catalog a team uses to find its way around its systems.',
  'The message lists numbered items of one file of a repository, each with its text, made by a program.',
  'Values that looked like secrets were replaced with ‹가림›.',
  'Answer only from the message. When it does not show what an item is for, write 모름.',
  'Reply with a single JSON object and nothing else, mapping each number to one Korean sentence of at most 80 characters that says what the item is or does: {"1": "...", "2": "..."}.',
].join(' ');

type Job =
  | { kind: 'place'; item: number; source: number }
  | { kind: 'file'; source: number; part: string; items: { id: number; locator: string; kind: string; name: string }[] };

// Runs a command with text on stdin. Neither the text nor the answer is ever logged.
export function runWith(cmd: Command, input: string, ms: number): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd.file, cmd.args, { cwd: cmd.cwd, env: cmd.env, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => {
      p.kill('SIGTERM');
      reject(new Error('timed out'));
    }, ms);
    // Read as text, so that a character whose bytes come in two pieces stays whole.
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (c: string) => {
      if (out.length < 8 << 20) out += c;
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: out });
    });
    p.stdin.on('error', () => undefined);
    p.stdin.end(input);
  });
}

// The one JSON object in an answer; anything around it is dropped.
function jsonIn(text: string): Record<string, unknown> | null {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a === -1 || b <= a) return null;
  try {
    const o = JSON.parse(text.slice(a, b + 1)) as unknown;
    return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const sentence = (v: unknown): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, 200) : '');

export function parseDescription(text: string): string | null {
  const o = jsonIn(text);
  const what = o ? sentence(o.what) : '';
  if (!what) return null;
  return `${what}\n배포: ${sentence(o!.where) || '모름'}`;
}

// Number -> sentence, for the numbers asked; the rest stay undescribed.
export function parseItemDescriptions(text: string, n: number): Map<number, string> {
  const o = jsonIn(text);
  const out = new Map<number, string>();
  if (!o) return out;
  for (let k = 1; k <= n; k++) {
    const d = sentence(o[String(k)]);
    if (d) out.set(k, d);
  }
  return out;
}

const README = /^readme(\.(md|markdown|rst|txt))?$/i;
const MANIFESTS = ['package.json', 'go.mod', 'pyproject.toml', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'requirements.txt', 'Gemfile', 'composer.json', 'setup.py'];

// A few lines of a file, by what it is.
function excerpt(file: string, raw: string): string {
  const name = file.split('/').pop() ?? file;
  if (README.test(name)) return raw.slice(0, 2500);
  if (name === 'package.json') {
    try {
      const p = JSON.parse(raw) as Record<string, unknown>;
      const keys = (o: unknown): string[] => (o && typeof o === 'object' ? Object.keys(o) : []);
      return JSON.stringify({ name: p.name, description: p.description, scripts: keys(p.scripts), dependencies: keys(p.dependencies).slice(0, 30) }, null, 1);
    } catch {
      return raw.slice(0, 800);
    }
  }
  // Build steps only: ENV and ARG lines can carry values.
  if (/^Dockerfile/i.test(name)) return raw.split('\n').filter((l) => /^\s*(FROM|EXPOSE|CMD|ENTRYPOINT|WORKDIR|LABEL)\b/i.test(l)).join('\n').slice(0, 1200);
  if (file.startsWith('.github/workflows/')) return raw.slice(0, 1500);
  return raw.slice(0, 1000);
}

// A file's items in runs of at most ITEMS_PER_RUN.
function fileJobs(files: { source: number; part: string; items: { id: number; locator: string; kind: string; name: string }[] }[]): Job[] {
  const jobs: Job[] = [];
  for (const f of files) for (let k = 0; k < f.items.length; k += ITEMS_PER_RUN) jobs.push({ kind: 'file', source: f.source, part: f.part, items: f.items.slice(k, k + ITEMS_PER_RUN) });
  return jobs;
}

export class Describer {
  private st: DescribeState;
  // The describe_runs row of the phase going now.
  private runRow: number | null = null;
  private failedPlaces = new Set<number>();
  // Files tried since the app started (described in part, or failed): not
  // tried again by itself until the next start, so an answer that leaves
  // items out never makes describing go round (12-21).
  private triedFiles = new Set<string>();
  private tokens = 0;
  private calls = 0;
  // Between a press and the run going: a second press then does not start a
  // second run (12-21: quick presses started eight runs side by side).
  private starting = false;
  // The work going now, to wait for (the refresh button's steps, J-75).
  private working: Promise<void> | null = null;

  constructor(
    private readonly db: DatabaseSync,
    private readonly catalog: Catalog,
    private readonly models: WorkModels,
    private readonly agents: () => AgentPlugin[],
    private readonly workDir: string,
    private readonly emit: (s: DescribeState) => void,
    private readonly off = false,
  ) {
    const none: Estimate = { percent: null, basis: 'unmeasured' };
    this.st = {
      running: false, starting: false, paused: false, held: false, phase: null, source: null,
      places: 0, described: 0, left: 0, items: { total: 0, described: 0, left: 0, files: 0, filesLeft: 0 },
      failed: 0, empty: 0, links: { places: 0, confirmedPlaces: 0, confirmed: 0 }, agent: null, model: null,
      week: { start: null, now: null, resetsAt: null }, weekStop: WEEK_STOP, spent: { costUsd: 0, runs: 0, masked: 0 },
      estimate: none, itemsEstimate: none, blocked: null,
    };
  }

  state(): DescribeState {
    this.st.held = this.held();
    const c = this.catalog.placeCounts();
    this.st.places = c.places;
    this.st.described = c.described;
    this.st.left = c.places - c.described;
    this.st.empty = c.empty;
    const i = this.catalog.itemCounts();
    this.st.items = { total: i.items, described: i.described, left: i.items - i.described, files: i.files, filesLeft: i.filesLeft };
    // Read from the stored links, not kept from the last run: after a restart
    // no run has filled them.
    this.st.links = this.catalog.linkCounts();
    this.st.estimate = this.estimate('places', this.st.left);
    this.st.itemsEstimate = this.estimate('items', fileJobs(this.catalog.undescribedFiles()).length);
    return this.st;
  }

  // A run that was going when the app closed goes on, as far as it was
  // pressed: the places (always all of them), or the items of the one source
  // or of all sources the person pressed for. A run kept before the scope was
  // recorded is closed without going on, so no press is widened (12-21: one
  // source's items would have gone on for every source).
  unfinished(): { items: boolean; source: number | null } | null {
    const r = this.db.prepare('SELECT phase, scope FROM describe_runs WHERE ended_at IS NULL ORDER BY id DESC').all() as unknown as { phase: string | null; scope: string | null }[];
    if (!r.length) return null;
    this.db.prepare('UPDATE describe_runs SET ended_at = started_at WHERE ended_at IS NULL').run();
    const items = r.find((x) => x.phase === 'items' && x.scope !== null);
    if (items) return { items: true, source: items.scope === 'all' ? null : Number(items.scope) };
    return r.some((x) => x.phase === 'places') ? { items: false, source: null } : null;
  }

  // The person holds it: the run stops after the runs going now, and nothing
  // starts by itself, after a restart too.
  pause(): DescribeState {
    this.setHeld(true);
    if (this.st.running) this.st.paused = true;
    this.emit(this.state());
    return this.st;
  }

  // '이어 하기' or '다시': lifts the hold and, when nothing runs, tries again
  // what failed or was left out (a press while a run goes only goes on with it).
  resume(): Promise<DescribeState> {
    this.setHeld(false);
    if (!this.st.running && !this.starting) {
      this.failedPlaces.clear();
      this.triedFiles.clear();
    }
    return this.start({ items: true });
  }

  // Describes what is left and waits until it ends: the refresh button's steps
  // (J-75), the places, or with items the places left and then the items
  // inside. Describing no longer starts by itself (at start, after a reading,
  // when the week starts again): the refresh button runs it. A press lifts a
  // hold, and with retry tries again what failed (once in a refresh: its
  // second describing step does not ask the same failed place again); a run
  // that follows a reading by itself does not run while held. Says how it
  // ended, and why when it could not run.
  async run(opts: { items: boolean; press: boolean; retry?: boolean }): Promise<{ ended: 'done' | 'paused' | 'blocked'; why?: string }> {
    if (opts.press) this.setHeld(false);
    else if (this.held()) return { ended: 'paused' };
    if (opts.retry && !this.st.running && !this.starting) {
      this.failedPlaces.clear();
      this.triedFiles.clear();
    }
    await this.start({ items: opts.items });
    await this.settled();
    const s = this.state();
    if (s.blocked) return { ended: 'blocked', why: s.blocked };
    if (s.held) return { ended: 'paused' };
    return { ended: 'done' };
  }

  // Ends when the work going now ends (at once when none goes).
  settled(): Promise<void> {
    return this.working ?? Promise.resolve();
  }

  private held(): boolean {
    return this.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(HELD) !== undefined;
  }

  private setHeld(on: boolean): void {
    if (on) this.db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING").run(HELD);
    else this.db.prepare('DELETE FROM settings WHERE key = ?').run(HELD);
  }

  // Stops for the week when its usage reached WEEK_STOP. Nothing starts again
  // by itself when the week starts again (J-75): the refresh button says why,
  // and a press goes on.
  private weekFull(): boolean {
    const now = this.st.week.now;
    if (now === null || now < WEEK_STOP) return false;
    const at = this.st.week.resetsAt ? Date.parse(this.st.week.resetsAt) : NaN;
    const when = Number.isFinite(at) && at > Date.now() ? new Date(at) : null;
    this.st.blocked = `이번 주 사용량이 ${now}%라 멈췄습니다(${WEEK_STOP}%에서 멈춤).${when ? ` ${when.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}에 사용량이 다시 차면 최신화로 이어 갈 수 있습니다.` : ''}`;
    return true;
  }

  // Describes the places left (the reading's end starts this) and, when asked,
  // the items inside them, for every source or one. Returns at once.
  async start(opts: { items?: boolean; source?: number } = {}): Promise<DescribeState> {
    if (this.st.running || this.starting) {
      this.st.paused = false;
      this.emit(this.state());
      return this.st;
    }
    this.starting = true;
    this.st.starting = true;
    this.emit(this.state());
    try {
      return await this.begin(opts);
    } finally {
      this.starting = false;
      this.st.starting = false;
      this.emit(this.state());
    }
  }

  private async begin(opts: { items?: boolean; source?: number }): Promise<DescribeState> {
    this.st.blocked = null;
    if (this.off) {
      this.st.blocked = '점검 중이라 AI로 설명을 달지 않습니다.';
      this.emit(this.state());
      return this.st;
    }
    let launch: { agent: string; args: string[] };
    try {
      launch = await this.models.launch('simple');
    } catch {
      this.st.blocked = '모델을 고를 수 있는 에이전트가 없습니다.';
      this.emit(this.state());
      return this.st;
    }
    const agent = this.agents().find((a) => a.id === launch.agent);
    if (!agent?.workCommand || !agent.readWork) {
      this.st.blocked = '이 에이전트는 화면 없이 일을 돌리지 못합니다.';
      this.emit(this.state());
      return this.st;
    }
    // The cards carry the links, so they are made first (an agent to write is there).
    this.st.links = await this.catalog.linkDeploys();
    const phases: Phase[] = [];
    if (this.placeJobs(opts.source).length) phases.push('places');
    if (opts.items && this.itemJobs(opts.source).length) phases.push('items');
    if (!phases.length) {
      this.emit(this.state());
      return this.st;
    }
    Object.assign(this.st, {
      running: true, paused: false, phase: phases[0], source: opts.source ?? null, failed: 0, agent: agent.id,
      model: launch.args.includes('--model') ? (launch.args[launch.args.indexOf('--model') + 1] ?? null) : null,
      spent: { costUsd: 0, runs: 0, masked: 0 }, startedAt: new Date().toISOString(), endedAt: undefined,
    });
    this.st.week = { start: null, now: null, resetsAt: null };
    this.emit(this.state());
    await this.readWeek(agent, true);
    // Stopped for the week, or held while it was starting (멈춤 in between: a
    // hold is the person's newer word, so nothing runs).
    if (this.weekFull() || this.held()) {
      this.st.running = false;
      this.st.phase = null;
      this.emit(this.state());
      return this.st;
    }
    this.working = this.work(agent, launch.args, phases, opts.source).finally(() => {
      this.working = null;
    });
    return this.st;
  }

  private placeJobs(source?: number): Job[] {
    return this.catalog.undescribedPlaces(source).filter((q) => !this.failedPlaces.has(q.item)).map((q) => ({ kind: 'place', item: q.item, source: q.source }));
  }

  private itemJobs(source?: number): Job[] {
    return fileJobs(this.catalog.undescribedFiles(source).filter((f) => !this.triedFiles.has(`${f.source}\u0000${f.part}`)));
  }

  private async work(agent: AgentPlugin, args: string[], phases: Phase[], source?: number): Promise<void> {
    const by = `${agent.id}:${this.st.model ?? 'default'}`;
    let tried = 0;
    let sinceUsage = 0;
    const one = async (job: Job): Promise<void> => {
      tried++;
      if (job.kind === 'file') this.triedFiles.add(`${job.source}\u0000${job.part}`);
      try {
        const card = job.kind === 'place' ? await this.placeCard(job.source) : await this.fileCard(job);
        this.st.spent.masked += card.masked;
        const cmd = await agent.workCommand!({ cwd: this.workDir, modelArgs: args, instructions: job.kind === 'place' ? PLACE_INSTRUCTIONS : ITEM_INSTRUCTIONS });
        const out = await runWith(cmd, card.text, RUN_MS);
        const r = agent.readWork!(out.stdout);
        this.calls++;
        this.st.spent.runs++;
        this.st.spent.costUsd += r.costUsd ?? 0;
        this.tokens += r.tokens ?? 0;
        if (!r.ok) throw new Error(r.error ?? 'failed');
        if (job.kind === 'place') {
          const d = parseDescription(r.text);
          if (!d) throw new Error('no description in the answer');
          this.catalog.describe(job.item, d, by);
        } else {
          const got = parseItemDescriptions(r.text, job.items.length);
          if (!got.size) throw new Error('no description in the answer');
          for (const [k, d] of got) this.catalog.describe(job.items[k - 1]!.id, d, by);
        }
      } catch (e) {
        if (job.kind === 'place') this.failedPlaces.add(job.item);
        this.st.failed++;
        // The kind of failure only: what was handed over and the answer never go to a log.
        console.error(`[describe] a ${job.kind} failed: ${(e as Error).message.slice(0, 80)}`);
      }
      this.save(false);
      this.emit(this.state());
    };

    for (const phase of phases) {
      if (this.st.paused || this.st.blocked) break;
      this.st.phase = phase;
      this.calls = 0;
      this.tokens = 0;
      this.runRow = Number(
        this.db
          .prepare('INSERT INTO describe_runs (started_at, agent, model, week_start, phase, scope) VALUES (?, ?, ?, ?, ?, ?)')
          .run(new Date().toISOString(), agent.id, this.st.model, this.st.week.now, phase, source === undefined ? 'all' : String(source)).lastInsertRowid,
      );
      const queue = phase === 'places' ? this.placeJobs(source) : this.itemJobs(source);
      let next = 0;
      // Places added while this run went (a reading that ended meanwhile) join it.
      const more = (): void => {
        if (phase !== 'places') return;
        const known = new Set(queue.map((q) => (q.kind === 'place' ? q.item : -1)));
        queue.push(...this.placeJobs(source).filter((q) => q.kind === 'place' && !known.has(q.item)));
      };
      const worker = async (): Promise<void> => {
        while (!this.st.paused && !this.st.blocked && (next < queue.length || (more(), next < queue.length))) {
          await one(queue[next++]!);
          if (tried >= FIRST_FAILS && this.st.failed === tried && this.st.spent.costUsd === 0) {
            this.st.blocked = '설명 달기가 잇달아 실패해 멈췄습니다. 에이전트 로그인을 확인해 주세요.';
          }
          if (++sinceUsage >= USAGE_EVERY) {
            sinceUsage = 0;
            await this.readWeek(agent, false);
            this.weekFull();
            this.save(false);
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, worker));
      await this.readWeek(agent, false);
      this.save(true);
    }
    this.st.running = false;
    this.st.paused = false;
    this.st.phase = null;
    this.st.endedAt = new Date().toISOString();
    this.emit(this.state());
  }

  // What this phase's run did so far; `end` closes it.
  private save(end: boolean): void {
    if (this.runRow === null) return;
    const row = this.db.prepare('SELECT started_at FROM describe_runs WHERE id = ?').get(this.runRow) as unknown as { started_at: string };
    const done = this.db.prepare('SELECT count(*) AS n FROM items WHERE described_at >= ?').get(row.started_at) as unknown as { n: number };
    this.db
      .prepare('UPDATE describe_runs SET done = ?, failed = ?, calls = ?, cost_usd = ?, tokens = ?, masked = ?, week_end = ?, ended_at = ? WHERE id = ?')
      .run(done.n, this.st.failed, this.calls, this.costOfRun(), this.tokens, this.st.spent.masked, this.st.week.now, end ? new Date().toISOString() : null, this.runRow);
  }

  // The cost of the phase now running (the run's cost less earlier phases of the same start).
  private costOfRun(): number {
    const earlier = this.db.prepare('SELECT coalesce(sum(cost_usd), 0) AS c FROM describe_runs WHERE started_at >= ? AND id <> ?').get(this.st.startedAt ?? '', this.runRow ?? 0) as unknown as { c: number };
    return Math.max(0, this.st.spent.costUsd - earlier.c);
  }

  // `/usage` through the agent: no model runs for it. Nothing read leaves the week as unknown.
  private async readWeek(agent: AgentPlugin, first: boolean): Promise<void> {
    if (!agent.usageCommand || !agent.readUsage) return;
    try {
      const out = await runWith(await agent.usageCommand(this.workDir), '', 60_000);
      const u = agent.readUsage(out.stdout);
      if (u.weekPercent === null) return;
      if (first) this.st.week.start = u.weekPercent;
      this.st.week.now = u.weekPercent;
      this.st.week.resetsAt = u.resetsAt;
    } catch {
      // The week stays unknown; describing goes on.
    }
  }

  // From the runs that measured the week moving by at least two percent in
  // all: what a run costs (by phase when measured) and what a percent costs,
  // by the agent's own count. Other sessions' use is in the percents, so this
  // leans high.
  private estimate(phase: Phase, runsLeft: number): Estimate {
    const all = this.db
      .prepare('SELECT sum(cost_usd) AS cost, sum(calls) AS calls, sum(week_end - week_start) AS moved FROM describe_runs WHERE week_start IS NOT NULL AND week_end IS NOT NULL AND week_end >= week_start AND calls > 0')
      .get() as unknown as { cost: number | null; calls: number | null; moved: number | null };
    const any = this.db.prepare('SELECT 1 FROM describe_runs WHERE week_start IS NOT NULL').get();
    if (!all.moved || all.moved < 2 || !all.cost || !all.calls) return { percent: null, basis: any || this.st.week.start !== null || !this.st.spent.runs ? 'unmeasured' : 'no-usage' };
    const mine = this.db.prepare('SELECT sum(cost_usd) AS cost, sum(calls) AS calls FROM describe_runs WHERE phase = ? AND calls > 0').get(phase) as unknown as { cost: number | null; calls: number | null };
    const perRun = mine.calls && mine.cost ? mine.cost / mine.calls : all.cost / all.calls;
    const perPercent = all.cost / all.moved;
    return { percent: (perRun * runsLeft) / perPercent, basis: 'measured' };
  }

  // The card a place's description is written from: what the SSOT knows of
  // it, and a few of its files cut short, all through the net.
  async placeCard(source: number): Promise<{ text: string; masked: number }> {
    const f = this.catalog.placeFacts(source);
    const usable = f.parts.filter((p) => !p.generated && (p.state === 'parsed' || p.state === 'listed'));
    const top = usable.filter((p) => !p.part.includes('/'));
    const pick: string[] = [];
    const readme = top.find((p) => README.test(p.part));
    if (readme) pick.push(readme.part);
    pick.push(...top.filter((p) => MANIFESTS.includes(p.part)).slice(0, 2).map((p) => p.part));
    pick.push(...usable.filter((p) => /(^|\/)Dockerfile[^/]*$/i.test(p.part) && p.part.split('/').length <= 2).slice(0, 2).map((p) => p.part));
    pick.push(...usable.filter((p) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(p.part)).slice(0, 4).map((p) => p.part));
    pick.push(...usable.filter((p) => /(^|\/)Chart\.yaml$/.test(p.part)).slice(0, 2).map((p) => p.part));
    const files = await this.catalog.readParts(source, pick);
    const names = [...new Set(f.parts.map((p) => (p.part.includes('/') ? `${p.part.split('/')[0]}/` : p.part)))].slice(0, 40);
    const lines = [
      `# 레포: ${f.name}`,
      `파일 ${f.parts.length}개. 맨 위: ${names.join(', ') || '(없음)'}`,
      f.kinds.length ? `안에서 센 항목: ${f.kinds.map((k) => `${k.kind} ${k.n}`).join(', ')}` : '안에서 센 항목: 없음',
      f.deployed.length ? `이어진 배포 항목: ${f.deployed.map((d) => `${d.kind} ${d.name} (${d.where}: ${d.part}, ${linkBasis(d.evidence)})`).join('; ')}` : '이어진 배포 항목: 없음',
    ];
    for (const file of pick) {
      const b = files.get(file);
      if (b) lines.push('', `## ${file}`, excerpt(file, b.toString('utf8')));
    }
    const n = net(lines.join('\n'));
    return { text: n.text, masked: n.masked };
  }

  // The card for some items of one file: the repo's own description for
  // context, then each item with its own text only (a document of a YAML
  // file, a block of a Terraform file). Items kept by name only are never
  // asked for, so their documents are never taken out.
  async fileCard(job: Extract<Job, { kind: 'file' }>): Promise<{ text: string; masked: number }> {
    const buf = (await this.catalog.readParts(job.source, [job.part])).get(job.part);
    if (!buf) throw new Error('the file could not be read');
    const texts = itemTexts(job.part, buf, new Set(job.items.map((i) => i.locator)));
    const lines = [`# 파일: ${this.catalog.sourceName(job.source)}/${job.part}`, `레포 설명: ${(this.catalog.placeDescription(job.source) ?? '아직 없음').split('\n')[0]}`];
    let room = CARD_CHARS;
    job.items.forEach((it, k) => {
      const body = (texts.get(it.locator) ?? '').slice(0, Math.min(ITEM_CHARS, Math.max(0, room)));
      room -= body.length;
      lines.push('', `## ${k + 1}. ${it.kind} ${it.name}`, body || '(글 없음)');
    });
    const n = net(lines.join('\n'));
    return { text: n.text, masked: n.masked };
  }
}
