// The week's usage of the person's plan, for the battery by the refresh button
// (12-22 user: "최신화 옆쪽에 주간사용량도 핸드폰 배터리마냥 표시되면 좋겠어.
// 퍼센트로."). Read with the agent's /usage, which runs no model and starts
// no MCP server (plugins/claude.ts usageCommand), in Royal's own work folder:
// when the app starts and every 10 minutes, and taken from the map's and the
// describer's own reads as they come. A check (ROYAL_AI_WORK=off) reads none.
import { every } from './every';
import { runWith } from './ai/describe';
import type { AgentPlugin } from './types';

// Every 30 minutes left the battery behind /usage (12-22 user: 61% shown while
// /usage said 40% used, "한 10분정도로 할까?").
const EVERY = 10 * 60_000;

export interface WeekUsage {
  // How much of the week is used, as the agent says (null: not read yet).
  percent: number | null;
  // When the week starts again.
  resetsAt: string | null;
  // When it was read.
  at: string | null;
}

export class Usage {
  private st: WeekUsage = { percent: null, resetsAt: null, at: null };
  private reading = false;

  constructor(
    private readonly agents: () => AgentPlugin[],
    private readonly workDir: string,
    private readonly emit: (s: WeekUsage) => void,
    private readonly off: boolean,
  ) {}

  state(): WeekUsage {
    return this.st;
  }

  start(): void {
    if (this.off) return;
    void this.read();
    every(EVERY, 'usage', () => this.read());
  }

  // A value the map or the describer read (their week, as they report it).
  fromRun(week: { now: number | null; resetsAt: string | null }): void {
    if (week.now === null || (week.now === this.st.percent && week.resetsAt === this.st.resetsAt)) return;
    this.set(week.now, week.resetsAt);
  }

  private async read(): Promise<void> {
    const agent = this.agents().find((a) => a.usageCommand && a.readUsage);
    if (this.reading || !agent) return;
    this.reading = true;
    try {
      const out = await runWith(await agent.usageCommand!(this.workDir), '', 60_000);
      const u = agent.readUsage!(out.stdout);
      if (u.weekPercent !== null) this.set(u.weekPercent, u.resetsAt);
    } catch {
      // Not read this time: the battery keeps what it shows.
    } finally {
      this.reading = false;
    }
  }

  private set(percent: number, resetsAt: string | null): void {
    this.st = { percent, resetsAt, at: new Date().toISOString() };
    this.emit(this.st);
  }
}
