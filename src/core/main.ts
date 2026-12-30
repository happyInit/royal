// Royal core: a plain Node program. It speaks newline-delimited JSON on
// stdin/stdout so any shell (Electron today) can host it.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Describer, type DescribeState } from './ai/describe';
import { openDb } from './db';
import { eachLine, jsonLine, lineId } from './lines';
import { Boards } from './boards/boards';
import { loadFlow } from './boards/flow';
import { Backups } from './backups';
import { Awake, every } from './every';
import { IrisChat } from './iris/chat';
import { IrisDays } from './iris/day';
import { MapWork, type MapState } from './map/map';
import { handoffMessage, IRIS_INSTRUCTIONS, irisTools, slackMessage } from './iris/front';
import { mapToolsNoting, type MapAsked } from './iris/maptools';
import { chosenLogins, type LoginSources } from './logins';
import { materialId, Materials } from './materials';
import { resetUserEnv, userEnv } from './env';
import { shellCommand, shownLine } from './loginshell';
import { Schedules } from './schedules';
import { Slack, slackSetup } from './slack';
import { WorkModels, WORKS } from './models';
import { ClaudePlugin } from './plugins/claude';
import { CodexPlugin } from './plugins/codex';
import { Catalog } from './ssot/catalog';
import { ssoLogins } from './ssot/aws';
import { awsAddress, AwsAccountSource } from './ssot/awsaccount';
import { coveredBy } from './ssot/cover';
import { findAgentTools, findAws, findGitHub, findKube, findRepoFolders, listGitHubRepos, type FoundGroup, type FoundRepo } from './ssot/finders';
import { RemoteRepoSource } from './ssot/remote';
import { RepoSource } from './ssot/repo';
import { Refresh, type StepEnd, type StepRun } from './refresh';
import { Scanner, type ScanPlan, type ScanProgress, type ScanTarget } from './ssot/scan';
import { Store } from './store';
import { Terminals } from './terminals';
import { ToolSignIns } from './toolsignins';
import type { AgentPlugin, Command, LoginRow, PluginInfo, TerminalOpenParams, WorkKind } from './types';
import { Usage } from './usage';

const send = (msg: unknown): void => {
  process.stdout.write(jsonLine(msg));
};
// stdout carries the protocol only.
console.log = (...args: unknown[]) => console.error(...args);

const plugins = new Map<string, AgentPlugin>([
  ['claude', new ClaudePlugin()],
  ['codex', new CodexPlugin()],
]);
const dataDir = process.env.ROYAL_DATA_DIR;
const store = new Store(dataDir ? path.join(dataDir, 'plugins.json') : null);
// One SQLite file for Royal's records (SSOT now, hand records in step 2).
const db = openDb(dataDir ? path.join(dataDir, 'royal.db') : null);
// Rule bundles: the general example in the app, then the user's own, listed in
// settings.json in the data folder (they live outside the repo).
function bundleFiles(name = 'ssot.json'): string[] {
  const files = [path.join(__dirname, '..', 'bundles', 'default', name)];
  if (!dataDir) return files;
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')) as { bundles?: unknown };
    if (Array.isArray(s.bundles)) for (const b of s.bundles) if (typeof b === 'string' && path.isAbsolute(b)) files.push(path.join(b, name));
  } catch {
    // No settings yet: only the example bundle.
  }
  return files;
}
// Source parts: a repo by its address (kept as a copy in the data folder), then
// a repo folder on this computer. An address goes to the first that claims it.
const repoFolder = new RepoSource();
const copies = dataDir ? path.join(dataDir, 'repos') : path.join(os.tmpdir(), `royal-repos-${process.pid}`);
// AWS account names as the sign-in last listed them ("<sign-in>/<account>" to name).
const awsNames = new Map<string, string>();
const catalog = new Catalog(
  db,
  [new AwsAccountSource((session, account) => awsNames.get(`${session}/${account}`)), new RemoteRepoSource(copies, repoFolder), repoFolder],
  bundleFiles(),
  () => send({ event: 'ssot.changed', params: {} }),
);
try {
  catalog.readStale();
} catch (e) {
  console.error(`[ssot] rules: ${(e as Error).message}`);
}
// The repos under a GitHub account or organization, listed once in a while
// (the list is names only; GitHub's request budget is shared with the person's other tools).
const repoLists = new Map<string, { at: number; repos: FoundRepo[] }>();
async function reposOf(login: string, again = false): Promise<FoundRepo[]> {
  const had = repoLists.get(login);
  let repos = had && !again && Date.now() - had.at < 10 * 60_000 ? had.repos : undefined;
  if (!repos) {
    repos = await listGitHubRepos(await userEnv(), login);
    repoLists.set(login, { at: Date.now(), repos });
  }
  await catalog.markRepos(repos);
  return repos;
}

