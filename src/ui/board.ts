// Boards (판, step 2) on the screen: the lists on the left (내 차례 · 진행 중 ·
// 미룸 · 오늘 끝남 · 접음) and the open board's card in the middle, with its
// stage bar, its conversation, and the buttons the person answers with
// (Call · Raise · Check · Fold). With no board open, the middle is Iris.
import type { Board, BoardView } from '../core/boards/boards';
import type { ChatEvent } from '../core/types';
import { call, onEvent } from './bridge';
import { applyEvent, askEl, type Item, itemEl, itemsFromLog, quietWork, workingEl } from './chatview';
import { $, el, errText } from './dom';
import { changed } from './state';
import { toast } from './toasts';

const STAGES = ['Preflop', 'Flop', 'Turn', 'River', 'Showdown'];
const STATE_TEXT: Record<Board['state'], string> = { going: '진행 중', mine: '내 차례', later: '미룸', done: '끝남', folded: '접음' };

let boards: Board[] = [];
let openId: number | null = null;
let view: BoardView | null = null;
let items: Item[] = [];
const unfolded = new Set<string>();
let stick = true;
let drawn = '';

export function openBoardId(): number | null {
  return openId;
}

// A new board for the request typed in '새 작업'; its card opens.
export async function openNewBoard(task: string): Promise<void> {
  try {
    const b = await call<Board>('boards.open', { task });
    await showBoard(b.id);
  } catch (e) {
    toast('판', errText(e) === 'no work folder' ? 'Iris 창에서 작업 폴더를 먼저 정해 주세요.' : errText(e), 'red');
  }
}

export async function showBoard(id: number | null): Promise<void> {
  openId = id;
  view = null;
  items = [];
  stick = true;
  if (id !== null) await loadView();
  await loadList();
  changed();
}

async function loadList(): Promise<void> {
  try {
    boards = await call<Board[]>('boards.list');
  } catch {
    // The core is not up yet; the next event brings the list.
  }
}

async function loadView(): Promise<void> {
  if (openId === null) return;
  try {
    view = await call<BoardView>('boards.view', { id: openId });
    items = view.log.length ? itemsFromLog(view.log) : fromRecords(view);
  } catch {
    view = null;
  }
}

// After a restart the conversation on screen is gone (it stays on this
// computer only while the app runs); the board's record stands in for it.
function fromRecords(v: BoardView): Item[] {
  return v.records.map((r): Item => (r.kind === 'report' ? { kind: 'text', text: r.text } : { kind: 'me', text: r.text, images: 0 }));
}

const today = (iso: string | null): boolean => !!iso && new Date(iso).toDateString() === new Date().toDateString();

// ---- The lists on the left

function row(b: Board): HTMLButtonElement {
  const r = el('button', `bdrow${b.id === openId ? ' on' : ''}`);
  r.id = `board-${b.id}`;
  r.append(el('span', 'bdrt', b.title), el('span', 'bdrs', [b.stage, b.importance].filter(Boolean).join(' · ') || STATE_TEXT[b.state]));
  r.onclick = () => void showBoard(b.id === openId ? null : b.id);
  return r;
}

function group(box: HTMLElement, key: string, label: string, list: Board[], open: boolean): void {
  const head = el('div', `gl${open ? '' : ' tog'}`);
  head.append(el('span', undefined, `${label} ${list.length}${open ? '' : unfolded.has(key) ? ' ▾' : ' ▸'}`));
  if (!open) {
    head.onclick = () => {
      if (unfolded.has(key)) unfolded.delete(key);
      else unfolded.add(key);
      drawn = '';
      changed();
    };
  }
  box.append(head);
  if (open || unfolded.has(key)) for (const b of list) box.append(row(b));
}

function renderList(): void {
  const box = $('boards-side');
  box.replaceChildren();
  const mine = boards.filter((b) => b.state === 'mine' || b.asks.length > 0);
  group(box, 'mine', '내 차례', mine, true);
  if (!mine.length) box.append(el('div', 'emptyl', '지금 내 차례인 판이 없습니다.'));
  group(box, 'going', '진행 중', boards.filter((b) => b.state === 'going' && !b.asks.length), false);
  group(box, 'later', '미룸', boards.filter((b) => b.state === 'later'), false);
  group(box, 'done', '오늘 끝남', boards.filter((b) => b.state === 'done' && today(b.endedAt)), false);
  group(box, 'folded', '접음', boards.filter((b) => b.state === 'folded'), false);
}

// ---- The card

function stagesEl(stage: string | null): HTMLDivElement {
  const bar = el('div', 'bdstages');
  const at = stage ? STAGES.indexOf(stage) : -1;
  STAGES.forEach((s, i) => {
    const step = el('div', `bdst${i < at ? ' past' : i === at ? ' now' : ''}`, s);
    // One colour that deepens as the board goes (PLAN 8).
    if (i <= at) step.style.setProperty('--depth', String(0.35 + (0.65 * i) / (STAGES.length - 1)));
    bar.append(step);
  });
  return bar;
}

