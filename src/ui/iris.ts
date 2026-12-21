// Iris: the floating circle and its chat window. Step 1 is the shell only:
// messages stay on screen and Iris answers with a fixed note until step 2
// connects it to an agent.
import { $, avatar, el, hm, load, onDrag, save } from './dom';
import { changed } from './state';

type Mode = 'small' | 'big' | 'full';
type Sized = 'small' | 'big';
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Msg {
  me: boolean;
  tm: string;
  text: string;
}

const TOP = 47; // top bar
const BOTTOM = 0; // nothing below the window content
// Iris cannot answer yet (step 2 connects her to the agent).
const SHELL_NOTE = '잘 받았습니다. 바로 답해 드리는 기능은 곧 열립니다.';

const msgs: Msg[] = [];
let open = false;
let mode: Mode = 'small';
let unread = 0;
let summary: () => (string | Node)[] = () => [];
const rects: Record<Sized, Rect | null> = {
  small: load<Rect | null>('royal.iris.small', null),
  big: load<Rect | null>('royal.iris.big', null),
};

function defaultRect(m: Sized): Rect {
  const W = window.innerWidth;
  const H = window.innerHeight;
  if (m === 'small') {
    const h = Math.min(520, H - 190);
    return { x: W - 360 - 22, y: H - h - 112, w: 360, h };
  }
  return { x: 100, y: TOP + 2, w: Math.max(480, W - 200), h: Math.max(360, H - TOP - BOTTOM - 20) };
}

function clamp(r: Rect): Rect {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const w = Math.min(Math.max(r.w, 300), W - 16);
  const h = Math.min(Math.max(r.h, 320), H - TOP - BOTTOM - 8);
  return {
    w,
    h,
    x: Math.min(Math.max(r.x, 8), W - w - 8),
    y: Math.min(Math.max(r.y, TOP), H - BOTTOM - h),
  };
}

function rectFor(m: Sized): Rect {
  const r = clamp(rects[m] ?? defaultRect(m));
  rects[m] = r;
  return r;
}

function renderBadge(): void {
  const b = $('fabbadge');
  b.hidden = unread === 0;
  b.textContent = String(unread);
}

function renderHeaderButtons(): void {
  const box = $('chat-hb');
  box.replaceChildren();
  const btn = (label: string, title: string, run: () => void): void => {
    const b = el('button', 'x', label);
    b.title = title;
    b.onclick = run;
    box.append(b);
  };
  if (mode === 'small') btn('키우기', '조금 큰 창으로', () => setMode('big'));
  if (mode === 'big') {
    btn('전체화면', '화면 가득', () => setMode('full'));
    btn('줄이기', '작은 대화창으로', () => setMode('small'));
  }
  if (mode === 'full') btn('창으로', '조금 큰 창으로 (Esc)', () => setMode('big'));
  btn('✕', '닫기 (Esc)', () => setOpen(false));
}

function apply(): void {
  const w = $('chatw');
  // The small shell window is retired: the floating circle opens the Iris
  // window itself over an open board (app.ts), connected to the agent.
  w.hidden = true;
  $('fab').classList.toggle('open', open);
  w.classList.toggle('wbig', mode === 'big');
  w.classList.toggle('wfull', mode === 'full');
  if (mode === 'full') {
    w.style.left = w.style.top = w.style.width = w.style.height = '';
  } else {
    const r = rectFor(mode);
    w.style.left = `${r.x}px`;
    w.style.top = `${r.y}px`;
    w.style.width = `${r.w}px`;
    w.style.height = `${r.h}px`;
  }
  renderHeaderButtons();
}

function briefCard(): HTMLElement {
  const card = el('div', 'bmsg bf');
  const head = el('div', 'cs head');
  const row = el('div', 'bf-h');
  const text = el('div');
  text.style.flex = '1';
  text.style.minWidth = '0';
  const when = new Date().toLocaleDateString('ko-KR', { month: '2-digit', day: '2-digit', weekday: 'short' });
  text.append(el('div', 'tt', '오늘 브리핑'), el('div', 'sub', `${when} ${hm()}`));
  row.append(avatar('iris-icon.svg', 26), text);
  head.append(row);
  const line = el('div', 'cs');
  line.append(...summary());
  card.append(head, line);
  return card;
}

function renderMsgs(): void {
  const box = $('msgs');
  box.replaceChildren(briefCard());
  for (const m of msgs) {
    if (m.me) {
      const d = el('div', 'msg me');
      d.append(el('div', 'tm', `나 · ${m.tm}`), el('div', undefined, m.text));
      box.append(d);
    } else {
      const d = el('div', 'msg');
      const mb = el('div', 'mb');
      mb.append(el('div', 'tm', `Iris · ${m.tm}`), el('div', undefined, m.text));
      d.append(avatar('iris-icon.svg', 20), mb);
      box.append(d);
    }
  }
  box.scrollTop = box.scrollHeight;
}

