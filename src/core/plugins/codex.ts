// Codex CLI (OpenAI). Same shape as Claude Code.
import * as os from 'node:os';
import { userEnv } from '../env';
import type { AgentPlugin, AuthStatus, Command, SessionOptions } from '../types';
import { CliAgent, installScript, run, usualPlaces, type Candidate } from './common';

const BIN = process.platform === 'win32' ? 'codex.exe' : 'codex';

export class CodexPlugin extends CliAgent implements AgentPlugin {
  readonly id = 'codex';
  readonly name = 'Codex';
  readonly publisher = 'OpenAI';

  protected async places(env: Record<string, string>): Promise<Candidate[]> {
    return usualPlaces(BIN, env);
  }

  // The install script from the Codex README (github.com/openai/codex). It puts
  // codex at ~/.local/bin/codex. Without CODEX_NON_INTERACTIVE it asks at the
  // end whether to start Codex, which would hold the terminal open.
  installCommand(): Promise<Command> {
    return installScript('curl -fsSL https://chatgpt.com/codex/install.sh | CODEX_NON_INTERACTIVE=1 sh');
  }

  async authStatus(): Promise<AuthStatus> {
    const checkedAt = new Date().toISOString();
    let file: string;
    try {
      file = (await this.current()).path;
    } catch (e) {
      return { state: 'unknown', detail: (e as Error).message, checkedAt };
    }
    // `codex login status` ends with 0 when signed in and 1 when not, and
    // writes one line to stderr. Only the sign-in method is kept; the rest of
    // the line (for an API key, part of the key) is dropped here.
    const r = await run(file, ['login', 'status'], await userEnv(), 15_000);
    const out = `${r.stdout}\n${r.stderr}`;
    if (r.code === 0) {
      const method = /ChatGPT/.test(out) ? 'ChatGPT' : /API key/i.test(out) ? 'API key' : undefined;
      return { state: 'loggedIn', method, checkedAt };
    }
    if (/Not logged in/i.test(out)) return { state: 'loggedOut', checkedAt };
    return { state: 'unknown', detail: `login status gave no state (exit ${String(r.code)})`, checkedAt };
  }

  // Opens Codex's own sign-in (a browser window). Royal never sees the credentials.
  async loginCommand(): Promise<Command> {
    const inst = await this.current();
    return { file: inst.path, args: ['login'], cwd: os.homedir(), env: await userEnv() };
  }

  async sessionCommand(opts: SessionOptions): Promise<Command> {
    // Codex has no flag for a list of built-in tools. Refuse rather than start
    // a session with more tools than asked for.
    if (opts.tools) throw new Error('Codex cannot limit its built-in tools yet');
    const inst = await this.current();
    return { file: inst.path, args: [], cwd: opts.cwd, env: await userEnv() };
  }
}
