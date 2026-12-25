// Asks an agent the same questions again with one thing changed (J-124,
// 12-25): what the answers were, how long they took and how much was read,
// side by side. A program of its own, started by hand from a terminal:
//
//   node dist/core/rerun.js --change map [--times 2] [--only id,id] [--go]
//
// Without --go it says what it would run and what that may cost at most, and
// runs nothing. It reads the app's data (from a copy it makes and removes) and
// writes only under <data>/problems. It does not grade: it lays the answers
// beside what they have to say, not telling which side each came from.
//
// What keeps an answer from leaking into a try (plan, 3): no shell, file tools
// held in a folder with the question's repos only, no notes and no record of
// the boards near it; and afterwards, each place a tool opened is looked at,
// and a mark kept beside the answers must not have come up. A try that fails
// either is thrown out.
import { type ChildProcess, spawn } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { runWith } from '../ai/describe';
import { loadFlow } from '../boards/flow';
import { mapToolsNoting } from '../iris/maptools';
import type { MapReader } from '../map/agent';
import { MapWork, TEXT_MS } from '../map/map';
import { WorkModels } from '../models';
import { ClaudePlugin } from '../plugins/claude';
import { Catalog, loadRules } from '../ssot/catalog';
import { AwsAccountSource } from '../ssot/awsaccount';
import { RemoteRepoSource } from '../ssot/remote';
import { RepoSource } from '../ssot/repo';
import { TextSearch } from '../ssot/written';
import type { AgentPlugin, Command, ModelPick, TrialResult } from '../types';
import { type Arm, instructionsFor, readChange } from './arms';
import { prepareFolder, type Prepared } from './folder';
import { type Problem, readProblems } from './problems';

const TURNS = 50;
const TRY_MS = Number(process.env.ROYAL_RERUN_MS) || 15 * 60_000;
const SERVER = 'royal';

interface Try {
  n: number;
  problem: Problem;
  arm: Arm;
  round: number;
}
interface Done extends TrialResult {
  t: Try;
  ms: number;
  // Why it is thrown out, null when it counts.
  out: string | null;
}

const say = (s: string): void => void process.stdout.write(`${s}\n`);
const real = (p: string): string => fs.realpathSync(p);
const num = (v: string | undefined, name: string, min: number, max: number, def: number): number => {
  if (v === undefined) return def;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`--${name}은 ${min} ~ ${max}입니다`);
  return n;
};

function dataFolder(given: string | undefined): string {
  const d = given ?? process.env.ROYAL_DATA_DIR ?? (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'Royal') : '');
  if (!d || !fs.existsSync(path.join(d, 'royal.db'))) throw new Error('Royal 자료 폴더를 찾지 못했습니다. --data로 알려 주세요');
  return real(d);
}

function bundleFiles(data: string, name: string): string[] {
  const files = [path.join(__dirname, '..', 'bundles', 'default', name)];
  try {
    const s = JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')) as { bundles?: unknown };
    if (Array.isArray(s.bundles)) for (const b of s.bundles) if (typeof b === 'string' && path.isAbsolute(b)) files.push(path.join(b, name));
  } catch {
    // No settings: only the example bundle.
  }
  return files;
}

// A copy of the app's data for this run: the app goes on beside it, the map
// stays the same through every try, and the boards' records are not in it.
const RECORDS = ['board_log', 'boards', 'handoffs', 'materials'];
function copyData(data: string, to: string): DatabaseSync {
  const src = new DatabaseSync(path.join(data, 'royal.db'), { readOnly: true });
  try {
    // The app, or another run that starts now, may hold the data for a moment: wait for it.
    src.exec('PRAGMA busy_timeout = 10000');
    src.prepare('VACUUM INTO ?').run(to);
  } finally {
    src.close();
  }
  fs.chmodSync(to, 0o600);
  const db = new DatabaseSync(to);
  db.exec('PRAGMA foreign_keys = OFF');
  const has = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((t) => t.name));
  for (const t of RECORDS) if (has.has(t)) db.exec(`DROP TABLE ${t}`);
  db.prepare("DELETE FROM settings WHERE key LIKE 'board.%'").run();
  db.exec('VACUUM');
  return db;
}

