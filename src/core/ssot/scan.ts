// Reading what was chosen, all together: the repo folders chosen on their own,
// the repos under the chosen GitHub accounts and organizations, and the AWS
// accounts chosen with a role (list calls only). Three at a time; a place in
// the SSOT already is left as it is. The program reads them, so no AI is used here.
import type { Catalog } from './catalog';

export interface ScanTarget {
  // The source part that reads it: a folder on this computer, a repo address, or an AWS account.
  kind: 'repo' | 'remote' | 'aws';
  name: string;
  address: string;
  // Where it comes from: '레포 폴더' or a GitHub account or organization.
  group: string;
}

export interface ScanPlan {
  targets: ScanTarget[];
  // The chosen GitHub accounts and organizations, with their counts.
  owners: { login: string; read: number; off: number; added: number; size: number; error?: string }[];
  // Chosen things this step does not read, and why.
  later: { kind: string; n: number; why: string }[];
}

export interface ScanProgress {
  running: boolean;
  total: number;
  done: number;
  added: number;
  // In the SSOT already (for example the same repo as a folder).
  already: number;
  failed: { name: string; reason: string }[];
  reading: string[];
  // Started by the refresh button's step (J-75), not by the first build: its
  // end is that step's (nothing follows by itself, no 'SSOT 구성' notice).
  byRefresh?: boolean;
  startedAt?: string;
  endedAt?: string;
}

const AT_ONCE = 3;

export class Scanner {
  private progress: ScanProgress = { running: false, total: 0, done: 0, added: 0, already: 0, failed: [], reading: [] };
  // The reading going now, to wait for (the refresh button's step, J-75).
  private working: Promise<void> | null = null;

  constructor(
    private readonly catalog: Catalog,
    private readonly plan: () => Promise<ScanPlan>,
    private readonly emit: (p: ScanProgress) => void,
  ) {}

  state(): ScanProgress {
    return this.progress;
  }

  // Starts reading what the plan holds now and returns at once; progress goes
  // out as events. Once stop() says so, no target is begun.
  async start(stop: () => boolean = () => false, byRefresh = false): Promise<ScanProgress> {
    if (this.progress.running) return this.progress;
    const { targets } = await this.plan();
    this.progress = { running: true, total: targets.length, done: 0, added: 0, already: 0, failed: [], reading: [], ...(byRefresh ? { byRefresh } : {}), startedAt: new Date().toISOString() };
    this.emit(this.progress);
    this.working = this.run(targets, stop).finally(() => {
      this.working = null;
    });
    return this.progress;
  }

  // Reads what the plan holds now and waits until it ends (the refresh
  // button's step: the repos new under the chosen accounts).
  async read(stop: () => boolean = () => false, byRefresh = false): Promise<ScanProgress> {
    await this.start(stop, byRefresh);
    await this.working;
    return this.progress;
  }

  private async run(targets: ScanTarget[], stop: () => boolean): Promise<void> {
    const p = this.progress;
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < targets.length && !stop()) {
        const t = targets[next++]!;
        p.reading.push(t.name);
        this.emit(p);
        try {
          await this.catalog.add(t.kind, t.address);
          p.added++;
        } catch (e) {
          const m = (e as Error).message;
          if (m.startsWith('already registered')) p.already++;
          else p.failed.push({ name: t.name, reason: m });
        } finally {
          p.reading.splice(p.reading.indexOf(t.name), 1);
          p.done++;
          this.emit(p);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, targets.length) }, worker));
    p.running = false;
    p.endedAt = new Date().toISOString();
    this.emit(p);
  }
}