// What the chosen things come to: repo folders chosen on their own (unless a
// chosen GitHub account or organization reads them) and the repos turned on
// under each chosen account or organization. Places in the SSOT already are left out.
async function scanPlan(): Promise<ScanPlan> {
  const logins = catalog.chosen('github');
  const owners = logins.map((login) => ({ owner: `github.com/${login}`.toLowerCase() }));
  const targets: ScanTarget[] = [];
  for (const dir of catalog.chosen('repo')) {
    const identity = (await repoFolder.identity(dir).catch(() => null)) ?? undefined;
    if (coveredBy(identity, owners) || (await catalog.isAdded(dir))) continue;
    targets.push({ kind: 'repo', name: path.basename(dir), address: dir, group: '레포 폴더' });
  }
  const rows: ScanPlan['owners'] = [];
  for (const login of logins) {
    try {
      const repos = await reposOf(login);
      const read = repos.filter((r) => r.on && !r.added);
      for (const r of read) targets.push({ kind: 'remote', name: r.name, address: r.address, group: login });
      rows.push({ login, read: read.length, off: repos.filter((r) => !r.on).length, added: repos.filter((r) => r.added).length, size: read.reduce((a, r) => a + r.size, 0) });
    } catch (e) {
      rows.push({ login, read: 0, off: 0, added: 0, size: 0, error: (e as Error).message });
    }
  }
  // AWS accounts chosen with a role: read with that role (list calls only). Without a role they wait.
  let noRole = 0;
  for (const { name: key, pick: role } of catalog.picks('aws-account')) {
    const [session, account] = key.split('/');
    if (!session || !account) continue;
    if (!role) {
      noRole++;
      continue;
    }
    if (await catalog.isSource(`aws/${account}`)) continue;
    targets.push({ kind: 'aws', name: awsNames.get(key) ?? 'AWS 계정', address: awsAddress(session, account, role), group: 'AWS' });
  }
  const later = [
    { kind: 'aws', n: noRole + catalog.chosen('aws').length, why: '역할을 고르면 읽습니다.' },
    { kind: 'mcp', n: catalog.chosen('mcp').length, why: 'AI가 읽는 단계에서 읽습니다.' },
    { kind: 'kube', n: catalog.chosen('kube').length, why: '첫 버전은 찾아서 보이는 데까지입니다.' },
  ].filter((x) => x.n > 0);
  return { targets, owners: rows, later };
}
// Each part's progress, for the refresh button while its step runs (J-75).
let watchScan: ((p: ScanProgress) => void) | null = null;
let watchDescribe: ((s: DescribeState) => void) | null = null;
let watchMap: ((s: MapState) => void) | null = null;
const scanner = new Scanner(catalog, scanPlan, (p) => {
  send({ event: 'scan.progress', params: p });
  watchScan?.(p);
  // When the first build's reading ends, the places are described, the map
  // made and the items described without a press (J-75: the first build goes
  // on to the map by itself). The refresh button's own reading is that step's.
  if (!p.running && p.endedAt && !p.byRefresh) refresh.follow();
});

// The model and effort level each kind of work runs with, among the registered agents.
const models = new WorkModels(db, () => [...plugins.values()].filter((a) => store.isAttached(a.id)));

// Royal's own AI work runs in an empty folder of its own: no folder's
// settings, hooks or instructions apply, and no session board sees it.
const workDir = dataDir ? path.join(dataDir, 'work') : path.join(os.tmpdir(), `royal-work-${process.pid}`);
fs.mkdirSync(workDir, { recursive: true });
// The week's usage for the battery by the refresh button (12-22 user).
const usage = new Usage(
  () => [...plugins.values()].filter((a) => store.isAttached(a.id)),
  workDir,
  (s) => send({ event: 'usage.state', params: s }),
  process.env.ROYAL_AI_WORK === 'off',
);
const describer = new Describer(
  db,
  catalog,
  models,
  () => [...plugins.values()].filter((a) => store.isAttached(a.id)),
  workDir,
  (s) => {
    send({ event: 'describe.progress', params: s });
    watchDescribe?.(s);
    usage.fromRun(s.week);
  },
  // A check of the window (ROYAL_AI_WORK=off from the shell) never runs AI work.
  process.env.ROYAL_AI_WORK === 'off',
);
// The map (J-69 ~ J-74): an agent reads each place, a worker decides on the
// program's candidate lines. The refresh button runs it (J-75); a check
// (ROYAL_AI_WORK=off) runs no AI unless ROYAL_MAP_WORK=on asks for the map
// alone, and ROYAL_MAP_WORK=off keeps the map out of a check of something else.
const mapWork = new MapWork(
  db,
  catalog,
  models,
  () => [...plugins.values()].filter((a) => store.isAttached(a.id)),
  dataDir ? path.join(dataDir, 'map') : path.join(os.tmpdir(), `royal-map-${process.pid}`),
  workDir,
  { browse: bundleFiles('map-browse.md'), sort: bundleFiles('map-sort.md'), hosts: bundleFiles('map-sort-hosts.md') },
  (s) => {
    send({ event: 'map.progress', params: s });
    watchMap?.(s);
    usage.fromRun(s.week);
  },
  (process.env.ROYAL_AI_WORK === 'off' && process.env.ROYAL_MAP_WORK !== 'on') || process.env.ROYAL_MAP_WORK === 'off',
);
mapWork.unfinished();
usage.start();

