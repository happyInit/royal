// Iris as a chatbot (12-17 v12 · v13, and J-57 ①: "iris는 이제 챗봇형태로도
// 대화를 할 수 있고"): the floating circle and its chat window. The circle stays
// wherever it is dragged; pressing it opens the window beside it. The window
// moves by its head, resizes from its edges and corners, and has three sizes:
// small, big (a centred window) and full screen. At its top is today's
// briefing, folded to a line; below it, the conversation with Iris (the same
// one as the Iris window's, without its tool rows), her questions, and a line
// to talk to her (talkbox.ts, the same code as her window's box). A number on
// the circle counts what Iris said while the window was closed and nothing
// else of hers was on the screen, and as the app starts, the side tasks that
// still wait for the person's answer.
import { briefEl, loadNews } from './brief';
import { askEl, type Item, putLines, workingEl } from './chatview';
import { $, avatar, el, hm, load, onDrag, save } from './dom';
import { icon } from './icons';
import { irisAnswer, irisAsks, irisBusy, irisItems, irisMainSend, irisMainShown, irisMainStop, onIrisNews } from './irismain';
import { talkBox } from './talkbox';

type Mode = 'small' | 'big' | 'full';
type Sized = 'small' | 'big';
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Line {
  tm: string;
  text: string;
}

const TOP = 47; // the top bar
const FAB = 58;

// Iris's own lines on this screen (a greeting, the day's start), not sent to the agent.
const lines: Line[] = [];
let open = false;
let mode: Mode = 'small';
let unread = 0;
let briefOpen = false;
let drawn = '';
let shown = 0;
// What goes above the lines (the briefing, Iris's own lines) and below them
// (her questions), each kept with what it was drawn from: a reply moves none of it.
let above = { of: '', nodes: [] as HTMLElement[] };
let asked = { of: '', nodes: [] as HTMLElement[] };
const rects: Record<Sized, Rect | null> = {
  small: load<Rect | null>('royal.iris.small', null),
  big: load<Rect | null>('royal.iris.big', null),
};

// The small window opens beside the circle, on the side with room (the mockup's v13);
// the big one in the middle.
function defaultRect(m: Sized): Rect {
  const W = window.innerWidth;
  const H = window.innerHeight;
  if (m === 'big') {
    const w = Math.min(1080, W - 120);
    const h = Math.min(820, H - 90);
    return { x: (W - w) / 2, y: Math.max(TOP, (H - h) / 2), w, h };
  }
  const f = $('fab').getBoundingClientRect();
  const right = f.left + FAB / 2 > W / 2;
  const low = f.top + FAB / 2 > H / 2;
  const w = 360;
  const h = Math.max(320, Math.min(540, low ? f.top - 20 - TOP : H - f.bottom - 20));
  return { x: right ? f.right - w : f.left, y: low ? f.top - 12 - h : f.bottom + 12, w, h };
}

function clamp(r: Rect): Rect {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const w = Math.min(Math.max(r.w, 300), W - 16);
  const h = Math.min(Math.max(r.h, 320), H - TOP - 8);
  return {
    w: Math.round(w),
    h: Math.round(h),
    x: Math.round(Math.min(Math.max(r.x, 8), W - w - 8)),
    y: Math.round(Math.min(Math.max(r.y, TOP), H - h - 4)),
  };
}

function rectFor(m: Sized): Rect {
  return clamp(rects[m] ?? defaultRect(m));
}

function renderBadge(): void {
  const b = $('fabbadge');
  b.hidden = unread === 0;
  b.textContent = unread > 9 ? '9+' : String(unread);
}

function renderHeaderButtons(): void {
  const box = $('chat-hb');
  box.replaceChildren();
  const btn = (id: string, label: string, title: string, run: () => void): void => {
    const b = el('button', 'x', label);
    b.id = id;
    b.title = title;
    b.onclick = run;
    box.append(b);
  };
  if (mode === 'small') btn('cw-big', '키우기', '조금 큰 창으로', () => setMode('big'));
  if (mode === 'big') {
    btn('cw-full', '전체화면', '화면 가득', () => setMode('full'));
    btn('cw-small', '줄이기', '작은 대화창으로', () => setMode('small'));
  }
  if (mode === 'full') btn('cw-window', '창으로', '조금 큰 창으로 (Esc)', () => setMode('big'));
  btn('cw-close', '✕', '닫기 (Esc)', () => setOpen(false));
}

