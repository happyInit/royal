// What this computer already has, found by name only: repo folders, GitHub
// sign-ins and organizations, AWS profiles, Kubernetes contexts, and the tools
// (MCP servers) the registered agents carry. Each tool reports through its own
// command; nothing here reads or keeps a credential. Choosing only marks a
// thing: what was chosen is read later, all together.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { run } from '../plugins/common';
import type { FoundTool } from '../types';
import { repoIdentity } from './address';
import { listSsoAccounts, ssoLogins } from './aws';

export type FoundState = 'ready' | 'signed-out' | 'unknown';

export interface Found {
  name: string;
  // Where or what it is, for example the parent folder or "조직".
  note?: string;
  state: FoundState;
  // What adding it takes (a folder for a repo).
  address?: string;
  // A repo folder's repo by its origin address (host/owner/name), when it has one.
  identity?: string;
  // A GitHub account's or organization's place for repos (host/login).
  owner?: string;
  // The person chose it; it is read when the chosen things are read.
  chosen?: boolean;
  // A repo folder already in the SSOT (as that folder, or as the same repo by address).
  added?: boolean;
  // What it is remembered by when that differs from the name shown (a
  // Kubernetes cluster's full name, an AWS account's number). Never shown.
  key?: string;
  // The ways to reach it, one of which is picked: a Kubernetes cluster's
  // contexts, an AWS account's roles. Shown even when there is only one.
  ways?: string[];
  way?: string;
  // What a sign-in reaches (the accounts of an AWS sign-in).
  parts?: Found[];
  // A sign-in the person can start from Royal (the aws tool's own login).
  login?: string;
}

export interface FoundGroup {
  kind: string;
  label: string;
  // By what means it was found.
  how: string;
  items: Found[];
  // Shown when nothing was found.
  empty?: string;
}

type Env = Record<string, string>;

const NOT_SIGNED_IN = '로그인이 없습니다. 로그인하면 여기에 뜹니다.';
const missing = (tool: string): string => `${tool}이(가) 이 컴퓨터에 없습니다.`;

// Folders macOS guards (opening them would ask the person for permission) and
// ones that hold no repos of the person's own.
const SKIP = new Set(['library', 'applications', 'desktop', 'documents', 'downloads', 'pictures', 'movies', 'music', 'public', 'node_modules']);

export const tilde = (p: string, home = os.homedir()): string => (p === home ? '~' : p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p);

// Repo folders in the home folder, two levels down at most, hidden folders skipped.
export function findRepoFolders(home = os.homedir()): FoundGroup {
  const items: Found[] = [];
  const walk = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP.has(e.name.toLowerCase())) continue;
      const full = path.join(dir, e.name);
      if (fs.existsSync(path.join(full, '.git'))) items.push({ name: e.name, note: tilde(dir, home), state: 'ready', address: full });
      else if (depth < 2) walk(full, depth + 1);
    }
  };
  walk(home, 1);
  items.sort((a, b) => (a.note ?? '').localeCompare(b.note ?? '') || a.name.localeCompare(b.name));
  return { kind: 'repo', label: '레포 폴더', how: '집 폴더 두 단계', items, empty: '찾은 레포 폴더가 없습니다.' };
}

const lines = (s: string): string[] => s.split('\n').map((l) => l.trim()).filter(Boolean);
const absent = (code: unknown): boolean => code === 'ENOENT';

// GitHub sign-ins (gh) and, for the active github.com account, its organizations.
export async function findGitHub(env: Env): Promise<FoundGroup> {
  const g: FoundGroup = { kind: 'github', label: 'GitHub', how: 'gh auth status', items: [], empty: NOT_SIGNED_IN };
  const st = await run('gh', ['auth', 'status'], env, 20_000);
  if (absent(st.code)) return { ...g, empty: missing('gh') };
  const out = `${st.stdout}\n${st.stderr}`;
  const owner = (host: string, login: string): string => `${host}/${login}`.toLowerCase();
  for (const m of out.matchAll(/Logged in to (\S+) account (\S+)/g)) g.items.push({ name: m[2]!, note: m[1] === 'github.com' ? '계정' : `계정 · ${m[1]}`, state: 'ready', owner: owner(m[1]!, m[2]!) });
  for (const m of out.matchAll(/Failed to log in to (\S+) account (\S+)/g)) g.items.push({ name: m[2]!, note: '로그인 풀림', state: 'signed-out', owner: owner(m[1]!, m[2]!) });
  if (g.items.some((i) => i.state === 'ready' && i.note === '계정')) {
    const orgs = await run('gh', ['api', 'user/orgs', '--jq', '.[].login'], env, 20_000);
    if (orgs.code === 0) for (const name of lines(orgs.stdout)) g.items.push({ name, note: '조직', state: 'ready', owner: owner('github.com', name) });
  }
  return g;
}