// The refresh button (J-75 ①): each step over a part Royal has, its progress
// from that part's own events. A describing step counts what this step
// described against what is left; a press tries again what failed once in a
// run (its first describing step), so the second does not ask it again.
let retriedIn: string | null = null;
const describeStep = async (items: boolean, r: StepRun): Promise<StepEnd> => {
  const retry = r.press && retriedIn !== r.runId;
  if (retry) retriedIn = r.runId;
  const base = describer.state();
  const from = items ? base.items.described : base.described;
  watchDescribe = (s) => {
    const done = Math.max(0, (items ? s.items.described : s.described) - from);
    r.note(done, done + (items ? s.items.left : s.left));
  };
  try {
    const end = await describer.run({ items, press: r.press, retry });
    const failed = describer.state().failed;
    return failed ? { ...end, note: `못 단 것 ${failed}개(다음 최신화에서 다시)` } : end;
  } finally {
    watchDescribe = null;
  }
};
const refresh = new Refresh(
  db,
  {
    // Every source fetched and read again where it changed.
    fetch: async (r) => {
      await catalog.readAll((p) => r.note(p.done, p.total, p.name), 4, r.stopped);
      const missed = catalog.unreached();
      const why = [...new Set(missed.map((m) => m.reason).filter(Boolean))].join(' · ');
      return { ended: r.stopped() ? 'paused' : 'done', ...(missed.length ? { note: `못 읽은 출처 ${missed.length}개, 전에 읽은 것은 그대로 둠${why ? `(${why})` : ''}` } : {}) };
    },
    // The repos new under the chosen accounts (and the AWS accounts chosen with a role), read.
    new: async (r) => {
      watchScan = (p) => r.note(p.done, p.total, p.reading[0] ?? null);
      try {
        const p = await scanner.read(r.stopped, true);
        if (r.stopped() && p.done < p.total) return { ended: 'paused' };
        return p.failed.length ? { ended: 'done', note: `못 읽은 것 ${p.failed.length}개` } : { ended: 'done' };
      } finally {
        watchScan = null;
      }
    },
    places: (r) => describeStep(false, r),
    // The places new or changed since they were mapped (the map keeps the version it read).
    map: async (r) => {
      watchMap = (s) => r.note(s.run.done, s.run.total, s.now[0]?.name ?? null);
      try {
        const end = await mapWork.run({ press: r.press });
        return { ended: end.ended, why: end.why, ...(end.state.failed ? { note: `못 한 곳 ${end.state.failed}개(다음 최신화에서 다시)` } : {}) };
      } finally {
        watchMap = null;
      }
    },
    items: (r) => describeStep(true, r),
    pause: (step) => {
      if (step === 'map') mapWork.pause();
      else if (step === 'places' || step === 'items') describer.pause();
    },
  },
  (s) => send({ event: 'refresh.progress', params: s }),
);
// The Iris conversation: the agent's own, drawn by Royal, in the work folder
// the person set. Iris is the front desk: it opens boards and reads how they
// stand, with Royal's tools only; the boards do the work. It reads the map
// too, for a short question (J-108; PLAN 3, Iris's role: "짧은 것은 직접
// 답하며, 무거운 일은 판 세션에 시키는"); each of its map questions is counted.
const irisData = dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'royal-data-'));
const irisMapAsked = (): { asked: number; empty: number } => {
  const r = db.prepare("SELECT value FROM settings WHERE key = 'iris.map'").get() as unknown as { value: string } | undefined;
  try {
    const v = JSON.parse(r?.value ?? '{}') as { asked?: unknown; empty?: unknown };
    return { asked: Number(v.asked) || 0, empty: Number(v.empty) || 0 };
  } catch {
    return { asked: 0, empty: 0 };
  }
};
const irisMapNote = (a: MapAsked): void => {
  const was = irisMapAsked();
  const now = { asked: was.asked + 1, empty: was.empty + (a.empty ? 1 : 0) };
  db.prepare("INSERT INTO settings (key, value) VALUES ('iris.map', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(JSON.stringify(now));
};
// Material others wrote that Royal hands on (a Slack thread, J-112).
const materials = new Materials(db);
// Its conversation lasts a day, begun with how things stand (J-165).
const irisDays = new IrisDays(db, (coming) => boards.standNow(coming));
const iris = new IrisChat(
  db,
  models,
  () => [...plugins.values()].filter((a) => store.isAttached(a.id)),
  irisData,
  (event, params) => send({ event, params }),
  () => catalog.chosen('mcp'),
  { tag: 'iris', name: 'Iris', key: 'iris', events: 'iris', instructions: () => IRIS_INSTRUCTIONS, front: true, day: irisDays, boardName: (id) => boards.label(id), tools: { ...irisTools(() => boards, () => iris.turnNow(), () => schedules), ...mapToolsNoting(() => mapWork, irisMapNote) } },
);
// A conversation from before Iris became the front desk (12-21), where it did
// the work itself, is not gone on with: Iris starts a new one. The old one
// stays in the agent's own list of conversations.
if (!db.prepare("SELECT 1 FROM settings WHERE key = 'iris.front'").get()) {
  db.prepare("DELETE FROM settings WHERE key = 'iris.session'").run();
  db.prepare("INSERT INTO settings (key, value) VALUES ('iris.front', '1')").run();
}

// Boards (판, step 2): one piece of work each, with its own conversation in the
// same work folder; their importance levels come from the bundles (flow.json).
const flow = loadFlow(bundleFiles('flow.json'));
const boards = new Boards(
  db,
  models,
  () => [...plugins.values()].filter((a) => store.isAttached(a.id)),
  irisData,
  (event, params) => send({ event, params }),
  () => catalog.chosen('mcp'),
  () => flow,
  // A board's news on Iris's screen: the live board.
  (n) => iris.notice({ type: 'board', ...n }),
  // The map, read by each board's agent (J-108).
  () => mapWork,
  materials,
  // A side task a board hands on goes to Iris, who asks the person (12-24).
  (h) => iris.receive(handoffMessage(h)),
  // A tool whose call failed is asked whether it is signed out (J-148).
  (name) => void tools.failed(name),
  (folder, seen) => tools.saw(folder, seen),
);
// The sign-ins of the tools the person chose, by their commands (J-148), and as the boards see them.
const tools = new ToolSignIns(db, userEnv, () => workFolder(), () => catalog.chosen('mcp'), (name) => send({ event: 'logins.changed', params: { name } }));
// Those whose programs are known already: looked into again when one was changed since (an update).
tools.look();
const loginSources = (again: unknown): LoginSources => ({ chosen: (kind) => catalog.chosen(kind), env: userEnv, workFolder: () => iris.state().folder, tools, again: again === true });
// One tool's row by itself: a slow one of the others does not hold it.
const loginOf = async (name: string, again: unknown): Promise<LoginRow | undefined> => (await chosenLogins({ ...loginSources(again), chosen: (kind) => catalog.chosen(kind).filter((n) => kind === 'mcp' && n === name) }))[0];
// Slack (J-112): the person's tag in a Slack thread goes to Iris, as a request
// typed in its window would; the thread goes with it as material. The tokens
// come from the shell's vault and stay in memory here.
const slack = new Slack(db, materials, (event, params) => send({ event, params }), (r) => iris.receive(slackMessage(r)));
// Requests opened as new boards at their times (J-182), and a copy of the data
// once a day. Looked at every 20 seconds (a check of them sooner:
// ROYAL_SCHEDULE_LOOK_MS), once the computer has been awake for three looks.
const schedules = new Schedules(db, () => boards, () => send({ event: 'schedules.changed', params: {} }), (ev) => iris.notice(ev));
const backups = new Backups(db, dataDir ?? null, () => send({ event: 'schedules.changed', params: {} }));
const LOOK = Number(process.env.ROYAL_SCHEDULE_LOOK_MS) || 20_000;
const awake = new Awake(LOOK, LOOK * 3);
every(LOOK, 'schedules', async () => {
  // The time zone is read once and kept, unless its variable changes: a computer
  // that travels would go on by the old one. (Set by the person, it stays.)
  if (process.env.TZ === undefined) delete process.env.TZ;
  if (!awake.look()) return;
  await schedules.look();
  await backups.look();
});
// The day turned with the app left open: Iris's conversation ends with it (a
// check of this looks sooner: ROYAL_DAY_LOOK_MS).
every(Number(process.env.ROYAL_DAY_LOOK_MS) || 60_000, 'iris day', () => iris.checkDay());
const BUTTONS = ['call', 'check', 'fold'] as const;
const button = (v: unknown): (typeof BUTTONS)[number] => {
  if (!BUTTONS.includes(v as (typeof BUTTONS)[number])) throw new Error('bad button');
  return v as (typeof BUTTONS)[number];
};

// A run that was going when the app closed goes on with what it was doing.
// The program's links (repo addresses and image names in deploy documents) are made again at start;
// links made before because names looked alike go (J-60).
void catalog.linkDeploys().catch((e: unknown) => console.error(`[ssot] links: ${(e as Error).message}`));
// Runs left open are closed. Nothing goes on by itself when the app starts
// (J-75): what is left waits for the refresh button, which says where a run
// stopped.
describer.unfinished();

// Checks set ROYAL_FAKE_INSTALL=1: the install step then ends at once and
// installs nothing.
const fakeInstall = process.env.ROYAL_FAKE_INSTALL === '1';
const installing = new Set<string>();
const terminals = new Terminals((event, params) => {
  if (event === 'terminal.exit' && installing.delete((params as { id: string }).id)) resetUserEnv();
  send({ event, params });
});

function info(p: AgentPlugin): PluginInfo {
  return { id: p.id, name: p.name, publisher: p.publisher, attached: store.isAttached(p.id) };
}

function plugin(id: unknown): AgentPlugin {
  const p = typeof id === 'string' ? plugins.get(id) : undefined;
  if (!p) throw new Error(`unknown plugin: ${String(id)}`);
  return p;
}

// Sign-in state and terminals only after the user registered the agent.
function registered(id: unknown): AgentPlugin {
  const p = plugin(id);
  if (!store.isAttached(p.id)) throw new Error('agent is not registered');
  return p;
}

function size(n: unknown, max: number): number {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > max) throw new Error('bad terminal size');
  return n;
}

