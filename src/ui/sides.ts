// The side tasks boards handed on that wait for the person's answer (곁가지,
// J-114), where the boards are: in the list on the left, and on a card of
// their own. 12-29 user: "그 챗봇아이콘에 알림처럼 떠서 내가 다 지켜보기가
// 어려운데", then "그 판이 접히는 모양으로 밑에 붙으면 좀 덜깨지지 않을까?".
//
// While the board that handed them on is not over they are one folded line
// under its row; those of boards that have ended are one under 내 차례. By
// whether it has ended, not by whether its row shows: a board ends only as the
// person presses, so no line moves by itself. A press on the line shows them,
// and one on a side task opens its card, at the right end, one at a time.
// The card has the two buttons (a row moves up when the one above is answered,
// so none are on the rows). The Iris window's lines answer them just the same.
import type { Handoff } from '../core/boards/boards';
import { calledBy } from '../core/boards/names';
import { clock, el, timeEl } from './dom';
import { icon, named } from './icons';
import { irisBusy } from './irismain';
import { ding } from './sound';
import { changed } from './state';

// How long a line that came or moved stays marked (style.css).
const MARK_MS = 4000;
// Iris opens the board for it in a turn of the person's: some seconds as a
// rule. Once she is done with no board, the card says so and can ask again:
// not before this long, nor in the gap between an answer of hers and this one.
const OPENS_MS = 5000;
const IDLE_MS = 1500;
// One closed with 열지 않기 keeps its card this long: what comes in its place
// would get the second press of a double click.
const GONE_MS = 900;

// Those that wait, the oldest first; null before the first look.
let list: Handoff[] | null = null;
// The boards that are not over, as the list was drawn last, and what each is called now.
let alive = new Set<number>();
let names = new Map<number, string>();
// The folded lines opened: a board's number, or 'ended'.
const unfolded = new Set<number | 'ended'>();
// The lines marked, and until when.
const marks = new Map<number | 'ended' | 'count', number>();
let chosen: number | null = null;
// The person is at its card (they opened or pressed it): the number keys are
// for no other card then.
let atCard = false;
// Those 새 판 열기 was pressed for: when, since when Iris is idle, and whether she opened none.
const opening = new Map<number, { at: number; idle: number | null; failed: boolean }>();
// The one 열지 않기 was pressed for, until it is out of the list, and then its card a moment longer.
let closing: number | null = null;
let gone: { h: Handoff; until: number } | null = null;

const foldOf = (h: Handoff): number | 'ended' => (alive.has(h.board) ? h.board : 'ended');
const mark = (key: number | 'ended' | 'count'): void => {
  marks.set(key, Date.now() + MARK_MS);
  setTimeout(changed, MARK_MS + 50);
};
const marked = (key: number | 'ended' | 'count'): boolean => (marks.get(key) ?? 0) > Date.now();

// The one whose card shows.
const current = (): Handoff | null => list?.find((h) => h.id === chosen) ?? (gone && gone.h.id === chosen && Date.now() < gone.until ? gone.h : null);
const from = (h: Handoff): string => names.get(h.board) ?? calledBy({ name: h.boardName, title: h.boardTitle });

export const waitingSides = (): Handoff[] => list ?? [];
export const sideAt = (): boolean => atCard && !!current();
export const sideOpen = (): boolean => !!current();
export const sideChosen = (): number | null => current()?.id ?? null;
// Whether the card that shows waits for its board to open.
export const sideOpens = (): boolean => opening.get(chosen ?? 0)?.failed === false;
export function leaveSide(): void {
  atCard = false;
}
export function closeSide(): void {
  chosen = null;
  atCard = false;
}
// (One answered a moment ago has no card.)
export function openSide(id: number): void {
  if (!list?.some((h) => h.id === id)) return;
  chosen = id;
  atCard = true;
}

// Its first line, which the board that hands it on writes as its name (ask.ts).
const titleOf = (h: Handoff): string => h.request.split('\n').find((l) => l.trim())?.trim() ?? '';

// The side tasks as Royal has them now. A new one sounds as a board that comes
// to the person does (J-90: once, and never those there when the app starts).
export function setSides(all: Handoff[]): void {
  const was = list;
  const had = was && new Set(was.map((h) => h.id));
  list = all.filter((h) => h.state === 'asking').sort((a, b) => a.at.localeCompare(b.at) || a.id - b.id);
  const now = new Set(list.map((h) => h.id));
  if (chosen !== null && !now.has(chosen)) {
    const h = closing === chosen ? was?.find((x) => x.id === chosen) : undefined;
    if (h) {
      gone = { h, until: Date.now() + GONE_MS };
      setTimeout(changed, GONE_MS + 20);
    } else if (gone?.h.id !== chosen) closeSide();
  }
  closing = null;
  for (const id of opening.keys()) if (!now.has(id)) opening.delete(id);
  foldEmpty();
  const came = had ? list.filter((h) => !had.has(h.id)) : [];
  if (!came.length) return;
  for (const h of came) mark(foldOf(h));
  mark('count');
  ding();
}

