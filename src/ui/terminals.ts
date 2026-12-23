// The terminal dock at the bottom: tabs of real terminals (node-pty in the core).
// A tab runs an agent's program (a session, a sign-in) or the person's own shell
// (K-84), where they type commands themselves.
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { TerminalKind } from '../core/types';
import { ask } from './ask';
import { call, onEvent } from './bridge';
import { $, el, errText, load, onDrag, save } from './dom';

interface Tab {
  id: string;
  kind: TerminalKind;
  // A tab kept for one thing (a board's shell): pressing its button again comes back to it.
  key?: string;
  term: Terminal;
  fit: FitAddon;
  pane: HTMLDivElement;
  tab: HTMLDivElement;
  exited: boolean;
  // Called once: with the exit code, or null when the tab closed first or the program never started.
  done?: (code: number | null) => void;
}

const tabs = new Map<string, Tab>();
const keyed = new Map<string, string>();
let active: string | null = null;
let onChange: () => void = () => undefined;

function finish(t: Tab, code: number | null): void {
  const d = t.done;
  t.done = undefined;
  d?.(code);
}

const THEME = { background: '#1d1f23', foreground: '#d7dae0', cursor: '#5b97ff', selectionBackground: '#33507f' };

export function tabCount(): number {
  return tabs.size;
}

function setHeight(px: number): number {
  const h = Math.round(Math.min(Math.max(px, 140), window.innerHeight - 170));
  document.body.style.setProperty('--termh', `${h}px`);
  return h;
}

function fitActive(): void {
  const t = active ? tabs.get(active) : undefined;
  if (t && !t.pane.hidden && !$('termp').hidden) t.fit.fit();
}

export function setDock(on: boolean): void {
  $('termp').hidden = !on;
  $('termbtn').classList.toggle('on', on);
  if (on) requestAnimationFrame(fitActive);
}

export function toggleDock(): void {
  setDock(Boolean($('termp').hidden));
}

function updateEmpty(): void {
  $('tempty').hidden = tabs.size > 0;
  onChange();
}

function activate(id: string): void {
  active = id;
  for (const t of tabs.values()) {
    const on = t.id === id;
    t.pane.hidden = !on;
    t.tab.classList.toggle('on', on);
  }
  const t = tabs.get(id);
  if (t) {
    t.fit.fit();
    t.term.focus();
  }
}

// The person's ✕ (byPerson): a shell tab with a command in front asks first
// (closing it stops the command), and when it was the last tab the terminal
// closes with it (K-87), as VS Code's does ("the default behavior of closing the
// terminal view when the last terminal is closed", code.visualstudio.com/docs/terminal/advanced).
// A tab put back in its place (openShellFor) closes without either.
async function closeTab(id: string, byPerson: boolean): Promise<void> {
  const t = tabs.get(id);
  if (!t) return;
  if (byPerson && t.kind === 'shell' && !t.exited) {
    const busy = await call<{ id: string; command: string }[]>('terminal.busy', { id }).catch(() => []);
    if (busy.length > 0) {
      const yes = await ask('셸에서 명령이 돌고 있습니다', [`도는 명령: ${busy[0]!.command}`, '탭을 닫으면 이 명령도 멈춥니다.'], '닫기', '그대로 두기');
      if (!yes || !tabs.has(id)) return;
    }
  }
  if (!t.exited) void call('terminal.close', { id }).catch(() => undefined);
  finish(t, null);
  t.term.dispose();
  t.pane.remove();
  t.tab.remove();
  tabs.delete(id);
  if (t.key && keyed.get(t.key) === id) keyed.delete(t.key);
  if (active === id) {
    active = null;
    const next = [...tabs.keys()].pop();
    if (next) activate(next);
  }
  updateEmpty();
  if (byPerson && tabs.size === 0) setDock(false);
}

// Opens a tab running the agent's program. Resolves when the program ends,
// with its exit code, or with null when the tab is closed first.
export function openTab(kind: TerminalKind, plugin: string, title: string, cwd: string, login?: string): Promise<number | null> {
  return new Promise((resolve) => start(kind, plugin, title, cwd, resolve, login));
}

// The tab kept for one thing (key), a shell where the sessions run (the core
// picks the work folder): the first press opens it, a press while it runs comes
// back to it, and one after it ended opens a new one in its place.
export function openShellFor(key: string, title: string): void {
  const had = keyed.get(key);
  const t = had ? tabs.get(had) : undefined;
  if (t && !t.exited) {
    setDock(true);
    activate(t.id);
    return;
  }
  if (t) void closeTab(t.id, false);
  void start('shell', '', title, '', () => undefined, undefined, key);
}

async function start(kind: TerminalKind, plugin: string, title: string, cwd: string, done: (code: number | null) => void, login?: string, key?: string): Promise<void> {
  setDock(true);
  const id = crypto.randomUUID();
  if (key) keyed.set(key, id);
  const term = new Terminal({ fontFamily: '"SF Mono", Menlo, monospace', fontSize: 13, cursorBlink: true, scrollback: 5000, theme: THEME });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const pane = el('div', 'tpane');
  $('tpanes').append(pane);
  term.open(pane);

  const tabEl = el('div', 'ttab');
  tabEl.dataset.kind = kind;
  if (key) tabEl.dataset.key = key;
  const x = el('button', 'x', '✕');
  x.title = '닫기';
  x.onclick = (e) => {
    e.stopPropagation();
    void closeTab(id, true);
  };
  tabEl.append(el('span', 't', title), x);
  tabEl.onclick = () => activate(id);
  $('ttabs').append(tabEl);

  const t: Tab = { id, kind, key, term, fit, pane, tab: tabEl, exited: false, done };
  tabs.set(id, t);
  updateEmpty();
  activate(id);

  term.onData((data) => {
    if (!t.exited) void call('terminal.write', { id, data }).catch(() => undefined);
  });
  term.onResize(({ cols, rows }) => {
    if (!t.exited) void call('terminal.resize', { id, cols, rows }).catch(() => undefined);
  });
  try {
    await call('terminal.open', { id, kind, plugin, cwd: cwd || undefined, login, cols: term.cols, rows: term.rows });
  } catch (e) {
    t.exited = true;
    tabEl.classList.add('exited');
    term.write(`\r\n열지 못했습니다: ${errText(e)}\r\n`);
    finish(t, null);
  }
}

export function initTerminals(opts: { onChange: () => void }): void {
  onChange = opts.onChange;
  setHeight(load<number>('royal.termh', Math.round(window.innerHeight * 0.46)));

  let base = 0;
  onDrag($('termrz'), {
    start: () => {
      base = $('termp').getBoundingClientRect().height;
    },
    move: (_dx, dy) => {
      setHeight(base - dy);
      fitActive();
    },
    end: () => save('royal.termh', $('termp').getBoundingClientRect().height),
  });

  let pending = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(pending);
    pending = requestAnimationFrame(fitActive);
  }).observe($('tpanes'));

  onEvent((name, raw) => {
    const p = raw as { id: string; data?: string; exitCode?: number };
    const t = tabs.get(p.id);
    if (!t) return;
    if (name === 'terminal.data' && p.data) t.term.write(p.data);
    if (name === 'terminal.exit') {
      t.exited = true;
      t.tab.classList.add('exited');
      t.term.write(`\r\n\x1b[2m[끝남 · 코드 ${p.exitCode ?? '?'}]\x1b[0m\r\n`);
      finish(t, p.exitCode ?? null);
    }
  });
}