function text(s: unknown, name: string): string {
  if (typeof s !== 'string' || s.length === 0) throw new Error(`bad ${name}`);
  return s;
}

function work(w: unknown): WorkKind {
  if (!WORKS.includes(w as WorkKind)) throw new Error('bad kind of work');
  return w as WorkKind;
}

// An optional choice: empty or missing means the agent's own default.
const optional = (s: unknown): string | undefined => (typeof s === 'string' && s ? s : undefined);

// A time to read from: an ISO time, or the last 24 hours when none or a bad one is given.
function since(s: unknown): string {
  const t = typeof s === 'string' ? Date.parse(s) : NaN;
  return new Date(Number.isNaN(t) ? Date.now() - 86_400_000 : t).toISOString();
}

function rowId(n: unknown): number {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 1) throw new Error('bad id');
  return n;
}

// Pictures for a message: kinds the agent reads, base64, not too big.
const IMAGE_KINDS = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
function images(v: unknown): { mediaType: string; data: string }[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 10) throw new Error('bad images');
  return v.map((x) => {
    const o = x as { mediaType?: unknown; data?: unknown };
    if (typeof o.mediaType !== 'string' || !IMAGE_KINDS.includes(o.mediaType)) throw new Error('bad image kind');
    if (typeof o.data !== 'string' || o.data.length > 10 << 20 || !/^[A-Za-z0-9+/=]*$/.test(o.data)) throw new Error('bad image data');
    return { mediaType: o.mediaType, data: o.data };
  });
}