// The boards as the list has them. The side tasks of one that ended go to the
// line for those, which says so.
export function setBoards(all: { id: number; called: string; over: boolean }[]): void {
  const ids = new Set(all.filter((b) => !b.over).map((b) => b.id));
  const moved = (list ?? []).some((h) => alive.has(h.board) && !ids.has(h.board));
  alive = ids;
  names = new Map(all.map((b) => [b.id, b.called]));
  if (moved) mark('ended');
  foldEmpty();
}
// A line with nothing under it is folded again: the next one that comes does not open by itself.
function foldEmpty(): void {
  for (const key of unfolded) if (!under(key).length) unfolded.delete(key);
}

// What the list draws of them (board.ts draws it again when this changes).
export const sidesKey = (): string => JSON.stringify([(list ?? []).map((h) => h.id), [...unfolded], [...marks.keys()].filter(marked), sideChosen(), atCard, (list ?? []).map(from)]);

const under = (key: number | 'ended'): Handoff[] => (list ?? []).filter((h) => foldOf(h) === key);
export const sidesOf = (ids: number[]): number => ids.reduce((n, id) => n + under(id).length, 0);
export const sidesMarked = (ids: number[]): boolean => ids.some(marked);

// The folded line under a board's row, or the one for the boards that ended,
// and its side tasks when it is open.
export function sideLines(key: number | 'ended', press: (id: number) => void): HTMLElement[] {
  const of = under(key);
  if (!of.length) return [];
  const isOpen = unfolded.has(key);
  const head = el('div', `sfold${key === 'ended' ? '' : ' in'}${marked(key) ? ' new' : ''}`);
  head.dataset.side = String(key);
  const old = el('span', 'old');
  old.append(timeEl('ago', of[0]!.at), ' 전');
  head.append(el('span', 'dot d-side'), el('span', undefined, `${key === 'ended' ? '끝난 판의 ' : ''}곁가지 ${of.length} ${isOpen ? '▾' : '▸'}`), old);
  head.title = `${key === 'ended' ? '이미 끝난 판이' : '이 판이'} 따로 하자고 넘긴 일입니다. 누르면 ${isOpen ? '접힙니다' : '펴집니다'}.`;
  head.onclick = () => {
    if (isOpen) unfolded.delete(key);
    else unfolded.add(key);
    changed();
  };
  if (!isOpen) return [head];
  return [
    head,
    ...of.map((h) => {
      const r = el('div', `sline${key === 'ended' ? '' : ' in'}${chosen === h.id ? (atCard ? ' sel' : ' open') : ''}`);
      r.dataset.hand = String(h.id);
      r.title = h.request;
      const t = el('div', 't');
      const at = el('span', 'old');
      at.append(timeEl('ago', h.at), ' 전');
      t.append(el('span', 'w', `↳ ${titleOf(h)}`), at);
      r.append(t);
      if (key === 'ended') r.append(el('div', 'm', `${from(h)}에서`));
      r.onclick = (e) => {
        if (e.detail <= 1) press(h.id);
      };
      return r;
    }),
  ];
}

// How many wait, in the head of 내 차례, wherever their lines are.
export function sideCount(go: () => void): HTMLElement[] {
  if (!list?.length) return [];
  const n = el('a', `sn${marked('count') ? ' new' : ''}`);
  n.append(el('span', 'dot d-side'), `곁가지 ${list.length}`);
  n.title = '답을 기다리는 곁가지입니다. 누르면 가장 오래된 것이 있는 자리로 갑니다.';
  n.onclick = go;
  return [n];
}

// The oldest one, its line opened: the board whose row it is under, or null.
export function toOldest(): { hand: number; board: number | null } | null {
  const h = list?.[0];
  if (!h) return null;
  const key = foldOf(h);
  unfolded.add(key);
  mark(key);
  return { hand: h.id, board: key === 'ended' ? null : key };
}

