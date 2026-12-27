// The map (지도, J-60 · J-69 ~ J-74): what each place holds and what it leans
// on, made the way an agent that takes over a repo works (12-21 사용자: "너가 일을
// 맡았을 때 어떻게하나를 생각해보고 그 흐름대로").
//   browse (1 ~ 3): an agent reads the place's documents, compares them with
//     what the program counted, opens samples and follows one to the end. It
//     gets three file tools (list, search, open) and nothing else, inside a
//     folder holding only what the program may hand over, through the net (J-74 2).
//   sort (4): the program finds the lines where another item's name is
//     written; a worker without tools decides on them, once per name in code
//     and once per shape elsewhere (J-74 1). Only then is a line drawn.
//     A path a route sends to a service is such a name too (길 읽기, 12-22
//     사용자), asked on cards of its own; when the routes change, a place
//     sorted already is asked about its paths only (paths).
// Every line keeps its evidence (file, line, the line as it was), where it came
// from and when it was checked. Places holding items go first, each sorted as
// soon as it is read, so the basic map shows early (J-74 4). What the agents
// are told is bundle text (map-browse.md, map-sort.md, map-sort-hosts.md), never code. The program
// finds and checks; an AI decides; nothing is linked because names look alike
// alone (J-60).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { MAP_READY, WEEK_STOP } from '../ai/describe';
import { net } from '../ai/net';
import { inTx } from '../db';
import type { WorkModels } from '../models';
import type { Catalog } from '../ssot/catalog';
import type { TextFound } from '../ssot/written';
import type { AgentPlugin, Command, WorkResult } from '../types';
import { Follow } from './follow';
import * as P from './prep';

export type MapStep = 'browse' | 'sort' | 'paths';
// doc: a document says · file: seen in a file · ai: an AI decided on that
// line · shape: decided for the lines of the same shape · path: an AI decided
// on a path a route sends to a service (길 읽기) · host: an AI decided on an
// address whose host a route or a gateway writes (주소 읽기) · program: a deploy
// document names the repo (the program's own links, catalog.linkDeploys).
export type MapOrigin = 'doc' | 'file' | 'ai' | 'shape' | 'path' | 'host' | 'program';

// The routes' paths and hosts, each place's own Services, and one mark of all (routeData).
interface RouteData {
  paths: P.PathIndex;
  hosts: P.HostIndex;
  selfOf: Map<number, Set<number>>;
  sig: string;
}

export interface MapJob {
  source: number;
  name: string;
  step: MapStep;
  config: boolean;
}

// How a run ended: everything left was done (some steps may have failed and
// wait for the next run), the person held it, or it stopped by itself (why).
export interface MapRunEnd {
  ended: 'done' | 'paused' | 'blocked';
  why?: string;
  state: MapState;
}

export interface MapState {
  running: boolean;
  // The person held it: kept across restarts, so nothing starts by itself.
  held: boolean;
  blocked: string | null;
  // Places the map reads (those holding items: config), and how far each step is.
  places: { total: number; config: number; browsed: number; sorted: number; configBrowsed: number; configSorted: number };
  // What runs now, and how far this start is (steps of places: done of total).
  now: { source: number; name: string; step: MapStep }[];
  run: { done: number; total: number };
  // The lines drawn, by where they came from; those whose other end is a
  // name in several places, none nearer (unresolved), or outside the SSOT.
  lines: { total: number; doc: number; file: number; ai: number; shape: number; path: number; host: number; several: number; outside: number; via: number };
  parts: number;
  // Places a step of this start could not do (what the map had of them stays; the next run tries again).
  failed: number;
  // This start by the agent's own count. ms is the runs' own time added up
  // (waiting for a free run not counted), apiMs the part of it the agent says
  // it waited on the model, outTokens what the model wrote, limited the runs
  // a limit turned away.
  spent: { calls: number; turns: number; costUsd: number; masked: number; ms: number; apiMs: number; outTokens: number; limited: number };
  // Runs at once.
  atOnce: number;
  week: { start: number | null; now: number | null; resetsAt: string | null };
  weekStop: number;
  agent: string | null;
  model: string | null;
  startedAt?: string;
  endedAt?: string;
}

export interface MapEnd {
  id: number | null;
  kind: string;
  name: string;
  where: string;
  part: string;
}

export interface MapLine {
  id: number;
  // The item at the other end; null when the name is in several places (count)
  // or is nothing in the SSOT (outside).
  other: MapEnd | null;
  name: string;
  count: number;
  rel: string;
  origin: MapOrigin;
  at: string;
  why: string;
  evidence: { where: string; part: string; line: number; quote: string } | null;
  checkedAt: string | null;
  version: string | null;
  // The repo the evidence is in has a newer version than the one the line was
  // read from: the line may be out of date until the map reads it again.
  stale?: boolean;
  // Where the line is, when the sorting said so (at): a test or helper
  // script, or a comment or text. Either may be no real dependency.
  test?: boolean;
  note?: boolean;
}

export interface MapItem {
  item: MapEnd & { id: number; source: number; description: string | null; generated: boolean };
  // For a place: what the reading agent said it is and how it is laid out.
  place: { summary: string | null; checkedAt: string | null; version: string | null; parts: { path: string; what: string; place: string; part: string; line: number; quote: string; origin: MapOrigin }[] } | null;
  // What this item leans on, and what leans on it.
  out: MapLine[];
  in: MapLine[];
  outTotal: number;
  inTotal: number;
  // What a place may call through the shared packages it imports, and who
  // may call this item that way (follow.ts): never among the lines above.
  via: { out: MapVia[]; in: MapVia[]; outTotal: number; inTotal: number; inRepos: RepoCount[] };
  // Every repo a line that leans on this item is in (the lists are cut, this is not).
  inRepos: RepoCount[];
  // Lines that write this item's name while items of that name are in
  // several places (one per environment, say): the map did not choose which
  // one (J-101), so they are not among the lines that lean on it. other: the
  // item each line comes from. Running lines first.
  named: { lines: MapLine[]; total: number; repos: RepoCount[] };
}

// How many of what was found are in each repo, all of them: a list too long
// to show whole still says every repo it reaches.
export interface RepoCount {
  where: string;
  n: number;
}
// A line of the map found by a word: the item it leaves (from) and the line.
export type MapHit = MapLine & { from: MapEnd & { id: number } };
export interface MapFile {
  where: string;
  part: string;
  state: string;
  generated: boolean;
  // The items the file defines (a few of them), and how many there are.
  items: (MapEnd & { id: number })[];
  itemCount: number;
}
export interface MapPart<T> {
  rows: T[];
  total: number;
  repos: RepoCount[];
}
// Where a word is on the map: item names, the names lines point to, file
// paths, and evidence lines whose end has another name (the readers name the
// same end in more than one way). lineRepos: every repo with a line of
// either kind, a line counted once.
export interface MapHits {
  names: MapPart<MapEnd & { id: number; out: number; in: number }>;
  ends: MapPart<MapHit>;
  files: MapPart<MapFile>;
  quotes: MapPart<MapHit>;
  lineRepos: RepoCount[];
}

// One 'may call' through shared code: the other end (out: what the package's
// line names; in: the place that imports the package), the line the map drew
// in the package's file (its evidence, where it came from, when checked),
// the importing line, and how many packages were crossed after the first.
// ways: how many such package lines reach the same other end (one is shown).
export interface MapVia {
  other: MapEnd | null;
  name: string;
  count: number;
  ways: number;
  line: { where: string; part: string; line: number; quote: string; rel: string; origin: MapOrigin; checkedAt: string | null; at?: string; stale?: boolean; test?: boolean; note?: boolean };
  use: { where: string; part: string; line: number; quote: string };
  hops: number;
}

// Runs at once: 10 (12-21 사용자). As many places go side by side, each read
// and then sorted; their reading and their cards share these runs (code repos
// have 3 cards on average), so every run stays busy. A check may try another
// number (ROYAL_MAP_AT_ONCE, 1 to 16).
const AT_ONCE = Math.min(16, Math.max(1, Math.trunc(Number(process.env.ROYAL_MAP_AT_ONCE)) || 10));
// An answer saying a limit (the plan's, or a busy server) turned the run away.
// Only told apart and counted; the answer itself is never logged.
const LIMITED = /rate[ _-]?limit|usage limit|limit reached|\b429\b|overloaded|\b529\b/i;
const failKind = (r: WorkResult): string => (LIMITED.test(r.text) ? 'limited' : (r.error ?? 'failed'));
// A run a limit turned away is asked again after a wait that doubles each
// time in a row (1 minute, then 2, 4 ... up to 15), at most LIMIT_TRIES times.
const LIMIT_WAIT = Math.max(10, Number(process.env.ROYAL_MAP_LIMIT_WAIT_MS) || 60_000);
const LIMIT_WAIT_MAX = 15 * 60_000;
const LIMIT_TRIES = 5;
const BROWSE_MS = 12 * 60_000;
const CARD_MS = 4 * 60_000;
const BROWSE_TURNS = 45;
const PER_CARD = 30;
const HELD = 'map.held';
// The mark of the routes the places were last checked against (checkPaths).
const PATHS = 'map.paths';
const FIRST_FAILS = 3;
const USAGE_EVERY = 10;
const LIST_MAX = 200;
// How long map_find searches the repos' files for a word (150 repos take about a second).
export const TEXT_MS = 5_000;
// Items named beside a file found by its path.
const FILE_ITEMS = 3;
// A word as a LIKE pattern: anywhere in the text, its own % and _ as they are.
const like = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
// 'May call' through shared packages (follow.ts): the lines the map drew in
// the package files a place reaches. Not those of a file that makes its
// address from what it is given (a line there whose other end is written at
// run time, like svc-${name}): it calls whatever its caller names, so its lines say
// nothing of the caller. Nor the place itself: its own items, the deploy
// items it runs as. Of the addresses (주소 읽기) only those a package calls: a
// list of allowed addresses in a package is no call of the place's.
const VIA_FROM = `map_reach r JOIN map_lines l ON l.source_id = r.pkg_source AND l.part = r.part
  JOIN items xi ON xi.source_id = r.source_id AND xi.part = ''
  LEFT JOIN items o ON o.id = l.to_item`;
const VIA_KEEP = `NOT EXISTS (SELECT 1 FROM map_lines d WHERE d.source_id = l.source_id AND d.part = l.part AND d.to_name LIKE '%\${%')
  AND (l.origin <> 'host' OR l.rel = '부름')
  AND (o.id IS NULL OR (o.source_id <> r.source_id AND o.id NOT IN (SELECT k.to_item FROM links k WHERE k.from_item = xi.id AND k.kind = 'deployed-as' AND k.evidence IN ('repo', 'image'))))`;

// Runs a command with text on stdin. Neither the text nor the answer is ever logged.
function runCmd(cmd: Command, input: string, ms: number): Promise<{ code: number | null; stdout: string }> {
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

// The one JSON object in an answer; anything around it is dropped. The
// object is found by its braces (strings minded), so words around it that
// hold braces do no harm; a comma left before a closing brace is forgiven.
// An object 'is' turns down is passed over: when the whole answer does not
// parse (a quote left open in it), a piece inside it does, and that piece
// must not be taken for the answer.
export function jsonIn(text: string, is: (o: Record<string, unknown>) => boolean = () => true): Record<string, unknown> | null {
  const parse = (s: string): Record<string, unknown> | null => {
    for (const t of [s, s.replace(/,\s*([}\]])/g, '$1')]) {
      try {
        const o = JSON.parse(t) as unknown;
        if (o && typeof o === 'object' && !Array.isArray(o) && is(o as Record<string, unknown>)) return o as Record<string, unknown>;
      } catch {
        // try the next way
      }
    }
    return null;
  };
  for (let a = text.indexOf('{'); a !== -1; a = text.indexOf('{', a + 1)) {
    let depth = 0;
    let quoted = false;
    for (let i = a; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '\\') i++;
        else if (c === '"') quoted = false;
      } else if (c === '"') quoted = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        const o = parse(text.slice(a, i + 1));
        if (o) return o;
        break;
      }
    }
  }
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  return a !== -1 && b > a ? parse(text.slice(a, b + 1)) : null;
}

const str = (v: unknown, max = 300): string => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : null);

