// Which agents are registered (attached), kept in one JSON file so it survives
// a restart. Without a data folder (tests) it stays in memory.
import * as fs from 'node:fs';
import * as path from 'node:path';

interface Entry {
  attachedAt: string;
}

interface Saved {
  version: 1;
  attached: Record<string, Entry>;
}

export class Store {
  private data: Saved;

  constructor(private readonly file: string | null) {
    this.data = this.read();
  }

  private read(): Saved {
    if (this.file) {
      try {
        const d = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Saved;
        if (d && d.version === 1 && d.attached && typeof d.attached === 'object') return d;
      } catch {
        // Missing or unreadable: start empty.
      }
    }
    return { version: 1, attached: {} };
  }

  private write(): void {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  isAttached(id: string): boolean {
    return id in this.data.attached;
  }

  attach(id: string): void {
    if (this.isAttached(id)) return;
    this.data.attached[id] = { attachedAt: new Date().toISOString() };
    this.write();
  }

  detach(id: string): void {
    delete this.data.attached[id];
    this.write();
  }
}
