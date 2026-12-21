// The sign-ins of what the person chose on the first-run screen, for the
// login list next to the agents' own (12-21, the person: everything chosen is
// used, so the list shows whether each is signed in, and a signed-out one is
// signed in again by pressing). Each tool answers through its own command or
// the official SDK; nothing here reads or keeps an account or a token.
import { run } from './plugins/common';
import { ssoLogins, ssoSignedIn } from './ssot/aws';
import type { FoundTool, LoginRow } from './types';

type Env = Record<string, string>;

export interface LoginSources {
  // The things chosen of one kind (first-run screen).
  chosen: (kind: string) => string[];
  env: () => Promise<Env>;
  // The folder the agent's sessions open in (its MCP servers belong to it).
  workFolder: () => string | null;
  // What the last conversation reported about its MCP servers, if any.
  seenTools: () => FoundTool[] | null;
}

const MCP_NOTE: Record<FoundTool['state'], string> = { ok: '', auth: '로그인 필요', failed: '연결 안 됨', pending: '연결 중', off: '꺼짐', unknown: '모름' };

export async function chosenLogins(src: LoginSources): Promise<LoginRow[]> {
  const rows: LoginRow[] = [];
  const env = await src.env();
  const parts = await Promise.all([github(src, env), aws(src), mcp(src)]);
  for (const p of parts) rows.push(...p);
  return rows;
}

// GitHub through gh: each account gh is signed in to, or was and is not now.
async function github(src: LoginSources, env: Env): Promise<LoginRow[]> {
  if (!src.chosen('github').length) return [];
  const st = await run('gh', ['auth', 'status'], env, 20_000);
  if (st.code === 'ENOENT') return [{ id: 'gh', group: 'github', name: 'GitHub', state: 'unknown', note: 'gh가 이 컴퓨터에 없음' }];
  const out = `${st.stdout}\n${st.stderr}`;
  const rows: LoginRow[] = [];
  for (const m of out.matchAll(/Logged in to (\S+) account (\S+)/g)) rows.push({ id: `gh:${m[1]}/${m[2]}`, group: 'github', name: `GitHub ${m[2]}`, state: 'ok', note: m[1] === 'github.com' ? undefined : m[1] });
  for (const m of out.matchAll(/Failed to log in to (\S+) account (\S+)/g)) rows.push({ id: `gh:${m[1]}/${m[2]}`, group: 'github', name: `GitHub ${m[2]}`, state: 'out', note: m[1] === 'github.com' ? undefined : m[1], login: { kind: 'gh-login', arg: m[1]! } });
  if (!rows.length) rows.push({ id: 'gh', group: 'github', name: 'GitHub', state: 'out', login: { kind: 'gh-login', arg: 'github.com' } });
  return rows;
}

// AWS through the IAM Identity Center sign-ins the aws tool keeps.
async function aws(src: LoginSources): Promise<LoginRow[]> {
  const accounts = src.chosen('aws-account').length;
  if (!accounts) return [];
  return Promise.all(
    ssoLogins().map(async (l): Promise<LoginRow> => {
      const state = await ssoSignedIn(l).catch(() => 'unknown' as const);
      return { id: `aws:${l.session}`, group: 'aws', name: `AWS ${l.host}`, state, note: `고른 계정 ${accounts}개`, login: state === 'ok' ? undefined : { kind: 'aws-login', arg: l.session } };
    }),
  );
}

// The chosen MCP servers, as a board's conversation reported them (Iris, the
// front desk, loads none of them). The list
// never starts the servers itself: a server's own sign-in can ask for the
// computer's password each time it starts (12-21: a server whose key is in
// the keychain), so it is seen once the conversation has started them.
async function mcp(src: LoginSources): Promise<LoginRow[]> {
  const chosen = src.chosen('mcp');
  if (!chosen.length) return [];
  const folder = src.workFolder();
  const seen = src.seenTools();
  return chosen.map((name): LoginRow => {
    if (!folder) return { id: `mcp:${name}`, group: 'mcp', name, state: 'unknown', note: 'Iris 작업 폴더를 정하면 봅니다' };
    if (!seen) return { id: `mcp:${name}`, group: 'mcp', name, state: 'unknown', note: '판을 열면 봅니다' };
    const t = seen?.find((x) => x.name === name);
    if (!t) return { id: `mcp:${name}`, group: 'mcp', name, state: 'unknown', note: '작업 폴더에 없음' };
    const state = t.state === 'ok' ? 'ok' : t.state === 'auth' ? 'out' : 'unknown';
    return { id: `mcp:${name}`, group: 'mcp', name, state, note: MCP_NOTE[t.state] || undefined, login: state === 'ok' ? undefined : { kind: 'session', arg: folder } };
  });
}
