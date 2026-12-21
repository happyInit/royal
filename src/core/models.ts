// The model window: which agent, model and effort level each kind of work
// runs with. The values come from the agent plugins; Royal keeps the pick and
// turns it into launch arguments. It never changes a running session.
import type { DatabaseSync } from 'node:sqlite';
import type { AgentPlugin, ModelMenu, ModelPick, WorkKind } from './types';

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
}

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
    return { agents, picks };
  }

  // Keeps a pick after checking it against the agent's own menu.
  async set(work: WorkKind, agent: string, pick: ModelPick): Promise<void> {
    const a = this.agents().find((x) => x.id === agent);
    if (!a?.modelMenu) throw new Error(`no models for agent: ${agent}`);
    const menu = await a.modelMenu();
    const model = pick.model ? menu.models.find((m) => m.id === pick.model) : undefined;
    if (pick.model && !model) throw new Error(`unknown model: ${pick.model}`);
    const levels = model ? model.efforts : [...new Set(menu.models.flatMap((m) => m.efforts))];
    if (pick.effort && !levels.includes(pick.effort)) throw new Error(`unknown effort level: ${pick.effort}`);
    this.db
      .prepare('INSERT INTO work_models (work, agent, model, effort, chosen_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (work) DO UPDATE SET agent = excluded.agent, model = excluded.model, effort = excluded.effort, chosen_at = excluded.chosen_at')
      .run(work, agent, pick.model ?? null, pick.effort ?? null, new Date().toISOString());
  }

  // The agent a kind of work runs with and the arguments to launch it with.
  // A kept pick is used as it is (the agent's menu is not asked again for each
  // start); without one, the first agent's suggestion.
  async launch(work: WorkKind): Promise<{ agent: string; args: string[] }> {
    const r = this.db.prepare('SELECT work, agent, model, effort FROM work_models WHERE work = ?').get(work) as unknown as Row | undefined;
    const p: (ModelPick & { agent: string }) | undefined =
      r && this.agents().some((a) => a.id === r.agent && a.modelMenu) ? { agent: r.agent, model: r.model ?? undefined, effort: r.effort ?? undefined } : (await this.window()).picks[work];
    if (!p) throw new Error('no registered agent offers models');
    const a = this.agents().find((x) => x.id === p.agent);
    return { agent: p.agent, args: a?.modelArgs?.(p) ?? [] };
  }
}
