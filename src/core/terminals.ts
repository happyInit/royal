import * as pty from 'node-pty';
import { commandInFront } from './loginshell';
import type { Command } from './types';

type Emit = (event: string, params: unknown) => void;

interface Open {
  proc: pty.IPty;
  // For a shell tab, the shell's file: what is in front of its terminal tells
  // whether a command runs in it.
  shell: string | null;
}

// A shell tab with a command in front of it, and that command's name.
export interface Busy {
  id: string;
  command: string;
}

export class Terminals {
  private readonly map = new Map<string, Open>();

  constructor(private readonly emit: Emit) {}

  open(id: string, cmd: Command, cols: number, rows: number, shell = false): void {
    if (this.map.has(id)) throw new Error(`terminal ${id} already exists`);
    const proc = pty.spawn(cmd.file, cmd.args, { name: 'xterm-256color', cols, rows, cwd: cmd.cwd, env: cmd.env });
    this.map.set(id, { proc, shell: shell ? cmd.file : null });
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

  // Closing sends a hangup (SIGHUP), as closing a terminal window does; the
  // shell passes it on to the command it runs.
  close(id: string): void {
    this.map.get(id)?.proc.kill();
  }

  closeAll(): void {
    for (const t of this.map.values()) t.proc.kill();
    this.map.clear();
  }

  // Shell tabs with a command in front: one tab's, or all of them. Asked before
  // a tab or the app closes.
  busy(id?: string): Busy[] {
    const out: Busy[] = [];
    for (const [k, t] of this.map) {
      if (!t.shell || (id !== undefined && k !== id)) continue;
      let front = '';
      try {
        front = t.proc.process;
      } catch {
        // The terminal is going away: nothing runs in front of it.
      }
      const command = commandInFront(front, t.shell);
      if (command) out.push({ id: k, command });
    }
    return out;
  }

  private get(id: string): pty.IPty {
    const t = this.map.get(id);
    if (!t) throw new Error(`no terminal ${id}`);
    return t.proc;
  }
}
