// The model window: which agent, model and effort level each kind of work
// runs with. The values come from the agent plugins; Royal keeps the pick and
// turns it into launch arguments. It never changes a running session.
import type { DatabaseSync } from 'node:sqlite';
import type { AgentPlugin, ModelMenu, ModelPick, PermissionMode, WorkKind } from './types';

export const WORKS: WorkKind[] = ['simple', 'important'];

export interface WorkPick extends ModelPick {
  agent: string;
  // Not chosen yet: the agent's suggestion is shown.
  suggested: boolean;
}

export interface ModelWindow {
  // The registered agents that offer models, in plugin order.
  agents: { id: string; name: string; menu: ModelMenu }[];
  picks: Partial<Record<WorkKind, WorkPick>>;
  // How the conversations (Iris and boards) have calls approved.
  permissionMode: PermissionMode;
}

// A conversation's own model and effort level (12-21 user: "모델은 판마다
// 달라질 수 있으니까 최초에 ssot 등록할 때 등록한 모델은 그 ssot 관련해서 그
// 모델로 쓰는거고"): Iris and each board keep their own pick under their key,
// chosen from the model chip in their window. A board starts with Iris's pick
// of the moment and keeps it; Iris, until one is chosen, starts with the
// first-run '중요한 일' pick. The first-run picks stay with Royal's own work.
export interface ChatPick extends ModelPick {
  agent: string;
}

// Kept in settings; 'auto' unless the person chose to be asked each time (12-21 user: "응 자동으로 넣고").
const PERMISSION_MODE = 'chat.permissionMode';

interface Row {
  work: string;
  agent: string;
  model: string | null;
  effort: string | null;
}

export class WorkModels {
  constructor(
    private readonly db: DatabaseSync,
    // The registered agents.
    private readonly agents: () => AgentPlugin[],
  ) {}

  async window(): Promise<ModelWindow> {
    const agents: ModelWindow['agents'] = [];
    for (const a of this.agents()) if (a.modelMenu) agents.push({ id: a.id, name: a.name, menu: await a.modelMenu() });
    const rows = new Map((this.db.prepare('SELECT work, agent, model, effort FROM work_models').all() as unknown as Row[]).map((r) => [r.work, r]));
    const picks: ModelWindow['picks'] = {};
    for (const work of WORKS) {
      const r = rows.get(work);
      // A pick for an agent that is no longer registered falls back to the first agent's suggestion.
      if (r && agents.some((a) => a.id === r.agent)) picks[work] = { agent: r.agent, model: r.model ?? undefined, effort: r.effort ?? undefined, suggested: false };
      else if (agents[0]) picks[work] = { agent: agents[0].id, ...agents[0].menu.suggested[work], suggested: true };
    }
    return { agents, picks, permissionMode: this.permissionMode() };
  }

  // How the conversations have calls approved; a change holds from the next conversation started.
  permissionMode(): PermissionMode {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(PERMISSION_MODE) as unknown as { value: string } | undefined;
    return r?.value === 'manual' ? 'manual' : 'auto';
  }

  setPermissionMode(mode: PermissionMode): PermissionMode {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(PERMISSION_MODE, mode);
    return mode;
  }

  // A pick must be on the agent's own menu.
  private async check(agent: string, pick: ModelPick): Promise<void> {
    const a = this.agents().find((x) => x.id === agent);
    if (!a?.modelMenu) throw new Error(`no models for agent: ${agent}`);
    const menu = await a.modelMenu();
    const model = pick.model ? menu.models.find((m) => m.id === pick.model) : undefined;
    if (pick.model && !model) throw new Error(`unknown model: ${pick.model}`);
    const levels = model ? model.efforts : [...new Set(menu.models.flatMap((m) => m.efforts))];
    if (pick.effort && !levels.includes(pick.effort)) throw new Error(`unknown effort level: ${pick.effort}`);
  }

  // Keeps a pick after checking it against the agent's own menu.
  async set(work: WorkKind, agent: string, pick: ModelPick): Promise<void> {
    await this.check(agent, pick);
    this.db
      .prepare('INSERT INTO work_models (work, agent, model, effort, chosen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (work) DO UPDATE SET agent = excluded.agent, model = excluded.model, effort = excluded.effort, chosen_at = excluded.chosen_at')
      .run(work, agent, pick.model ?? null, pick.effort ?? null, new Date().toISOString());
  }

  // The agent a kind of work runs with and the arguments to launch it with.
  // A kept pick is used as it is (the agent's menu is not asked again for each
  // start); without one, the first agent's suggestion.
  async launch(work: WorkKind): Promise<{ agent: string; args: string[] }> {
    return this.argsOf(await this.pickOf(work));
  }

  private async pickOf(work: WorkKind): Promise<ChatPick> {
    const r = this.db.prepare('SELECT work, agent, model, effort FROM work_models WHERE work = ?').get(work) as unknown as Row | undefined;
    const p: (ModelPick & { agent: string }) | undefined =
      r && this.agents().some((a) => a.id === r.agent && a.modelMenu) ? { agent: r.agent, model: r.model ?? undefined, effort: r.effort ?? undefined } : (await this.window()).picks[work];
    if (!p) throw new Error('no registered agent offers models');
    return { agent: p.agent, ...(p.model ? { model: p.model } : {}), ...(p.effort ? { effort: p.effort } : {}) };
  }

  private argsOf(p: ChatPick): { agent: string; args: string[] } {
    const a = this.agents().find((x) => x.id === p.agent);
    return { agent: p.agent, args: a?.modelArgs?.(p) ?? [] };
  }

  // ---- A conversation's own pick (Iris, each board)

  // Its own pick, or for a board Iris's; null when neither was chosen.
  chatPick(key: string): ChatPick | null {
    const own = (k: string): ChatPick | null => {
      const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(`${k}.pick`) as unknown as { value: string } | undefined;
      if (!r) return null;
      try {
        const p = JSON.parse(r.value) as ChatPick;
        return this.agents().some((a) => a.id === p.agent) ? p : null;
      } catch {
        return null;
      }
    };
    return own(key) ?? (key === 'iris' ? null : own('iris'));
  }

  // What a conversation runs with: its pick, else the first-run '중요한 일' pick.
  async chatLaunch(key: string): Promise<{ agent: string; args: string[] }> {
    return this.argsOf(await this.chatPickNow(key));
  }

  // The pick a conversation runs with now (its own, Iris's, or the first-run one).
  async chatPickNow(key: string): Promise<ChatPick> {
    return this.chatPick(key) ?? (await this.pickOf('important'));
  }

  // Keeps a conversation's pick (its agent stays; the menu is the agent's own).
  async setChatPick(key: string, pick: ModelPick): Promise<ChatPick> {
    const agent = (this.chatPick(key) ?? (await this.pickOf('important'))).agent;
    await this.check(agent, pick);
    const p: ChatPick = { agent, ...(pick.model ? { model: pick.model } : {}), ...(pick.effort ? { effort: pick.effort } : {}) };
    this.keepPick(key, p);
    return p;
  }

  // A new board keeps the pick it was opened with (Iris's of the moment).
  async pin(key: string): Promise<void> {
    this.keepPick(key, this.chatPick('iris') ?? (await this.pickOf('important')));
  }

  private keepPick(key: string, p: ChatPick): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(`${key}.pick`, JSON.stringify(p));
  }
}