async function press(button: 'call' | 'check' | 'fold'): Promise<void> {
  if (openId === null) return;
  try {
    await call('boards.press', { id: openId, button });
  } catch (e) {
    toast('판', errText(e), 'red');
  }
  await loadView();
  await loadList();
  changed();
}

async function raise(): Promise<void> {
  const input = $<HTMLTextAreaElement>('bd-in');
  const text = input.value.trim();
  if (openId === null || !text) return;
  try {
    await call('boards.raise', { id: openId, text });
    input.value = '';
    stick = true;
  } catch (e) {
    toast('판', errText(e), 'red');
  }
  await loadView();
  await loadList();
  changed();
}

async function stop(): Promise<void> {
  if (openId === null) return;
  await call('boards.stop', { id: openId }).catch((e: unknown) => toast('판', errText(e), 'red'));
  await loadView();
  changed();
}

async function answer(askId: number, allow: boolean, answers?: Record<string, string>): Promise<void> {
  if (openId === null) return;
  try {
    await call('boards.answer', { id: openId, ask: askId, allow, answers });
  } catch (e) {
    toast('판', errText(e), 'red');
  }
  await loadView();
  changed();
}

function renderCard(): void {
  const v = view;
  if (!v) return;
  $('bd-title').textContent = v.title;
  $('bd-state').textContent = STATE_TEXT[v.state];
  $('bd-imp').textContent = v.importance ?? '';
  $('bd-imp').hidden = !v.importance;
  $('bd-stages').replaceChildren(stagesEl(v.stage));
  const msgs = $('bd-msgs');
  msgs.replaceChildren(...items.map(itemEl), ...(quietWork(items, v.state === 'going', v.asks.length) ? [workingEl()] : []));
  if (stick) msgs.scrollTop = msgs.scrollHeight;
  $('bd-asks').replaceChildren(...v.asks.map((a) => askEl(a, (id, allow, ans) => void answer(id, allow, ans), `판 ${v.id}`, 'bd')));
  const ended = v.state === 'done' || v.state === 'folded';
  const going = v.state === 'going';
  $('bd-box').hidden = ended;
  $('bd-ended').hidden = !ended;
  $('bd-ended').textContent = ended ? `${STATE_TEXT[v.state]} 판입니다. 기록은 남아 있습니다.` : '';
  const btn = (id: string, on: boolean): void => {
    $<HTMLButtonElement>(id).disabled = !on;
  };
  const call_ = $<HTMLButtonElement>('bd-call');
  call_.textContent = going ? '멈춤' : v.stage === 'Showdown' ? 'Call · 끝내기' : 'Call';
  call_.classList.toggle('stop', going);
  btn('bd-call', true);
  btn('bd-raise', !going);
  btn('bd-check', v.state === 'mine');
  btn('bd-fold', !going);
}

export function renderBoards(): void {
  const key = JSON.stringify([boards, openId, view && { ...view, log: view.log.length }, items.length, [...unfolded]]);
  if (key === drawn) return;
  drawn = key;
  renderList();
  renderCard();
}

export function initBoards(): void {
  $('bd-close').onclick = () => void showBoard(null);
  $('bd-call').onclick = () => {
    if (view?.state === 'going') void stop();
    else void press('call');
  };
  $('bd-raise').onclick = () => void raise();
  $('bd-check').onclick = () => void press('check');
  $('bd-fold').onclick = () => void press('fold');
  const input = $<HTMLTextAreaElement>('bd-in');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void raise();
    }
  });
  const msgs = $('bd-msgs');
  msgs.addEventListener('scroll', () => {
    stick = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 40;
  });
  // A board's news on Iris's screen: 열기 shows that board.
  window.addEventListener('royal:open-board', (e) => void showBoard(Number((e as CustomEvent<number>).detail)));
  onEvent((name, params) => {
    if (name === 'board.opened') {
      // Iris opened a board for a request typed on the home screen: its card
      // comes up there. Over another board, Iris's line says so instead.
      const p = params as { id: number; by: string };
      if (p.by === 'iris' && openId === null && !$('iris-main').hidden) void showBoard(p.id);
      else void loadList().then(() => changed());
      return;
    }
    if (name === 'board.event') {
      const p = params as { id: number; ev: ChatEvent };
      if (p.id === openId && p.ev.type !== 'tools') {
        applyEvent(items, p.ev);
        drawn = '';
        changed();
      }
    } else if (name === 'board.changed' || name === 'board.ask') {
      const p = params as { id: number };
      void (async () => {
        if (p.id === openId) {
          const keep = items;
          await loadView();
          // The conversation drawn so far stays when the core's copy is not newer.
          if (view && view.log.length === 0 && keep.length > items.length) items = keep;
        }
        await loadList();
        drawn = '';
        changed();
      })();
    }
  });
  void loadList().then(() => changed());
}