// What the agent's last line says of its own run (turns, the time it waited
// on the model, what the model wrote), where it says so; else nothing.
function runInfo(stdout: string): { turns: number; apiMs: number; outTokens: number } {
  const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  try {
    const o = JSON.parse(stdout.trim().split('\n').pop() ?? '') as { num_turns?: unknown; duration_api_ms?: unknown; usage?: { output_tokens?: unknown } };
    return { turns: num(o.num_turns), apiMs: num(o.duration_api_ms), outTokens: num(o.usage?.output_tokens) };
  } catch {
    return { turns: 0, apiMs: 0, outTokens: 0 };
  }
}

// Text of a bundle file: the last bundle that has it wins.
function bundleText(files: string[]): string {
  let out = '';
  for (const f of files) {
    try {
      const t = fs.readFileSync(f, 'utf8').trim();
      if (t) out = t;
    } catch {
      // a bundle without this file
    }
  }
  return out;
}

// At most n at once.
class Gate {
  private waiting: (() => void)[] = [];
  constructor(private free: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((r) => this.waiting.push(r));
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}

type Place = ReturnType<Catalog['mapPlaces']>[number];

interface Decision {
  v: 'yes' | 'no' | 'unsure';
  to: number | 'many' | null;
  ex: number;
  rel: string;
  at: string;
  why: string;
}

// A unit's answer, as the lines are made from it: a decision just read off a
// card, or one kept from before (standing). ex: the member it was decided on ·
// seen: the members the worker saw · end: the item chosen (to: null, one of
// that kind only), and whether it lies in another source.
interface Answer {
  v: Decision['v'];
  rel: string;
  at: string;
  why: string;
  ex: P.Member;
  seen: P.Member[];
  end: { kind: string; far: boolean; item: string; to: P.Target | null } | null;
}

const VERDICT: Record<string, Decision['v']> = { 가리킨다: 'yes', 아니다: 'no', 모르겠다: 'unsure' };

// The examples of a unit go by letter (a unit has at most three).
const EXAMPLE = ['가', '나', '다'];
const exampleOf = (v: unknown): number => {
  const k = EXAMPLE.indexOf(str(v).replace(/^보기\s*/, ''));
  return k !== -1 ? k + 1 : (int(v) ?? 1);
};

// An answer with a key past the last unit was keyed by example, not by unit:
// its decisions would land on the wrong units, so none of it is kept.
export function pastUnits(text: string, n: number): boolean {
  const o = jsonIn(text);
  return !!o && Object.keys(o).some((k) => /^\d+$/.test(k) && Number(k) > n);
}

// Where a line is, as one of the five words the sorting is told to pick;
// a shortened word is taken for the one it starts.
const PLACES = ['도는 코드', '설정', '배포', '시험이나 보조 스크립트', '주석이나 글'];
const placeOf = (at: string): string => PLACES.find((w) => w === at) ?? (at ? (PLACES.find((w) => w.startsWith(at.split(/\s/)[0]!)) ?? at) : at);
// A line in a test or helper script, or in a comment or text (the last two
// words, or a part of one: a word the sorting shortened past placeOf): it may
// be no real dependency. And a line read from an older version of its repo
// than the one Royal holds now: it may be out of date.
const marks = (at: string, was: string | null, now: string | null): { stale?: boolean; test?: boolean; note?: boolean } => ({
  ...(was && now && was !== now ? { stale: true } : {}),
  ...(at && PLACES[3]!.includes(at) ? { test: true } : {}),
  ...(at && PLACES[4]!.includes(at) ? { note: true } : {}),
});

// Items per repo, the most first.
const byRepo = (wheres: string[]): RepoCount[] => {
  const n = new Map<string, number>();
  for (const w of wheres) n.set(w, (n.get(w) ?? 0) + 1);
  return [...n].map(([where, c]) => ({ where, n: c })).sort((a, b) => b.n - a.n || (a.where < b.where ? -1 : 1));
};

export function parseDecisions(text: string, n: number): Map<number, Decision> {
  const o = jsonIn(text);
  const out = new Map<number, Decision>();
  if (!o) return out;
  for (let k = 1; k <= n; k++) {
    const d = o[String(k)] as Record<string, unknown> | undefined;
    if (!d || typeof d !== 'object') continue;
    const v = VERDICT[str(d.v)];
    if (!v) continue;
    const to = str(d.to) === '여럿' ? 'many' : int(d.to);
    out.set(k, { v, to, ex: exampleOf(d.ex), rel: str(d.rel, 40), at: placeOf(str(d.at, 40)), why: str(d.why, 200) });
  }
  return out;
}

interface NewLine {
  from: number;
  to: number | null;
  name: string;
  count: number;
  rel: string;
  part: string;
  line: number;
  quote: string;
  origin: MapOrigin;
  at: string;
  why: string;
  // A path or an address line: the words that would say the same (not kept; for telling overlaps).
  words?: string[];
}

// A line shown for an answer, as it is kept: its mark, the mark of the items
// beside it (prep.ts), and which it is of the file's lines with that mark.
type Seen = [line: string, ends: string, nth: number];

// Why a line stands that was decided by the shape it shares with an example.
const SAME_SHAPE = '같은 모양 · 보기 ';

// The name a member's line has for its other end, and its code line as kept.
const endName = (m: P.Member): string => (m.route ? (m.targets[0]?.name ?? m.name).split('/').pop()! : (m.host?.service ?? m.host?.host)) ?? m.name;
const quoteOf = (line: string | undefined): string => (line ?? '').trim().slice(0, 300);

// The instructions an answer was given under, by a mark: changed, all is asked anew.
const toldOf = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 16);

// The lines a code line has already: the names they were drawn for (lower
// case; true: such a line reaches an item) and the items they reach, by 'file:line'.
type Spots = Map<string, { names: Map<string, boolean>; items: Set<number> }>;

// A path line says again what a line of the same code line says when that
// line was drawn for a word of the path ('ledger-internal' of
// '/ledger-internal/v1/…') or reaches the same item; an address line, when
// that line was drawn for its host or reaches the same item. A line that
// reaches no item says less than one that does, and never stands in for it
// (12-25: a service's line was lost to one that only named its host).
const wordsOf = (n: { name: string; host?: P.HostName }): string[] => (n.host ? [n.host.host] : [n.name.toLowerCase(), ...n.name.toLowerCase().split('/').filter(Boolean)]);
function overlaps(spots: Spots, at: string, words: string[], items: (number | null)[]): boolean {
  const s = spots.get(at);
  if (!s) return false;
  const reaches = items.some((id) => id !== null);
  return words.some((w) => s.names.get(w) === true || (!reaches && s.names.has(w))) || items.some((id) => id !== null && s.items.has(id));
}

export class MapWork {
  private st: MapState;
  private starting = false;
  private paused = false;
  private gate = new Gate(AT_ONCE);
  private tried = 0;
  // Runs of this start that failed, and the places a step of it could not do.
  private turnedAway = 0;
  private readonly missed = new Set<number>();
  private sinceUsage = 0;
  // A limit turned a run away: no run starts before this time (all runs wait together).
  private coolUntil = 0;
  private limitedInRow = 0;
  private readonly running = new Map<string, { source: number; name: string; step: MapStep }>();
  // The work going now, to wait for (the refresh button's flow, J-75).
  private working: Promise<void> | null = null;
  // Following shared packages (program only), and how many 'may call' pairs it gave (null: count again).
  private readonly follower: Follow;
  private viaPairs: number | null = null;

  constructor(
    private readonly db: DatabaseSync,
    private readonly catalog: Catalog,
    private readonly models: WorkModels,
    private readonly agents: () => AgentPlugin[],
    // Where the reading agents' folders go (one per place, removed after its read).
    private readonly dir: string,
    // Royal's empty work folder: the sorting runs and /usage run there.
    private readonly workDir: string,
    // Bundle files with what the agents are told (a later bundle replaces it).
    private readonly texts: { browse: string[]; sort: string[]; hosts: string[] },
    private readonly emit: (s: MapState) => void,
    private readonly off = false,
  ) {
    this.follower = new Follow(db, catalog);
    this.st = {
      running: false, held: false, blocked: null,
      places: { total: 0, config: 0, browsed: 0, sorted: 0, configBrowsed: 0, configSorted: 0 },
      now: [], run: { done: 0, total: 0 }, lines: { total: 0, doc: 0, file: 0, ai: 0, shape: 0, path: 0, host: 0, several: 0, outside: 0, via: 0 }, parts: 0, failed: 0,
      spent: { calls: 0, turns: 0, costUsd: 0, masked: 0, ms: 0, apiMs: 0, outTokens: 0, limited: 0 }, week: { start: null, now: null, resetsAt: null }, weekStop: WEEK_STOP, agent: null, model: null, atOnce: AT_ONCE,
    };
  }

  // ---- What is left, and running it (for the work schedule: J-74).

  // What the map still has to do, in the order it starts it: places holding
  // items first, then the other places, each read and then sorted. A step is
  // done for a place at the version last read; a new version makes it again.
  // A place sorted at its version whose paths the routes changed is asked
  // about its paths (checkPaths left it waiting).
  jobs(): MapJob[] {
    const places = this.catalog.mapPlaces();
    const done = new Set((this.db.prepare("SELECT source_id, step, version FROM map_runs WHERE state = 'done'").all() as unknown as { source_id: number; step: string; version: string }[]).map((r) => `${r.source_id}:${r.step}:${r.version}`));
    const wanted = new Set((this.db.prepare("SELECT source_id, version FROM map_runs WHERE step = 'paths' AND state = 'wanted'").all() as unknown as { source_id: number; version: string }[]).map((r) => `${r.source_id}:${r.version}`));
    const out: MapJob[] = [];
    for (const config of [true, false])
      for (const p of places) {
        if (p.config !== config) continue;
        for (const step of ['browse', 'sort'] as const) if (!done.has(`${p.id}:${step}:${p.version}`)) out.push({ source: p.id, name: p.name, step, config });
        if (done.has(`${p.id}:sort:${p.version}`) && wanted.has(`${p.id}:${p.version}`)) out.push({ source: p.id, name: p.name, step: 'paths', config });
      }
    return out;
  }

  state(): MapState {
    this.st.held = this.held();
    const places = this.catalog.mapPlaces();
    const done = this.db.prepare("SELECT source_id, step, version FROM map_runs WHERE state = 'done'").all() as unknown as { source_id: number; step: string; version: string }[];
    const has = (p: Place, step: MapStep): boolean => done.some((d) => d.source_id === p.id && d.step === step && d.version === p.version);
    this.st.places = {
      total: places.length,
      config: places.filter((p) => p.config).length,
      browsed: places.filter((p) => has(p, 'browse')).length,
      sorted: places.filter((p) => has(p, 'sort')).length,
      configBrowsed: places.filter((p) => p.config && has(p, 'browse')).length,
      configSorted: places.filter((p) => p.config && has(p, 'sort')).length,
    };
    const by = this.db.prepare('SELECT origin, count(*) AS n FROM map_lines GROUP BY origin').all() as unknown as { origin: string; n: number }[];
    const n = (o: string): number => by.find((x) => x.origin === o)?.n ?? 0;
    const open = this.db.prepare('SELECT sum(CASE WHEN to_count > 1 THEN 1 ELSE 0 END) AS several, sum(CASE WHEN to_count <= 1 THEN 1 ELSE 0 END) AS outside FROM map_lines WHERE to_item IS NULL').get() as unknown as { several: number | null; outside: number | null };
    this.viaPairs ??= (this.db.prepare(`SELECT count(*) AS n FROM (SELECT DISTINCT r.source_id, coalesce(l.to_item, lower(l.to_name)) FROM ${VIA_FROM} WHERE ${VIA_KEEP})`).get() as unknown as { n: number }).n;
    this.st.lines = { total: by.reduce((a, x) => a + x.n, 0), doc: n('doc'), file: n('file'), ai: n('ai'), shape: n('shape'), path: n('path'), host: n('host'), several: open.several ?? 0, outside: open.outside ?? 0, via: this.viaPairs };
    this.st.parts = (this.db.prepare('SELECT count(*) AS n FROM map_parts').get() as unknown as { n: number }).n;
    this.st.now = [...this.running.values()];
    return this.st;
  }