// The answers to an agent's questions: question text -> chosen labels.
function answers(v: unknown): Record<string, string> | undefined {
  if (v === undefined) return undefined;
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('bad answers');
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) if (typeof x === 'string') out[k] = x.slice(0, 2000);
  return out;
}

function folder(p: unknown): string {
  const dir = text(p, 'cwd');
  if (!path.isAbsolute(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`not a folder: ${dir}`);
  return dir;
}

// Where sessions run: the work folder the person set (Iris and the boards use
// it, K-21), or the home folder before one is set or when it is gone. Never the
// folder the app happened to start in (an app the Mac opens starts in /).
function workFolder(): string {
  const dir = iris.state().folder;
  return dir && fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() ? dir : os.homedir();
}

async function installCommand(agent: AgentPlugin): Promise<Command> {
  const real = await agent.installCommand();
  if (!fakeInstall) return real;
  const shown = `(check) install skipped: ${real.args[real.args.length - 1] ?? ''}`;
  return { ...real, file: '/bin/sh', args: ['-c', 'printf "%s\\n" "$1"; exit 1', 'check', shown] };
}

type Params = Record<string, unknown>;

const handlers: Record<string, (p: Params) => unknown> = {
  'plugins.list': (): PluginInfo[] => [...plugins.values()].map(info),
  'plugins.attach': (p) => {
    const agent = plugin(p.plugin);
    store.attach(agent.id);
    return info(agent);
  },
  'plugins.detach': (p) => {
    const agent = plugin(p.plugin);
    store.detach(agent.id);
    return info(agent);
  },
  'agent.detect': (p) => plugin(p.plugin).detect(),
  'agent.authStatus': (p) => registered(p.plugin).authStatus(),
  // SSOT: register places, read them again, and show the counts.
  'ssot.kinds': () => catalog.kinds(),
  'ssot.summary': () => catalog.summary(),
  // A source added or read again: what it brought is described and mapped by
  // itself (the refresh button's last three steps, J-75).
  'ssot.add': async (p) => {
    const id = await catalog.add(typeof p.kind === 'string' ? p.kind : undefined, text(p.location, 'location'));
    refresh.follow();
    return id;
  },
  'ssot.read': async (p) => {
    await catalog.read(rowId(p.id));
    refresh.follow();
  },
  'ssot.detail': (p) => catalog.detail(rowId(p.id)),
  // Every source fetched and read again (the refresh button's first step, J-75): the ones that changed.
  'ssot.readAll': () => catalog.readAll(),
  'ssot.remove': (p) => catalog.remove(rowId(p.id)),
  // What this computer has, by name only: the first step of setting up the
  // SSOT. Each group also goes out as an event as soon as it is found.
  'ssot.find': async () => {
    const env = await userEnv();
    const repos = findRepoFolders();
    // Tools can belong to one folder: ask in the home folder and in the folders holding the repos found.
    const folders = [...new Set([os.homedir(), ...repos.items.map((r) => path.dirname(r.address!))])].slice(0, 6);
    const agents = [...plugins.values()].filter((a) => store.isAttached(a.id) && a.listMcp);
    const listTools = async (cwd: string) => (await Promise.all(agents.map((a) => a.listMcp!(cwd)))).flat();
    const noAgent: FoundGroup = { kind: 'mcp', label: '에이전트 도구(MCP)', how: '', items: [], empty: '등록된 에이전트가 없습니다.' };
    const finders: [string, string, () => Promise<FoundGroup>][] = [
      ['repo', '레포 폴더', async () => repos],
      ['github', 'GitHub', () => findGitHub(env)],
      ['aws', 'AWS', async () => {
        const g = await findAws(env);
        for (const it of g.items) for (const a of it.parts ?? []) if (it.key && a.key) awsNames.set(`${it.key}/${a.key}`, a.name);
        return g;
      }],
      ['kube', 'Kubernetes', () => findKube(env)],
      ['mcp', '에이전트 도구(MCP)', () => (agents.length ? findAgentTools(listTools, folders, agents.map((a) => `${a.name} mcp list`).join(' · ')) : Promise.resolve(noAgent))],
    ];
    return Promise.all(
      finders.map(async ([kind, label, find]) => {
        let g: FoundGroup;
        try {
          g = await find();
          await catalog.markFound(g);
        } catch (e) {
          console.error(`[find] ${kind}: ${(e as Error).message}`);
          g = { kind, label, how: '', items: [], empty: '찾다가 멈췄습니다.' };
        }
        send({ event: 'ssot.found', params: g });
        return g;
      }),
    );
  },
  // Chooses a found thing or takes it back. Nothing is read here: what was
  // chosen is read later, all together (a repo folder already in the SSOT is taken out).
  'ssot.choose': (p) => {
    const done = catalog.choose(text(p.kind, 'kind'), text(p.name, 'name'), typeof p.address === 'string' ? p.address : undefined, p.on === true, optional(p.way));
    if (p.kind === 'mcp') tools.look();
    return done;
  },
  // The repos under a chosen GitHub account or organization, and turning one on or off.
  'ssot.repos': (p) => reposOf(text(p.login, 'login'), p.again === true),
  'ssot.chooseRepo': (p) => catalog.chooseRepo(text(p.identity, 'identity'), p.on === true),
  // The deploy items a repo is linked to, with the reason, and cutting a wrong one (J-55).
  'ssot.links': (p) => catalog.linksOf(Number(p.source)),
  'ssot.cutLink': (p) => catalog.cutLink(Number(p.from), Number(p.to)),
  // Reading what was chosen, all together (the program reads; no AI here).
  'scan.plan': () => scanPlan(),
  'scan.start': () => scanner.start(),
  'scan.state': () => scanner.state(),
  // Describing in the background (an AI writes; the program reads and masks).
  // The refresh button (J-75 ①): how it stands, a press, 이어 하기 and 멈춤.
  'refresh.state': () => refresh.state(),
  'usage.state': () => usage.state(),
  'refresh.start': () => refresh.start(),
  'refresh.resume': () => refresh.resume(),
  'refresh.pause': () => refresh.pause(),
  'describe.state': () => describer.state(),
  // Places only by default; the items inside when asked, for every source or one.
  // The screen's '이어 하기' and '다시': describing goes by itself, so a press only lifts a hold or tries again.
  'describe.start': () => describer.resume(),
  'describe.pause': () => describer.pause(),
  // The map: what is left and running it, holding it, and asking it (an item
  // by name; one item with what it leans on and what leans on it).
  'map.state': () => mapWork.state(),
  'map.built': () => mapWork.built(),
  'map.jobs': () => mapWork.jobs(),
  'map.start': (p) => mapWork.start({ sources: Array.isArray(p.sources) ? p.sources.map(rowId) : undefined }),
  'map.run': (p) => mapWork.run({ press: p.press === true }),
  'map.resume': () => mapWork.resume(),
  'map.pause': () => mapWork.pause(),
  'map.find': (p) => mapWork.find(typeof p.q === 'string' ? p.q.slice(0, 200) : ''),
  'map.item': (p) => mapWork.item(rowId(p.id)),
  // The Iris conversation.
  'iris.state': () => ({ ...iris.state(), mapAsked: irisMapAsked() }),
  'iris.folder': (p) => iris.setFolder(folder(p.folder)),
  'iris.send': (p) => iris.send({ text: typeof p.text === 'string' ? p.text.slice(0, 200_000) : '', images: images(p.images) }),
  'iris.stop': () => iris.stop(),
  'iris.reset': () => iris.reset(),
  // The model chip of the Iris window: Iris's own model and effort level (and so the next boards').
  'iris.pick': (p) => iris.setPick({ model: optional(p.model), effort: optional(p.effort) }),
  'iris.answer': (p) => iris.answer(Number(p.id), p.allow === true, answers(p.answers), optional(p.message)),
  // Boards: the list, one board's card, a new board for a request, the buttons, a Raise, approvals.
  'boards.list': () => boards.list(),
  'boards.view': (p) => boards.view(rowId(p.id)),
  'boards.open': (p) => boards.open(text(p.task, 'task').slice(0, 200_000)),
  // A Raise and a Call with the person's own plan may carry pictures (the card's box, like the Iris window's).
  'boards.raise': (p) => boards.raise(rowId(p.id), typeof p.text === 'string' ? p.text.slice(0, 200_000) : '', images(p.images)),
  'boards.press': (p) =>
    boards.press(rowId(p.id), button(p.button), {
      pick: p.pick === 'own' || p.pick === 'end' ? p.pick : typeof p.pick === 'number' && Number.isInteger(p.pick) && p.pick > 0 ? p.pick : undefined,
      text: optional(p.text),
      note: optional(p.note),
      images: images(p.images),
    }),
  'boards.answer': (p) => boards.answer(rowId(p.id), Number(p.ask), p.allow === true, answers(p.answers), optional(p.message)),
  'boards.stop': (p) => boards.stop(rowId(p.id)),
  // Back to the session before the one that took a long board over (J-120).
  'boards.back': (p) => boards.back(rowId(p.id)),
  // The archive (보관함): put away (a board not ended is folded first when the
  // person said so), taken out, or deleted for good from there.
  'boards.archive': (p) => boards.archive(rowId(p.id), p.fold === true, optional(p.note)),
  'boards.unarchive': (p) => boards.unarchive(rowId(p.id)),
  'boards.remove': (p) => {
    boards.remove(rowId(p.id));
    return { removed: rowId(p.id) };
  },
  // Where the boards' own folders go (J-119), and another place for the ones made from now on.
  'boards.place': () => boards.place(),
  'boards.setPlace': (p) => boards.setPlace(p.folder === null ? null : text(p.folder, 'folder')),
  // A board's folder, whole: for the shell, which opens it (shell.openBoardFolder).
  'boards.folder': (p) => boards.folderOf(rowId(p.id)),
  // Today's briefing: what the boards reported since a time (the last day when none is given).
  'boards.news': (p) => boards.reported(since(p.since)),
  'boards.disk': () => boards.diskSaid(),
  // The week's numbers, a mark on a board, and the day's end (12-25).
  'boards.days': (p) => boards.days(Math.min(31, Math.max(1, Math.trunc(Number(p.n)) || 7))),
  'boards.mark': (p) => {
    if (p.kind !== 'fixed' && p.kind !== 'undone') throw new Error('unknown mark');
    return boards.setMark(rowId(p.id), p.kind, p.on === true);
  },
  'boards.endDay': (p) => boards.endDay(Array.isArray(p.call) ? p.call.map(rowId) : []),
  // The side tasks boards handed on (12-24): their lines in the Iris window, and its 열지 않기.
  'boards.handoffs': () => boards.handoffList(),
  'boards.declineHandoff': (p) => boards.decline(rowId(p.id)),
  // Schedules (J-182): the list with how the daily copy of the data stands, one
  // written or changed, on or off, the answer to one Iris wrote down, and gone.
  'schedules.list': () => ({ list: schedules.list(), backup: backups.state() }),
  'schedules.save': (p) => schedules.save({ id: p.id === undefined ? undefined : rowId(p.id), name: p.name, request: p.request, when: p.when }),
  'schedules.turn': (p) => schedules.turn(rowId(p.id), p.on === true),
  'schedules.answer': (p) => ({ schedule: schedules.answer(rowId(p.id), p.yes === true) }),
  'schedules.remove': (p) => {
    schedules.remove(rowId(p.id));
    return { removed: rowId(p.id) };
  },
  // The model chip on a card: that board's own model and effort level.
  'boards.pick': (p) => boards.setPick(rowId(p.id), { model: optional(p.model), effort: optional(p.effort) }),
  // Slack (J-112): how it stands and what the person set, for the screen. The
  // tokens come from the shell only (it keeps them in its vault; the screen
  // cannot call slack.tokens), and the shell says when the computer woke.
  'slack.state': () => slack.state(),
  // A channel set before J-122 stays as it was (the screen no longer sends one).
  'slack.setup': (p) => slack.configure(slackSetup({ channels: slack.setup().channels, ...p })),
  'slack.tokens': (p) => slack.tokens(p.app === undefined && p.bot === undefined ? null : { app: text(p.app, 'app token'), bot: text(p.bot, 'bot token') }),
  'slack.wake': () => {
    slack.wake();
    return null;
  },
  // A material's text and where it came from (the Iris window and the card show it when opened).
  'materials.view': (p) => {
    const m = materials.get(materialId(p.id) ?? 0);
    if (!m) throw new Error('no such material');
    return { id: m.id, source: m.source, at: m.at, meta: m.meta, text: m.text, board: m.board, boardName: m.board ? boards.label(m.board) : null };
  },
  // The sign-ins of what was chosen on the first-run screen, for the login
  // list, or one tool's. again: the tools' own checks (J-148) are asked anew.
  'logins.state': (p) => chosenLogins(loginSources(p.again)),
  'logins.tool': (p) => loginOf(text(p.name, 'name'), p.again),
  // The person's own two commands for a tool (J-148), from its window in the
  // login list only: no board and not Iris has a way to write them. Its row
  // comes back with the check asked at once, so what it does shows right there.
  'logins.commands': (p) => tools.commands(text(p.name, 'name')),
  'logins.setCommands': (p) => {
    const name = text(p.name, 'name');
    tools.set(name, { check: p.check, login: p.login });
    return loginOf(name, true);
  },
  // The model window: the agent, model and effort level each kind of work runs
  // with, and the launch arguments that come from it.
  'models.window': () => models.window(),
  'models.set': (p) => models.set(work(p.work), text(p.agent, 'agent'), { model: optional(p.model), effort: optional(p.effort) }),
  'models.launch': (p) => models.launch(work(p.work)),
  'models.permission': (p) => {
    if (p.mode !== 'auto' && p.mode !== 'manual') throw new Error('bad permission mode');
    return models.setPermissionMode(p.mode);
  },
  // MCP servers the agent already has for a folder, names and states only.
  // For step 2, where each hand picks the tools it loads.
  'agent.listMcp': async (p) => {
    const agent = registered(p.plugin);
    return agent.listMcp ? agent.listMcp(folder(p.cwd)) : [];
  },
  'terminal.open': async (raw) => {
    const p = raw as unknown as TerminalOpenParams;
    const id = text(p.id, 'id');
    let cmd: Command;
    if (p.kind === 'aws-login') {
      // Only a sign-in named in the aws tool's config; what it keeps stays with the aws tool.
      const session = text(p.login, 'login');
      if (!ssoLogins().some((l) => l.session === session)) throw new Error('unknown AWS sign-in');
      cmd = { file: 'aws', args: ['sso', 'login', '--sso-session', session], cwd: os.homedir(), env: await userEnv() };
    } else if (p.kind === 'gh-login') {
      // The gh tool's own sign-in in the browser; what it keeps stays with gh.
      const host = text(p.login, 'login');
      if (!/^[A-Za-z0-9.-]+$/.test(host)) throw new Error('bad host');
      cmd = { file: 'gh', args: ['auth', 'login', '--hostname', host, '--web'], cwd: os.homedir(), env: await userEnv() };
    } else if (p.kind === 'tool-login') {
      // The sign-in the person wrote for a tool (J-148). The screen names the
      // tool; the command is the one kept here.
      const line = tools.commands(text(p.login, 'login')).login;
      if (!line) throw new Error('이 도구에는 로그인 명령이 없습니다');
      cmd = shownLine(line, workFolder(), await userEnv());
    } else if (p.kind === 'shell') {
      // The person's own shell (K-84): no agent in it, and Royal reads nothing
      // typed there. In the folder given, else where the sessions run.
      cmd = shellCommand(p.cwd ? folder(p.cwd) : workFolder());
    } else {
      const agent = registered(p.plugin);
      if (p.kind === 'install') cmd = await installCommand(agent);
      else if (p.kind === 'login') cmd = await agent.loginCommand();
      else if (p.kind === 'session') cmd = await agent.sessionCommand({ cwd: folder(p.cwd) });
      else throw new Error(`bad terminal kind: ${String(p.kind)}`);
    }
    if (p.kind === 'install') installing.add(id);
    try {
      terminals.open(id, cmd, size(p.cols, 1000), size(p.rows, 500), p.kind === 'shell');
    } catch (e) {
      installing.delete(id);
      throw e;
    }
    return { id };
  },
  'terminal.write': (p) => terminals.write(text(p.id, 'id'), typeof p.data === 'string' ? p.data : ''),
  'terminal.resize': (p) => terminals.resize(text(p.id, 'id'), size(p.cols, 1000), size(p.rows, 500)),
  'terminal.close': (p) => terminals.close(text(p.id, 'id')),
  // The folder the terminal's tabs open in until the person picks another.
  'terminal.folder': () => workFolder(),
  // Shell tabs with a command in front: asked before one tab or the app closes.
  'terminal.busy': (p) => terminals.busy(p.id === undefined ? undefined : text(p.id, 'id')),
};

eachLine(process.stdin, async (line) => {
  let msg: { id?: number; method?: string; params?: Params };
  try {
    msg = JSON.parse(line);
  } catch {
    const id = lineId(line);
    if (id !== null) send({ id, error: { message: '앱 안에서 온 말을 읽지 못했습니다' } });
    return;
  }
  try {
    const handler = msg.method ? handlers[msg.method] : undefined;
    if (!handler) throw new Error(`unknown method: ${String(msg.method)}`);
    send({ id: msg.id, result: (await handler(msg.params ?? {})) ?? null });
  } catch (e) {
    send({ id: msg.id, error: { message: e instanceof Error ? e.message : String(e) } });
  }
});

process.stdin.on('end', () => {
  slack.shutdown();
  iris.shutdown();
  boards.shutdown();
  tools.shutdown();
  terminals.closeAll();
  process.exit(0);
});