// A repo under a GitHub account or organization, by name only.
export interface FoundRepo {
  name: string;
  // The address it is read from.
  address: string;
  identity: string;
  archived: boolean;
  empty: boolean;
  // The size GitHub gives for the whole history, in KB (a shallow copy is smaller).
  size: number;
  pushedAt?: string;
  // Read with its account or organization: every live repo (not archived, not
  // empty) unless the person turned it off; others only when turned on.
  on?: boolean;
  // In the SSOT already (as a folder or by address).
  added?: boolean;
}

// The repos under a GitHub account or organization the person chose, by name
// only, through gh with the person's own sign-in.
export async function listGitHubRepos(env: Env, login: string): Promise<FoundRepo[]> {
  const r = await run('gh', ['repo', 'list', login, '--limit', '4000', '--json', 'name,url,isArchived,isEmpty,diskUsage,pushedAt'], env, 120_000);
  if (absent(r.code)) throw new Error(missing('gh'));
  if (r.code !== 0) throw new Error(`cannot list repos: ${lines(r.stderr)[0] ?? String(r.code)}`);
  const rows = JSON.parse(r.stdout) as { name: string; url: string; isArchived: boolean; isEmpty: boolean; diskUsage: number | null; pushedAt: string | null }[];
  const repos: FoundRepo[] = [];
  for (const x of rows) {
    const identity = repoIdentity(x.url);
    if (identity) repos.push({ name: x.name, address: x.url, identity, archived: x.isArchived, empty: x.isEmpty, size: x.diskUsage ?? 0, pushedAt: x.pushedAt ?? undefined });
  }
  return repos.sort((a, b) => a.name.localeCompare(b.name));
}

// AWS profiles, and whether each one is signed in now (a read-only identity
// call; what it answers, the account number included, is dropped).
export async function findAws(env: Env): Promise<FoundGroup> {
  // With an IAM Identity Center sign-in: the sign-in, and every account it
  // reaches with the roles in each (the official SDK lists them).
  const logins = ssoLogins();
  if (logins.length) {
    const g: FoundGroup = { kind: 'aws', label: 'AWS', how: 'aws sso login · ListAccounts · ListAccountRoles', items: [], empty: NOT_SIGNED_IN };
    for (const l of logins) {
      const item: Found = { name: `AWS 로그인 ${l.host}`, key: l.session, note: 'IAM Identity Center', state: 'unknown', login: l.session };
      try {
        const accounts = await listSsoAccounts(l);
        // Two accounts can share a name; the number that tells them apart is not shown, so they get (1), (2).
        const total = new Map<string, number>();
        for (const a of accounts) total.set(a.name, (total.get(a.name) ?? 0) + 1);
        const nth = new Map<string, number>();
        item.parts = [...accounts]
          .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
          .map((a) => {
            const k = (nth.get(a.name) ?? 0) + 1;
            nth.set(a.name, k);
            return { name: (total.get(a.name) ?? 0) > 1 ? `${a.name} (${k})` : a.name, key: a.id, state: 'ready' as FoundState, ways: a.roles };
          });
        item.state = 'ready';
      } catch (e) {
        if ((e as Error).message === 'signed out') item.state = 'signed-out';
        else item.note = `IAM Identity Center · 계정 목록을 받지 못함(${(e as Error).message})`;
      }
      g.items.push(item);
    }
    return g;
  }
  // With access keys only: the profiles, and whether each one is signed in.
  const g: FoundGroup = { kind: 'aws', label: 'AWS', how: 'aws configure list-profiles · sts get-caller-identity', items: [], empty: NOT_SIGNED_IN };
  const list = await run('aws', ['configure', 'list-profiles'], env, 20_000);
  if (absent(list.code)) return { ...g, empty: missing('aws') };
  const names = lines(list.stdout);
  const states = new Map<string, FoundState>();
  for (let i = 0; i < names.length; i += 4) {
    await Promise.all(
      names.slice(i, i + 4).map(async (name) => {
        const r = await run('aws', ['sts', 'get-caller-identity', '--profile', name, '--output', 'json'], env, 20_000);
        states.set(name, r.code === 0 ? 'ready' : r.code === 'ETIMEDOUT' || r.code === null ? 'unknown' : 'signed-out');
      }),
    );
  }
  g.items = names.map((name) => ({ name, note: '프로필', state: states.get(name) ?? 'unknown' }));
  return g;
}