  // Runs left going when the app closed are closed as stopped; the steps go again.
  // A reading kept as done with nothing in it (before 12-25 an answer that was
  // no map counted as one) is a failed one: its place is read again.
  unfinished(): void {
    this.db.prepare("UPDATE map_runs SET state = 'stopped', ended_at = started_at WHERE state = 'running'").run();
    this.db.prepare("UPDATE map_runs SET state = 'failed', error = 'no map in the answer' WHERE step = 'browse' AND state = 'done' AND trim(coalesce(summary, '')) = ''").run();
  }

  pause(): MapState {
    this.setHeld(true);
    if (this.st.running) this.paused = true;
    this.emit(this.state());
    return this.st;
  }

  // Lifts a hold and goes on with what is left.
  resume(): Promise<MapState> {
    this.setHeld(false);
    return this.start();
  }

  private held(): boolean {
    return this.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(HELD) !== undefined;
  }

  private setHeld(on: boolean): void {
    if (on) this.db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING").run(HELD);
    else this.db.prepare('DELETE FROM settings WHERE key = ?').run(HELD);
  }

  // Runs what is left and waits until it ends: the places never mapped and
  // those read at a new version since (a refresh maps only what changed).
  // Says how it ended: done, held by the person, or stopped by itself and why.
  // A press (the refresh button) lifts a hold; a run that goes by itself
  // (after the first SSOT build) does not run while the person holds it.
  async run(opts: { sources?: number[]; press?: boolean } = {}): Promise<MapRunEnd> {
    if (opts.press) this.setHeld(false);
    else if (this.held()) return { ended: 'paused', state: this.state() };
    await this.start(opts);
    const held = (): boolean => this.paused || this.held();
    await this.settled();
    const state = this.state();
    if (state.blocked) return { ended: 'blocked', why: state.blocked, state };
    if (held() || state.run.done < state.run.total) return { ended: 'paused', state };
    return { ended: 'done', state };
  }

  // Ends when the work going now ends (at once when none goes).
  settled(): Promise<void> {
    return this.working ?? Promise.resolve();
  }

  // Runs what is left (or only the given places), in the background. Returns at once.
  async start(opts: { sources?: number[] } = {}): Promise<MapState> {
    if (this.st.running || this.starting) {
      this.paused = false;
      this.emit(this.state());
      return this.state();
    }
    this.starting = true;
    try {
      return await this.begin(opts);
    } finally {
      this.starting = false;
      this.emit(this.state());
    }
  }

  private async begin(opts: { sources?: number[] }): Promise<MapState> {
    this.st.blocked = null;
    // Following shared packages needs no AI: it goes on when the AI work cannot.
    const blocked = async (why: string): Promise<MapState> => {
      await this.followPackages();
      this.st.blocked = why;
      return this.state();
    };
    if (this.off) return blocked('점검 중이라 AI로 지도를 만들지 않습니다.');
    let launch: { agent: string; args: string[] };
    try {
      launch = await this.models.launch('simple');
    } catch {
      return blocked('모델을 고를 수 있는 에이전트가 없습니다.');
    }
    const agent = this.agents().find((a) => a.id === launch.agent);
    if (!agent?.workCommand || !agent.readCommand || !agent.readWork) return blocked('이 에이전트는 화면 없이 일을 돌리지 못합니다.');
    // A place's own deploy items (the program's links) are self, not pointers: made first.
    await this.catalog.linkDeploys();
    this.relink();
    // What the names may be: the items the catalog holds, which the map does
    // not change, and the routes' paths (whose change may leave places waiting
    // to be asked about their paths).
    const index = P.buildIndex(this.indexRows());
    const routes = await this.routeData(index);
    this.tieHosts(routes.hosts);
    await this.checkPaths(index, routes);
    const only = opts.sources ? new Set(opts.sources) : null;
    const jobs = this.jobs().filter((j) => !only || only.has(j.source));
    this.st.run = { done: 0, total: jobs.length };
    if (!jobs.length) {
      await this.followPackages();
      return this.state();
    }
    Object.assign(this.st, {
      running: true, failed: 0, agent: agent.id, run: { done: 0, total: jobs.length },
      model: launch.args.includes('--model') ? (launch.args[launch.args.indexOf('--model') + 1] ?? null) : null,
      spent: { calls: 0, turns: 0, costUsd: 0, masked: 0, ms: 0, apiMs: 0, outTokens: 0, limited: 0 }, startedAt: new Date().toISOString(), endedAt: undefined,
      week: { start: null, now: null, resetsAt: null },
    });
    this.paused = false;
    this.tried = 0;
    this.turnedAway = 0;
    this.missed.clear();
    this.sinceUsage = 0;
    this.coolUntil = 0;
    this.limitedInRow = 0;
    this.emit(this.state());
    await this.readWeek(agent, true);
    if (this.weekFull()) {
      this.st.running = false;
      await this.followPackages();
      return this.state();
    }
    this.working = this.work(agent, launch.args, jobs, index, routes).finally(() => {
      this.working = null;
    });
    return this.state();
  }

  private stopped(): boolean {
    return this.paused || this.st.blocked !== null;
  }