export function refreshBrief(): void {
  if (open) renderMsgs();
}

function setMode(m: Mode): void {
  mode = m;
  apply();
}

// Whether Iris floats over the open board (the circle was pressed).
export function irisFloating(): boolean {
  return open;
}

export function setOpen(on: boolean): void {
  open = on;
  if (open) {
    unread = 0;
    renderBadge();
  }
  apply();
  changed();
  if (open) setTimeout(() => $<HTMLTextAreaElement>('im-in').focus(), 0);
}

export function isOpen(): boolean {
  return open;
}

function send(text: string): void {
  const t = text.trim();
  if (!t) return;
  msgs.push({ me: true, tm: hm(), text: t });
  msgs.push({ me: false, tm: hm(), text: SHELL_NOTE });
  renderMsgs();
}

// New work goes to Iris first (PLAN 4). In step 1 it only lands in the chat.
export function irisTakeTask(text: string): void {
  if (!open) setOpen(true);
  send(text);
}

export function irisSay(text: string): void {
  msgs.push({ me: false, tm: hm(), text });
  if (open) renderMsgs();
  else {
    unread++;
    renderBadge();
  }
}

// Esc: full screen goes back to a window, an open window closes.
export function irisEsc(): boolean {
  if (!open) return false;
  if (mode === 'full') setMode('big');
  else setOpen(false);
  return true;
}

function initFab(): void {
  const fab = $('fab');
  let base = { x: 0, y: 0 };
  let suppressClick = false;
  const place = (p: { x: number; y: number } | null): void => {
    if (!p) {
      fab.style.left = fab.style.top = '';
      fab.style.right = '22px';
      fab.style.bottom = '40px';
      return;
    }
    const x = Math.min(Math.max(p.x, 6), window.innerWidth - 64);
    const y = Math.min(Math.max(p.y, TOP), window.innerHeight - 64);
    fab.style.right = fab.style.bottom = '';
    fab.style.left = `${x}px`;
    fab.style.top = `${y}px`;
  };
  place(load<{ x: number; y: number } | null>('royal.fab', null));
  onDrag(fab, {
    start: () => {
      const r = fab.getBoundingClientRect();
      base = { x: r.left, y: r.top };
    },
    move: (dx, dy) => {
      fab.classList.add('drag');
      place({ x: base.x + dx, y: base.y + dy });
    },
    end: (moved) => {
      fab.classList.remove('drag');
      if (!moved) return;
      const r = fab.getBoundingClientRect();
      save('royal.fab', { x: r.left, y: r.top });
      suppressClick = true;
    },
  });
  fab.addEventListener('click', () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    // Over a board the circle opens Iris on top; on the first screen Iris is there already.
    if (document.body.classList.contains('board-open')) setOpen(!open);
    else $<HTMLTextAreaElement>('im-in').focus();
  });
}

function initWindow(): void {
  const w = $('chatw');
  let base: Rect = { x: 0, y: 0, w: 0, h: 0 };
  onDrag($('chat-hd'), {
    start: (e) => {
      if (mode === 'full' || (e.target as HTMLElement).closest('button')) return false;
      base = { ...rectFor(mode) };
    },
    move: (dx, dy) => {
      if (mode === 'full') return;
      rects[mode] = clamp({ ...base, x: base.x + dx, y: base.y + dy });
      apply();
    },
    end: () => {
      if (mode !== 'full') save(`royal.iris.${mode}`, rects[mode]);
    },
  });
  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const h = el('div', `rz ${dir}`);
    w.append(h);
    onDrag(h, {
      start: () => {
        if (mode === 'full') return false;
        base = { ...rectFor(mode) };
      },
      move: (dx, dy) => {
        if (mode === 'full') return;
        let { x, y, w: rw, h: rh } = base;
        if (dir.includes('e')) rw += dx;
        if (dir.includes('s')) rh += dy;
        if (dir.includes('w')) {
          x += dx;
          rw -= dx;
        }
        if (dir.includes('n')) {
          y += dy;
          rh -= dy;
        }
        rects[mode] = clamp({ x, y, w: rw, h: rh });
        apply();
      },
      end: () => {
        if (mode !== 'full') save(`royal.iris.${mode}`, rects[mode]);
      },
    });
  }
  const input = $<HTMLInputElement>('irisin');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) {
      send(input.value);
      input.value = '';
    }
  });
  window.addEventListener('resize', () => {
    if (open) apply();
  });
}

export function initIris(opts: { summary: () => (string | Node)[] }): void {
  summary = opts.summary;
  initFab();
  initWindow();
  apply();
}