// One try's process, its whole stream kept. Every one still going ends with
// this program: a try left behind would go on spending.
const going = new Set<ChildProcess>();
const STREAM_MAX = 256 << 20;
function runTry(cmd: Command, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd.file, cmd.args, { cwd: cmd.cwd, env: cmd.env, stdio: ['pipe', 'pipe', 'ignore'] });
    going.add(p);
    const out: Buffer[] = [];
    let size = 0;
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      p.kill('SIGTERM');
      setTimeout(() => p.kill('SIGKILL'), 5000).unref();
    }, TRY_MS);
    p.stdout.on('data', (c: Buffer) => {
      size += c.length;
      if (size <= STREAM_MAX) out.push(c);
    });
    p.on('error', (e) => {
      clearTimeout(timer);
      going.delete(p);
      reject(e);
    });
    p.on('close', () => {
      clearTimeout(timer);
      going.delete(p);
      if (late) reject(new Error('시간이 다 됨'));
      else resolve(Buffer.concat(out).toString('utf8'));
    });
    p.stdin.on('error', () => undefined);
    p.stdin.end(input);
  });
}

// Royal's MCP server for the tries with the map (iris/ask.ts asks this socket).
interface MapServer {
  config: string;
  close: () => void;
}
async function mapServer(tools: Record<string, (a: Record<string, unknown>) => Promise<string> | string>, dir: string, n: number): Promise<MapServer> {
  // A short path: socket paths are limited in length.
  const socket = path.join(os.tmpdir(), `royal-rerun-${process.pid}-${n}.sock`);
  fs.rmSync(socket, { force: true });
  const token = randomBytes(16).toString('hex');
  const server = net.createServer((c) => {
    let buf = '';
    c.on('error', () => undefined);
    c.on('data', (d) => {
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      let m: { token?: string; call?: { name?: string; arguments?: Record<string, unknown> } };
      try {
        m = JSON.parse(buf.slice(0, nl)) as typeof m;
      } catch {
        return void c.destroy();
      }
      const run = m.token === token ? tools[m.call?.name ?? ''] : undefined;
      if (!run) return void c.destroy();
      void Promise.resolve()
        .then(() => run(m.call?.arguments ?? {}))
        .then(
          (text) => ({ text }),
          (e: unknown) => ({ error: (e as Error).message }),
        )
        .then((r) => c.end(`${JSON.stringify(r)}\n`));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', (e) => reject(new Error(`지도 도구를 열지 못했습니다: ${e.message}`)));
    server.listen(socket, resolve);
  });
  fs.chmodSync(socket, 0o600);
  const config = path.join(dir, `map-mcp-${n}.json`);
  fs.writeFileSync(
    config,
    JSON.stringify({ mcpServers: { [SERVER]: { type: 'stdio', command: process.execPath, args: [path.join(__dirname, 'ask.js')], env: { ELECTRON_RUN_AS_NODE: '1', ROYAL_ASK_SOCKET: socket, ROYAL_ASK_TOKEN: token, ROYAL_TOOLS: Object.keys(tools).join(',') } } } }),
    { mode: 0o600 },
  );
  return {
    config,
    close: () => {
      server.close();
      fs.rmSync(socket, { force: true });
    },
  };
}

// The tries in the order they start: the two sides of one question one after
// the other, and which goes first changes each time, so neither side has the
// better hour (or the warmer cache) for itself.
export function order(problems: Problem[], arms: [Arm, Arm], times: number): Try[] {
  const out: Try[] = [];
  for (let round = 1; round <= times; round++)
    problems.forEach((problem, i) => {
      const first = (i + round) % 2;
      for (const k of [first, 1 - first]) out.push({ n: out.length + 1, problem, arm: arms[k as 0 | 1], round });
    });
  return out;
}

const mid = (v: number[]): number => {
  const s = [...v].sort((a, b) => a - b);
  const h = s.length >> 1;
  return !s.length ? 0 : s.length % 2 ? s[h]! : (s[h - 1]! + s[h]!) / 2;
};
const readAll = (r: TrialResult): number => r.tokens.fresh + r.tokens.cacheWrite + r.tokens.cacheRead;
const comma = (n: number): string => Math.round(n).toLocaleString('en-US');

const day = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function weekUsed(agent: AgentPlugin, cwd: string): Promise<number | null> {
  if (!agent.usageCommand || !agent.readUsage) return null;
  try {
    return agent.readUsage((await runWith(await agent.usageCommand(cwd), '', 60_000)).stdout).weekPercent;
  } catch {
    return null;
  }
}

async function main(): Promise<number> {
  const { values: v } = parseArgs({
    options: {
      change: { type: 'string', multiple: true }, times: { type: 'string' }, only: { type: 'string' }, 'at-once': { type: 'string' },
      usd: { type: 'string' }, 'total-usd': { type: 'string' }, problems: { type: 'string' }, data: { type: 'string' }, go: { type: 'boolean' },
    },
  });
  if (v.change?.length !== 1) throw new Error('--change는 하나만 줍니다. 둘을 함께 바꾸면 무엇 때문에 달라졌는지 알 수 없습니다');
  const data = dataFolder(v.data);
  const home = path.join(data, 'problems');
  const set = readProblems(v.problems ? path.resolve(v.problems) : path.join(home, 'problems.json'));
  const only = v.only?.split(',').map((s) => s.trim()).filter(Boolean);
  for (const id of only ?? []) if (!set.problems.some((p) => p.id === id)) throw new Error(`그런 문제가 없습니다: ${id}`);
  const problems = set.problems.filter((p) => !only || only.includes(p.id));
  const times = num(v.times, 'times', 1, 10, 2);
  const atOnce = num(v['at-once'], 'at-once', 1, 8, 4);
  const usd = num(v.usd, 'usd', 0.05, 20, 2);
  const total = num(v['total-usd'], 'total-usd', 0.05, 1000, usd * problems.length * 2 * times);

  const tmp = real(fs.mkdtempSync(path.join(os.tmpdir(), 'royal-rerun-')));
  // Apart from the folders the tries read, which stand beside it, never above it.
  const priv = path.join(tmp, 'private');
  fs.mkdirSync(priv, { mode: 0o700 });
  // The map's tools, one server for each question: its files are searched at its own commits.
  const servers = new Map<string, MapServer>();
  const agent: AgentPlugin = new ClaudePlugin();
  const folders = new Map<string, { dir: string; made: Prepared }>();
  const clean = (): void => {
    for (const p of going) p.kill('SIGKILL');
    for (const f of folders.values()) agent.trialDone?.(f.dir);
    for (const s of servers.values()) s.close();
    servers.clear();
    fs.rmSync(tmp, { recursive: true, force: true });
  };
  process.on('exit', clean);
  for (const s of ['SIGINT', 'SIGTERM'] as const) process.on(s, () => process.exit(130));

  if (!agent.trialCommand || !agent.readTrial) throw new Error('이 에이전트로는 다시 풀릴 수 없습니다');
  await agent.detect();
  const db = copyData(data, path.join(priv, 'map.db'));
  const models = new WorkModels(db, () => [agent]);
  // What a board opened now would run with.
  const pick = await models.chatPickNow('iris');
  const base: ModelPick = { ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}) };
  const arms = readChange(v.change[0]!, base);
  const flow = loadFlow(bundleFiles(data, 'flow.json'));
  const told = new Map(arms.map((a) => [a, instructionsFor(a, flow)]));
  const tries = order(problems, arms, times);
  const label = (p: ModelPick): string => [p.model ?? '기본 모델', p.effort].filter(Boolean).join(' · ');
  say(`문제 ${problems.length}개 × ${arms[0].name} / ${arms[1].name} × ${times}번 = ${tries.length}번`);
  say(`모델: ${[...new Set(arms.map((a) => label(a.pick)))].join(' / ')} · 함께 ${atOnce}개 · 한 번에 $${usd}까지, 모두 $${total}까지(API 값으로 친 상한)`);
  const idle = path.join(tmp, 'idle');
  fs.mkdirSync(idle);
  if (!v.go) {
    say('돌리지 않았습니다. 이대로 돌리려면 --go를 더하세요.');
    return 0;
  }

  const source = new RepoSource();
  const rulesFiles = bundleFiles(data, 'ssot.json');
  const rules = loadRules(rulesFiles);
  for (const p of problems) {
    const dir = path.join(tmp, 'read', `q${folders.size + 1}`);
    fs.mkdirSync(dir, { recursive: true });
    folders.set(p.id, { dir, made: await prepareFolder(dir, p.repos, source, rules, path.join(home, 'repos')) });
    say(`준비 ${p.id}: ${folders.get(p.id)!.made.repos.map((r) => `${r.name} ${r.commit.slice(0, 10)} · 파일 ${comma(r.files)} · 커밋 글 ${comma(r.commits)}`).join(' / ')}`);
  }
  if (arms.some((a) => a.map)) {
    const catalog = new Catalog(db, [new AwsAccountSource(() => undefined), new RemoteRepoSource(path.join(data, 'repos'), source), source], rulesFiles, () => undefined);
    const map = new MapWork(db, catalog, models, () => [], path.join(priv, 'map'), priv, { browse: [], sort: [], hosts: [] }, () => undefined, true);
    const texts = new TextSearch();
    for (const p of problems) {
      const at = folders.get(p.id)!.made;
      const reader: MapReader = { built: () => map.built(), search: (q, names, rest) => map.search(q, names, rest), item: (id) => map.item(id), written: (q) => texts.run(at.texts(q), TEXT_MS) };
      servers.set(p.id, await mapServer(mapToolsNoting(() => reader, () => undefined), priv, servers.size + 1));
    }
  }
  // The commit the map last read each of these repos at (its own runs say it; the
  // catalog's version is of the list, which is read more often). Other than the
  // fixed one, the map knows the repo as it was at another time.
  const mapAt = new Map(
    (db.prepare("SELECT s.name, m.version, m.ended_at AS at FROM map_runs m JOIN sources s ON s.id = m.source_id WHERE m.step = 'sort' AND m.state = 'done' AND m.version IS NOT NULL ORDER BY m.id").all() as { name: string; version: string; at: string | null }[]).map((r) => [r.name, r]),
  );

  const at = new Date();
  const p2 = (n: number): string => String(n).padStart(2, '0');
  const stamp = `${at.getFullYear()}-${p2(at.getMonth() + 1)}-${p2(at.getDate())}-${p2(at.getHours())}${p2(at.getMinutes())}${p2(at.getSeconds())}`;
  const runs = path.join(home, 'runs');
  fs.mkdirSync(runs, { recursive: true, mode: 0o700 });
  // A folder of its own, also when two runs start in the same second.
  let outDir = path.join(runs, stamp);
  for (let k = 2; ; k++) {
    try {
      fs.mkdirSync(outDir, { mode: 0o700 });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      outDir = path.join(runs, `${stamp}-${k}`);
    }
  }
  const put = (name: string, text: string): void => fs.writeFileSync(path.join(outDir, name), text, { mode: 0o600 });
  const before = await weekUsed(agent, idle);

  const done: Done[] = [];
  let spent = 0;
  let running = 0;
  let stopped = '';
  const one = async (t: Try): Promise<void> => {
    const dir = folders.get(t.problem.id)!.dir;
    const server = servers.get(t.problem.id);
    const cmd = await agent.trialCommand!({
      cwd: dir,
      modelArgs: agent.modelArgs?.(t.arm.pick) ?? [],
      instructions: told.get(t.arm)!,
      maxTurns: TURNS,
      maxUsd: usd,
      ...(t.arm.map && server ? { mcp: { config: server.config, allow: ['map_find', 'map_item'].map((n) => `mcp__${SERVER}__${n}`), hide: [`mcp__${SERVER}__ask`] } } : {}),
    });
    const from = Date.now();
    let r: TrialResult;
    try {
      r = agent.readTrial!(await runTry(cmd, `${t.problem.question}\n`), dir, [set.mark]);
    } catch (e) {
      r = { ...agent.readTrial!('', dir, []), error: (e as Error).message };
    }
    const out = r.marked ? '정답 파일의 표시가 나옴' : r.outside.length ? '폴더 밖을 읽음' : !r.ok ? `답을 못 받음(${r.error ?? '까닭 모름'})` : null;
    const d: Done = { ...r, t, ms: Date.now() - from, out };
    done.push(d);
    // One that told no cost is counted at its most.
    spent += r.costUsd ?? usd;
    fs.appendFileSync(
      path.join(outDir, 'runs.jsonl'),
      `${JSON.stringify({ n: t.n, problem: t.problem.id, side: t.arm.name, round: t.round, thrownOut: out, ms: d.ms, calls: r.calls, read: readAll(r), lastRead: r.lastRead, tokens: r.tokens, costUsd: r.costUsd, tools: r.tools, outside: r.outside })}\n`,
      { mode: 0o600 },
    );
    say(`${done.length}/${tries.length} ${t.problem.id} · ${t.arm.name} · ${Math.round(d.ms / 1000)}초${out ? ` · 버림: ${out}` : ''}`);
  };
  const waiting = [...tries];
  await new Promise<void>((resolve, reject) => {
    const next = (): void => {
      // What runs now may still cost its most: a try starts only when that fits too.
      while (running < atOnce && waiting.length && !stopped) {
        if (spent + (running + 1) * usd > total + 1e-9) {
          if (running) return;
          stopped = `상한 $${total}에 닿아 ${waiting.length}번을 돌리지 않음`;
          break;
        }
        running++;
        one(waiting.shift()!).then(() => {
          running--;
          next();
        }, reject);
      }
      if (!running && (stopped || !waiting.length)) resolve();
    };
    next();
  });
  const after = await weekUsed(agent, idle);

  // The answers beside what they have to say, in an order of chance with no
  // side named; which was which is in a file of its own.
  const key: Record<string, string> = {};
  const byMap = arms[0].map !== arms[1].map;
  const sheet = [
    '# 채점지',
    '',
    `어느 쪽의 답인지는 적지 않았습니다. 다 매긴 뒤 key.json을 여세요. 버린 답은 넣지 않았습니다.${byMap ? ' 지도를 보았다고 말하는 답은 그 말에서 쪽이 드러날 수 있습니다. 채점 줄만 보고 매기세요.' : ''}`,
  ];
  for (const p of problems) {
    const got = done.filter((d) => d.t.problem.id === p.id && !d.out);
    for (let i = got.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [got[i], got[j]] = [got[j]!, got[i]!];
    }
    sheet.push('', `## ${p.id}`, '', `물음: ${p.question}`, '', `정답: ${p.answer}`, '', '채점 줄:', ...p.grade.map((g) => `- ${g}`));
    got.forEach((d, i) => {
      const code = `${p.id}-${i + 1}`;
      key[code] = d.t.arm.name;
      sheet.push('', `### 답 ${code}`, '', d.text.trim());
    });
  }
  put('grade.md', `${sheet.join('\n')}\n`);
  put('key.json', `${JSON.stringify(key, null, 2)}\n`);

  const row = (a: Arm): string => {
    const g = done.filter((d) => d.t.arm === a && !d.out);
    const all = done.filter((d) => d.t.arm === a);
    return `| ${a.name} | ${g.length}/${all.length} | ${(mid(g.map((d) => d.ms)) / 60_000).toFixed(1)}분 | ${comma(mid(g.map(readAll)))} | ${comma(mid(g.map((d) => d.lastRead)))} | ${mid(g.map((d) => d.calls))} | $${mid(g.map((d) => d.costUsd ?? 0)).toFixed(2)} |`;
  };
  const thrown = done.filter((d) => d.out);
  const summary = [
    `# 다시 풀린 결과 · ${arms[0].name} / ${arms[1].name}`,
    '',
    `문제 ${problems.length}개, ${times}번씩, 모두 ${done.length}/${tries.length}번. 모델 ${[...new Set(arms.map((a) => label(a.pick)))].join(' / ')}. 값은 가운데값이고 버린 것은 뺐습니다.`,
    '',
    '| 쪽 | 쓴 것 | 걸린 시간 | 읽은 양(모든 부름을 더함) | 마지막 부름이 읽은 양 | 부른 횟수 | 값(API로 치면) |',
    '|---|---|---|---|---|---|---|',
    ...arms.map(row),
    '',
    `모두 $${done.reduce((a, d) => a + (d.costUsd ?? 0), 0).toFixed(2)}(API 값으로 침). 주간 사용량 ${before ?? '모름'}% → ${after ?? '모름'}%(다른 세션이 쓴 것도 들어 있음).`,
    ...(stopped ? ['', stopped] : []),
    '',
    '## 레포와 지도',
    '',
    ...[...new Map(problems.flatMap((p) => folders.get(p.id)!.made.repos.map((r) => [`${r.name} ${r.commit}`, r]))).values()].map((r) => {
      const m = mapAt.get(r.name);
      return `- ${r.name}: 문제의 커밋 ${r.commit.slice(0, 10)} · 지도가 읽은 커밋 ${m ? `${m.version.slice(0, 10)}(${m.at ? `${day(m.at)}에 읽음, ` : ''}${m.version === r.commit ? '같음' : '다름: 지도 있는 쪽만 다른 때의 것을 알 수 있음'})` : '없음'} · 읽지 않은 파일 ${r.unread} · 가린 값 ${r.masked}`;
    }),
    '',
    '## 버린 것',
    '',
    ...(thrown.length ? thrown.map((d) => `- ${d.t.n}번째 ${d.t.problem.id} · ${d.t.arm.name}: ${d.out}`) : ['없음']),
    '',
    '파일만 읽을 때의 차이입니다. 셸로 살펴보는 솜씨와 작업 폴더의 규칙은 재지 않았습니다. 맞고 틀림은 grade.md로 사람이 매깁니다.',
  ];
  put('summary.md', `${summary.join('\n')}\n`);
  say(`\n${summary.slice(4, 9).join('\n')}\n\n결과: ${outDir}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exit(1);
  },
);
