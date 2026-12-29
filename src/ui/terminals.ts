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
  // A tab opened out of sight (openAside) is drawn once it is shown.
  drawn: boolean;
  // The person looked at it: it is theirs to close.
  looked: boolean;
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
  if (!on) {
    brought.clear();
    broughtDock = false;
    $('termp').classList.remove('over');
  }
  $('termbtn').classList.toggle('on', on);
  if (on) requestAnimationFrame(fitActive);
}

export function toggleDock(): void {
  setDock(Boolean($('termp').hidden));
}

// The tabs that came up over what was there (showTab), and whether the terminal
// itself came up for them: it goes when the last of them does.
const brought = new Set<string>();
let broughtDock = false;

function updateEmpty(): void {
  $('tempty').hidden = tabs.size > 0;
  onChange();
}

function activate(id: string, focus = true): void {
  active = id;
  for (const t of tabs.values()) {
    const on = t.id === id;
    t.pane.hidden = !on;
    t.tab.classList.toggle('on', on);
  }
  const t = tabs.get(id);
  if (!t) return;
  t.tab.classList.remove('calls');
  if (!t.drawn) {
    t.drawn = true;
    t.term.open(t.pane);
  }
  t.fit.fit();
  if (focus) t.term.focus();
}

// The person's ✕ (byPerson): a shell tab with a command in front asks first
// (closing it stops the command), and when it was the last tab the terminal
// closes with it (K-87), as VS Code's does ("the default behavior of closing the
// terminal view when the last terminal is closed", code.visualstudio.com/docs/terminal/advanced).
// A tab put back in its place (openShellFor) closes without either.
export async function closeTab(id: string, byPerson: boolean): Promise<void> {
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
  const last = brought.delete(id) && brought.size === 0;
  if (active === id) {
    active = null;
    // Another that came up is next; one that goes by itself leaves the keys where they are.
    const next = [...brought].pop() ?? [...tabs.keys()].pop();
    if (next) activate(next, byPerson);
  }
  updateEmpty();
  if (last) $('termp').classList.remove('over');
  if ((last && broughtDock && !byPerson) || (byPerson && tabs.size === 0)) setDock(false);
}

// Opens a tab running the agent's program. Resolves when the program ends,
// with its exit code, or with null when the tab is closed first.
export function openTab(kind: TerminalKind, plugin: string, title: string, cwd: string, login?: string): Promise<number | null> {
  return new Promise((resolve) => make(kind, plugin, title, cwd, resolve, login));
}

// A tab out of sight (a sign-in, signin.ts): in the tab bar, but nothing comes
// up and the keys stay where they are. done: as openTab's.
export function openAside(kind: TerminalKind, plugin: string, title: string, cwd: string, login?: string): { id: string; done: Promise<number | null> } {
  let id = '';
  const done = new Promise<number | null>((resolve) => (id = make(kind, plugin, title, cwd, resolve, login, undefined, true)));
  return { id, done };
}

// Brings a tab up, over the day's greeting too. byPerson: they asked to see it;
// else the keys stay where they are, as they may be writing. Typing in another
// tab, they keep it, and this one's name in the bar calls: put out of sight,
// their tab would lose the keys to the page, where a digit answers a board.
export function showTab(id: string, byPerson: boolean): void {
  const t = tabs.get(id);
  if (!t) return;
  if (byPerson) t.looked = true;
  const down = Boolean($('termp').hidden);
  const typing = !down && $('tpanes').contains(document.activeElement);
  setDock(true);
  if (down) broughtDock = !byPerson;
  brought.add(id);
  $('termp').classList.add('over');
  if (byPerson || !typing || active === id) activate(id, byPerson);
  else t.tab.classList.add('calls');
}

export const tabOpen = (id: string): boolean => tabs.has(id);
export const lookedAt = (id: string): boolean => !!tabs.get(id)?.looked;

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
  make('shell', '', title, '', () => undefined, undefined, key);
}

function make(kind: TerminalKind, plugin: string, title: string, cwd: string, done: (code: number | null) => void, login?: string, key?: string, aside = false): string {
  if (!aside) setDock(true);
  const id = crypto.randomUUID();
  if (key) keyed.set(key, id);
  const term = new Terminal({ fontFamily: '"SF Mono", Menlo, monospace', fontSize: 13, cursorBlink: true, scrollback: 5000, theme: THEME });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const pane = el('div', 'tpane');
  pane.hidden = true;
  $('tpanes').append(pane);
  // The person comes to it by themselves.
  if (aside) pane.addEventListener('mousedown', () => (t.looked = true));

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
  tabEl.onclick = () => {
    t.looked = true;
    activate(id);
  };
  $('ttabs').append(tabEl);

  const t: Tab = { id, kind, key, term, fit, pane, tab: tabEl, exited: false, drawn: false, looked: false, done };
  tabs.set(id, t);
  updateEmpty();
  if (!aside) activate(id);

  term.onData((data) => {
    if (!t.exited) void call('terminal.write', { id, data }).catch(() => undefined);
  });
  term.onResize(({ cols, rows }) => {
    if (!t.exited) void call('terminal.resize', { id, cols, rows }).catch(() => undefined);
  });
  call('terminal.open', { id, kind, plugin, cwd: cwd || undefined, login, cols: term.cols, rows: term.rows }).catch((e: unknown) => {
    t.exited = true;
    tabEl.classList.add('exited');
    term.write(`\r\n열지 못했습니다: ${errText(e)}\r\n`);
    finish(t, null);
  });
  return id;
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
