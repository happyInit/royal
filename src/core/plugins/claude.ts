// Claude Code (Anthropic).
import { spawn } from 'node:child_process';
import * as fsSync from 'node:fs';
import { promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { userEnv } from '../env';
import { eachLine, jsonLine } from '../lines';
import type { AgentPlugin, AuthStatus, BgTask, ChatControl, ChatEvent, ChatMessage, ChatOptions, ChatTools, Command, FoundTool, ModelMenu, ModelOption, ModelPick, PlanUsage, ReadOptions, SessionOptions, TrialOptions, TrialResult, UsageRow, WorkOptions, WorkResult } from '../types';
import { CliAgent, compareVersions, installScript, run, usualPlaces, VERSION_RE, type Candidate } from './common';

const BIN = process.platform === 'win32' ? 'claude.exe' : 'claude';

// Every session Royal starts refuses messages from the person's other sessions
// on this computer. A headless session opens an inbox like any other and, by
// default, takes such a message and acts on it, so work would move without
// Royal knowing (code.claude.com/docs/en/cross-session-messaging, "Non-interactive
// sessions" and "Turn off cross-session messaging"). Given at launch only; no
// settings file changes.
const ALONE = ['--settings', JSON.stringify({ crossSessionInbound: 'refuse' })];

// The agent's own tools that reach past the session: other sessions on this
// computer, runs in the cloud (scheduled agents, claude.ai projects), phone
// notices, schedules, design sync, and worktrees that move the session out of
// the work folder. Royal holds these (Iris keeps the deadlines and the
// notices), so the conversations it starts go without them. A deny rule naming
// a whole tool takes it out of the model's context
// (code.claude.com/docs/en/permissions). Names as the agent's start message
// lists them (2.1.325); a name the agent does not have is no matter.
const OUTSIDE_TOOLS = ['SendMessage', 'ListAgents', 'RemoteTrigger', 'Workflow', 'SendToProject', 'SendToProjectContext', 'CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup', 'PushNotification', 'DesignSync', 'EnterWorktree', 'ExitWorktree'];

// Claude in Chrome (code.claude.com/docs/en/chrome): the agent's browser tools,
// its built-in MCP server claude-in-chrome, which drives the person's own
// Chrome through the Claude extension. A board does the work, so its
// conversation has them (12-23 user: Claude in Royal must be able to use
// Chrome). --chrome turns them on for one session (cli-reference): a -p
// conversation does not take the person's "Enabled by default" choice by
// itself (12-23: that choice was on, and no board's conversation reported the
// server). Each browser action is approved as the agent's other tools are: by
// the permission mode, else on Royal's screen. Iris, the front desk, goes
// without. Not chosen on the SSOT screen: it is the agent's, not the folder's.
const CHROME_SERVER = 'claude-in-chrome';
// Claude Code's own tools that change files: a board counts their uses that
// went through, to see a board that changed files without naming what may be
// affected (12-23).
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);

// The agent's file tools that only read: open a file, search inside files,
// list files by name. A reading run (readCommand) gets these and no others.
const READ_TOOLS = ['Read', 'Grep', 'Glob'];

// The part of an MCP tool's name that names its server: characters other than
// letters, digits, _ and - become _ (code.claude.com/docs/en/permissions,
// "MCP tools"), so "claude.ai Example" is claude_ai_Example.
// The work a session has left running in the background, the whole list (each
// change gives all of it: system/background_tasks_changed, seen on 2.1.353 for
// a shell command and an agent, 12-22). Anything unexpected reads as none.
function bgTasks(list: unknown): BgTask[] {
  if (!Array.isArray(list)) return [];
  return (list as Record<string, unknown>[])
    .filter((t) => t && typeof t.task_id === 'string')
    .map((t) => ({ id: t.task_id as string, kind: String(t.task_type ?? ''), what: typeof t.description === 'string' ? t.description : '', since: typeof t.start_time === 'number' ? t.start_time : null }));
}

// A command left running in the background and where its output goes, as
// Claude Code says it to the model (seen on 2.1.353, 12-24): "Command running in
// background with ID: <id>. Output is being written to: <path>/tasks/<id>.output.
// …". The id is the file's name, so a task said another way still reads.
function bgOutput(text: string): { task: string; file: string } | null {
  const m = /Output is being written to: (\/\S+?\/tasks\/([A-Za-z0-9_-]{3,64})\.output)(?=[.\s]|$)/.exec(text);
  return m ? { task: m[2]!, file: m[1]! } : null;
}