// How far the opening of one has come: nothing yet when 새 판 열기 was not pressed.
// Looked at again in a while: that she is idle comes with no event.
let again: ReturnType<typeof setTimeout> | undefined;
function openingOf(id: number): 'asked' | 'failed' | null {
  const o = opening.get(id);
  if (!o) return null;
  if (o.failed) return 'failed';
  const now = Date.now();
  if (irisBusy()) o.idle = null;
  else {
    o.idle ??= now;
    if (now - o.at >= OPENS_MS && now - o.idle >= IDLE_MS) {
      o.failed = true;
      return 'failed';
    }
  }
  clearTimeout(again);
  again = setTimeout(changed, 500);
  return 'asked';
}

// The card as drawn last, kept while what it shows is the same: the screens are
// drawn at every event, and a button put in anew under the mouse loses the press.
let drawnCard: { key: string; node: HTMLElement } | null = null;

// The card. board: the one that handed it on, when it is still there.
export function sideCard(board: (id: number) => { ended: boolean; look: () => void } | null): HTMLElement | null {
  const h = current();
  if (!h) {
    // Closed a moment ago, or answered in the Iris window.
    if (chosen !== null) closeSide();
    drawnCard = null;
    return null;
  }
  const b = board(h.board);
  const over = gone?.h === h;
  const state = over ? null : openingOf(h.id);
  const key = JSON.stringify([h, from(h), b ? b.ended : null, over, state, closing === h.id]);
  if (drawnCard?.key === key) return drawnCard.node;
  const pane = el('div', 'pane side');
  pane.dataset.hand = String(h.id);
  pane.addEventListener('mousedown', () => {
    if (atCard) return;
    atCard = true;
    changed();
  });
  const head = el('div', 'cs head');
  const dh = el('div', 'dh');
  const left = el('div', 'dt');
  left.append(el('div', 'title', titleOf(h)));
  const x = el('button', 'x ic');
  x.append(icon('close'));
  x.dataset.act = 'close';
  named(x, '카드 닫기', '곁가지는 목록에 그대로 남습니다');
  x.onclick = () => {
    closeSide();
    changed();
  };
  const hb = el('div', 'hbtn');
  hb.append(x);
  const who = el('div', 'who');
  who.append(el('span', 'lbl l-side', '곁가지'), el('span', undefined, `${from(h)} 판에서 넘김 · ${clock(h.at)}${b ? (b.ended ? ' · 끝난 판' : '') : ' · 지운 판'}`));
  if (b) {
    const look = el('button', 'x', '보기');
    look.dataset.act = 'from';
    look.onclick = b.look;
    who.append(look);
  }
  dh.append(left, hb, who);
  head.append(dh);
  const part = (title: string, text: string): HTMLElement => {
    const s = el('div', 'cs');
    const sl = el('div', 'sl');
    sl.append(el('span', undefined, title));
    s.append(sl, el('div', 'sidetx', text));
    return s;
  };
  const foot = el('div', 'cs foot');
  const yes = el('button', 'sb pri', state === 'asked' ? '여는 중' : state === 'failed' ? '다시 열기' : '새 판 열기');
  yes.dataset.act = 'side-open';
  const no = el('button', 'sb', '열지 않기');
  no.dataset.act = 'side-no';
  yes.disabled = no.disabled = over || state === 'asked' || closing === h.id;
  // (The second press of a double click may still find the button drawn before.)
  yes.onclick = () => {
    if (closing === h.id || opening.get(h.id)?.failed === false) return;
    opening.set(h.id, { at: Date.now(), idle: null, failed: false });
    changed();
    window.dispatchEvent(new CustomEvent('royal:handoff', { detail: { id: h.id, open: true } }));
  };
  no.onclick = () => {
    // (By its number: the list is read anew under the same card.)
    if (closing === h.id || !list?.some((x) => x.id === h.id)) return;
    closing = h.id;
    changed();
    window.dispatchEvent(new CustomEvent('royal:handoff', { detail: { id: h.id, open: false } }));
  };
  const row = el('div', 'siderow');
  row.append(yes, no);
  foot.append(row);
  const says = over
    ? '열지 않기로 했습니다.'
    : state === 'asked'
      ? 'Iris가 새 판을 여는 중입니다. 열리면 이 카드는 닫힙니다.'
      : state === 'failed'
        ? 'Iris의 답이 끝났는데 새 판이 열리지 않았습니다. Iris 창에서 까닭을 보실 수 있습니다.'
        : `새 판 열기를 누르면 Iris가 이 일로 새 판을 엽니다.${b && !b.ended ? ' 보낸 판은 하던 일을 그대로 합니다.' : ''}`;
  foot.append(el('div', 'muted', says));
  pane.append(head, part('부탁한 일', h.request), part('따로 하는 까닭', h.why), foot);
  drawnCard = { key, node: pane };
  return pane;
}