function apply(): void {
  const w = $('chatw');
  w.hidden = !open;
  const fab = $('fab');
  fab.classList.toggle('open', open);
  // A big or full window has the circle's place; it comes back when the window is small or closed.
  fab.classList.toggle('away', open && mode !== 'small');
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

// ---- What the window shows

// Tool rows and thinking stay in the Iris window; here the words only.
const shows = (it: Item): boolean => it.kind !== 'tool' && it.kind !== 'thinking';

function lineEl(l: Line): HTMLElement {
  const d = el('div', 'msg');
  const mb = el('div', 'mb');
  mb.append(el('div', 'tm', `Iris · ${l.tm}`), el('div', undefined, l.text));
  d.append(avatar('iris-icon.svg', 20), mb);
  return d;
}

function toggleBrief(): void {
  briefOpen = !briefOpen;
  $('cw-brief').textContent = briefOpen ? '브리핑 접기' : '오늘 브리핑 펼치기';
  drawn = '';
  renderChat();
  if (briefOpen) $('msgs').scrollTop = 0;
}

export function renderChat(): void {
  if (!open) return;
  // 멈춤 while Iris answers, as in the Iris window (12-23 the person: 중간에 멈출 방법이 있어야).
  $('cw-stop').hidden = !irisBusy();
  const items = irisItems().filter(shows);
  const asks = irisAsks();
  const last = items[items.length - 1];
  const working = irisBusy() && !asks.length && !(last?.kind === 'text' && last.live);
  const brief = briefEl('side', briefOpen, toggleBrief);
  const head = JSON.stringify([brief.textContent, lines]);
  if (head !== above.of) above = { of: head, nodes: [brief, ...lines.map(lineEl)] };
  const ids = JSON.stringify(asks.map((a) => a.id));
  if (ids !== asked.of) asked = { of: ids, nodes: asks.map((a) => askEl(a, (id, allow, ans) => void irisAnswer(id, allow, ans), 'Iris가', 'cw')) };
  const key = JSON.stringify([head, ids, working]);
  const again = key !== drawn;
  const box = $('msgs');
  const count = lines.length + items.length + asks.length;
  // Where the person is, looked at only when something is drawn (asking the page for it lays it out).
  let follow = false;
  let top = 0;
  const before = (): HTMLElement[] => {
    top = box.scrollTop;
    follow = count > shown && box.scrollHeight - top - box.clientHeight < 40;
    return above.nodes;
  };
  // The seconds of a think go on across a redraw.
  const since = box.querySelector<HTMLElement>('.imwork')?.dataset.since;
  const after = (): HTMLElement[] => {
    if (!working) return asked.nodes;
    const w = workingEl();
    if (since) w.dataset.since = since;
    return [...asked.nodes, w];
  };
  if (!putLines(box, items, { again, before, after })) return;
  drawn = key;
  if (follow) box.scrollTop = box.scrollHeight;
  else if (again) box.scrollTop = top;
  shown = count;
}

export function refreshBrief(): void {
  renderChat();
}

function setMode(m: Mode): void {
  mode = m;
  apply();
}

export function setOpen(on: boolean): void {
  open = on;
  if (open) {
    unread = 0;
    renderBadge();
    void loadNews();
    drawn = '';
  }
  apply();
  if (!open) return;
  renderChat();
  const box = $('msgs');
  box.scrollTop = briefOpen ? 0 : box.scrollHeight;
  setTimeout(() => $<HTMLInputElement>('irisin').focus(), 0);
}

export function toggleIris(): void {
  setOpen(!open);
}

export function isOpen(): boolean {
  return open;
}

// A line of Iris's own on this screen (the greeting, the day's start).
export function irisSay(text: string): void {
  lines.push({ tm: hm(), text });
  if (open) renderChat();
  else {
    unread++;
    renderBadge();
  }
}

// What waits for the person as the app starts counts on the circle, as it did when it came.
export function irisWaits(n: number): void {
  if (open) return;
  unread += n;
  renderBadge();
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
      // The small window opens beside the circle again.
      rects.small = null;
      save('royal.iris.small', null);
      if (open && mode === 'small') apply();
      suppressClick = true;
    },
  });
  fab.addEventListener('click', () => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    toggleIris();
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
    h.dataset.rz = dir;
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
          const nw = Math.max(300, rw - dx);
          x += rw - nw;
          rw = nw;
        }
        if (dir.includes('n')) {
          const nh = Math.max(320, rh - dy);
          y += rh - nh;
          rh = nh;
        }
        rects[mode] = clamp({ x, y, w: rw, h: rh });
        apply();
      },
      end: () => {
        if (mode !== 'full') save(`royal.iris.${mode}`, rects[mode]);
      },
    });
  }
  talkBox({ win: w, input: $<HTMLInputElement>('irisin'), plus: $('cw-plus'), thumbs: $('cw-att'), msgs: $('msgs') }, irisBusy, irisMainSend);
  $('cw-brief').onclick = toggleBrief;
  // ■ before the word (J-94), as on the cards and in the Iris window.
  $('cw-stop').replaceChildren(icon('stop'), '멈춤');
  $('cw-stop').onclick = () => void irisMainStop();
  window.addEventListener('resize', () => {
    if (open) apply();
  });
}

export function initIris(): void {
  initFab();
  initWindow();
  // What Iris says while the window is closed and her other window is out of sight: a number on the circle.
  onIrisNews(() => {
    if (open) renderChat();
    else if (!irisMainShown()) {
      unread++;
      renderBadge();
    }
  });
  apply();
}