// The last lines of a background task's output (12-24): only the file Claude
// Code writes for that task of that conversation, a plain file in
// <temp>/claude-<uid>/<project>/<conversation id>/tasks/<task>.output. The temp
// folder is CLAUDE_CODE_TMPDIR when set, else /tmp on macOS and os.tmpdir()
// elsewhere, with /claude-{uid}/ after it on Unix (code.claude.com/docs/en/env-vars,
// CLAUDE_CODE_TMPDIR); the rest of the path as 2.1.353 names it (12-24). Its end
// only (16 KB), terminal colours and carriage-return redraws taken out.
const TAIL_BYTES = 16 * 1024;
export function claudeTaskTail(t: { task: string; file: string; session: string | null; env: Record<string, string | undefined> }): string[] | null {
  if (!t.session || !/^[A-Za-z0-9_-]{3,64}$/.test(t.task) || path.basename(t.file) !== `${t.task}.output`) return null;
  let dir: string;
  try {
    dir = fsSync.realpathSync(path.dirname(t.file));
    if (!fsSync.lstatSync(t.file).isFile()) return null;
  } catch {
    return null;
  }
  if (path.basename(dir) !== 'tasks' || path.basename(path.dirname(dir)) !== t.session) return null;
  const own = typeof process.getuid === 'function' ? `claude-${process.getuid()}` : 'claude';
  const tmp = t.env.CLAUDE_CODE_TMPDIR ? [t.env.CLAUDE_CODE_TMPDIR] : ['/tmp', os.tmpdir()];
  const homes = tmp.map((r) => {
    try {
      return path.join(fsSync.realpathSync(r), own);
    } catch {
      return null;
    }
  });
  // <temp>/claude-<uid>/<project>/<conversation id>/tasks: three folders under Claude Code's own.
  if (!homes.some((h) => h && path.dirname(path.dirname(path.dirname(dir))) === h)) return null;
  let text = '';
  try {
    const fd = fsSync.openSync(path.join(dir, `${t.task}.output`), fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW ?? 0));
    try {
      const size = fsSync.fstatSync(fd).size;
      const n = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(n);
      fsSync.readSync(fd, buf, 0, n, size - n);
      text = buf.toString('utf8');
    } finally {
      fsSync.closeSync(fd);
    }
  } catch {
    return null;
  }
  return text
    .replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, '')
    .split('\n')
    .map((l) => (l.split('\r').filter((x) => x.trim()).at(-1) ?? '').trim())
    .filter(Boolean)
    .slice(-20)
    .map((l) => l.slice(0, 300));
}

// The plan's usage rows in a /usage answer (SDKUsageReport, marked experimental:
// anything unexpected reads as none). Weekly rows by their scope; others by their group.
function usageRows(report: unknown): UsageRow[] | null {
  const limits = (report as { rate_limits?: { limits?: unknown } | null } | undefined)?.rate_limits?.limits;
  if (!Array.isArray(limits)) return null;
  const rows: UsageRow[] = [];
  for (const r of limits as { kind?: unknown; group?: unknown; percent?: unknown; resets_at?: unknown; severity?: unknown; scope?: { model?: { display_name?: unknown } } | null }[]) {
    if (typeof r.percent !== 'number') continue;
    const model = typeof r.scope?.model?.display_name === 'string' ? r.scope.model.display_name : null;
    const label = r.group === 'weekly' ? `이번 주 · ${r.kind === 'weekly_all' ? '모든 모델' : (model ?? '일부 모델')}` : /session|five|5h/i.test(`${String(r.group)} ${String(r.kind)}`) ? '지금 5시간' : '그 밖의 한도';
    rows.push({ label, percent: r.percent, resetsAt: typeof r.resets_at === 'string' ? r.resets_at : null, warn: typeof r.severity === 'string' && r.severity !== 'normal' });
  }
  return rows.length ? rows : null;
}

// How much the model read in one call: what is new, what was put in the cache
// and what came from it (the three add up to the whole prompt,
// platform.claude.com/docs/en/build-with-claude/prompt-caching). Each
// assistant message carries it (code.claude.com/docs/en/agent-sdk/typescript,
// SDKAssistantMessage). None for a message no model wrote.
function contextOf(message: unknown): ChatEvent[] {
  const m = (message ?? {}) as { id?: unknown; model?: unknown; usage?: Record<string, unknown> };
  const n = (k: string): number => (typeof m.usage?.[k] === 'number' ? (m.usage[k] as number) : 0);
  const tokens = n('input_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens');
  return tokens > 0 ? [{ type: 'context', tokens, ...(typeof m.id === 'string' ? { call: m.id } : {}), ...(typeof m.model === 'string' ? { model: m.model } : {}) }] : [];
}

// Each model's context window, as a turn's result says (ModelUsage.contextWindow).
function windowsOf(usage: unknown): ChatEvent[] {
  if (!usage || typeof usage !== 'object') return [];
  const windows: Record<string, number> = {};
  for (const [model, u] of Object.entries(usage as Record<string, { contextWindow?: unknown } | null>)) if (typeof u?.contextWindow === 'number' && u.contextWindow > 0) windows[model] = u.contextWindow;
  return Object.keys(windows).length ? [{ type: 'context', windows }] : [];
}

// What a session Royal starts is told about itself (12-21): its name, and
// that the tools for other sessions are left out (ALONE, OUTSIDE_TOOLS). A
// folder's rules that ask a session for its name (a session board) then use
// it, instead of looking for those tools or for its name elsewhere.
const sessionNote = (name: string): string =>
  `Royal started this session and calls it "${name}". The tools for seeing or messaging other sessions are left out on purpose. When the folder's instructions ask for this session's name (for example to put it on a session board), use "${name}" and do not look for those tools or for the name elsewhere.`;

const toolServer = (name: string): string => name.replace(/[^A-Za-z0-9_-]/g, '_');
// Connectors the agent fetches from the person's claude.ai account are listed
// under their display name, "claude.ai <name>" (code.claude.com/docs/en/mcp).
const isConnector = (name: string): boolean => name.startsWith('claude.ai ');

// The arguments and environment that load what the person chose and leave the
// rest out. Chosen servers load as the agent has them: their commands,
// addresses and keys stay with the agent. One not chosen is named in a deny
// rule, which takes its tools out of the model's context; the agent still
// starts it and its instructions to the model stay (checked 12-21). With
// nothing chosen, --strict-mcp-config starts none of them at all. With no
// connector chosen, the agent fetches none (ENABLE_CLAUDEAI_MCP_SERVERS,
// code.claude.com/docs/en/mcp). Royal's own tools the board has (the map's,
// read-only, J-108) run without asking, so a map question does not wait for
// the person in manual mode.
function loadArgs(tools: ChatTools, royal: string[] = []): { args: string[]; env: Record<string, string> } {
  const chosen = new Set(tools.chosen);
  const anyConnector = tools.chosen.some(isConnector);
  const leftOut = tools.known.filter((n) => !chosen.has(n) && (anyConnector || !isConnector(n)));
  const args = chosen.size ? [] : ['--strict-mcp-config'];
  if (royal.length) args.push('--allowedTools', royal.join(','));
  args.push('--disallowedTools', [...OUTSIDE_TOOLS, ...leftOut.map((n) => `mcp__${toolServer(n)}`)].join(','), ...ALONE);
  return { args, env: anyConnector ? {} : { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } };
}