  private async work(agent: AgentPlugin, args: string[], jobs: MapJob[], index: P.NameIndex, routes: RouteData): Promise<void> {
    // Places in order (those holding items first), AT_ONCE side by side. A
    // place is sorted as soon as it is read, without waiting for the others'
    // reading (12-21 사용자: 훑자마자 선 정하기): no run stands idle between the
    // steps. Sorting needs only the place's own reading (its summary), never
    // another's.
    const chains = new Map<number, MapJob[]>();
    for (const j of jobs) chains.set(j.source, [...(chains.get(j.source) ?? []), j]);
    const queue = [...chains.values()];
    try {
      const places = new Map(this.catalog.mapPlaces().map((p) => [p.id, p]));
      let next = 0;
      const worker = async (): Promise<void> => {
        while (!this.stopped() && next < queue.length) {
          for (const job of queue[next++]!) {
            const place = places.get(job.source);
            if (!place || this.stopped()) break;
            const key = `${job.source}:${job.step}`;
            this.running.set(key, { source: job.source, name: job.name, step: job.step });
            this.emit(this.state());
            try {
              if (job.step === 'browse') await this.browse(agent, args, place, index);
              else if (job.step === 'sort') await this.sort(agent, args, place, index, routes);
              else await this.askPaths(agent, args, place, index, routes);
            } finally {
              this.running.delete(key);
              this.st.run.done++;
              this.emit(this.state());
            }
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, queue.length) }, worker));
    } finally {
      await this.readWeek(agent, false);
      // The packages' lines may have changed: what places may call through them goes after.
      await this.followPackages();
      this.st.running = false;
      this.paused = false;
      this.st.endedAt = new Date().toISOString();
      // The map is made once every place had both steps: the items inside are described then (J-64).
      if (!this.jobs().some((j) => j.step !== 'paths')) this.db.prepare("INSERT INTO settings (key, value) VALUES (?, '1') ON CONFLICT (key) DO NOTHING").run(MAP_READY);
      this.emit(this.state());
    }
  }

  // Following shared packages (follow.ts), program only: after the map's
  // steps, and when none run. A failure leaves what was there; only counts are logged.
  private async followPackages(): Promise<void> {
    try {
      const r = await this.follower.run(this.catalog.mapPlaces());
      console.error(`[map] packages followed: ${r.scanned} places scanned, ${r.uses} import lines, ${r.reach} files reached, ${r.ms} ms`);
    } catch (e) {
      console.error(`[map] following packages failed: ${(e as Error).message.slice(0, 80)}`);
    } finally {
      this.viaPairs = null;
    }
  }

  // Lines a reading agent drew whose other end was not one item, and lines
  // whose item no place holds (it went away: Catalog.untie), are tried again,
  // by the program only: a place added since, an item that came back, or a
  // name that an address now resolves. Returns how many found their item.
  relink(): number {
    const rows = this.db.prepare("SELECT id, source_id, from_item, to_name, part, origin FROM map_lines WHERE to_item IS NULL AND (origin IN ('doc', 'file') OR to_count = 0)").all() as unknown as { id: number; source_id: number; from_item: number; to_name: string; part: string; origin: string }[];
    if (!rows.length) return 0;
    const index = P.buildIndex(this.indexRows());
    const own = new Map(this.catalog.mapPlaces().map((p) => [p.id, p.item]));
    let n = 0;
    inTx(this.db, () => {
      const set = this.db.prepare('UPDATE map_lines SET to_item = ?, to_count = ? WHERE id = ?');
      for (const r of rows) {
        const ts = P.lookup(index, r.to_name).filter((t) => t.id !== r.from_item && t.id !== own.get(r.source_id) && ((r.origin !== 'path' && r.origin !== 'host') || P.DEST_KINDS.has(t.kind)));
        const t = P.nearest(r.source_id, r.part, ts);
        if (t) n++;
        set.run(t?.id ?? null, t ? 0 : ts.length, r.id);
      }
    });
    return n;
  }

  // One AI run through the gate, counted; the week is read now and then.
  // Until the wait a limit set is over (or the work is held or blocked).
  private async cooled(): Promise<void> {
    for (let w = this.coolUntil - Date.now(); w > 0 && !this.stopped(); w = this.coolUntil - Date.now()) await new Promise((r) => setTimeout(r, Math.min(w, 2_000)));
  }

  private async ask(agent: AgentPlugin, cmd: Command, input: string, ms: number, run: number): Promise<{ r: WorkResult; turns: number }> {
    for (let attempt = 1; ; attempt++) {
      const out = await this.gate.run(async () => {
        await this.cooled();
        // Held or blocked while waiting: nothing more is asked; the step is done again next time.
        if (this.stopped()) throw new Error('stopped');
        const t = Date.now();
        try {
          return await runCmd(cmd, input, ms);
        } finally {
          this.st.spent.ms += Date.now() - t;
        }
      });
      const r = agent.readWork!(out.stdout);
      const { turns, apiMs, outTokens } = runInfo(out.stdout);
      this.st.spent.calls++;
      this.st.spent.turns += turns;
      this.st.spent.costUsd += r.costUsd ?? 0;
      this.st.spent.apiMs += apiMs;
      this.st.spent.outTokens += outTokens;
      this.db.prepare('UPDATE map_runs SET calls = calls + 1, turns = turns + ?, cost_usd = cost_usd + ?, tokens = tokens + ? WHERE id = ?').run(turns, r.costUsd ?? 0, r.tokens ?? 0, run);
      if (!r.ok && failKind(r) === 'limited') {
        // Every run waits, longer each time in a row; this one is asked again.
        this.st.spent.limited++;
        this.limitedInRow++;
        this.coolUntil = Math.max(this.coolUntil, Date.now() + Math.min(LIMIT_WAIT_MAX, LIMIT_WAIT * 2 ** (this.limitedInRow - 1)));
        if (attempt < LIMIT_TRIES && !this.stopped()) continue;
      } else if (r.ok) this.limitedInRow = 0;
      this.tried++;
      if (!r.ok) {
        this.turnedAway++;
        if (this.tried >= FIRST_FAILS && this.turnedAway === this.tried && this.st.spent.costUsd === 0 && this.st.spent.limited === 0) this.st.blocked = '지도 만들기가 잇달아 실패해 멈췄습니다. 에이전트 로그인을 확인해 주세요.';
      }
      if (++this.sinceUsage >= USAGE_EVERY) {
        this.sinceUsage = 0;
        await this.readWeek(agent, false);
        this.weekFull();
      }
      return { r, turns };
    }
  }

  private openRun(place: Place, step: MapStep): number {
    return Number(
      this.db
        .prepare("INSERT INTO map_runs (source_id, step, version, started_at, state, agent, model, week_start) VALUES (?, ?, ?, ?, 'running', ?, ?, ?)")
        .run(place.id, step, place.version, new Date().toISOString(), this.st.agent, this.st.model, this.st.week.now).lastInsertRowid,
    );
  }

  private closeRun(run: number, state: 'done' | 'failed', fields: { error?: string; summary?: string; notes?: unknown; masked?: number; asked?: number; yes?: number; no?: number; unsure?: number } = {}): void {
    this.db
      .prepare('UPDATE map_runs SET state = ?, ended_at = ?, error = ?, summary = coalesce(?, summary), notes = ?, masked = ?, asked = ?, yes = ?, no = ?, unsure = ?, week_end = ? WHERE id = ?')
      .run(state, new Date().toISOString(), fields.error ?? null, fields.summary ?? null, fields.notes === undefined ? null : JSON.stringify(fields.notes), fields.masked ?? 0, fields.asked ?? 0, fields.yes ?? 0, fields.no ?? 0, fields.unsure ?? 0, this.st.week.now, run);
  }

  // A step that could not be done: nothing of the place was changed, and it is
  // asked again next time. Held or stopped is no failure of the place. The kind
  // of failure only: what was handed over and the answer never go to a log.
  private lost(run: number, place: Place, what: string, e: unknown): void {
    const error = (e as Error).message.slice(0, 80);
    this.closeRun(run, 'failed', { error });
    if (error !== 'stopped') this.missed.add(place.id);
    this.st.failed = this.missed.size;
    console.error(`[map] ${what} failed: ${error}`);
  }

  private parts(source: number): P.PartRow[] {
    return this.db.prepare('SELECT part, state, reason, generated FROM parts WHERE source_id = ? ORDER BY part').all(source) as unknown as P.PartRow[];
  }

  private items(source: number): P.ItemRow[] {
    return this.db.prepare("SELECT id, part, locator, kind, name, generated, name_only FROM items WHERE source_id = ? AND part <> ''").all(source) as unknown as P.ItemRow[];
  }

  private indexRows(): P.IndexRow[] {
    return this.db.prepare('SELECT i.id, i.source_id, i.part, i.kind, i.name, i.generated, s.kind AS skind, s.name AS sname FROM items i JOIN sources s ON s.id = i.source_id').all() as unknown as P.IndexRow[];
  }

  // The code lines (file:line) of a place that have lines of the given origins, and what those lines are.
  private lineSpots(source: number, origins: MapOrigin[], more: NewLine[] = []): Spots {
    const rows = this.db.prepare(`SELECT part, line, to_name AS name, to_item AS item FROM map_lines WHERE source_id = ? AND origin IN (${origins.map(() => '?').join(', ')})`).all(source, ...origins) as unknown as { part: string; line: number; name: string; item: number | null }[];
    const out: Spots = new Map();
    for (const r of [...rows, ...more.map((l) => ({ part: l.part, line: l.line, name: l.name, item: l.to }))]) {
      const k = `${r.part}:${r.line}`;
      const s = out.get(k) ?? { names: new Map<string, boolean>(), items: new Set<number>() };
      const name = r.name.toLowerCase();
      s.names.set(name, s.names.get(name) === true || r.item !== null);
      if (r.item !== null) s.items.add(r.item);
      out.set(k, s);
    }
    return out;
  }

  // Files of the catalog's sources by (source, part), read once.
  private async readParts(want: Map<number, Set<string>>): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    for (const [source, parts] of want) {
      for (const [part, buf] of await this.catalog.mapFiles(source, (p) => parts.has(p))) out.set(`${source}\t${part}`, buf.toString('utf8'));
    }
    return out;
  }

  // The routes' paths as names (prep.ts, 길 읽기), read by the program from the
  // files that hold the SSOT's route items; the hosts the routes and the
  // gateways write, with who receives them (주소 읽기); each place's own
  // Services (those whose selector picks the pods of a workload the place is
  // deployed as); and one mark of all of it, which changes when any does.
  // Only counts are logged.
  private async routeData(index: P.NameIndex): Promise<RouteData> {
    const t = Date.now();
    const kinds = [...P.HOST_KINDS];
    const rows = this.db
      .prepare(`SELECT i.id, i.source_id, i.part, i.kind, i.name, i.generated, s.name AS sname FROM items i JOIN sources s ON s.id = i.source_id WHERE i.kind IN (${kinds.map(() => '?').join(', ')}) AND i.part <> ''`)
      .all(...kinds) as unknown as { id: number; source_id: number; part: string; kind: string; name: string; generated: number; sname: string }[];
    const add = (m: Map<number, Set<string>>, source: number, part: string): void => {
      const s = m.get(source) ?? new Set<string>();
      s.add(part);
      m.set(source, s);
    };
    const where = new Map(rows.map((r) => [r.source_id, r.sname]));
    const routeFiles = new Map<number, Set<string>>();
    const itemsAt = new Map<string, P.Target[]>();
    for (const r of rows) {
      add(routeFiles, r.source_id, r.part);
      const k = `${r.source_id}\t${r.part}`;
      itemsAt.set(k, [...(itemsAt.get(k) ?? []), { id: r.id, source: r.source_id, where: r.sname, part: r.part, kind: r.kind, name: r.name, generated: r.generated === 1 }]);
    }
    const sends: (P.Send & P.RouteAt)[] = [];
    const hostsAt: (P.HostAt & { item: P.Target })[] = [];
    const selfOf = new Map<number, Set<number>>();
    let paths: P.PathIndex = { prefix: new Map(), exact: new Map(), blocked: new Set() };
    let hosts: P.HostIndex = new Map();
    try {
      for (const [k, text] of await this.readParts(routeFiles)) {
        const [source, part] = [Number(k.split('\t')[0]), k.slice(k.indexOf('\t') + 1)];
        const read = P.readRoutes(text);
        for (const r of read.sends) sends.push({ ...r, source, where: where.get(source) ?? '', part });
        for (const h of read.hosts) {
          const item = itemsAt.get(k)?.find((i) => P.sameObject(i, h));
          if (item) hostsAt.push({ ...h, item });
        }
      }
      paths = P.buildPaths(sends.filter(P.plainRoute), index);
      hosts = P.buildHosts(hostsAt, sends, index);
      // The Services the paths go to, and the workloads the places are deployed as.
      const targets = new Map<number, P.Target>();
      for (const r of [...paths.prefix.values(), ...paths.exact.values()]) for (const x of r.targets) targets.set(x.id, x);
      for (const h of hosts.values()) for (const r of h.sends) for (const x of r.targets) targets.set(x.id, x);
      const placeOf = new Map(this.catalog.mapPlaces().map((p) => [p.item, p.id]));
      const works = (this.db
        .prepare("SELECT l.from_item, t.id, t.source_id, t.part, t.kind, t.name FROM links l JOIN items t ON t.id = l.to_item WHERE l.kind = 'deployed-as' AND l.evidence IN ('repo', 'image') AND t.part <> ''")
        .all() as unknown as { from_item: number; id: number; source_id: number; part: string; kind: string; name: string }[]).filter((w) => placeOf.has(w.from_item));
      const files = new Map<number, Set<string>>();
      for (const x of targets.values()) add(files, x.source, x.part);
      for (const w of works) add(files, w.source_id, w.part);
      const objects = new Map<string, P.K8sObject[]>();
      for (const [k, text] of await this.readParts(files)) objects.set(k, P.k8sObjects(text));
      const objectOf = (source: number, part: string, item: { kind: string; name: string }): P.K8sObject | undefined => objects.get(`${source}\t${part}`)?.find((o) => P.sameObject(item, o));
      const services = [...targets.values()].map((x) => ({ id: x.id, o: objectOf(x.source, x.part, x) })).filter((s) => s.o?.selector);
      for (const w of works) {
        const o = objectOf(w.source_id, w.part, w);
        if (!o?.labels) continue;
        const place = placeOf.get(w.from_item)!;
        for (const s of services) {
          if (!P.picks(s.o!, o)) continue;
          const set = selfOf.get(place) ?? new Set<number>();
          set.add(s.id);
          selfOf.set(place, set);
        }
      }
    } catch (e) {
      console.error(`[map] reading routes failed: ${(e as Error).message.slice(0, 80)}`);
    }
    const key = (x: P.Target): string => `${x.where}:${x.part}:${x.kind}:${x.name}`;
    const byId = new Map<number, P.Target>();
    for (const r of [...paths.prefix.values(), ...paths.exact.values()]) for (const x of r.targets) byId.set(x.id, x);
    for (const h of hosts.values()) for (const r of h.sends) for (const x of r.targets) byId.set(x.id, x);
    const mark = [
      ...[...paths.prefix.values()].map((r) => `p ${r.path} ${r.hosts.join(',')} ${r.targets.map(key).sort().join(' ')}`),
      ...[...paths.exact.values()].map((r) => `e ${r.path} ${r.hosts.join(',')} ${r.targets.map(key).sort().join(' ')}`),
      ...[...paths.blocked].map((p) => `b ${p}`),
      ...[...hosts.values()].flatMap((h) => [`h ${h.host}`, ...h.sends.map((r) => `h ${h.host} ${r.how} ${r.exact} ${r.path} ${r.dest} ${r.targets.map(key).sort().join(' ')}`)]),
      ...[...selfOf].map(([place, ids]) => `s ${place} ${[...ids].map((id) => key(byId.get(id)!)).sort().join(' ')}`),
    ].sort();
    const sig = createHash('sha1').update(mark.join('\n')).digest('hex').slice(0, 16);
    console.error(`[map] routes read: ${sends.length} rules in ${itemsAt.size} files, ${paths.prefix.size + paths.exact.size} paths used, ${paths.blocked.size} shared, ${hosts.size} hosts, ${selfOf.size} places with their own services, ${Date.now() - t} ms`);
    return { paths, hosts, selfOf, sig };
  }

  // When the routes changed since the places were last asked about their
  // paths and addresses (a new route or host, a service gone, a place's own
  // services), the places sorted at their version whose path or address units
  // are not the ones last asked about wait for a 'paths' step: those units
  // only are asked again, and the place's other lines stay as they are
  // (12-22 사용자: 새 길 후보만 묻기).
  private async checkPaths(index: P.NameIndex, routes: RouteData): Promise<void> {
    const had = (this.db.prepare('SELECT value FROM settings WHERE key = ?').get(PATHS) as { value: string } | undefined)?.value;
    if (had === routes.sig) return;
    const t = Date.now();
    const last = this.askedLast();
    let scanned = 0;
    let wanted = 0;
    for (const p of this.catalog.mapPlaces()) {
      const l = last.get(p.id);
      // Not sorted at its version yet: its sorting asks about its paths.
      if (!l || l.version !== p.version) continue;
      const f = P.prepare(null, await this.catalog.mapFiles(p.id), this.parts(p.id), this.items(p.id));
      const { cands } = P.scan(f.texts, f.ranges, index, this.selfNames(p), routes.paths, routes.selfOf.get(p.id), routes.hosts);
      scanned++;
      const us = P.units(cands, f.texts, f.ranges);
      if (P.pathsSig(us) === l.paths && P.hostsSig(us) === l.hosts) continue;
      inTx(this.db, () => {
        this.db.prepare("DELETE FROM map_runs WHERE source_id = ? AND step = 'paths' AND state = 'wanted'").run(p.id);
        this.db.prepare("INSERT INTO map_runs (source_id, step, version, started_at, state) VALUES (?, 'paths', ?, ?, 'wanted')").run(p.id, p.version, new Date().toISOString());
      });
      wanted++;
    }
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(PATHS, routes.sig);
    console.error(`[map] paths checked: ${scanned} places, ${wanted} to ask about their paths, ${Date.now() - t} ms`);
  }

  // The path and address units each place was last asked about, by their marks.
  private askedLast(): Map<number, { version: string; paths: string; hosts: string }> {
    const last = new Map<number, { version: string; paths: string; hosts: string }>();
    for (const r of this.db.prepare("SELECT source_id, version, notes FROM map_runs WHERE step IN ('sort', 'paths') AND state = 'done' ORDER BY id").all() as unknown as { source_id: number; version: string; notes: string | null }[]) {
      let n: { pathsSig?: unknown; hostsSig?: unknown } = {};
      try {
        n = JSON.parse(r.notes ?? '{}') as typeof n;
      } catch {
        // notes that do not read: nothing asked
      }
      last.set(r.source_id, { version: r.version, paths: String(n.pathsSig ?? ''), hosts: String(n.hostsSig ?? '') });
    }
    return last;
  }

  // The other end of a line that writes a host alone is who receives it, which
  // the program finds (prep.ts buildHosts): tied again whenever the routes or
  // the gateways changed, with no AI. The line itself stays as it was decided.
  private tieHosts(hosts: P.HostIndex): void {
    const rows = this.db.prepare("SELECT id, to_item, to_count, to_name FROM map_lines WHERE origin = 'host'").all() as unknown as { id: number; to_item: number | null; to_count: number; to_name: string }[];
    const set = this.db.prepare('UPDATE map_lines SET to_item = ?, to_count = ? WHERE id = ?');
    inTx(this.db, () => {
      for (const r of rows) {
        const e = hosts.get(r.to_name)?.receiver;
        if (!e) continue;
        const [to, n] = [e.to?.id ?? null, e.to ? 0 : e.targets.length];
        if (to !== r.to_item || n !== r.to_count) set.run(to, n, r.id);
      }
    });
  }

  // A place names itself, and the deploy items a deploy document says run it (self, not a pointer).
  private selfNames(place: Place): Set<string> {
    const rows = this.db
      .prepare("SELECT t.name FROM links l JOIN items t ON t.id = l.to_item WHERE l.from_item = ? AND l.kind = 'deployed-as' AND l.evidence IN ('repo', 'image')")
      .all(place.item) as unknown as { name: string }[];
    return new Set([place.name, ...rows.map((r) => (r.name.includes('/') ? r.name.split('/').pop()! : r.name))]);
  }

  private summaryOf(place: Place): string {
    const r = this.db.prepare("SELECT summary FROM map_runs WHERE source_id = ? AND step = 'browse' AND state = 'done' AND summary IS NOT NULL ORDER BY id DESC LIMIT 1").get(place.id) as unknown as { summary: string } | undefined;
    return r?.summary ?? (this.catalog.placeDescription(place.id) ?? '아직 없음').split('\n')[0]!;
  }

  // ---- Step 1 ~ 3: an agent reads the place.

  private async browse(agent: AgentPlugin, args: string[], place: Place, index: P.NameIndex): Promise<void> {
    const run = this.openRun(place, 'browse');
    const dir = path.join(this.dir, String(place.id));
    try {
      const parts = this.parts(place.id);
      const items = this.items(place.id);
      const f = P.prepare(dir, await this.catalog.mapFiles(place.id), parts, items);
      this.st.spent.masked += f.stats.masked;
      const instructions = bundleText(this.texts.browse);
      if (!instructions) throw new Error('no map instructions in the bundles');
      // The agent's own reading run: its read-only file tools, kept in this folder, no settings or hooks of the folder.
      const cmd = await agent.readCommand!({ cwd: dir, modelArgs: args, instructions, maxTurns: BROWSE_TURNS });
      // Everything handed over goes through the net, the program's own text too.
      const input = net(`${P.countsText(place.name, parts, items)}\n\n위 지시대로 이 레포를 훑고, 마지막 메시지에 JSON 하나만 써라.\n`);
      this.st.spent.masked += input.masked;
      const { r } = await this.ask(agent, cmd, input.text, BROWSE_MS, run);
      if (!r.ok) throw new Error(failKind(r));
      // Every reading is asked for what the place is: an answer without it is no map of the place.
      const o = jsonIn(r.text, (x) => str(x.summary) !== '');
      if (!o) throw new Error('no map in the answer');
      const got = this.writeBrowse(place, o, f.texts, f.ranges, index, dir);
      this.closeRun(run, 'done', { summary: str(o.summary, 400), masked: f.stats.masked, notes: { folder: f.stats, checks: got.checks, followed: (Array.isArray(o.followed) ? o.followed : []).map((x) => str(x)).slice(0, 20), unknown: (Array.isArray(o.unknown) ? o.unknown : []).map((x) => str(x)).slice(0, 20) } });
    } catch (e) {
      this.lost(run, place, 'reading a place', e);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  // A path as the agent wrote it, as the repo has it.
  private static rel(file: string, dir: string): string {
    let f = file.trim();
    if (path.isAbsolute(f) && f.startsWith(dir + path.sep)) f = f.slice(dir.length + 1);
    return f.replace(/^\.\//, '').replace(/^\/+/, '');
  }

  // What the agent cites is kept only where the quoted text is on the line (or
  // near it, or elsewhere in the file: then that line); a line with no such
  // evidence is dropped. Lines from documents stay 'a document says'.
  private writeBrowse(place: Place, o: Record<string, unknown>, texts: Map<string, string>, ranges: Map<string, P.Range[]>, index: P.NameIndex, dir: string): { checks: Record<P.Check, number> } {
    const checks: Record<P.Check, number> = { exact: 0, near: 0, file: 0, miss: 0 };
    const cite = (x: Record<string, unknown>): { part: string; line: number; quote: string } | null => {
      const part = MapWork.rel(str(x.file, 500), dir);
      const c = P.checkQuote(texts.get(part), int(x.line) ?? 0, str(x.quote, 500));
      checks[c.check]++;
      if (c.check === 'miss') return null;
      return { part, line: c.line, quote: (texts.get(part)?.split('\n')[c.line - 1] ?? '').trim().slice(0, 300) };
    };
    const now = new Date().toISOString();
    const parts = arr(o.parts).flatMap((x) => {
      const c = cite(x);
      const what = str(x.what);
      return c && what ? [{ path: str(x.path, 200) || c.part, what, place: str(x.place, 80), ...c }] : [];
    });
    const lines: NewLine[] = [];
    for (const x of arr(o.links)) {
      const c = cite(x);
      if (!c) continue;
      const from = P.containing(ranges.get(c.part), c.line)?.id ?? place.item;
      const name = str(x.name, 200);
      const ts = (name ? P.lookup(index, name) : []).filter((t) => t.id !== from && t.id !== place.item);
      const t = P.nearest(place.id, c.part, ts);
      lines.push({ from, to: t?.id ?? null, name: name || str(x.to, 200), count: t ? 0 : ts.length, rel: str(x.rel, 40) || '가리킴', ...c, origin: str(x.origin).includes('문서') ? 'doc' : 'file', at: '', why: str(x.to, 200) });
    }
    // It cites, and none of it is in the place: no reading of this place, so what the map had stays.
    if (checks.miss && !parts.length && !lines.length) throw new Error('nothing cited is in the place');
    inTx(this.db, () => {
      this.db.prepare("DELETE FROM map_lines WHERE source_id = ? AND origin IN ('doc', 'file')").run(place.id);
      this.db.prepare('DELETE FROM map_parts WHERE source_id = ?').run(place.id);
      const addPart = this.db.prepare('INSERT INTO map_parts (source_id, path, what, place, part, line, quote, origin, checked_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
      for (const p of parts) addPart.run(place.id, p.path, p.what, p.place, p.part, p.line, p.quote, 'file', now, place.version);
      this.insert(place, lines, now);
    });
    return { checks };
  }

  private insert(place: Place, lines: NewLine[], now: string): void {
    const add = this.db.prepare('INSERT INTO map_lines (source_id, from_item, to_item, to_name, to_count, rel, part, line, quote, origin, at, why, checked_at, version) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const seen = new Set<string>();
    for (const l of lines) {
      // Two addresses of one code line may have one receiver: each keeps its line.
      const key = `${l.from}:${l.to ?? l.name}:${l.part}:${l.line}${l.origin === 'host' ? `:${l.name}` : ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      add.run(place.id, l.from, l.to, l.name, l.count, l.rel, l.part, l.line, l.quote, l.origin, l.at, l.why, now, place.version);
    }
  }

  // ---- Step 4: the program's candidates, decided by a worker.

  private async sort(agent: AgentPlugin, args: string[], place: Place, index: P.NameIndex, routes: RouteData): Promise<void> {
    const run = this.openRun(place, 'sort');
    try {
      const f = P.prepare(null, await this.catalog.mapFiles(place.id), this.parts(place.id), this.items(place.id));
      this.st.spent.masked += f.stats.masked;
      const { cands, stats } = P.scan(f.texts, f.ranges, index, this.selfNames(place), routes.paths, routes.selfOf.get(place.id), routes.hosts);
      const us = P.units(cands, f.texts, f.ranges);
      const { decided, tally, cards, failedCards } = await this.decideUnits(agent, args, place, f, us, run);
      if (this.stopped() && decided.size < us.length) throw new Error('stopped');
      // No card could be read: the lines decided before stay.
      if (cards > 0 && failedCards === cards) throw new Error(`${failedCards} of ${cards} cards failed`);
      const { lines, count } = this.linesOf(place, f, decided);
      // A path or an address line saying again what a line of the same code line says: left out.
      const spots = this.lineSpots(place.id, ['doc', 'file'], lines.filter((l) => !l.words));
      inTx(this.db, () => {
        this.db.prepare("DELETE FROM map_lines WHERE source_id = ? AND origin IN ('ai', 'shape', 'path', 'host')").run(place.id);
        this.insert(place, lines.filter((l) => !l.words || !overlaps(spots, `${l.part}:${l.line}`, l.words, [l.to])), new Date().toISOString());
        this.forget(place.id, ['name', 'path', 'host'], us);
        // Its paths were asked about with the rest.
        this.db.prepare("DELETE FROM map_runs WHERE source_id = ? AND step = 'paths' AND state = 'wanted'").run(place.id);
      });
      this.closeRun(run, 'done', {
        asked: us.length - tally.kept, ...count, masked: f.stats.masked,
        notes: {
          candidates: stats, ...tally,
          units: { name: us.filter((u) => u.type === 'name' && u.by === 'name').length, shape: us.filter((u) => u.type === 'shape' && u.by === 'name').length, path: us.filter((u) => u.by === 'path').length, host: us.filter((u) => u.by === 'host').length },
          cards, failedCards, pathsSig: P.pathsSig(us), hostsSig: P.hostsSig(us),
        },
        error: failedCards ? `${failedCards} of ${cards} cards failed` : undefined,
      });
    } catch (e) {
      this.lost(run, place, 'sorting a place', e);
    }
  }

  // A place sorted already, asked about its paths or its addresses only, those
  // whose candidates changed (the routes changed since): their lines are made
  // again, and every other line of it stays as it was decided (asking again
  // changes answers: 12-22 시험).
  private async askPaths(agent: AgentPlugin, args: string[], place: Place, index: P.NameIndex, routes: RouteData): Promise<void> {
    const run = this.openRun(place, 'paths');
    try {
      const f = P.prepare(null, await this.catalog.mapFiles(place.id), this.parts(place.id), this.items(place.id));
      this.st.spent.masked += f.stats.masked;
      const { cands, stats } = P.scan(f.texts, f.ranges, index, this.selfNames(place), routes.paths, routes.selfOf.get(place.id), routes.hosts);
      // The marks are of every path and address unit (as checkPaths sees
      // them); one whose code line says the same in a line already is not asked about.
      const all = P.units(cands, f.texts, f.ranges);
      const marks = { pathsSig: P.pathsSig(all), hostsSig: P.hostsSig(all) };
      const had = this.askedLast().get(place.id);
      const again = [...(marks.pathsSig !== had?.paths ? ['path' as const] : []), ...(marks.hostsSig !== had?.hosts ? ['host' as const] : [])];
      const spots = this.lineSpots(place.id, ['doc', 'file', 'ai', 'shape']);
      const open = cands.map((c) => ({ ...c, names: c.names.filter((n) => (!n.route && !n.host) || !overlaps(spots, `${c.file}:${c.line}`, wordsOf(n), n.targets.map((t) => t.id))) }));
      const us = P.units(open, f.texts, f.ranges).filter((u) => again.some((k) => k === u.by));
      const { decided, tally, cards, failedCards } = us.length ? await this.decideUnits(agent, args, place, f, us, run) : { decided: new Map<P.Unit, Answer>(), tally: { kept: 0, turned: 0, unanswered: 0 }, cards: 0, failedCards: 0 };
      if (this.stopped() && decided.size < us.length) throw new Error('stopped');
      // No card could be read: the lines decided before stay.
      if (cards > 0 && failedCards === cards) throw new Error(`${failedCards} of ${cards} cards failed`);
      const { lines, count } = this.linesOf(place, f, decided);
      inTx(this.db, () => {
        for (const origin of again) this.db.prepare('DELETE FROM map_lines WHERE source_id = ? AND origin = ?').run(place.id, origin);
        this.insert(place, lines.filter((l) => !l.words || !overlaps(spots, `${l.part}:${l.line}`, l.words, [l.to])), new Date().toISOString());
        this.forget(place.id, again, all);
        this.db.prepare("DELETE FROM map_runs WHERE source_id = ? AND step = 'paths' AND state = 'wanted'").run(place.id);
      });
      this.closeRun(run, 'done', {
        asked: us.length - tally.kept, ...count, masked: f.stats.masked,
        notes: { candidates: stats, ...tally, units: { path: us.filter((u) => u.by === 'path').length, host: us.filter((u) => u.by === 'host').length }, cards, failedCards, ...marks },
        error: failedCards ? `${failedCards} of ${cards} cards failed` : undefined,
      });
    } catch (e) {
      this.lost(run, place, 'asking a place about its paths', e);
    }
  }

  // The units with no answer that stands, asked PER_CARD at a time: names,
  // paths and addresses never on one card (12-22 사용자: 길 후보는 이름 후보와
  // 섞어 묻지 않는다), addresses with words of their own. An answer that could
  // not be read is asked again in two halves (shorter answers).
  private async decideUnits(agent: AgentPlugin, args: string[], place: Place, f: { texts: Map<string, string> }, us: P.Unit[], run: number): Promise<{ decided: Map<P.Unit, Answer>; tally: { kept: number; turned: number; unanswered: number }; cards: number; failedCards: number }> {
    const words = { name: bundleText(this.texts.sort), host: bundleText(this.texts.hosts) };
    if (!words.name || !words.host) throw new Error('no map instructions in the bundles');
    const summary = this.summaryOf(place);
    const mark = P.lineMarks(f.texts);
    const told = (u: P.Unit): string => toldOf(u.by === 'host' ? words.host : words.name);
    const { decided, before } = this.standing(place, us, f.texts, mark, told);
    const tally = { kept: decided.size, turned: 0, unanswered: 0 };
    const open = us.filter((u) => !decided.has(u));
    let failedCards = 0;
    const cards: P.Unit[][] = [];
    for (const group of (['name', 'path', 'host'] as const).map((by) => open.filter((u) => u.by === by))) for (let k = 0; k < group.length; k += PER_CARD) cards.push(group.slice(k, k + PER_CARD));
    // One card asked once: its decisions kept, or false when the answer could not be read.
    const decide = async (list: P.Unit[]): Promise<boolean> => {
      if (this.stopped()) return false;
      const card = this.card(place, summary, list, f.texts);
      try {
        const cmd = await agent.workCommand!({ cwd: this.workDir, modelArgs: args, instructions: list[0]!.by === 'host' ? words.host : words.name });
        const { r } = await this.ask(agent, cmd, card.text, CARD_MS, run);
        if (!r.ok) throw new Error(failKind(r));
        if (pastUnits(r.text, list.length)) throw new Error('keyed past the units');
        const got = parseDecisions(r.text, list.length);
        if (!got.size) throw new Error('no decisions in the answer');
        // Kept as they come: a sorting stopped half way goes on from here.
        inTx(this.db, () =>
          list.forEach((u, k) => {
            const d = got.get(k + 1);
            if (!d) return;
            const a = this.answerOf(place, u, d, card.shown[k]!);
            decided.set(u, a);
            this.keep(place, u, a, mark, told(u));
            if (before.has(u) && (before.get(u)!.v === 'yes') !== (a.v === 'yes')) tally.turned++;
          }),
        );
        return true;
      } catch (e) {
        console.error(`[map] a card failed (${list.length}): ${(e as Error).message.slice(0, 80)}`);
        return false;
      }
    };
    await Promise.all(
      cards.map(async (list) => {
        if (await decide(list)) return;
        const half = Math.ceil(list.length / 2);
        const halves = list.length > 1 ? [list.slice(0, half), list.slice(half)] : [list];
        if ((await Promise.all(halves.map(decide))).some((ok) => !ok)) failedCards++;
      }),
    );
    // Asked and not answered (left out of an answer, or on a card that could not
    // be read): what was said of its line before stays, and it is asked again
    // the next time the place is sorted.
    for (const u of open) {
      if (decided.has(u)) continue;
      tally.unanswered++;
      const a = before.get(u);
      if (a) decided.set(u, a);
    }
    return { decided, tally, cards: cards.length, failedCards };
  }

  private answerOf(place: Place, u: P.Unit, d: Decision, shown: P.Target[]): Answer {
    const to = u.by !== 'host' && typeof d.to === 'number' ? shown[d.to - 1] : undefined;
    return {
      v: d.v, rel: d.rel, at: d.at, why: d.why, ex: u.examples[d.ex - 1] ?? u.examples[0]!, seen: u.examples,
      end: to ? { kind: to.kind, far: P.nearness(place.id, u.examples[0]!.file, to)[0] === 2, item: P.itemMark(to), to } : null,
    };
  }

  // The answers of before that still stand: nothing they were given for has
  // changed. For a name in code, every line a card would show now was shown
  // then, and the line it was decided on is there; for a shape, one of the
  // lines it was decided on is there (the rest follow their shape, as they did).
  // before: the answers that do not stand though the line they were decided on
  // is there (another line of the name, another item, other instructions).
  private standing(place: Place, us: P.Unit[], texts: Map<string, string>, mark: (m: P.Member) => string, told: (u: P.Unit) => string): { decided: Map<P.Unit, Answer>; before: Map<P.Unit, Answer> } {
    type Row = { key: string; by: P.Unit['by']; told: string; seen: string; v: Decision['v']; ex: number; rel: string; at: string; why: string; to_kind: string | null; to_item: string | null; to_far: number };
    const rows = new Map((this.db.prepare('SELECT key, by, told, seen, v, ex, rel, at, why, to_kind, to_item, to_far FROM map_answers WHERE source_id = ?').all(place.id) as unknown as Row[]).map((r) => [r.key, r]));
    const out = new Map<P.Unit, Answer>();
    const before = new Map<P.Unit, Answer>();
    // No answer of its kind kept yet: its lines tell what was answered.
    const answered = new Set([...rows.values()].map((r) => r.by));
    for (const by of ['name', 'path', 'host'] as const) if (!answered.has(by)) this.fromLines(place, us.filter((u) => u.by === by), texts, mark, told, out);
    for (const u of us) {
      const r = rows.get(u.key);
      if (!r) continue;
      const was = JSON.parse(r.seen) as Seen[];
      const same = (m: P.Member, s: Seen): boolean => mark(m) === s[0] && P.endsMark(place.id, m) === s[1];
      const lines = new Map<string, P.Member[]>();
      for (const m of u.members) lines.set(mark(m), [...(lines.get(mark(m)) ?? []), m]);
      // The same line may stand in its file more than once: the one it was.
      const seen = was.map((s) => lines.get(s[0])?.[s[2]] ?? lines.get(s[0])?.[0]);
      const answer = (among: (P.Member | undefined)[]): Answer | null => {
        const there = among.filter((m) => m !== undefined);
        const ex = among[r.ex] ?? (u.type === 'shape' ? there[0] : undefined);
        if (r.v === 'yes' ? !ex : !there.length) return null;
        const to = (r.to_item && ex?.targets.find((t) => P.itemMark(t) === r.to_item)) || null;
        if (r.v === 'yes' && u.type === 'name' && r.to_item && !to) return null;
        return { v: r.v, rel: r.rel, at: r.at, why: r.why, ex: ex ?? there[0]!, seen: there, end: r.to_kind === null ? null : { kind: r.to_kind, far: r.to_far === 1, item: r.to_item ?? '', to } };
      };
      const asks = r.told !== told(u) || (u.type === 'name' && !u.examples.every((m) => was.some((s) => same(m, s))));
      const stands = asks ? null : answer(seen.map((m, k) => (m && same(m, was[k]!) ? m : undefined)));
      if (stands) out.set(u, stands);
      else {
        const a = answer(seen);
        if (a) before.set(u, a);
      }
    }
    return { decided: out, before };
  }

  // A place sorted before its answers were kept (layout 19): the units its
  // lines were made from were answered 'points at it', and are kept so. The
  // others are asked once more, and kept from then on.
  private fromLines(place: Place, us: P.Unit[], texts: Map<string, string>, mark: (m: P.Member) => string, told: (u: P.Unit) => string, out: Map<P.Unit, Answer>): void {
    if (!us.length) return;
    type Row = { part: string; line: number; quote: string; to_name: string; to_item: number | null; origin: MapOrigin; rel: string; at: string; why: string };
    const rows = this.db.prepare("SELECT part, line, quote, to_name, to_item, origin, rel, at, why FROM map_lines WHERE source_id = ? AND origin IN ('ai', 'shape', 'path', 'host') ORDER BY id").all(place.id) as unknown as Row[];
    const files = new Map<string, string[]>();
    const quote = (part: string, line: number): string => {
      let ls = files.get(part);
      if (!ls) files.set(part, (ls = (texts.get(part) ?? '').split('\n')));
      return quoteOf(ls[line - 1]);
    };
    // One text may stand in a file more than once and be decided otherwise in
    // each place ('app: x' as a label, and as what a service picks). Where
    // every line of the file still stands at its number, the number tells
    // which; elsewhere only a text of one unit alone is taken.
    const moved = new Set(rows.filter((r) => quote(r.part, r.line) !== r.quote).map((r) => r.part));
    const at = (part: string, name: string, text: string): string => `${part}\n${name}\n${text}`;
    const here = new Map<string, { u: P.Unit; m: P.Member }[]>();
    for (const u of us) {
      for (const m of u.members) {
        const k = at(m.file, endName(m), quote(m.file, m.line));
        here.set(k, [...(here.get(k) ?? []), { u, m }]);
      }
    }
    const had = new Map<P.Unit, { m: P.Member; r: Row; to: P.Target | null }[]>();
    const origin: MapOrigin = us[0]!.by === 'name' ? 'ai' : us[0]!.by;
    for (const r of rows) {
      if (r.origin !== origin || r.why.startsWith(SAME_SHAPE)) continue;
      const all = here.get(at(r.part, r.to_name, r.quote)) ?? [];
      const x = moved.has(r.part) ? (all.every((y) => y.u === all[0]!.u) ? all[0] : undefined) : all.find((y) => y.m.line === r.line);
      if (x) had.set(x.u, [...(had.get(x.u) ?? []), { m: x.m, r, to: x.m.targets.find((t) => t.id === r.to_item) ?? null }]);
    }
    inTx(this.db, () => {
      for (const [u, hs] of had) {
        const x = hs.find((h) => h.to) ?? hs[0]!;
        const seen = [...new Set([x.m, ...(u.type === 'name' ? u.examples : hs.map((h) => h.m))])];
        const a: Answer = {
          v: 'yes', rel: x.r.rel, at: x.r.at, why: x.r.why, ex: x.m, seen,
          end: u.by !== 'host' && x.to ? { kind: x.to.kind, far: P.nearness(place.id, x.m.file, x.to)[0] === 2, item: P.itemMark(x.to), to: x.to } : null,
        };
        out.set(u, a);
        this.keep(place, u, a, mark, told(u));
      }
    });
  }

  private keep(place: Place, u: P.Unit, a: Answer, mark: (m: P.Member) => string, told: string): void {
    const seen = a.seen.map((m): Seen => [mark(m), P.endsMark(place.id, m), u.members.filter((x) => mark(x) === mark(m)).indexOf(m)]);
    this.db
      .prepare('INSERT OR REPLACE INTO map_answers (source_id, key, by, told, seen, v, ex, rel, at, why, to_kind, to_item, to_far, answered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(place.id, u.key, u.by, told, JSON.stringify(seen), a.v, Math.max(0, a.seen.indexOf(a.ex)), a.rel, a.at, a.why, a.end?.kind ?? null, a.end?.item ?? null, a.end?.far ? 1 : 0, new Date().toISOString());
  }

  // The answers of units that are no more.
  private forget(place: number, by: P.Unit['by'][], us: P.Unit[]): void {
    const now = new Set(us.map((u) => u.key));
    const drop = this.db.prepare('DELETE FROM map_answers WHERE source_id = ? AND key = ?');
    for (const r of this.db.prepare('SELECT key, by FROM map_answers WHERE source_id = ?').all(place) as unknown as { key: string; by: P.Unit['by'] }[]) if (by.includes(r.by) && !now.has(r.key)) drop.run(place, r.key);
  }

  // The lines the units decided to point make. A path's line names the
  // service its route sends to (the path stays in the line's quote). An
  // address's line names that service too, or the host itself when only who
  // receives it is known; its other end is the program's, not the worker's.
  private linesOf(place: Place, f: { texts: Map<string, string>; ranges: Map<string, P.Range[]> }, decided: Map<P.Unit, Answer>): { lines: NewLine[]; count: { yes: number; no: number; unsure: number } } {
    const lines: NewLine[] = [];
    const count = { yes: 0, no: 0, unsure: 0 };
    for (const [u, d] of decided) {
      count[d.v]++;
      if (d.v !== 'yes') continue;
      const ex = d.ex;
      const own = (m: P.Member): boolean => d.seen.includes(m);
      const line = (m: P.Member, t: P.Target | null, n: number, origin: MapOrigin, why = d.why): void => {
        lines.push({
          from: P.containing(f.ranges.get(m.file), m.line)?.id ?? place.item,
          to: t?.id ?? null, name: endName(m), count: t ? 0 : n, rel: d.rel || '가리킴', part: m.file, line: m.line,
          quote: quoteOf(f.texts.get(m.file)?.split('\n')[m.line - 1]), origin, at: d.at, why,
          ...(m.route || m.host ? { words: wordsOf(m) } : {}),
        });
      };
      if (u.by === 'host') {
        for (const m of u.type === 'name' ? [ex] : u.members) line(m, m.host!.to, m.targets.length, 'host', u.type === 'name' || own(m) ? d.why : `${SAME_SHAPE}${ex.file}:${ex.line}`);
        continue;
      }
      if (u.type === 'name') {
        line(ex, d.end?.to ?? null, ex.targets.length, u.by === 'path' ? 'path' : 'ai');
      } else {
        // A line decided by its shape reaches no farther than the example's
        // own pointer did: an example pointing inside this repo does not
        // carry its members to a same-named item in another source.
        const end = d.end;
        for (const m of u.members) {
          const ts = end ? m.targets.filter((t) => t.kind === end.kind && (end.far || P.nearness(place.id, m.file, t)[0] < 2)) : m.targets;
          const t = ts.length ? P.nearest(place.id, m.file, ts) : null;
          line(m, t, ts.length, u.by === 'path' ? 'path' : own(m) ? 'ai' : 'shape', own(m) ? d.why : `${SAME_SHAPE}${ex.file}:${ex.line}`);
        }
      }
    }
    return { lines, count };
  }

  // One card: each unit with its examples (the line and the lines around it)
  // and the items its first example's name may be, nearest first.
  private card(place: Place, summary: string, list: P.Unit[], texts: Map<string, string>): { text: string; shown: P.Target[][] } {
    const label = (t: P.Target): string => `${t.kind} ${t.name} [${t.source === place.id ? '이 레포' : t.where}: ${t.part || '(레포 자체)'}${t.generated ? ', 기계가 만든 것' : ''}]`;
    const out = [`# 가려낼 것: ${place.name}`, `레포 설명: ${summary}`, ''];
    const shown: P.Target[][] = [];
    list.forEach((u, k) => {
      const ex1 = u.examples[0]!;
      const ts = P.byNearness(place.id, ex1.file, ex1.targets);
      shown.push(ts.slice(0, P.SHOWN));
      // Units by number, their examples by letter: an answer keyed by example shows as one.
      out.push(u.type === 'name' ? `## 묶음 ${k + 1} · ${u.by === 'host' ? '주소' : '이름'} 묶음: '${ex1.name}' (${u.members.length}곳)` : `## 묶음 ${k + 1} · 설정의 모양 묶음 (${u.members.length}곳)`);
      const h = ex1.host;
      if (h) out.push(`주소 '${ex1.name}': ${h.from.kind} ${h.from.name} [${h.from.where}: ${h.from.part}:${h.from.line}]이 ${h.service ? `이 길을 서비스 '${h.service}'로 보낸다` : '이 주소를 받는다'}${h.to ? '' : `(이런 항목이 ${h.targets.length}곳)`}.`);
      else out.push(`상대 후보(보기 가의 이름 '${ex1.name}'): ${ts.slice(0, P.SHOWN).map((t, j) => `(${j + 1}) ${label(t)}`).join(' · ')}${ts.length > P.SHOWN ? ` 외 ${ts.length - P.SHOWN}곳` : ''}`);
      const r = ex1.route;
      if (r) out.push(`길 '${ex1.name}': ${r.kind} ${r.name} [${r.where}: ${r.part}:${r.line}]이 이 길을 '${r.dest}'로 보낸다.`);
      u.examples.forEach((m, j) => {
        out.push(`보기 ${EXAMPLE[j]}: ${m.file}:${m.line}${u.type === 'shape' && j > 0 ? ` (이름 '${m.name}')` : ''}`, ...P.around(texts.get(m.file), m.line, j === 0 ? 2 : 1));
      });
      out.push('');
    });
    const n = net(out.join('\n'));
    this.st.spent.masked += n.masked;
    return { text: n.text, shown };
  }

  // ---- The week's usage (as the describing does).

  private async readWeek(agent: AgentPlugin, first: boolean): Promise<void> {
    if (!agent.usageCommand || !agent.readUsage) return;
    try {
      const out = await runCmd(await agent.usageCommand(this.workDir), '', 60_000);
      const u = agent.readUsage(out.stdout);
      if (u.weekPercent === null) return;
      if (first) this.st.week.start = u.weekPercent;
      this.st.week.now = u.weekPercent;
      this.st.week.resetsAt = u.resetsAt;
    } catch {
      // The week stays unknown; the map goes on.
    }
  }

  // Stops for the week when its usage reached WEEK_STOP. Nothing starts again
  // by itself when the week starts again (J-75, as the describing does): the
  // refresh button says why, and a press goes on (a new start reads the week again).
  private weekFull(): boolean {
    const now = this.st.week.now;
    if (now === null || now < WEEK_STOP) return false;
    const at = this.st.week.resetsAt ? Date.parse(this.st.week.resetsAt) : NaN;
    const when = Number.isFinite(at) && at > Date.now() ? new Date(at) : null;
    this.st.blocked = `이번 주 사용량이 ${now}%라 멈췄습니다(${WEEK_STOP}%에서 멈춤).${when ? ` ${when.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })}에 사용량이 다시 차면 최신화로 이어 갈 수 있습니다.` : ''}`;
    return true;
  }

  // ---- Asking the map (the screen, and later the boards' agents: J-73).

  // Cheap enough for every question: when a step of the map last ended (null:
  // never), whether every place has had both steps once (the map is made, a
  // mark that stays), how many places wait to be read or sorted at the
  // version Royal holds now (one added or changed since), and whether it runs
  // now. An empty answer then tells 'not on the map' from 'not read yet'.
  built(): { builtAt: string | null; complete: boolean; running: boolean; waiting: number } {
    const r = this.db.prepare("SELECT max(ended_at) AS at FROM map_runs WHERE state = 'done'").get() as unknown as { at: string | null };
    const complete = this.db.prepare('SELECT 1 FROM settings WHERE key = ?').get(MAP_READY) !== undefined;
    const waiting = new Set(this.jobs().filter((j) => j.step !== 'paths').map((j) => j.source)).size;
    return { builtAt: r.at, complete, running: this.st.running, waiting };
  }

  // Items whose name holds the text, with how many lines each has.
  find(q: string, limit = 60): (MapEnd & { id: number; out: number; in: number })[] {
    const text = q.trim();
    if (text.length < 2) return [];
    return this.db
      .prepare(
        `SELECT i.id, i.kind, i.name, s.name AS "where", i.part,
           (SELECT count(*) FROM map_lines l WHERE l.from_item = i.id) AS "out",
           (SELECT count(*) FROM map_lines l WHERE l.to_item = i.id) AS "in"
         FROM items i JOIN sources s ON s.id = i.source_id
         WHERE i.name LIKE ? ESCAPE '\\'
         ORDER BY (i.part = '') DESC, i.generated, length(i.name), s.name, i.part LIMIT ?`,
      )
      .all(like(text), limit) as unknown as (MapEnd & { id: number; out: number; in: number })[];
  }

  // Where a word is on the map, for an agent that asks: not only item names.
  // A line's end the map could tie to no item has no item to find it by, and
  // the readers name one end in more than one way ('actions', 'org/actions',
  // the workflow's whole path), while the evidence line is the file's own
  // text. Each part shows a few rows and counts all of them by repo.
  search(q: string, names: number, rest: number): MapHits {
    const text = q.trim();
    const none = <T>(): MapPart<T> => ({ rows: [], total: 0, repos: [] });
    if (text.length < 2) return { names: none(), ends: none(), files: none(), quotes: none(), lineRepos: [] };
    const pat = like(text);
    const nameRepos = this.db
      .prepare(`SELECT s.name AS "where", count(*) AS n FROM items i JOIN sources s ON s.id = i.source_id WHERE i.name LIKE ? ESCAPE '\\' GROUP BY s.name ORDER BY n DESC, s.name`)
      .all(pat) as unknown as RepoCount[];
    const sum = (rs: RepoCount[]): number => rs.reduce((a, r) => a + r.n, 0);

    type Row = {
      id: number; fid: number; fkind: string; fname: string; fwhere: string; fpart: string;
      oid: number | null; okind: string | null; oname: string | null; owhere: string | null; opart: string | null;
      name: string; count: number; rel: string; origin: MapOrigin; at: string; why: string; part: string; line: number; quote: string; checkedAt: string; version: string | null; evNow: string | null;
    };
    const END = "l.to_name LIKE ? ESCAPE '\\'";
    const QUOTE = "l.quote LIKE ? ESCAPE '\\' AND l.to_name NOT LIKE ? ESCAPE '\\'";
    const lines = (cond: string, args: string[]): MapPart<MapHit> => {
      const repos = this.db
        .prepare(`SELECT s.name AS "where", count(*) AS n FROM map_lines l JOIN sources s ON s.id = l.source_id WHERE ${cond} GROUP BY s.name ORDER BY n DESC, s.name`)
        .all(...args) as unknown as RepoCount[];
      if (!repos.length) return none();
      // Running lines first (as an item's lists), then the surer origins.
      const rows = this.db
        .prepare(
          `SELECT l.id, f.id AS fid, f.kind AS fkind, f.name AS fname, es.name AS fwhere, f.part AS fpart,
             o.id AS oid, o.kind AS okind, o.name AS oname, os.name AS owhere, o.part AS opart,
             l.to_name AS name, l.to_count AS count, l.rel, l.origin, l.at, l.why, l.part, l.line, l.quote, l.checked_at AS checkedAt, l.version, es.version AS evNow
           FROM map_lines l JOIN items f ON f.id = l.from_item JOIN sources es ON es.id = l.source_id LEFT JOIN items o ON o.id = l.to_item LEFT JOIN sources os ON os.id = o.source_id
           WHERE ${cond}
           ORDER BY (l.at <> '' AND (instr(?, l.at) > 0 OR instr(?, l.at) > 0)), CASE l.origin WHEN 'file' THEN 0 WHEN 'doc' THEN 1 WHEN 'ai' THEN 2 WHEN 'path' THEN 2 WHEN 'host' THEN 2 ELSE 3 END, l.id LIMIT ?`,
        )
        .all(...args, PLACES[3]!, PLACES[4]!, rest) as unknown as Row[];
      return {
        rows: rows.map((r) => ({
          id: r.id, from: { id: r.fid, kind: r.fkind, name: r.fname, where: r.fwhere, part: r.fpart },
          other: r.oid === null ? null : { id: r.oid, kind: r.okind ?? '', name: r.oname ?? '', where: r.owhere ?? '', part: r.opart ?? '' },
          name: r.name, count: r.count, rel: r.rel, origin: r.origin, at: r.at, why: r.why,
          evidence: { where: r.fwhere, part: r.part, line: r.line, quote: r.quote }, checkedAt: r.checkedAt, version: r.version,
          ...marks(r.at, r.version, r.evNow),
        })),
        total: sum(repos),
        repos,
      };
    };
    const ends = lines(END, [pat]);
    const quotes = lines(QUOTE, [pat, pat]);
    const all = new Map<string, number>();
    for (const r of [...ends.repos, ...quotes.repos]) all.set(r.where, (all.get(r.where) ?? 0) + r.n);

    // Files of the repos by path (an account's parts are no files): the file's
    // own name before its folders', written by hand before made by a tool.
    const low = text.toLowerCase();
    type FileRow = { source: number; where: string; part: string; state: string; generated: number };
    const files = (this.db
      .prepare(`SELECT p.source_id AS source, s.name AS "where", p.part, p.state, p.generated FROM parts p JOIN sources s ON s.id = p.source_id WHERE s.kind <> 'aws' AND p.part LIKE ? ESCAPE '\\'`)
      .all(pat) as unknown as FileRow[])
      .map((f) => ({ ...f, folder: f.part.slice(f.part.lastIndexOf('/') + 1).toLowerCase().includes(low) ? 0 : 1 }))
      .sort((a, b) => a.folder - b.folder || a.generated - b.generated || a.part.length - b.part.length || (a.where < b.where ? -1 : a.where > b.where ? 1 : a.part < b.part ? -1 : 1));
    const held = this.db.prepare('SELECT id, kind, name FROM items WHERE source_id = ? AND part = ? ORDER BY id');
    return {
      names: { rows: nameRepos.length ? this.find(text, names) : [], total: sum(nameRepos), repos: nameRepos },
      ends,
      files: {
        rows: files.slice(0, rest).map((f) => {
          const its = held.all(f.source, f.part) as unknown as { id: number; kind: string; name: string }[];
          return { where: f.where, part: f.part, state: f.state, generated: f.generated === 1, items: its.slice(0, FILE_ITEMS).map((i) => ({ ...i, where: f.where, part: f.part })), itemCount: its.length };
        }),
        total: files.length,
        repos: byRepo(files.map((f) => f.where)),
      },
      quotes,
      lineRepos: [...all].map(([where, n]) => ({ where, n })).sort((a, b) => b.n - a.n || (a.where < b.where ? -1 : 1)),
    };
  }

  // The repos that write the word in their files, found by git and not by the
  // map (12-25: of the repos that write a host's name in a settings file, the
  // map's lines had 17%: it keeps what its readers took for a relation).
  written(q: string): Promise<TextFound> {
    return this.catalog.findText(q.trim(), TEXT_MS);
  }

  // One item: what it leans on and what leans on it, each line with its
  // evidence, where it came from and when it was checked. A place also gets
  // what the reading agent said of it and how it is laid out.
  item(id: number): MapItem {
    const it = this.db
      .prepare('SELECT i.id, i.kind, i.name, i.part, i.source_id AS source, i.description, i.generated, s.name AS "where", s.kind AS skind FROM items i JOIN sources s ON s.id = i.source_id WHERE i.id = ?')
      .get(id) as unknown as (MapEnd & { id: number; source: number; description: string | null; generated: number; skind: string }) | undefined;
    if (!it) throw new Error(`no item ${id}`);
    const cols = `l.id, l.to_name AS name, l.to_count AS count, l.rel, l.origin, l.at, l.why, l.part, l.line, l.quote, l.checked_at AS checkedAt, l.version, es.name AS evWhere, es.version AS evNow,
      o.id AS oid, o.kind AS okind, o.name AS oname, os.name AS owhere, o.part AS opart`;
    type Row = { id: number; name: string; count: number; rel: string; origin: MapOrigin; at: string; why: string; part: string; line: number; quote: string; checkedAt: string; version: string | null; evWhere: string; evNow: string | null; oid: number | null; okind: string | null; oname: string | null; owhere: string | null; opart: string | null };
    const toLine = (r: Row): MapLine => ({
      id: r.id, other: r.oid === null ? null : { id: r.oid, kind: r.okind ?? '', name: r.oname ?? '', where: r.owhere ?? '', part: r.opart ?? '' },
      name: r.name, count: r.count, rel: r.rel, origin: r.origin, at: r.at, why: r.why,
      evidence: { where: r.evWhere, part: r.part, line: r.line, quote: r.quote }, checkedAt: r.checkedAt, version: r.version,
      ...marks(r.at, r.version, r.evNow),
    });
    const order = "ORDER BY CASE l.origin WHEN 'file' THEN 0 WHEN 'doc' THEN 1 WHEN 'ai' THEN 2 ELSE 3 END, l.id";
    const out = (this.db.prepare(`SELECT ${cols} FROM map_lines l JOIN sources es ON es.id = l.source_id LEFT JOIN items o ON o.id = l.to_item LEFT JOIN sources os ON os.id = o.source_id WHERE l.from_item = ? ${order} LIMIT ?`).all(id, LIST_MAX) as unknown as Row[]).map(toLine);
    const inn = (this.db.prepare(`SELECT ${cols} FROM map_lines l JOIN sources es ON es.id = l.source_id JOIN items o ON o.id = l.from_item JOIN sources os ON os.id = o.source_id WHERE l.to_item = ? ${order} LIMIT ?`).all(id, LIST_MAX) as unknown as Row[]).map(toLine);
    // Lines that write this item's name and were tied to no item (J-101: the
    // map did not choose), so they are not in 'in'. The lines whose name holds
    // a name this item is filed under; kept when this item is among those the
    // line was drawn among, told again as relink tells them (what the name
    // finds, not the line's own item nor its place's item; a path finds
    // services only) and checked against the line's own count (lineCandidates).
    const keys = P.indexKeys({ id, source_id: it.source, part: it.part, kind: it.kind, name: it.name, generated: it.generated, skind: it.skind, sname: it.where });
    let named: MapLine[] = [];
    if (keys.length) {
      const rows = this.db
        .prepare(
          `SELECT ${cols}, l.source_id AS lsource, l.from_item AS lfrom FROM map_lines l JOIN sources es ON es.id = l.source_id JOIN items o ON o.id = l.from_item JOIN sources os ON os.id = o.source_id
           WHERE l.to_item IS NULL AND l.to_count >= 1 AND l.from_item <> ? AND (${keys.map(() => 'instr(l.to_name, ?) > 0').join(' OR ')}) ${order}`,
        )
        .all(id, ...keys) as unknown as (Row & { lsource: number; lfrom: number })[];
      if (rows.length) {
        const index = P.buildIndex(this.indexRows());
        const own = new Map((this.db.prepare("SELECT source_id, id FROM items WHERE part = ''").all() as unknown as { source_id: number; id: number }[]).map((r) => [r.source_id, r.id]));
        named = rows
          .filter((r) => {
            const c = P.lookup(index, r.name).filter((t) => t.id !== r.lfrom && t.id !== own.get(r.lsource) && ((r.origin !== 'path' && r.origin !== 'host') || P.DEST_KINDS.has(t.kind)));
            return P.lineCandidates(c, r.count)?.some((t) => t.id === id) ?? false;
          })
          .map(({ lsource: _s, lfrom: _f, ...r }) => toLine(r));
        // Running lines first: a test or helper script line, or a comment, may be no dependency.
        named.sort((a, b) => Number(!!(a.test || a.note)) - Number(!!(b.test || b.note)));
      }
    }
    // The program's own links (a deploy document names the repo: catalog.linkDeploys).
    const prog = (dir: 'out' | 'in'): MapLine[] =>
      (
        this.db
          .prepare(
            `SELECT o.id, o.kind, o.name, o.part, s.name AS "where", l.evidence FROM links l JOIN items o ON o.id = ${dir === 'out' ? 'l.to_item' : 'l.from_item'} JOIN sources s ON s.id = o.source_id
             WHERE ${dir === 'out' ? 'l.from_item' : 'l.to_item'} = ? AND l.kind = 'deployed-as' AND l.evidence IN ('repo', 'image')`,
          )
          .all(id) as unknown as (MapEnd & { id: number; evidence: string })[]
      ).map((o) => ({ id: 0, other: { id: o.id, kind: o.kind, name: o.name, where: o.where, part: o.part }, name: o.name, count: 0, rel: dir === 'out' ? '배포됨' : '배포함', origin: 'program', at: '', why: o.evidence === 'repo' ? '배포 문서가 레포 주소를 가리킴' : '배포 문서의 이미지 이름', evidence: null, checkedAt: null, version: null }));
    const total = (col: string): number => (this.db.prepare(`SELECT count(*) AS n FROM map_lines WHERE ${col} = ?`).get(id) as unknown as { n: number }).n;
    let place: MapItem['place'] = null;
    if (it.part === '') {
      const r = this.db.prepare("SELECT summary, ended_at, version FROM map_runs WHERE source_id = ? AND step = 'browse' AND state = 'done' ORDER BY id DESC LIMIT 1").get(it.source) as unknown as { summary: string | null; ended_at: string; version: string } | undefined;
      const parts = this.db.prepare('SELECT path, what, place, part, line, quote, origin FROM map_parts WHERE source_id = ? ORDER BY path').all(it.source) as unknown as NonNullable<MapItem['place']>['parts'];
      place = { summary: r?.summary ?? null, checkedAt: r?.ended_at ?? null, version: r?.version ?? null, parts };
    }
    // What this place may call through shared packages (one row per other
    // end), and who may call this item that way (one row per place).
    type ViaRow = {
      x: number; xid: number; xkind: string; xname: string; xwhere: string;
      oid: number | null; name: string; count: number; rel: string; origin: MapOrigin; part: string; line: number; quote: string; checkedAt: string | null; pwhere: string;
      hops: number; upart: string; uline: number; uquote: string; okind: string | null; oname: string | null; owhere: string | null; opart: string | null;
      at: string; lversion: string | null; pnow: string | null;
    };
    const viaRows = (cond: string, arg: number): ViaRow[] =>
      this.db
        .prepare(
          `SELECT r.source_id AS x, xi.id AS xid, xi.kind AS xkind, xi.name AS xname, xs.name AS xwhere,
             l.to_item AS oid, l.to_name AS name, l.to_count AS count, l.rel, l.origin, l.part, l.line, l.quote, l.checked_at AS checkedAt, ps.name AS pwhere,
             r.hops, u.part AS upart, u.line AS uline, u.quote AS uquote, o.kind AS okind, o.name AS oname, os.name AS owhere, o.part AS opart,
             l.at, l.version AS lversion, ps.version AS pnow
           FROM ${VIA_FROM} JOIN map_uses u ON u.id = r.use_id JOIN sources ps ON ps.id = r.pkg_source JOIN sources xs ON xs.id = r.source_id
             LEFT JOIN sources os ON os.id = o.source_id
           WHERE ${VIA_KEEP} AND ${cond} ORDER BY r.hops, l.id`,
        )
        .all(arg) as unknown as ViaRow[];
    const grouped = (rows: ViaRow[], dir: 'out' | 'in'): MapVia[] => {
      const by = new Map<string, ViaRow[]>();
      for (const r of rows) {
        const k = dir === 'in' ? `x${r.x}` : r.oid !== null ? `i${r.oid}` : `n${r.name.toLowerCase()}`;
        by.set(k, [...(by.get(k) ?? []), r]);
      }
      return [...by.values()].map((rs) => {
        const r = rs[0]!;
        return {
          other: dir === 'in' ? { id: r.xid, kind: r.xkind, name: r.xname, where: r.xwhere, part: '' } : r.oid === null ? null : { id: r.oid, kind: r.okind ?? '', name: r.oname ?? '', where: r.owhere ?? '', part: r.opart ?? '' },
          name: dir === 'in' ? r.xname : r.name,
          count: dir === 'in' ? 0 : r.count,
          ways: rs.length,
          line: { where: r.pwhere, part: r.part, line: r.line, quote: r.quote, rel: r.rel, origin: r.origin, checkedAt: r.checkedAt, at: r.at, ...marks(r.at, r.lversion, r.pnow) },
          use: { where: r.xwhere, part: r.upart, line: r.uline, quote: r.uquote },
          hops: r.hops,
        };
      });
    };
    const viaOut = it.part === '' ? grouped(viaRows('r.source_id = ?', it.source), 'out') : [];
    const viaIn = grouped(viaRows('l.to_item = ?', id), 'in');
    const { skind: _, ...base } = it;
    const progIn = prog('in');
    const lineRepos = this.db.prepare('SELECT s.name AS "where", count(*) AS n FROM map_lines l JOIN sources s ON s.id = l.source_id WHERE l.to_item = ? GROUP BY s.name').all(id) as unknown as RepoCount[];
    return {
      item: { ...base, generated: it.generated === 1 },
      place,
      out: [...prog('out'), ...out],
      in: [...progIn, ...inn],
      inRepos: byRepo([...progIn.map((l) => l.other!.where), ...lineRepos.flatMap((r) => Array<string>(r.n).fill(r.where))]),
      outTotal: total('from_item'),
      inTotal: total('to_item'),
      via: { out: viaOut.slice(0, LIST_MAX), in: viaIn.slice(0, LIST_MAX), outTotal: viaOut.length, inTotal: viaIn.length, inRepos: viaIn.map((v) => ({ where: v.other!.where, n: v.ways })) },
      named: { lines: named.slice(0, LIST_MAX), total: named.length, repos: byRepo(named.map((l) => l.other!.where)) },
    };
  }
}
