import * as pty from 'node-pty';
import type { Command } from './types';

type Emit = (event: string, params: unknown) => void;

export class Terminals {
  private readonly map = new Map<string, pty.IPty>();

  constructor(private readonly emit: Emit) {}

  open(id: string, cmd: Command, cols: number, rows: number): void {
    if (this.map.has(id)) throw new Error(`terminal ${id} already exists`);
    const proc = pty.spawn(cmd.file, cmd.args, { name: 'xterm-256color', cols, rows, cwd: cmd.cwd, env: cmd.env });
    this.map.set(id, proc);
    proc.onData((data) => this.emit('terminal.data', { id, data }));
    proc.onExit(({ exitCode, signal }) => {
      this.map.delete(id);
      this.emit('terminal.exit', { id, exitCode, signal: signal ?? null });
    });
  }

  write(id: string, data: string): void {
    this.get(id).write(data);
  }

  resize(id: string, cols: number, rows: number): void {
    this.get(id).resize(cols, rows);
  }

  close(id: string): void {
    this.map.get(id)?.kill();
  }

  closeAll(): void {
    for (const proc of this.map.values()) proc.kill();
    this.map.clear();
  }

  private get(id: string): pty.IPty {
    const proc = this.map.get(id);
    if (!proc) throw new Error(`no terminal ${id}`);
    return proc;
  }
}
