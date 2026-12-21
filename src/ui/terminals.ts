// The terminal dock at the bottom: tabs of real terminals (node-pty in the core).
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import type { TerminalKind } from '../core/types';
import { call, onEvent } from './bridge';
import { $, el, errText, load, onDrag, save } from './dom';

interface Tab {
  id: string;
  term: Terminal;
  fit: FitAddon;
  pane: HTMLDivElement;
  tab: HTMLDivElement;
  exited: boolean;
  // Called once: with the exit code, or null when the tab closed first or the program never started.
  done?: (code: number | null) => void;
}

const tabs = new Map<string, Tab>();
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

function closeTab(id: string): void {
  const t = tabs.get(id);
  if (!t) return;
  if (!t.exited) void call('terminal.close', { id }).catch(() => undefined);
  finish(t, null);
  t.term.dispose();
  t.pane.remove();
  t.tab.remove();
  tabs.delete(id);
  if (active === id) {
    active = null;
    const next = [...tabs.keys()].pop();
    if (next) activate(next);
  }
  updateEmpty();
}

// Opens a tab running the agent's program. Resolves when the program ends,
// with its exit code, or with null when the tab is closed first.
export function openTab(kind: TerminalKind, plugin: string, title: string, cwd: string, login?: string): Promise<number | null> {
  return new Promise((resolve) => start(kind, plugin, title, cwd, resolve, login));
}

async function start(kind: TerminalKind, plugin: string, title: string, cwd: string, done: (code: number | null) => void, login?: string): Promise<void> {
  setDock(true);
  const id = crypto.randomUUID();
  const term = new Terminal({ fontFamily: '"SF Mono", Menlo, monospace', fontSize: 13, cursorBlink: true, scrollback: 5000, theme: THEME });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const pane = el('div', 'tpane');
  $('tpanes').append(pane);
  term.open(pane);

  const tabEl = el('div', 'ttab');
  const x = el('button', 'x', '✕');
  x.title = '닫기';
  x.onclick = (e) => {
    e.stopPropagation();
    closeTab(id);
  };
  tabEl.append(el('span', 't', title), x);
  tabEl.onclick = () => activate(id);
  $('ttabs').append(tabEl);

  const t: Tab = { id, term, fit, pane, tab: tabEl, exited: false, done };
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
    await call('terminal.open', { id, kind, plugin, cwd, login, cols: term.cols, rows: term.rows });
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
