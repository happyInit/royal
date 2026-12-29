// The sign-ins of what the person chose on the first-run screen, for the
// login list next to the agents' own (12-21, the person: everything chosen is
// used, so the list shows whether each is signed in, and a signed-out one is
// signed in again by pressing). Each tool answers through its own command
// (one of the agent's tools through its check, toolsignins.ts) or the official SDK; nothing here reads or keeps an account
// or a token.
import { run } from './plugins/common';
import { ssoLogins, ssoSignedIn } from './ssot/aws';
import type { ToolSeen, ToolSignIns } from './toolsignins';
import type { FoundTool, LoginRow, ToolCommands } from './types';

type Env = Record<string, string>;

export interface LoginSources {
  // The things chosen of one kind (first-run screen).
  chosen: (kind: string) => string[];
  env: () => Promise<Env>;
  // The folder the agent's sessions open in (its MCP servers belong to it).
  workFolder: () => string | null;
  // The commands of its MCP tools, what the checks say (J-148), and what the
  // last conversation said of them (J-167).
  tools: Pick<ToolSignIns, 'commands' | 'check' | 'seen'>;
  // The tools' checks are asked anew.
  again?: boolean;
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

// The chosen MCP servers, as the last board's conversation reported them (Iris,
// the front desk, loads none of them), with when. The list never starts the
// servers itself: a server's own sign-in can ask for the computer's password
// each time it starts (12-21: a server whose key is in the keychain), so it is
// seen as a conversation starts them, and that is kept (J-167).
async function mcp(src: LoginSources): Promise<LoginRow[]> {
  const folder = src.workFolder();
  return Promise.all(
    src.chosen('mcp').map((name) => {
      const commands = src.tools.commands(name);
      const seen = folder ? src.tools.seen(name) : null;
      const row = { ...reported(name, folder, seen), commands };
      return commands.check || commands.login ? byCommand(row, src, folder, seen) : row;
    }),
  );
}

// A time as the person reads it on this computer: today's as HH:MM, others with the date.
function clock(iso: string): string {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`;
  return d.toDateString() === new Date().toDateString() ? hm : `${p(d.getMonth() + 1)}-${p(d.getDate())} ${hm}`;
}

function reported(name: string, folder: string | null, seen: ToolSeen | 'gone' | null): LoginRow {
  const row = { id: `mcp:${name}`, group: 'mcp' as const, name };
  if (!folder) return { ...row, state: 'unknown', note: 'Iris 작업 폴더를 정하면 봅니다' };
  if (!seen) return { ...row, state: 'unknown', note: '판을 열면 봅니다' };
  if (seen === 'gone') return { ...row, state: 'unknown', note: '작업 폴더에 없음' };
  const state = seen.state === 'ok' ? 'ok' : seen.state === 'auth' ? 'out' : 'unknown';
  // Not signed out as far as is known, and not in use either: said by its own
  // word. A network that was down for a moment looks the same, so it does not
  // count on the button.
  const says = state === 'unknown' ? MCP_NOTE[seen.state] : undefined;
  return { ...row, state, says, note: `${clock(seen.at)} 판에서 봄`, login: state === 'ok' ? undefined : { kind: 'session', arg: folder } };
}

// A tool with a command (J-148): its check says whether it
// is signed in, and what a board's conversation says of its server is a note
// where the two may differ. With a sign-in and no check nothing says whether it
// is signed in now (its server is up either way, and what a board said is from
// before the sign-in), so its button is always there.
async function byCommand(row: LoginRow & { commands: ToolCommands }, src: LoginSources, folder: string | null, seen: ToolSeen | 'gone' | null): Promise<LoginRow> {
  const login: LoginRow['login'] = row.commands.login ? { kind: 'tool-login', arg: row.name } : folder ? { kind: 'session', arg: folder } : undefined;
  const server = seen && seen !== 'gone' ? seen : null;
  const board = server && ['auth', 'failed', 'off'].includes(server.state) ? `${clock(server.at)} 판에서 ${MCP_NOTE[server.state]}` : '';
  const said = await src.tools.check(row.name, src.again);
  if (!said) return { ...row, state: 'unknown', says: undefined, note: server?.state === 'ok' ? `${clock(server.at)} 판에서 연결됨` : board || row.note, login };
  return { ...row, state: said.state, says: undefined, note: [said.why, board].filter(Boolean).join(' · ') || undefined, login: said.state === 'ok' ? undefined : login };
}