// An EKS cluster's full name is its ARN, which holds the account number: only
// the cluster's own name is shown (with its region when two share a name).
const EKS = /^arn:aws[\w-]*:eks:([\w-]+):\d+:cluster\/(.+)$/;

// Kubernetes clusters, each with the contexts that reach it (a context is a
// cluster with one user's permissions). Names only; nothing is asked of the clusters.
export async function findKube(env: Env): Promise<FoundGroup> {
  const g: FoundGroup = { kind: 'kube', label: 'Kubernetes', how: 'kubectl config view', items: [], empty: NOT_SIGNED_IN };
  const r = await run('kubectl', ['config', 'view', '-o', 'jsonpath={range .contexts[*]}{.name}{"\\t"}{.context.cluster}{"\\n"}{end}'], env, 20_000);
  if (absent(r.code)) return { ...g, empty: missing('kubectl') };
  const current = (await run('kubectl', ['config', 'current-context'], env, 20_000)).stdout.trim();
  const byCluster = new Map<string, string[]>();
  for (const line of r.stdout.split('\n')) {
    const [context, cluster] = line.split('\t').map((x) => x.trim());
    if (!context || !cluster) continue;
    byCluster.set(cluster, [...(byCluster.get(cluster) ?? []), context]);
  }
  const shown = (cluster: string): { name: string; region?: string } => {
    const m = EKS.exec(cluster);
    return m ? { name: m[2]!, region: m[1]! } : { name: cluster };
  };
  const names = new Map<string, number>();
  for (const c of byCluster.keys()) names.set(shown(c).name, (names.get(shown(c).name) ?? 0) + 1);
  g.items = [...byCluster].map(([cluster, contexts]) => {
    const s = shown(cluster);
    return {
      name: (names.get(s.name) ?? 0) > 1 && s.region ? `${s.name} (${s.region})` : s.name,
      key: cluster,
      note: contexts.includes(current) ? '클러스터 · 지금 쓰는 연결이 여기에 있음' : '클러스터',
      state: 'unknown' as FoundState,
      ways: contexts.sort((a, b) => a.localeCompare(b)),
    };
  }).sort((a, b) => a.name.localeCompare(b.name));
  return g;
}

const TOOL_STATE: Record<FoundTool['state'], FoundState> = { ok: 'ready', auth: 'signed-out', failed: 'unknown', pending: 'unknown', off: 'unknown', unknown: 'unknown' };

// The tools (MCP servers) a registered agent has, asked in each folder: some
// tools belong to one folder only.
export async function findAgentTools(list: (cwd: string) => Promise<FoundTool[]>, folders: string[], how: string): Promise<FoundGroup> {
  const g: FoundGroup = { kind: 'mcp', label: '에이전트 도구(MCP)', how, items: [], empty: '에이전트에 등록된 도구가 없습니다.' };
  const seen = new Map<string, Found & { where: string[] }>();
  const results = await Promise.all(folders.map(async (cwd) => ({ cwd, tools: await list(cwd).catch(() => [] as FoundTool[]) })));
  for (const { cwd, tools } of results) {
    for (const t of tools) {
      const had = seen.get(t.name);
      if (had) {
        had.where.push(tilde(cwd));
        if (TOOL_STATE[t.state] === 'ready') had.state = 'ready';
      } else seen.set(t.name, { name: t.name, state: TOOL_STATE[t.state], where: [tilde(cwd)] });
    }
  }
  g.items = [...seen.values()].map(({ where, ...f }) => ({ ...f, note: where.join(' · ') })).sort((a, b) => a.name.localeCompare(b.name));
  return g;
}