// A front desk (Iris) does no work itself: none of the agent's own tools
// (--tools "" turns off the built-in set; MCP tools stay), no MCP server but
// Royal's (--strict-mcp-config), no claude.ai connectors, and Royal's own
// tools allowed without asking (they open boards, read how they stand, and
// read the map for a short question).
function frontArgs(royal: string[]): { args: string[]; env: Record<string, string> } {
  const allow = royal.length ? ['--allowedTools', royal.join(',')] : [];
  return { args: ['--tools', '', '--strict-mcp-config', ...allow, '--disallowedTools', OUTSIDE_TOOLS.join(','), ...ALONE], env: { ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } };
}

// The file or folder a file tool was asked for, whole: Read's file, Grep's and
// Glob's folder, and the part of a Glob pattern before its first wildcard (it
// may lead out of the folder by itself).
function trialPath(input: Record<string, unknown>, cwd: string): string | null {
  const s = (k: string): string => (typeof input[k] === 'string' ? (input[k] as string) : '');
  const home = (p: string): string => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
  if (s('file_path')) return path.resolve(cwd, home(s('file_path')));
  const from = path.resolve(cwd, home(s('path') || '.'));
  // Grep's pattern is words, not a place.
  const glob = 'output_mode' in input || 'glob' in input ? '' : s('pattern');
  const fixed = glob.split(/[*?[{]/)[0] ?? '';
  return /^[~/]|(^|\/)\.\.(\/|$)/.test(fixed) ? path.resolve(from, home(fixed)) : from;
}

// The model names that move to each new model, with what each is for.
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const ALIASES: Omit<ModelOption, 'efforts'>[] = [
  { id: 'haiku', label: 'Haiku', note: '빠르고 가벼움, 단순한 일' },
  { id: 'sonnet', label: 'Sonnet', note: '가벼운 일, 범위가 정해진 일' },
  { id: 'opus', label: 'Opus', note: '대부분의 코딩과 여러 단계 일' },
  { id: 'fable', label: 'Fable', note: '가장 어렵고 오래 걸리는 일' },
];
const MODELS_KEEP_MS = 6 * 3600_000;

// One model of Claude Code's own list (the initialize answer's `models`, as
// the SDK's supportedModels gives it).
interface CliModel {
  value: string;
  resolvedModel?: string;
  displayName?: string;
  supportsEffort?: boolean;
  supportedEffortLevels?: string[];
  supportsAutoMode?: boolean;
}

// Claude Code's list as the model window's rows: its 'default' row is one of
// the others, so it is left out. A name that resolves to another (opus) moves
// with new models; one that names itself is a fixed version.
function fromCli(list: CliModel[]): ModelOption[] {
  return list
    .filter((m) => typeof m.value === 'string' && m.value && m.value !== 'default')
    .map((m): ModelOption => {
      const moves = !!m.resolvedModel && m.resolvedModel !== m.value;
      const base = ALIASES.find((a) => a.id === m.value)?.note;
      return {
        id: m.value,
        label: m.displayName || m.value,
        note: moves ? [base, '새 버전이 나오면 따라감'].filter(Boolean).join(' · ') : '버전 고정',
        efforts: m.supportsEffort && Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((l) => typeof l === 'string') : [],
        ...(moves ? {} : { fixed: true }),
      };
    });
}

// Asks Claude Code for its models with a control request that runs no model:
// no MCP server (--strict-mcp-config with none), no claude.ai connector, no
// hook (disableAllHooks), the person's own settings only, from the home folder.
function askModels(file: string, env: Record<string, string>): Promise<CliModel[] | null> {
  return new Promise((resolve) => {
    const p = spawn(
      file,
      ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', 'user', '--settings', JSON.stringify({ disableAllHooks: true })],
      { cwd: os.homedir(), env: { ...env, ENABLE_CLAUDEAI_MCP_SERVERS: 'false' }, stdio: ['pipe', 'pipe', 'ignore'] },
    );
    let done = false;
    const finish = (v: CliModel[] | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      p.stdin?.end();
      p.kill();
      resolve(v);
    };
    const timer = setTimeout(() => finish(null), 20_000);
    p.on('error', () => finish(null));
    p.on('exit', () => finish(null));
    p.stdin!.on('error', () => undefined);
    eachLine(p.stdout!, (line) => {
      let o: { type?: string; response?: { request_id?: string; subtype?: string; response?: { models?: unknown } } };
      try {
        o = JSON.parse(line);
      } catch {
        return;
      }
      if (o.type !== 'control_response' || o.response?.request_id !== MODELS_REQUEST) return;
      const models = o.response.subtype === 'success' && Array.isArray(o.response.response?.models) ? (o.response.response.models as CliModel[]) : null;
      finish(models);
    });
    p.stdin!.write(jsonLine({ type: 'control_request', request_id: MODELS_REQUEST, request: { subtype: 'initialize' } }));
  });
}
const MODELS_REQUEST = 'royal-models';

// An MCP server's state as the running conversation reports it.
const SERVER_STATE: Record<string, FoundTool['state']> = { connected: 'ok', 'needs-auth': 'auth', failed: 'failed', pending: 'pending', disabled: 'off' };
const TOOLS_REQUEST = 'royal-tools';
// The ids of the changes Royal makes to a running conversation (chatControl).
const CONTROL_ID = 'royal-change-';

// Claude Code bundled inside an editor extension. Only the newest version per editor.
async function extensionBinaries(home: string): Promise<Candidate[]> {
  const found: Candidate[] = [];
  for (const [dir, label] of [['.vscode/extensions', 'VS Code extension'], ['.vscode-insiders/extensions', 'VS Code Insiders extension']]) {
    let names: string[];
    try {
      names = await fs.readdir(path.join(home, dir));
    } catch {
      continue;
    }
    let best: { name: string; version: string } | undefined;
    for (const name of names) {
      if (!name.startsWith('anthropic.claude-code-')) continue;
      const m = VERSION_RE.exec(name);
      if (m && (!best || compareVersions(m[0], best.version) > 0)) best = { name, version: m[0] };
    }
    if (best) found.push({ p: path.join(home, dir, best.name, 'resources', 'native-binary', BIN), source: label });
  }
  return found;
}

// One line about a tool call, for its row in the conversation.
function toolSummary(name: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const s = (v: unknown): string => (typeof v === 'string' ? v : '');
  const pick =
    s(i.command) || s(i.file_path) || s(i.notebook_path) || s(i.url) || s(i.pattern) || s(i.description) || s(i.query) || s(i.prompt) || s(i.skill) || s(i.request);
  const where = s(i.path);
  // Royal's own tools: a map item by its number (the map's, not a board's); a
  // board's new name as given. A board itself is not said by its number: the
  // core puts in its name (toolBoard, 12-24).
  const royal = name.startsWith('mcp__royal__') ? name.slice('mcp__royal__'.length) : '';
  const numbered = typeof i.id === 'number' && royal === 'map_item' ? `항목 #${i.id}` : '';
  const named = royal === 'name_board' || royal === 'rename_board' ? s(i.name) : '';
  return (pick + (where && pick !== where ? ` (${where})` : '')).replace(/\s+/g, ' ').slice(0, 300) || numbered || named || (royal ? '' : name);
}

// The board Iris's board tool names by its number, for the core to show by name.
function toolBoard(name: string, input: unknown): { board?: number } {
  const id = ((input ?? {}) as Record<string, unknown>).id;
  return name === 'mcp__royal__board' && typeof id === 'number' ? { board: id } : {};
}

export class ClaudePlugin extends CliAgent implements AgentPlugin {
  readonly id = 'claude';
  readonly name = 'Claude Code';
  readonly publisher = 'Anthropic';
  readonly boardServers = [CHROME_SERVER];

  protected async places(env: Record<string, string>): Promise<Candidate[]> {
    const home = os.homedir();
    return [...usualPlaces(BIN, env), { p: path.join(home, '.claude', 'local', BIN), source: 'local install' }, ...(await extensionBinaries(home))];
  }

  // The installer the setup page marks as recommended (code.claude.com/docs/en/setup).
  // It puts the launcher at ~/.local/bin/claude.
  installCommand(): Promise<Command> {
    return installScript('curl -fsSL https://claude.ai/install.sh | bash');
  }

  async authStatus(): Promise<AuthStatus> {
    const checkedAt = new Date().toISOString();
    let file: string;
    try {
      file = (await this.current()).path;
    } catch (e) {
      return { state: 'unknown', detail: (e as Error).message, checkedAt };
    }
    const r = await run(file, ['auth', 'status', '--json'], await userEnv(), 15_000);
    let parsed: unknown;
    try {
      parsed = JSON.parse(r.stdout);
    } catch {
      parsed = undefined;
    }
    if (parsed && typeof parsed === 'object' && 'loggedIn' in parsed) {
      // Pick the state fields and drop the rest (account and organization) right here.
      const o = parsed as Record<string, unknown>;
      return {
        state: o.loggedIn === true ? 'loggedIn' : 'loggedOut',
        method: typeof o.authMethod === 'string' ? o.authMethod : undefined,
        expiresAt: typeof o.loginExpiresAt === 'string' ? o.loginExpiresAt : undefined,
        checkedAt,
      };
    }
    return { state: 'unknown', detail: `auth status gave no state (exit ${String(r.code)})`, checkedAt };
  }

  // Opens Claude Code's own sign-in flow in a terminal. Royal never sees the credentials.
  async loginCommand(): Promise<Command> {
    const inst = await this.current();
    return { file: inst.path, args: ['auth', 'login'], cwd: os.homedir(), env: await userEnv() };
  }

  async sessionCommand(opts: SessionOptions): Promise<Command> {
    const inst = await this.current();
    const args = opts.tools ? ['--tools', opts.tools.join(',')] : [];
    return { file: inst.path, args, cwd: opts.cwd, env: await userEnv() };
  }

  // The models Claude Code itself offers, as its /model menu does: the names
  // that move to each new model (opus: the newest Opus) first, then fixed
  // versions (Opus 4.7), each with the effort levels it takes. Asked once in a
  // while and kept for this run of the app; when it cannot be asked, the
  // aliases alone (every current model takes all five levels). The suggestion
  // follows the effort guide (low for simple tasks and subagents, at least
  // high where judgment matters). Sources:
  // https://code.claude.com/docs/en/model-config ("Model aliases", "Adjust
  // effort level") and https://platform.claude.com/docs/en/build-with-claude/effort .
  async modelMenu(): Promise<ModelMenu> {
    const env = await userEnv();
    const listed = await this.listModels().catch(() => null);
    return {
      models: listed ? fromCli(listed) : ALIASES.map((m) => ({ ...m, efforts: [...EFFORTS] })),
      suggested: { simple: { model: 'haiku', effort: 'low' }, important: { model: 'opus', effort: 'high' } },
      // The environment variable comes before every other way of setting the effort level.
      overriddenBy: env.CLAUDE_CODE_EFFORT_LEVEL ? ['CLAUDE_CODE_EFFORT_LEVEL'] : [],
      source: listed ? 'Claude Code /model' : 'https://code.claude.com/docs/en/model-config',
    };
  }

  // Whether the model the arguments name (the agent's default when none) takes auto mode, by Claude Code's own list.
  private async takesAutoMode(modelArgs: string[]): Promise<boolean> {
    const i = modelArgs.indexOf('--model');
    const model = i === -1 ? 'default' : modelArgs[i + 1];
    const list = await this.listModels().catch(() => null);
    return !!list?.find((m) => m.value === model)?.supportsAutoMode;
  }

  private listed: { path: string; at: number; models: CliModel[] } | null = null;
  private listing: Promise<CliModel[] | null> | null = null;

  private async listModels(): Promise<CliModel[] | null> {
    const inst = await this.current();
    const kept = this.listed;
    if (kept && kept.path === inst.path && Date.now() - kept.at < MODELS_KEEP_MS) return kept.models;
    this.listing ??= askModels(inst.path, await userEnv()).finally(() => {
      this.listing = null;
    });
    const models = await this.listing;
    if (models?.length) this.listed = { path: inst.path, at: Date.now(), models };
    return models?.length ? models : (kept?.models ?? null);
  }

  // The flags hold for the session they launch only. `/model` or `/effort`
  // typed into a running session would save the pick to the person's own
  // settings, so Royal never types them.
  modelArgs(pick: ModelPick): string[] {
    return [...(pick.model ? ['--model', pick.model] : []), ...(pick.effort ? ['--effort', pick.effort] : [])];
  }

  // The flags every run of Royal's own work gets (code.claude.com/docs/en/cli-reference):
  // `--tools ""` takes every built-in tool away (a reading run gets the read
  // tools instead), `--strict-mcp-config` with no config starts no MCP server,
  // and ENABLE_CLAUDEAI_MCP_SERVERS=false fetches no claude.ai connector
  // (code.claude.com/docs/en/mcp; --tools leaves MCP tools as they are), so
  // the run works only from what it is given. `--no-session-persistence` keeps
  // it out of the session list. `--permission-prompts none` (2.1.259 and
  // later) denies anything that would wait for a person instead of waiting.
  // Messages from other sessions are refused.
  private async quiet(tools: string[] = []): Promise<{ file: string; args: string[]; env: Record<string, string> }> {
    const inst = await this.current();
    const args = ['--no-session-persistence', '--tools', tools.join(','), '--strict-mcp-config', ...ALONE];
    if (compareVersions(inst.version, '2.1.259') >= 0) args.push('--permission-prompts', 'none');
    return { file: inst.path, args, env: { ...(await userEnv()), ENABLE_CLAUDEAI_MCP_SERVERS: 'false' } };
  }

  // Headless mode (code.claude.com/docs/en/headless): the prompt comes on
  // stdin, the answer and the run's cost as one JSON object.
  async workCommand(opts: WorkOptions): Promise<Command> {
    const q = await this.quiet();
    return {
      file: q.file,
      args: ['-p', '--output-format', 'json', '--max-turns', '1', ...q.args, '--append-system-prompt', opts.instructions, ...opts.modelArgs],
      cwd: opts.cwd,
      env: q.env,
    };
  }

  // A run that may read the folder it starts in (the map): what quiet() gives,
  // with the read tools and no others, room to look around for several turns,
  // and --restricted (cli-reference): no user, project or local settings file
  // is read, so the folder's own settings and hooks never apply, the file
  // tools stay inside the working folder, and the tools that run commands or
  // code stay off. Royal's own --settings (ALONE) still applies. A Claude Code
  // too old for --restricted stops at its flags and the run fails, so nothing
  // runs with less.
  async readCommand(opts: ReadOptions): Promise<Command> {
    if (!Number.isInteger(opts.maxTurns) || opts.maxTurns < 1 || opts.maxTurns > 50) throw new Error('maxTurns must be 1 to 50');
    const q = await this.quiet(READ_TOOLS);
    return {
      file: q.file,
      args: ['-p', '--restricted', '--output-format', 'json', '--max-turns', String(opts.maxTurns), ...q.args, '--append-system-prompt', opts.instructions, ...opts.modelArgs],
      cwd: opts.cwd,
      env: q.env,
    };
  }

  // A try of a question (src/core/rerun): a reading run (readCommand) whose
  // whole stream is told, with Royal's map tools when it has them.
  // --max-budget-usd ends one that costs more (cli-reference, print mode).
  async trialCommand(opts: TrialOptions): Promise<Command> {
    const c = await this.readCommand(opts);
    const args = [...c.args];
    args.splice(args.indexOf('--output-format'), 2, '--output-format', 'stream-json', '--verbose');
    if (opts.maxUsd) args.push('--max-budget-usd', String(opts.maxUsd));
    if (opts.mcp) args.push('--mcp-config', opts.mcp.config, '--allowedTools', opts.mcp.allow.join(','), '--disallowedTools', opts.mcp.hide.join(','));
    return { ...c, args };
  }

  // Claude Code's own folder for the sessions that ran in one folder.
  private sessionFolder(cwd: string): string {
    return path.join(os.homedir(), '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  }

  // The tries in this folder are over: the empty folder Claude Code leaves for
  // it goes. One with anything in it stays.
  trialDone(cwd: string): void {
    try {
      fsSync.rmdirSync(this.sessionFolder(cwd));
    } catch {
      // None, or not empty.
    }
  }

  // What a try did, from its stream: each call to the model has one message id
  // over its lines; a tool's result says whether it went through.
  readTrial(stdout: string, cwd: string, marks: string[]): TrialResult {
    const r: TrialResult = { ok: false, text: '', error: 'no answer', costUsd: null, calls: 0, lastRead: 0, tokens: { fresh: 0, cacheWrite: 0, cacheRead: 0, out: 0 }, tools: {}, outside: [], marked: false };
    const calls = new Set<string>();
    const asked = new Map<string, string>();
    // Claude Code keeps an answer too long to show in its own folder for the
    // session's folder, and has the agent read it there: the run's own.
    const own = this.sessionFolder(cwd);
    const inside = (p: string): boolean => [cwd, own].some((d) => p === d || p.startsWith(d + path.sep));
    for (const line of stdout.split('\n')) {
      let o: Record<string, unknown>;
      try {
        o = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (marks.some((m) => line.includes(m))) r.marked = true;
      const msg = (o.message ?? {}) as { id?: unknown; content?: unknown };
      const content = Array.isArray(msg.content) ? (msg.content as Record<string, unknown>[]) : [];
      if (o.type === 'assistant') {
        if (typeof msg.id === 'string') calls.add(msg.id);
        const u = ((o.message as Record<string, unknown> | undefined)?.usage ?? {}) as Record<string, unknown>;
        const read = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens'].reduce((a, k) => a + (typeof u[k] === 'number' ? (u[k] as number) : 0), 0);
        if (read) r.lastRead = read;
        for (const c of content) {
          if (c.type !== 'tool_use' || typeof c.name !== 'string') continue;
          r.tools[c.name] = (r.tools[c.name] ?? 0) + 1;
          const at = trialPath((c.input ?? {}) as Record<string, unknown>, cwd);
          if (at && !inside(at)) asked.set(String(c.id), at);
        }
      }
      if (o.type === 'user') for (const c of content) if (c.type === 'tool_result' && c.is_error !== true && asked.has(String(c.tool_use_id))) r.outside.push(asked.get(String(c.tool_use_id))!);
      if (o.type === 'result') {
        const u = (o.usage ?? {}) as Record<string, unknown>;
        const n = (k: string): number => (typeof u[k] === 'number' ? (u[k] as number) : 0);
        r.tokens = { fresh: n('input_tokens'), cacheWrite: n('cache_creation_input_tokens'), cacheRead: n('cache_read_input_tokens'), out: n('output_tokens') };
        r.costUsd = typeof o.total_cost_usd === 'number' ? o.total_cost_usd : null;
        r.ok = o.is_error === false && o.subtype === 'success' && typeof o.result === 'string' && !!o.result.trim();
        r.text = typeof o.result === 'string' ? o.result : '';
        r.error = r.ok ? undefined : typeof o.subtype === 'string' ? o.subtype : 'failed';
      }
    }
    r.calls = calls.size;
    return r;
  }

  readWork(stdout: string): WorkResult {
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(stdout.trim().split('\n').pop() ?? '') as Record<string, unknown>;
    } catch {
      return { ok: false, text: '', costUsd: null, tokens: null, error: 'no answer' };
    }
    const u = (o.usage ?? {}) as Record<string, unknown>;
    const n = (k: string): number => (typeof u[k] === 'number' ? (u[k] as number) : 0);
    const tokens = n('input_tokens') + n('output_tokens') + n('cache_creation_input_tokens') + n('cache_read_input_tokens');
    const ok = o.is_error === false && o.subtype === 'success' && typeof o.result === 'string';
    return {
      ok,
      text: typeof o.result === 'string' ? o.result : '',
      costUsd: typeof o.total_cost_usd === 'number' ? o.total_cost_usd : null,
      tokens: o.usage ? tokens : null,
      // The kind of failure only (for example error_max_turns), never the text.
      error: ok ? undefined : typeof o.subtype === 'string' ? o.subtype : 'failed',
    };
  }

  // A conversation for the Iris window (code.claude.com/docs/en/headless,
  // cli-reference): JSON lines in and out, text streamed as it comes
  // (--include-partial-messages). It runs in the person's work folder, so that
  // folder's instructions, settings and hooks apply, and it is kept like any
  // session (it can be resumed). Approvals go to Royal's MCP tool
  // (--permission-prompt-tool), answered on Royal's screen.
  async chatCommand(opts: ChatOptions): Promise<Command> {
    const inst = await this.current();
    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
    if (opts.resume) args.push('--resume', opts.resume);
    // Auto mode (code.claude.com/docs/en/permission-modes): a classifier
    // reviews each call; reads and edits in the folder run, risky calls are
    // blocked, rules and hooks come first, and after repeated blocks it asks
    // again (Royal's approval tool). Only for a model Claude Code says takes
    // it; otherwise, or when its list cannot be read, it asks each time
    // (a -p run with no mode starts in Manual).
    if (opts.permissionMode === 'auto' && (await this.takesAutoMode(opts.modelArgs))) args.push('--permission-mode', 'auto');
    if (opts.ask) args.push('--mcp-config', opts.ask.mcpConfig, '--permission-prompt-tool', opts.ask.tool);
    // Where the conversation is shortened by the agent itself (J-120), for this
    // launch only: the flag leaves the person's saved size as it is (model-config,
    // "Set the auto-compact window"; cli-reference: v2.1.221 or later).
    if (opts.compactAt && compareVersions(inst.version, '2.1.221') >= 0) args.push('--autocompact', String(opts.compactAt));
    // A board's own folder (J-119), beside the work folder: "Add additional
    // working directories for Claude to read and edit files" (cli-reference);
    // settings are still read from the work folder only. The flag takes every
    // word up to the next flag, so one follows it (loadArgs, --append-system-prompt).
    if (opts.dirs?.length) args.push('--add-dir', ...opts.dirs);
    // A board's conversation has the browser tools (CHROME_SERVER); the front desk does not.
    if (!opts.front) args.push('--chrome');
    const load = opts.front ? frontArgs(opts.royalTools ?? []) : loadArgs(opts.tools, opts.royalTools ?? []);
    return { file: inst.path, args: [...args, ...load.args, '--append-system-prompt', [sessionNote(opts.name), opts.instructions].filter(Boolean).join('\n\n'), ...opts.modelArgs], cwd: opts.cwd, env: { ...(await userEnv()), ...load.env } };
  }

  // A control request on stdin, answered on stdout with each MCP server and
  // its state. It works before the first message. The answer also carries each
  // server's settings, which can hold keys: readChat keeps names and states
  // only (McpServerStatus in code.claude.com/docs/en/agent-sdk/typescript).
  chatToolsRequest(): string {
    return jsonLine({ type: 'control_request', request_id: TOOLS_REQUEST, request: { subtype: 'mcp_status' } });
  }

  // Changes to a running conversation, on stdin: the control requests behind
  // the Agent SDK's interrupt(), setModel() and applyFlagSettings()
  // (code.claude.com/docs/en/agent-sdk/typescript, which also speaks of a
  // client sending them itself). interrupt ends the reply under way with an
  // error_during_execution result and keeps the session open
  // (agent-sdk/streaming-vs-single-mode); a model holds from Claude Code's next
  // call to the model; effortLevel from the next turn, null going back to the
  // model's own default. Checked on 2.1.353 (12-22): each answers success and
  // the process stays; a request it does not know answers an error.
  // stop_task ends one piece of the work the session left in the background
  // (a shell command, an agent and the commands that agent runs): it answers
  // success, the task ends 'killed' and its notice starts a turn of the
  // session's own at once (checked on 2.1.353, 12-22, scratch folder).
  chatControl(change: ChatControl, id: string): string {
    const request =
      change.kind === 'stop'
        ? { subtype: 'interrupt' }
        : change.kind === 'stopTask'
          ? { subtype: 'stop_task', task_id: change.task }
          : change.kind === 'model'
            ? { subtype: 'set_model', model: change.model ?? 'default' }
            : { subtype: 'apply_flag_settings', settings: { effortLevel: change.effort } };
    return jsonLine({ type: 'control_request', request_id: `${CONTROL_ID}${id}`, request });
  }

  // What a watch the session left in the background has written last (12-24).
  taskTail(t: { task: string; file: string; session: string | null; env: Record<string, string | undefined> }): string[] | null {
    return claudeTaskTail(t);
  }

  chatInput(msg: ChatMessage): string {
    const content: unknown[] = [];
    if (msg.text) content.push({ type: 'text', text: msg.text });
    for (const im of msg.images) content.push({ type: 'image', source: { type: 'base64', media_type: im.mediaType, data: im.data } });
    return jsonLine({ type: 'user', message: { role: 'user', content } });
  }

  readChat(line: string): ChatEvent[] {
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(line) as Record<string, unknown>;
    } catch {
      return [];
    }
    const blocks = (m: unknown): Record<string, unknown>[] => {
      const c = (m as { content?: unknown } | undefined)?.content;
      return Array.isArray(c) ? (c as Record<string, unknown>[]) : [];
    };
    // Messages of subagents are left out of the window (their result comes back
    // as a tool result); the core hears only of their calls and how those ended.
    if (typeof o.parent_tool_use_id === 'string')
      return blocks(o.message).flatMap((b): ChatEvent[] => {
        if (o.type === 'assistant' && b.type === 'tool_use') return [{ type: 'subCall', id: String(b.id ?? ''), name: String(b.name ?? '') }];
        if (o.type === 'user' && b.type === 'tool_result') return [{ type: 'subResult', id: String(b.tool_use_id ?? ''), error: b.is_error === true }];
        return [];
      });
    switch (o.type) {
      case 'system':
        if (o.subtype === 'init') return [{ type: 'started', session: String(o.session_id ?? ''), model: typeof o.model === 'string' ? o.model : null, commands: Array.isArray(o.slash_commands) ? (o.slash_commands as unknown[]).filter((x): x is string => typeof x === 'string') : [] }];
        if (o.subtype === 'compact_boundary') return [{ type: 'notice', text: '대화를 줄였습니다.' }];
        if (o.subtype === 'background_tasks_changed') return [{ type: 'tasks', tasks: bgTasks(o.tasks) }];
        return [];
      case 'stream_event': {
        const e = o.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
        return e?.type === 'content_block_delta' && e.delta?.type === 'text_delta' && e.delta.text ? [{ type: 'delta', text: e.delta.text }] : [];
      }
      case 'assistant': {
        // /usage: its limits as numbers for a card, the text folded under it.
        const rows = usageRows(o.usage_report);
        if (rows) return [{ type: 'usage', rows, text: blocks(o.message).map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n') }];
        return [...contextOf(o.message), ...blocks(o.message).flatMap((b): ChatEvent[] => {
          if (b.type === 'text' && typeof b.text === 'string') return [{ type: 'text', text: b.text }];
          if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking) return [{ type: 'thinking', text: b.thinking }];
          if (b.type === 'tool_use') {
            const name = String(b.name ?? '');
            return [{ type: 'tool', id: String(b.id ?? ''), name, summary: toolSummary(name, b.input), ...(EDIT_TOOLS.has(name) ? { edits: true } : {}), ...toolBoard(name, b.input) }];
          }
          return [];
        })];
      }
      case 'user':
        return blocks(o.message).flatMap((b): ChatEvent[] => {
          if (b.type !== 'tool_result') return [];
          const c = b.content;
          const text = typeof c === 'string' ? c : Array.isArray(c) ? (c as { type?: string; text?: string }[]).map((x) => (x.type === 'text' ? (x.text ?? '') : `[${x.type ?? ''}]`)).join('\n') : '';
          const bg = bgOutput(text);
          return [{ type: 'toolResult', id: String(b.tool_use_id ?? ''), error: b.is_error === true, text: text.slice(0, 4000), ...(bg ? { bg } : {}) }];
        });
      case 'result': {
        const ok = o.subtype === 'success' && o.is_error !== true;
        return [...windowsOf(o.modelUsage), { type: 'done', ok, costUsd: typeof o.total_cost_usd === 'number' ? o.total_cost_usd : null, error: ok ? undefined : String(o.subtype ?? 'error') }];
      }
      case 'control_response': {
        const r = o.response as { request_id?: unknown; subtype?: unknown; error?: unknown; response?: { mcpServers?: unknown } } | undefined;
        // The answer to a change on a running conversation (chatControl): whether it held.
        if (typeof r?.request_id === 'string' && r.request_id.startsWith(CONTROL_ID)) return [{ type: 'control', id: r.request_id.slice(CONTROL_ID.length), ok: r.subtype === 'success', ...(r.subtype === 'success' ? {} : { error: String(r.error ?? r.subtype ?? 'error').slice(0, 200) }) }];
        if (r?.request_id !== TOOLS_REQUEST || r.subtype !== 'success' || !Array.isArray(r.response?.mcpServers)) return [];
        // Name, state and the program that serves it only: the rest of its
        // settings (arguments, environment, headers), which may hold a key, is
        // not read, nor are its tools.
        const tools = (r.response.mcpServers as { name?: unknown; status?: unknown; config?: { command?: unknown } | null }[])
          .filter((s) => typeof s.name === 'string')
          .map((s): FoundTool => ({ name: s.name as string, state: SERVER_STATE[String(s.status)] ?? 'unknown', ...(typeof s.config?.command === 'string' && s.config.command ? { program: s.config.command } : {}) }));
        return [{ type: 'tools', tools }];
      }
      default:
        return [];
    }
  }

  // `/usage` in headless mode runs no model (no tokens) and reports the plan's
  // usage rows (SDKUsageReport in code.claude.com/docs/en/agent-sdk/typescript;
  // its shape is marked experimental, so anything unexpected reads as none).
  async usageCommand(cwd: string): Promise<Command> {
    const q = await this.quiet();
    return { file: q.file, args: ['-p', '/usage', '--output-format', 'stream-json', '--verbose', ...q.args], cwd, env: await userEnv() };
  }

  readUsage(stdout: string): PlanUsage {
    for (const line of stdout.split('\n')) {
      let o: Record<string, unknown>;
      try {
        o = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const report = (o.usage_report ?? (o.message as Record<string, unknown> | undefined)?.usage_report) as { rate_limits?: { limits?: unknown } | null } | undefined;
      const rows = report?.rate_limits?.limits;
      if (!Array.isArray(rows)) continue;
      const all = rows as { kind?: unknown; group?: unknown; percent?: unknown; resets_at?: unknown; is_active?: unknown }[];
      // The row for all models over the week; a weekly row the server marks active otherwise.
      const week = all.find((r) => r.kind === 'weekly_all') ?? all.find((r) => r.group === 'weekly' && r.is_active === true);
      if (week && typeof week.percent === 'number') return { weekPercent: week.percent, resetsAt: typeof week.resets_at === 'string' ? week.resets_at : null };
    }
    return { weekPercent: null, resetsAt: null };
  }

  serverOf(tool: string, servers: string[]): string | null {
    return servers.find((n) => tool.startsWith(`mcp__${toolServer(n)}__`)) ?? null;
  }

  // `claude mcp list` checks each server, then prints one line per server:
  // "<name>: <command or address> - <state>". Only the name and the state are
  // kept. The middle can hold keys, so it is dropped right here.
  async listMcp(cwd: string): Promise<FoundTool[]> {
    const inst = await this.current();
    const r = await run(inst.path, ['mcp', 'list'], await userEnv(), 60_000, cwd);
    const found: FoundTool[] = [];
    for (const line of `${r.stdout}\n${r.stderr}`.split('\n')) {
      const sep = line.indexOf(': ');
      const dash = line.lastIndexOf(' - ');
      if (sep <= 0 || dash < sep) continue;
      const s = line.slice(dash + 3);
      const state: FoundTool['state'] = /failed/i.test(s)
        ? 'failed'
        : /auth/i.test(s)
          ? 'auth'
          : /pending|approval/i.test(s)
            ? 'pending'
            : /disabled/i.test(s)
              ? 'off'
              : /connected/i.test(s)
                ? 'ok'
                : 'unknown';
      found.push({ name: line.slice(0, sep).trim(), state });
    }
    if (r.code !== 0 && found.length === 0) throw new Error(`mcp list gave nothing (exit ${String(r.code)})`);
    return found;
  }
}
