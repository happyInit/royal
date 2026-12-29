// Boards (판) on the screen, as the decided mockup draws them
// (royal-app-v17, 12-17 '1차 화면'): the lists on the left, and in the middle
// each open board as a card, side by side in columns and stacked in a column,
// as many as the person opens. A card shows the board: its head (title ·
// state · session · importance · stages), the person's prompt, the session's
// analysis and options from its last report, and the buttons (Call · Raise ·
// Check · Fold). What the session did step by step (its tools) is in the
// card's 기록 panel, not on the card; the card's 터미널 opens a shell where the
// board's session runs (K-84). With no card open, the middle is Iris.
import type { Board, BoardView } from '../core/boards/boards';
import type { Cleaned } from '../core/boards/clean-said';
import type { ChatEvent } from '../core/types';
import { call, onEvent } from './bridge';
import { applyEvent, askEl, copyText, type Item, itemsFromLog, markdown, PICTURE_TYPES, type Picture, putLines, readPictures, thumbsEl, workingEl } from './chatview';
import { withoutBlock } from '../core/boards/block';
import { aboutBy, calledBy, nameWhyOf } from '../core/boards/names';
import { channelLabel } from '../core/slackwords';
import { $, clock, el, errText, load, patchRows, place, save, timeEl } from './dom';
import { icon, named } from './icons';
import { closeSide, leaveSide, openSide, setBoards, sideAt, sideCard, sideChosen, sideCount, sideLines, sideOpen, sideOpens, sidesKey, sidesMarked, sidesOf, toOldest } from './sides';
import { modelWindow, openPicker, pickLabel } from './pickmodel';
import { ding } from './sound';
import { changed, changedSoon } from './state';
import { openShellFor } from './terminals';
import { toast } from './toasts';
import { W } from './words';

const STAGES = ['Preflop', 'Flop', 'Turn', 'River', 'Showdown'];
const LAYOUT = 'royal.boards.layout';
// A column's width at first, and the narrowest a column gets (the mockup's).
const COL_W = 560;
const COL_MIN = 320;
// Columns that do not fit go on to the right and the cards scroll sideways (12-22
// user: "옆으로도 스크롤이 되야할 거 같긴한대 그럼 옆으로 넘기면서도 일처리를 할
// 수 있으니까"): to fit, a column narrows to READ_W at most, where a card keeps its
// own wide head (J-78), unless the person made it narrower; a column of small
// cards only (줄이기) takes BAR_W ("좀 더 줄어도 상관없고").
const READ_W = 480;
const BAR_W = 320;

type Zone = 'left' | 'right' | 'top' | 'bottom' | 'center' | 'end';
const ZONE_TEXT: Record<Zone, string> = { left: '왼쪽에 열기', right: '오른쪽에 열기', top: '위에 열기', bottom: '아래에 열기', center: '이 판과 바꾸기', end: '오른쪽 끝에 열기' };

// What the person has on a card and has not sent yet.
interface CardUi {
  pick: string; // an option's number, 'own', or 'end' (여기서 끝내기)
  // The report it was picked on.
  on: string | null;
  own: string;
  // Pictures put with the own words (pasted, dropped or picked with +).
  pics: Picture[];
  ask: '' | 'check' | 'fold';
  // The fold asked for came from a drop on the archive: the board is folded and put away.
  archive: boolean;
  note: string;
  more: boolean;
  prompt: boolean;
  result: string;
  // The whole list of the board's steps is shown (J-159).
  steps: boolean;
  // The board went on by itself while the person was writing: their box stays (took).
  keep: boolean;
}

let boards: Board[] = [];
// The cards open: columns of board ids, each column's width, the chosen card.
let cols: number[][] = [];
let colW: number[] = [];
let focusId: number | null = null;
// The preview card (12-22 user: "기존에 있던게 없어지면서 붙는건 좀 별로"): an
// ended board opened from the list sits in one card that the next ended board
// takes over, so no card in use goes away. Dropped somewhere, it stays.
let previewId: number | null = null;
// The cards made small (줄이기, 12-22 user, a trial: "접어두고 펼칠 수 있게",
// "접어뒀을 때 뭐 처리중.. 이렇게 오버레이되서 뜬다든가 하고 다 되면 내 차례라고
// 떠도 될거같고", "해보고 별로면" it goes): each keeps its place as a bar one
// line high that says what its board is doing (stripEl). Low, not narrow (12-22
// user, after a thin strip down the column: "가로로 줄여지는게 아니라 세로로
// 줄여지는거 ... 그게 더 가시성이 좋지않나?"). Nothing else leans on it.
const mini = new Set<number>();
let heldMini: number[] = [];
// Each open board's record, and what its conversation has drawn in this run of the app.
interface Open {
  view: BoardView;
  items: Item[];
  // The board's side as words, to see whether the next look differs, and a
  // number that is another when it did: the card's key is made at every draw.
  words: string;
  rev: number;
}
const open = new Map<number, Open>();
let revs = 0;
// Why an open card's board has not come, said in the card's place (blankFor),
// or on the card as it was drawn last (staleEl). 12-27: one that did not come
// left its place empty with no word, and a press on its row looked like a
// press that did nothing.
const missed = new Map<number, string>();
// Boards the person has just sent a word: they go on by that, not by themselves (took).
const sent = new Set<number>();
const uis = new Map<number, CardUi>();
// The groups of the list opened, kept for the next start (12-29 user, with the
// side tasks under the boards' rows): every one was folded again at each start.
const UNFOLDED = 'royal.boards.unfolded';
const unfolded = new Set<string>([load<unknown>(UNFOLDED, [])].flat().filter((k): k is string => typeof k === 'string'));
let termId: number | null = null;
let drawn = '';
// Each card as drawn, with what it was drawn from: the board's side and the
// person's choices on it (base · ui, see cardFor).
const cardNodes = new Map<number, { base: string; ui: string; now: string; node: HTMLElement }>();
// A Korean syllable being put together (IME composition) in a box, and a
// card that waits for it to be drawn again.
let composing = false;
let late = false;

const uiOf = (id: number): CardUi => {
  let u = uis.get(id);
  if (!u) uis.set(id, (u = { pick: '1', on: null, own: '', pics: [], ask: '', archive: false, note: '', more: false, prompt: false, result: '', steps: false, keep: false }));
  return u;
};
const openIds = (): number[] => cols.flat();
const isOpen = (id: number): boolean => openIds().includes(id);
const byId = (id: number): Board | undefined => open.get(id)?.view ?? boards.find((b) => b.id === id);

// Whether any card is open (the middle is then the cards, not Iris).
export function anyOpen(): boolean {
  return cols.length > 0 || sideOpen();
}

// The boards as the list has them (today's briefing reads them).
export const boardList = (): Board[] => boards;

// The morning (brief.ts): today's greeting comes over an empty board, and the
// cards of last time wait here until the person picks how the day starts.
let held: number[][] | null = null;
let heldW: number[] = [];
let heldFocus: number | null = null;
let heldPreview: number | null = null;

// The cards of last time: those held for the greeting, or, with the app left
// open over the night, those still on the screen (12-28).
export const heldCount = (): number => (held ?? cols).flat().length;

// The day starts with the boards Iris picked (each in a column, as many as
// fit), or with the cards of last time in their places. A card opened while
// the greeting was up stays, at the end.
export async function startDay(how: 'start' | 'last', picks: number[]): Promise<number> {
  leaveSide();
  const extra = openIds();
  // The app was left open: they are in their places already.
  if (how === 'last' && !held) return extra.length;
  if (how === 'last' && held) {
    cols = held;
    colW = heldW.length === cols.length ? heldW : cols.map(() => COL_W);
  } else {
    cols = picks.slice(0, maxCols()).map((id) => [id]);
    colW = cols.map(() => COL_W);
  }
  const n = openIds().length;
  for (const id of extra) if (!isOpen(id)) cols.push([id]);
  if (colW.length !== cols.length) equalize();
  focusId = how === 'last' && heldFocus !== null && isOpen(heldFocus) ? heldFocus : (openIds()[0] ?? null);
  // One preview card at most: one opened while the greeting was up, else last time's.
  if (previewId === null || !isOpen(previewId)) previewId = how === 'last' && heldPreview !== null && isOpen(heldPreview) ? heldPreview : null;
  // Last time's cards come back small if they were (줄이기).
  if (how === 'last') for (const id of heldMini) mini.add(id);
  heldMini = [];
  held = null;
  keep();
  for (const id of openIds()) await loadView(id);
  drawn = '';
  changed();
  return n;
}

// 하루 마무리 (dayend.ts): the cards still going on are kept for the next
// morning's '그대로 열기' (also over a restart), and the board is empty.
export async function putAway(): Promise<void> {
  await loadList();
  const had = cols.length;
  // By the list just read: an open card's own view may still be from before the board ended.
  const goesOn = new Set(boards.filter((b) => b.state !== 'done' && b.state !== 'folded' && !b.archivedAt).map((b) => b.id));
  held = cols.map((c) => c.filter((id) => goesOn.has(id))).filter((c) => c.length);
  heldW = held.length === had ? colW : [];
  heldFocus = focusId !== null && goesOn.has(focusId) ? focusId : null;
  heldPreview = null;
  heldMini = [...mini].filter((id) => goesOn.has(id));
  save(LAYOUT, { cols: held, colW: heldW, focus: heldFocus, preview: null, mini: heldMini });
  for (const id of openIds()) forget(id);
  cols = [];
  colW = [];
  focusId = null;
  previewId = null;
  mini.clear();
  closeSide();
  drawn = '';
  changed();
}

// ---- Where the cards go (the mockup's rules)

function keep(): void {
  if (previewId !== null && !isOpen(previewId)) previewId = null;
  for (const id of mini) if (!isOpen(id)) mini.delete(id);
  save(LAYOUT, { cols, colW, focus: focusId, preview: previewId, mini: [...mini] });
}

function equalize(): void {
  colW = cols.map(() => COL_W);
}

function maxCols(): number {
  const w = document.getElementById('board-main')?.clientWidth || window.innerWidth - 260;
  return Math.max(1, Math.floor((w - 32) / 310));
}

function removeId(id: number): void {
  cols = cols.map((c) => c.filter((x) => x !== id)).filter((c) => c.length);
  equalize();
}

// Puts a board's card beside, above, below or in place of another card, or at the end.
function placeAt(id: number, target: number | null, zone: Zone): void {
  if (id === target) {
    focusId = id;
    return;
  }
  removeId(id);
  let ci = -1;
  let ri = -1;
  cols.forEach((c, i) => {
    const r = target === null ? -1 : c.indexOf(target);
    if (r >= 0) {
      ci = i;
      ri = r;
    }
  });
  // A new column never goes under another on its own: past the window it scrolls
  // sideways; a card goes under another only when the person drops it there.
  if (ci < 0 || zone === 'end') cols.push([id]);
  else if (zone === 'left') cols.splice(ci, 0, [id]);
  else if (zone === 'right') cols.splice(ci + 1, 0, [id]);
  else if (zone === 'top') cols[ci]!.splice(ri, 0, id);
  else if (zone === 'bottom') cols[ci]!.splice(ri + 1, 0, id);
  else cols[ci]![ri] = id;
  equalize();
  focusId = id;
}

// From the list (or Iris's line for it): an open card is chosen; otherwise the
// board opens in a new column at the right end, and every card in use stays
// (12-22 user: "기존에 있는게 없어져 누르면 새로 가서 붙어야하는데"; it took the
// chosen card's place before). Either way the cards slide to show it. A board
// that has ended (끝남 · 접음 · 보관함) opens as the preview card instead: in
// place of the preview there is, else at the end; with Shift (add) it opens as
// a card of its own.
// beside: it opens by itself while the person reads a side task (sides.ts). Its
// card comes at the end, and they stay where they are: the number keys would
// be the new card's, and the cards would slide under the mouse.
async function openBoard(id: number, add: boolean, beside = false): Promise<void> {
  const was = focusId;
  if (!beside) leaveSide();
  if (isOpen(id)) {
    focusId = id;
    // Asked for from the list (or by Iris, or for its Fold box): a small card opens.
    mini.delete(id);
  } else if (!add && hasEnded(id)) {
    const was = previewId !== null && isOpen(previewId) ? previewId : null;
    placeAt(id, was, was === null ? 'end' : 'center');
    if (was !== null) forget(was);
    previewId = id;
  } else placeAt(id, null, 'end');
  if (beside && was !== null && isOpen(was)) focusId = was;
  keep();
  // Asked for again: why it did not come before is over.
  if (!open.has(id)) missed.delete(id);
  // Drawn once it has come, in a few ms as a rule; one that takes longer shows
  // its place meanwhile, so that the press is seen (blankFor).
  const show = (): void => {
    if (!beside) return slideTo(id);
    drawn = '';
    changed();
  };
  const slow = setTimeout(show, 300);
  await loadView(id);
  clearTimeout(slow);
  await loadList();
  show();
}

// Draws the cards and slides them to one.
function slideTo(id: number): void {
  drawn = '';
  changed();
  intoView(`#board-main .pane[data-id="${id}"]`, 'nearest');
}
function intoView(what: string, block: ScrollLogicalPosition): void {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.querySelector(what)?.scrollIntoView({ block, inline: 'nearest', behavior: still ? 'auto' : 'smooth' });
}

// A board that has ended: done, folded or put away.
function hasEnded(id: number): boolean {
  const b = byId(id);
  return !!b && (b.state === 'done' || b.state === 'folded' || !!b.archivedAt);
}

// A card taken over in its place (the preview): what was kept for it goes.
function forget(id: number): void {
  open.delete(id);
  missed.delete(id);
  cardNodes.delete(id);
  if (termId === id) termId = null;
}

function closeCard(id: number): void {
  removeId(id);
  if (focusId === id) focusId = openIds()[0] ?? null;
  if (termId === id) termId = null;
  open.delete(id);
  missed.delete(id);
  cardNodes.delete(id);
  keep();
  drawn = '';
  changed();
}

function setFocus(id: number): void {
  if (focusId === id && !sideAt()) return;
  leaveSide();
  focusId = id;
  keep();
  drawn = '';
  changed();
}

// A new board for the request typed in '새 작업': its card opens at the end.
export async function openNewBoard(task: string): Promise<void> {
  try {
    const b = await call<Board>('boards.open', { task });
    await openBoard(b.id, true);
  } catch (e) {
    toast('판', errText(e) === 'no work folder' ? 'Iris 창에서 작업 폴더를 먼저 정해 주세요.' : errText(e), 'red');
  }
}

// A board's card from elsewhere (Iris's line for it): chosen, or opened at the end (openBoard).
export async function showBoard(id: number): Promise<void> {
  await openBoard(id, false);
}

// ---- Loading

async function loadList(): Promise<void> {
  try {
    boards = await call<Board[]>('boards.list');
    turns();
  } catch {
    // The core is not up yet; the next event brings the list.
  }
}

// The boards that waited for the person at the last look, and whether nothing
// watched for the step one waited for; none before the first, so opening the
// app rings nothing.
let waitedBefore: Map<number, boolean> | null = null;

// A board that came to the person since the last look makes the 내 차례 sound
// (sound.ts): it finished and waits for a decision, or it asks a question or an
// approval. So does one whose watch for their step is over with nothing come of
// it: they were told that it goes on by itself (J-141), and it does not. Not for
// the card the person is looking at: the window in front and that card chosen,
// open and on the screen.
function turns(): void {
  const now = new Map(boards.filter(waits).map((b) => [b.id, !!b.hand && !b.hand.watched]));
  const seen = (id: number): boolean => document.hasFocus() && isOpen(id) && focusId === id && !sideAt() && !mini.has(id) && onScreen(id);
  const before = waitedBefore;
  if (before && [...now].some(([id, alone]) => (!before.has(id) || (alone && !before.get(id))) && !seen(id))) ding();
  waitedBefore = now;
}

// How long a card waits for its board before it says so (it comes in a few ms
// as a rule). One that comes later is drawn all the same.
const SLOW_MS = 8000;

async function loadView(id: number): Promise<void> {
  const came = call<BoardView>('boards.view', { id }).then((view) => took(id, view));
  let slow: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => (slow = setTimeout(() => no(new Error('앱 안에서 답이 오지 않습니다')), SLOW_MS)));
  try {
    await Promise.race([came, late]);
  } catch (e) {
    // A board that is gone takes its card with it (one just opened may not be
    // on the list yet). Any other says why: in its place, or on the card as it
    // was drawn last, which stays (the person may be writing in it). Not for a
    // card closed meanwhile.
    if (!boards.some((b) => b.id === id)) await loadList();
    if (!boards.some((b) => b.id === id)) {
      removeId(id);
      open.delete(id);
    } else if (isOpen(id)) {
      missed.set(id, errText(e));
      came.then(changed, () => undefined);
    }
  }
  clearTimeout(slow);
}

// A card's board has come (not when the card was closed meanwhile).
function took(id: number, view: BoardView): void {
  if (!isOpen(id)) return;
  const had = open.get(id);
  const u = uiOf(id);
  if (view.state !== 'going') u.keep = false;
  else if (had && had.view.state !== 'going') {
    // It went on by itself while the person was choosing (J-141): the choice
    // goes back to the recommended option, and the box they write in stays
    // with their words. Taken away under them, what they typed next went to
    // the page, where a digit presses a button.
    u.pick = '1';
    u.keep = !sent.has(id) && (!!u.own.trim() || u.pics.length > 0 || writingIn(id));
  }
  // What was picked is of the report it was picked on: when another has come,
  // while the card was closed too, the recommended option is chosen again.
  const report = view.records.filter((r) => r.kind === 'report').at(-1)?.at ?? '';
  if (u.on !== null && u.on !== report) u.pick = '1';
  u.on = report;
  // The conversation drawn so far stays when the core's copy is not newer.
  const items = view.log.length ? itemsFromLog(view.log) : had && had.items.length ? had.items : fromRecords(view);
  // Words still coming are not in the core's copy (it keeps them once they are
  // whole): the ones here stay, or news of the board meanwhile would cut off their start.
  const coming = had?.items.at(-1);
  if (coming?.kind === 'text' && coming.live && items !== had?.items && view.state === 'going') {
    const last = items.at(-1);
    if (!(last?.kind === 'text' && last.text.startsWith(coming.text))) items.push(coming);
  }
  // (The conversation's log is in the items; the card shows of it only what its session says now.)
  const words = JSON.stringify({ ...view, log: null });
  open.set(id, { view, items, words, rev: had?.words === words ? had.rev : ++revs });
  missed.delete(id);
}

// A board changed: the list and, with its card open, the board itself are asked
// for again. One look at a time for each board: news that comes during one is
// one more look after it, so a run of it never piles up whole boards on their
// way here (a long board's conversation is a few MB).
const looks = new Map<number, boolean>();
async function look(id: number): Promise<void> {
  if (looks.has(id)) {
    looks.set(id, true);
    return;
  }
  try {
    do {
      looks.set(id, false);
      await loadList();
      drawn = '';
      changed();
      if (!isOpen(id)) continue;
      await loadView(id);
      changed();
    } while (looks.get(id));
  } finally {
    looks.delete(id);
  }
}

// Whether a card, open or not, holds words or pictures the person has not sent.
export function unsent(id: number): boolean {
  const u = uis.get(id);
  return !!u && (!!u.own.trim() || u.pics.length > 0);
}

// Whether the person is in a card's box for their own words.
function writingIn(id: number): boolean {
  const a = document.activeElement;
  return a instanceof HTMLTextAreaElement && a.classList.contains('free') && a.dataset.id === String(id);
}

// After a restart the conversation is gone (it stays on this computer only
// while the app runs); the board's record stands in for it.
function fromRecords(v: BoardView): Item[] {
  return v.records.map((r): Item => (r.kind === 'report' ? { kind: 'text', text: r.text } : { kind: 'me', text: r.text, images: 0 }));
}

// ---- Words

// The state as a label and its kind (the mockup's colours: amber waits for a decision, blue for the person's hand).
export function label(b: Board): { text: string; cls: string; dot: string } {
  if (b.asks.length) return { text: '사람 차례', cls: 'l-run', dot: 'd-blue' };
  switch (b.state) {
    case 'mine':
      if (b.hand) return { text: b.hand.words === null ? '할 일 기다림' : '남을 기다림', cls: 'l-run', dot: 'd-blue' };
      return { text: '결정 기다림', cls: 'l-decide', dot: 'd-amber' };
    case 'going':
      return { text: '진행 중', cls: 'l-other', dot: '' };
    case 'later':
      return { text: '보류', cls: 'l-other', dot: '' };
    case 'done':
      return { text: '끝남', cls: 'l-other', dot: '' };
    default:
      return { text: '접음', cls: 'l-other', dot: '' };
  }
}

export const waits = (b: Board): boolean => b.asks.length > 0 || b.state === 'mine';
// Whether what it waits for is the person's own hand (an answer to a question,
// a step of theirs, J-141), not a decision: blue on the lists, not amber.
export const byHand = (b: Board): boolean => b.asks.length > 0 || (b.state === 'mine' && !!b.hand);
// Whether the watch for the person's step is all that runs in the background.
const onlyWatch = (b: Board): boolean => !!b.hand?.watched && b.bg.length === 1;
// A bundle's meaning starts with its short name ('가벼운 일: …'); the chip shows that, the whole meaning on hover.
const short = (meaning: string | null): string => {
  if (!meaning) return '';
  const head = meaning.split(':')[0]!.trim();
  return head.length <= 24 ? head : `${meaning.slice(0, 20)}…`;
};
export const rankText = (b: Board): string => (b.importance ? `${b.importance}${b.meaning ? ` · ${short(b.meaning)}` : ''}` : '중요도 정하는 중');
const who = (b: Board): string => (b.session ? b.session : '세션 여는 중');
// The stage after the one now, for a Call in the person's own words (an
// option's, the core says: Board.calls). Past River a board with steps still to
// do goes to the next of them.
const nextStage = (b: Board): string | null => {
  const i = b.stage ? STAGES.indexOf(b.stage) : -1;
  return i >= 0 && i < STAGES.length - 1 && !(b.stage === 'River' && stepsLeft(b)) ? STAGES[i + 1]! : null;
};
// How many of a large board's steps come after the one it is in (J-159).
export const stepsLeft = (b: Board): number => (b.steps ? b.steps.list.length - 1 - b.steps.at : 0);
// Where a board is, on a line of a list: its step when it has steps, and its stage.
export const stageText = (b: Board): string => `${b.steps ? `스텝 ${b.steps.at + 1}/${b.steps.list.length} · ` : ''}${b.stage ?? 'Preflop 준비'}`;

// ---- The lists on the left

function li(b: Board): HTMLElement {
  const sel = isOpen(b.id) && b.id === focusId && !sideAt();
  const r = el('div', `li${sel ? ' sel' : isOpen(b.id) ? ' open' : ''}`);
  r.id = `board-${b.id}`;
  r.dataset.id = String(b.id);
  r.draggable = true;
  const l = label(b);
  const m = el('div', 'm');
  m.append(el('span', `dot ${l.dot || 'd-mut'}`), el('span', undefined, l.text));
  if (waits(b)) {
    const long = el('span', undefined, '· ');
    long.append(timeEl('ago', b.updatedAt));
    m.append(long);
  }
  // By its name (12-24), what it is about in the name's hover; one with no name yet by its title.
  const t = el('div', 't', calledBy(b));
  if (aboutBy(b)) t.title = aboutBy(b);
  r.append(t, m, el('div', 'm m2', `${stageText(b)} · ${rankText(b)}`));
  r.onclick = (e) => rowPress(b.id, e);
  if (sel) r.title = '카드가 보일 때 한 번 더 누르면 카드를 닫습니다. 판은 목록에 남고 하던 일은 그대로 이어 갑니다.';
  else if (b.state === 'done' || b.state === 'folded' || b.archivedAt) r.title = '누르면 미리 보기 카드로 엽니다. 다른 끝난 판을 누르면 그 카드만 바뀝니다. 계속 두려면 끌어서 놓으세요(Shift를 누른 채 누르면 새 칸).';
  return r;
}

// A press on a row goes to the board's card: it opens it, slides the cards to it,
// opens it if small. A press on the row of the card already chosen and on the
// screen closes the card, as its ✕ does (12-22 user: "왼쪽 보드에서 이슈를 한번 더
// 클릭하면 닫히면 좋겠는데"); not the second press of a double click (the card
// would close as it opens), and not while the card holds what was not sent, which
// closing drops: words, pictures, an open Check or Fold box.
function rowPress(id: number, e: MouseEvent): void {
  if (e.detail > 1) return;
  if (isOpen(id) && focusId === id && !sideAt() && !mini.has(id) && onScreen(id)) {
    const u = uiOf(id);
    if (u.own.trim() || u.pics.length || u.ask || u.note.trim()) {
      toast('판', '이 카드에 보내지 않은 글 · 사진이나 열어 둔 Check · Fold 상자가 있어 닫지 않았습니다. 보내거나 지운 뒤 다시 누르세요.', 'amber');
      return;
    }
    closeCard(id);
    return;
  }
  void openBoard(id, e.shiftKey);
}

// Whether a card shows now: a good part of it inside the cards' area.
const onScreen = (id: number): boolean => inSight(`.pane[data-id="${id}"]`);
function inSight(card: string): boolean {
  const p = document.querySelector<HTMLElement>(`#board-main ${card}`);
  const m = document.getElementById('board-main');
  if (!p || !m || m.hidden) return false;
  const r = p.getBoundingClientRect();
  const v = m.getBoundingClientRect();
  return Math.min(r.right, v.right) - Math.max(r.left, v.left) > 80 && Math.min(r.bottom, v.bottom) - Math.max(r.top, v.top) > 30;
}

function group(box: HTMLElement, key: string, name: string, list: Board[], always: boolean): void {
  const head = el('div', `gl${always ? '' : ' tog'}`);
  head.dataset.key = key;
  if (key === 'archive') head.title = '판을 끌어 여기에 놓으면 보관합니다. 목록에서 빠지고 기록은 남습니다.';
  head.append(el('span', undefined, `${name} ${list.length}${always ? '' : unfolded.has(key) ? ' ▾' : ' ▸'}`));
  if (always) {
    const c = el('span', 'cnt');
    const decide = list.filter((b) => !byHand(b)).length;
    const hand = list.length - decide;
    const sides = sideCount(goToSide);
    if (decide) c.append(el('span', 'dot d-amber'), `결정 ${decide}`);
    // All three in one line only with the shorter word.
    if (hand) c.append(el('span', 'dot d-blue'), `${decide && sides.length ? '사람' : '사람 차례'} ${hand}`);
    c.append(...sides);
    head.append(c);
  } else {
    // Folded, it says how many side tasks wait under its boards.
    const ids = list.map((b) => b.id);
    const n = unfolded.has(key) ? 0 : sidesOf(ids);
    if (n) {
      const c = el('span', `cnt${sidesMarked(ids) ? ' new' : ''}`);
      c.append(el('span', 'dot d-side'), `곁가지 ${n}`);
      head.append(c);
    }
    head.onclick = () => foldGroup(key, !unfolded.has(key));
  }
  box.append(head);
  if (always || unfolded.has(key)) for (const b of list) box.append(...(key === 'archive' ? [arcLi(b)] : [li(b), ...sideLines(b.id, pressSide)]));
}

function foldGroup(key: string, open: boolean): void {
  if (open) unfolded.add(key);
  else unfolded.delete(key);
  save(UNFOLDED, [...unfolded]);
  drawn = '';
  changed();
}

// ---- The side tasks (sides.ts), where they meet the boards

// A side task's card, from its row or from the card of the board that handed it on.
function showSide(id: number): void {
  openSide(id);
  drawn = '';
  changed();
  intoView('#board-main .pane.side', 'nearest');
}

// A press on its row: as on a board's, once more on the one chosen and in sight closes the card.
function pressSide(id: number): void {
  if (sideAt() && sideChosen() === id && inSight('.pane.side')) {
    closeSide();
    drawn = '';
    changed();
  } else showSide(id);
}

// To the oldest one that waits: its line opened, and the group of its board. It
// goes nowhere by itself: a list that moves under the mouse opens another board.
function goToSide(): void {
  const to = toOldest();
  if (!to) return;
  const b = to.board === null ? undefined : boards.find((x) => x.id === to.board);
  if (b && !waits(b)) foldGroup(b.state === 'later' ? 'later' : 'going', true);
  else {
    drawn = '';
    changed();
  }
  intoView(`#boards-side .sline[data-hand="${to.hand}"]`, 'center');
}

// The archive (보관함, 12-22 user): rows asked to be deleted, waiting for a second press.
const sure = new Set<number>();

// A row in the archive: 꺼내기 puts it back on the lists; 지우기 asks once, then deletes it for good.
function arcLi(b: Board): HTMLElement {
  const r = li(b);
  r.classList.add('arc');
  const bar = el('div', 'arcb');
  const back = el('button', 'x', '꺼내기');
  back.title = '보관함에서 꺼내 끝난 판 목록으로 돌려놓습니다';
  back.onclick = (e) => {
    e.stopPropagation();
    void shelve(b.id, 'out');
  };
  const del = el('button', `x${sure.has(b.id) ? ' del' : ''}`, sure.has(b.id) ? '정말 지우기' : '지우기');
  del.onclick = (e) => {
    e.stopPropagation();
    if (sure.has(b.id)) return void shelve(b.id, 'delete');
    sure.add(b.id);
    drawn = '';
    changed();
  };
  bar.append(back, del);
  if (sure.has(b.id)) {
    const no = el('button', 'x', '취소');
    no.onclick = (e) => {
      e.stopPropagation();
      sure.delete(b.id);
      drawn = '';
      changed();
    };
    bar.append(no);
  }
  r.append(bar);
  if (sure.has(b.id)) r.append(el('div', 'arcw', '판 기록(요청 · 보고 · 버튼 · 결정)이 Royal에서 사라지고 되돌릴 수 없습니다. Claude Code 쪽 대화 기록은 Claude Code에 남습니다.'));
  return r;
}

// Into the archive, out of it, or deleted from it. A board put away or deleted closes its card.
async function shelve(id: number, what: 'in' | 'out' | 'delete'): Promise<void> {
  const gone = byId(id);
  try {
    if (what === 'in') await call('boards.archive', { id });
    else if (what === 'out') await call('boards.unarchive', { id });
    else await call('boards.remove', { id });
    sure.delete(id);
    if (what !== 'out' && isOpen(id)) closeCard(id);
    if (what === 'delete') toast('판', `'${gone ? calledBy(gone) : ''}' 판을 지웠습니다.`);
  } catch (e) {
    // Out of the archive only once no board on the lists has its name (12-24).
    toast('판', nameWhyOf(errText(e)) === 'taken' ? '목록에 같은 이름의 판이 있어 꺼내지 않았습니다. Iris에게 말해 한쪽 이름을 바꾼 뒤 꺼내세요.' : errText(e), 'red');
  }
  await loadList();
  drawn = '';
  changed();
}

// A board dropped on the archive: an ended one is put away at once; one not
// ended opens with the Fold box, which says it folds and puts away. Its card
// opens at the end, not in place of the chosen card (12-22 user: a card in
// use does not go away for another).
async function dropOnArchive(id: number): Promise<void> {
  const b = byId(id);
  if (!b || b.archivedAt) return;
  if (b.state === 'done' || b.state === 'folded') return void shelve(id, 'in');
  await openBoard(id, true);
  const u = uiOf(id);
  u.archive = true;
  u.ask = 'fold';
  drawn = '';
  changed();
  requestAnimationFrame(() => document.getElementById(`ask-${id}`)?.focus());
}

function renderList(): void {
  // Drawn aside, then laid over what is there (a row under the mouse stays the same row).
  const box = el('div');
  // The lists hold what is not in the archive (보관함, 12-22 user).
  const live = boards.filter((b) => !b.archivedAt);
  setBoards(boards.map((b) => ({ id: b.id, called: calledBy(b), over: b.state === 'done' || b.state === 'folded' || !!b.archivedAt })));
  const mine = live.filter(waits).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  group(box, 'mine', '내 차례', mine, true);
  if (!mine.length) box.append(el('div', 'emptyl', '지금 내 차례인 판이 없습니다.'));
  box.append(...sideLines('ended', pressSide));
  group(box, 'going', '진행 중', live.filter((b) => b.state === 'going' && !b.asks.length), false);
  group(box, 'later', '보류', live.filter((b) => b.state === 'later' && !b.asks.length), false);
  // Every board that ended, not only today's (the archive takes the old ones away now).
  group(box, 'done', '끝남', live.filter((b) => b.state === 'done'), false);
  group(box, 'folded', '접음', live.filter((b) => b.state === 'folded'), false);
  group(box, 'archive', '보관함', boards.filter((b) => !!b.archivedAt), false);
  patchRows($('boards-side'), [...box.children] as HTMLElement[], (e) => e.id || [e.classList[0], e.dataset.key ?? e.dataset.side ?? e.dataset.hand ?? ''].join(' '));
}

// ---- A card

// Each stage carries its name and its first letter: a narrow card names only
// the stage now and gives the others by their letter (J-78, style.css).
function stepsEl(b: Board): HTMLElement {
  const bar = el('div', 'steps');
  const at = b.stage ? STAGES.indexOf(b.stage) : 0;
  STAGES.forEach((s, i) => {
    const done = i < at || (b.state === 'done' && i <= at);
    const cur = !done && i === at;
    const st = el('div', `st s${i}${done ? ' done on' : cur ? ' cur on' : ''}`);
    st.title = s;
    st.append(el('span', 'ln', s), el('span', 'sn', s[0]!));
    bar.append(st);
  });
  return bar;
}

// The steps of a large board (J-159), a row each from its place `from`: those
// done, the one it is in, those to come, and what shows that each is over.
function stepRows(list: { name: string; end: string }[], from: number, at: number | null): HTMLElement {
  const box = el('div', 'wsl');
  list.forEach((s, i) => {
    const n = from + i;
    const row = el('div', `wsr${at === null ? '' : n - 1 < at ? ' done' : n - 1 === at ? ' cur' : ''}`);
    const body = el('div');
    body.append(el('div', undefined, s.name));
    if (s.end) body.append(el('div', 'why', `끝: ${s.end}`));
    row.append(el('b', undefined, at !== null && n - 1 < at ? '✓' : String(n)), body);
    box.append(row);
  });
  return box;
}

// The step it is in, over that step's stages: each step goes through them
// once. Pressed, the whole list.
function stepEl(b: Board, s: NonNullable<Board['steps']>): HTMLElement {
  const u = uiOf(b.id);
  const now = s.list[s.at]!;
  const left = stepsLeft(b);
  const box = el('div', 'ws');
  const line = el('button', 'wsn');
  line.dataset.act = 'steps';
  line.title = `${now.name}${now.end ? `\n끝: ${now.end}` : ''}\n누르면 스텝을 모두 봅니다`;
  line.setAttribute('aria-expanded', String(u.steps));
  line.append(el('b', undefined, `스텝 ${s.at + 1}/${s.list.length}`), el('span', 'wst', now.name));
  if (b.stage === 'Showdown' && left) line.append(el('span', 'wsleft', `남은 스텝 ${left}개`));
  line.append(el('span', 'wsm', u.steps ? '접기' : '모두 보기'));
  line.onclick = () => {
    u.steps = !u.steps;
    drawn = '';
    changed();
  };
  box.append(line);
  if (u.steps) box.append(stepRows(s.list, 1, b.state === 'done' ? s.at + 1 : s.at));
  return box;
}

// The stage now as one word by the state, for a card too narrow for the
// stages (J-78): the CSS shows it only then.
function stageWord(b: Board): HTMLElement {
  const at = Math.max(0, b.stage ? STAGES.indexOf(b.stage) : 0);
  return el('span', `stw s${at}`, STAGES[at]!);
}

// The heads in an agent's words on a card (12-22 user: "분석에서 요약으로 되는
// 글자는 좀 색이 다르면 좋겠어 튀는 색으로 너무 다 흰색이라 구분이 잘안가 추천도
// 좀 눈에 띄게"): bold words that start a line and end in a colon ('**이해한
// 일:** …', a list item's too) take the head colour (style.css --lead), and the
// line of 추천 stands out whole. Bold words inside a line stay as they are.
//
// A line all in bold with nothing else on it is a title over the lines under
// it, a step above those heads (12-22 user: "1번 첫줄은 좀 강조되면 좋겠어 그럼
// 눈에 잘띌듯"): '**1. 디스크: …**', '**① …**', '**지금 아는 것**', a numbered
// item all in bold, and a Markdown heading. One that ends in a colon ('**찾은
// 것:**') stays a head like the lines beside it, unless it is numbered; one that
// ends a sentence ('**되돌릴 수 없습니다.**') is a bold sentence, not a title.
const NUMBERED = /^\s*(\d+[.)]|[①-⑳])/;
function onlyBold(host: Element | null): HTMLElement | null {
  let b: HTMLElement | null = null;
  for (const n of host?.childNodes ?? []) {
    if (n.nodeType === Node.TEXT_NODE && !n.textContent?.trim()) continue;
    if (b || !(n instanceof HTMLElement) || n.tagName !== 'B') return null;
    b = n;
  }
  return b;
}
function isTitle(line: HTMLElement, item: boolean, all: HTMLElement | null): boolean {
  if (line.classList.contains('imh')) return true;
  if (!all) return false;
  const t = all.textContent ?? '';
  if (item) return /\d/.test(line.firstElementChild?.textContent ?? '');
  return NUMBERED.test(t) || (!/[:：]\s*$/.test(t) && !/[.!?。]\s*$/.test(t));
}
function leads(md: HTMLElement): HTMLElement {
  for (const line of md.querySelectorAll<HTMLElement>(':scope > div')) {
    const item = line.classList.contains('imli');
    const host = item ? line.lastElementChild : line;
    if (isTitle(line, item, onlyBold(host))) {
      line.classList.add('title');
      continue;
    }
    let b = host?.firstChild ?? null;
    while (b && b.nodeType === Node.TEXT_NODE && !b.textContent?.trim()) b = b.nextSibling;
    if (!(b instanceof HTMLElement) || b.tagName !== 'B') continue;
    const head = b.textContent ?? '';
    if (!/[:：]\s*$/.test(head) && !/^\s*[:：]/.test(b.nextSibling?.textContent ?? '')) continue;
    b.classList.add('lead');
    if (/^\s*추천/.test(head)) line.classList.add('recline');
  }
  return md;
}

function section(cls: string, title: string, ...body: (HTMLElement | string)[]): HTMLElement {
  const s = el('div', `cs ${cls}`.trim());
  const sl = el('div', 'sl');
  sl.append(el('span', undefined, title));
  s.append(sl, ...body);
  return s;
}

// ---- A card made small (줄이기, a trial: see mini)

// Its bar, in the card's place and as wide, one line high; the cards under it
// in the column come up. It says what the board is doing:
// 처리 중… while its session works, 내 차례 when the board waits for the
// person (amber for a decision, blue for their own hand, as the lists colour
// them), else the state's name. It never opens by itself (the
// person may be busy in another card); pressed, it opens in its place.
function stripEl(b: Board): HTMLElement {
  const l = label(b);
  const turn = waits(b);
  const now = turn ? '내 차례' : b.state === 'going' ? '처리 중…' : l.text;
  const s = el('div', 'mstrip');
  s.dataset.id = String(b.id);
  s.draggable = true;
  s.tabIndex = 0;
  s.setAttribute('role', 'button');
  s.title = `${turn ? `내 차례(${l.text})` : now} · ${calledBy(b)}\n누르면 펼칩니다. 끌어서 다른 자리로 옮길 수 있습니다.`;
  s.onclick = () => setMini(b.id, false);
  s.onkeydown = (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    setMini(b.id, false);
  };
  // 펼치기 as a box, the pair of 줄이기's line (J-94); the strip's title says it.
  const go = el('span', 'mgo');
  go.append(icon('expand'));
  s.append(el('span', 'mdot'), el('span', 'mst', now), el('span', 'mtt', calledBy(b)), stageWord(b), go);
  return s;
}

// The work a board's session has running in the background, and since when
// (J-93, 12-22 user: "독립 뭐 검사? 그거 하는동안 기다려야하는데 … 이건 사실 아직
// 나한테 턴이 안온거잖아?"): when it ends, the board goes on by itself.
// What each is waiting for (its description, as the session wrote it), since
// when and how long, and what a watch saw last (12-24, user: "vscode 여기서
// 일할때도 머지기다리면 watch 돌려놓고 있다가 머지되면 이제 알아서 그 뒤에
// 확인할거하고"): its last line, a press away its last 20 lines.
function bgEl(b: Board): HTMLElement[] {
  if (!b.bg.length) return [];
  const box = el('div', 'bgwork');
  const watch = onlyWatch(b);
  box.title = watch ? `이 판이 뒤에서 지켜보고 있습니다. ${b.hand?.words === null ? '하시면' : '그 일이 되면'} 알아채고 스스로 이어서 일합니다. 멈춤을 누르면 지켜보기를 멈춥니다.` : `이 일이 끝나면 판이 스스로 이어서 일합니다. ${b.hand ? '' : '그때까지는 내 차례가 아닙니다. '}멈춤을 누르면 이 일까지 모두 멈춥니다.`;
  const line = el('span', undefined, `${watch ? '지켜보는 중' : '뒤에서 일하는 중'}: `);
  b.bg.forEach((t, i) => {
    line.append(`${i ? ' · ' : ''}${t.what || (t.kind === 'local_agent' ? '하위 에이전트' : '이름 없는 일')}`);
    if (t.since) line.append(`(${clock(t.since)}부터 · `, timeEl('nth', t.since), ')');
  });
  box.append(line);
  b.bg.forEach((t, i) => {
    if (!t.last) return;
    const key = `${b.id}:${i}:${t.what}`;
    const last = el('div', `bglast${tailOpen.has(key) ? ' on' : ''}`, `${b.bg.length > 1 ? `${t.what || `일 ${i + 1}`} · ` : ''}지금: ${t.last}`);
    last.dataset.act = 'bgtail';
    last.title = '눌러서 이 일이 찍은 끝 20줄 보기 · 다시 누르면 접기';
    last.onclick = (e) => {
      e.stopPropagation();
      if (tailOpen.has(key)) tailOpen.delete(key);
      else tailOpen.add(key);
      drawn = '';
      changed();
    };
    box.append(last);
    if (tailOpen.has(key)) box.append(el('pre', 'bgtail', t.tail.join('\n')));
  });
  return [box];
}
// The background lines opened to their last 20 lines, by board, place and description.
const tailOpen = new Set<string>();

// The board's conversation handed to a new session (J-120): one line, the card
// and what it shows staying as they were. 앞 세션으로 goes back to the one before.
function overEl(b: Board): HTMLElement | null {
  const t = b.takeover;
  const at = t.last ? clock(t.last.at) : '';
  // What one call to the model reads, before and after, in 만.
  const man = (n: number): string => `${Math.max(1, Math.round(n / 10_000))}만`;
  const size = t.last?.after ? ` · 한 번에 읽는 양 ${man(t.last.before)} → ${man(t.last.after)} 토큰` : '';
  const said =
    t.now === 'writing' ? (b.state === 'going' ? '새 세션에 넘기는 중 · 보낸 말은 새 세션이 이어서 답합니다' : '새 세션에 넘기는 중 · 지금 답해도 됩니다')
    : t.now === 'ready' ? `세션 이어받음 · ${at} · 다음 말부터 새 세션이 답합니다`
    : t.last?.kind === 'new' ? `세션 이어받음 · ${at}${size}`
    : t.last?.kind === 'back' ? `앞 세션으로 돌아옴 · ${at}`
    : '';
  if (!said) return null;
  const line = el('div', `prompt over${t.now === 'writing' ? ' writing' : ''}`, said);
  line.title = '판의 대화가 길어지면 새 세션이 같은 판을 이어받습니다. 요청, 하신 말씀 전부, 마지막 보고는 그대로 넘어가고, 나머지는 앞 세션이 글로 적어 넘깁니다.';
  if (t.back && t.now !== 'writing') {
    const back = el('button', 'x', '앞 세션으로');
    back.dataset.act = 'back';
    back.title = '이 판을 앞 세션이 다시 맡습니다. 그 사이 오간 말과 보고를 함께 넘깁니다. 그 뒤로는 이 판을 새 세션에 넘기지 않습니다.';
    back.disabled = b.state === 'going' || b.asks.length > 0 || b.bg.length > 0;
    back.onclick = (e) => {
      e.stopPropagation();
      void call('boards.back', { id: b.id })
        .catch((err: unknown) => toast('판', errText(err), 'red'))
        .then(() => refresh(b.id));
    };
    line.append(back);
  }
  return line;
}

// The board's own folder (J-119): where what its work makes goes, opened in
// Finder. Whether git has a name there is the person's own setting (12-25
// user: "개인의 세팅이라고 봐야할듯"): the card does not say, and the board's
// session asks when it is about to commit without one (flow.ts).
//
// Once the board has ended it says what Royal deleted there and what stayed
// (clean.ts); a board that waits at Showdown says so beforehand.
function folderEl(b: Board): HTMLElement | null {
  const ended = b.state === 'done' || b.state === 'folded';
  const c = ended ? b.cleaned : null;
  if (!b.folder) {
    if (!c?.gone) return null;
    const what = [...(c.trial ? ['리허설 자리'] : []), ...(c.repos || c.packages || !c.trial ? [freed(c)] : []), ...roomText(c)].join(' · ');
    const over = el('div', 'prompt place', `판 폴더 · 치웠습니다(${what})${savedText(c).length ? '' : '. 남길 것이 없었습니다'}`);
    for (const t of savedText(c)) over.append(el('div', 'cleaned', t));
    return over;
  }
  const line = el('div', 'prompt place', `판 폴더 · ${b.folder.path}`);
  line.title = '이 판이 받은 레포 복사본과 시험 결과가 모이는 폴더입니다. 판이 끝나면 다시 받을 수 있는 것(설치된 꾸러미, 원격에 다 있는 레포 복사본)만 지우고 나머지는 그대로 둡니다. 그 안의 리허설 자리(시험만 하려고 만든 것이 모이는 곳)는 통째로 지웁니다.';
  const open = el('button', 'x', '폴더 열기');
  open.dataset.act = 'folder';
  open.onclick = (e) => {
    e.stopPropagation();
    void call('shell.openBoardFolder', { id: b.id }).catch((err: unknown) => toast('판', errText(err).includes('no folder') ? '판 폴더가 없습니다. 다음에 이 판의 세션이 뜰 때 다시 만듭니다.' : errText(err), 'red'));
  };
  line.append(open);
  const trial = b.folder.trial;
  const more = c
    ? cleanedText(c)
    : [
        // What trials left for more than a day (J-160): how many and since when, not
        // how big. That is not known (clean-said.ts); that the disk fills, the
        // day's briefing says.
        ...(!ended && trial && Date.now() - Date.parse(trial.oldest) > 86_400_000 ? [`리허설 자리 ${trial.n.toLocaleString('en-US')}개 · 가장 오래된 것 ${monthDay(trial.oldest)}`] : []),
        ...(!ended && b.stage === 'Showdown' && b.state === 'mine' ? [`끝내면 이 폴더에서 ${trial ? '리허설 자리는 통째로 지우고, 그 밖에는 ' : ''}다시 받을 수 있는 것(설치된 꾸러미, 원격에 다 있는 레포 복사본)만 지우고 나머지는 둡니다`] : []),
      ];
  for (const t of more) line.append(el('div', 'cleaned', t));
  if (c?.list && c.trial?.state !== 'busy') (line.querySelector('.cleaned') as HTMLElement).title = `지운 레포 복사본의 주소와 커밋: ${c.list}`;
  if (c?.error) (line.lastElementChild as HTMLElement).title = c.error;
  if (c?.left.length) (line.lastElementChild as HTMLElement).title = c.left.map((l) => `${l.path}: ${STAYS[l.why]}`).join('\n');
  return line;
}

// Why a copy of a repository stayed, in the person's words.
const STAYS: Record<Cleaned['left'][number]['why'], string> = {
  changed: '커밋하지 않은 변경',
  new: '커밋하지 않은 새 파일',
  stash: '임시 보관(stash)',
  unpushed: '원격에 없는 커밋',
  noremote: '다시 받을 원격이 없음',
  silent: '원격에 확인하지 못함',
  ignored: 'git이 무시하는 파일',
  hidden: '숨겨 둔 변경',
  gitonly: '.git에만 있는 것',
  worktrees: '폴더 밖에 딸린 작업 트리',
  leaned: '남긴 레포가 기대는 원본',
  bare: '작업 트리가 없는 레포',
  busy: '쓰는 중',
  cannot: '지우지 못함',
  unknown: '확인하지 못함',
};
const disk = (bytes: number): string => (bytes >= 1 << 30 ? `${(bytes / (1 << 30)).toFixed(1)}GB` : `${Math.max(1, Math.round(bytes / (1 << 20)))}MB`);
// The size of what went, not of what the disk got back: files copied by cloning share their place on it.
const freed = (c: Cleaned): string => [`${disk(c.bytes)} 지움`, ...(c.repos ? [`레포 복사본 ${c.repos.toLocaleString('en-US')}개`] : []), ...(c.packages ? [`설치된 꾸러미 ${c.packages.toLocaleString('en-US')}개`] : [])].join(' · ');
const monthDay = (iso: string): string => {
  const d = new Date(iso);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// What a disk has free, as the Finder counts it.
export const gb = (bytes: number): string => `${Math.round(bytes / 1e9).toLocaleString('en-US')}GB`;
// (A small one frees too little to see in such numbers, and another program may have filled the disk meanwhile.)
const roomText = ({ trial: t }: Cleaned): string[] => (t?.free && t.free[1] - t.free[0] >= 1e9 ? [`디스크 남음 ${gb(t.free[0])} → ${gb(t.free[1])}`] : []);
// The commits that were nowhere else, saved from the folder for trials, and those that could not be.
const savedText = ({ trial: t }: Cleaned): string[] => [
  ...(t?.kept ? [`그 안에서 원격에 없던 커밋은 파일로 건져 둠 · ${t.kept.toLocaleString('en-US')}개 · ${t.keep}`] : []),
  ...(t?.lost ? [`다 건지지 못한 레포 ${t.lost.toLocaleString('en-US')}개 · ${t.unnamed?.length ? `${t.unnamed.slice(0, 3).join(', ')}${t.unnamed.length > 3 ? ' …' : ''}${t.lost > t.unnamed.length ? ` · 나머지는 ${t.keep}/not-kept.txt` : ''}` : `이름과 까닭은 ${t.keep}/not-kept.txt`}`] : []),
];
function cleanedText(c: Cleaned): string[] {
  if (c.state === 'going') return ['정리하는 중입니다'];
  if (c.state === 'failed') return ['폴더를 정리하지 못했습니다. Royal을 다시 켜면 다시 합니다'];
  const t = c.trial;
  if (t?.state === 'busy') {
    if (t.why === 'error') return ['리허설 자리를 비우지 못해 정리를 기다립니다. 한 시간마다 다시 해 보고, 하루가 지나도 안 되면 Royal을 켤 때마다 다시 합니다', ...savedText(c)];
    const why = { use: '리허설 자리에서 아직 도는 것이 있어', disk: '리허설 자리에 다른 디스크가 걸려 있어', room: '리허설 자리의 커밋을 건져 둘 자리가 디스크에 없어' }[t.why ?? 'use'];
    return [`${why} 정리를 기다립니다. 한 시간마다 다시 보고, 판이 끝난 지 하루가 지나면 그대로 지웁니다`, ...savedText(c)];
  }
  const by = new Map<string, number>();
  for (const l of c.left) by.set(STAYS[l.why], (by.get(STAYS[l.why]) ?? 0) + 1);
  return [
    ...(t ? [[`${t.stays ? `리허설 자리를 지움(그 밖에서 기대는 것 ${t.stays}개는 남김)` : '리허설 자리를 통째로 지움'}${t.stuck ? ' · 지우지 못한 파일이 있어 Royal을 다시 켜면 다시 합니다' : ''}`, ...roomText(c)].join(' · ')] : []),
    ...savedText(c),
    `${c.repos || c.packages ? `정리함 · ${freed(c)}` : t ? '그 밖에는 지울 것이 없었습니다' : '정리함 · 지울 것이 없었습니다'} · 남은 것 ${disk(c.rest)}${c.again ? ' · 쓰는 중이거나 확인하지 못한 것은 Royal을 다시 켜면 다시 봅니다' : ''}`,
    ...(c.left.length ? [`남긴 레포 복사본 ${c.left.length}개: ${[...by].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${w} ${n}`).join(' · ')}`] : []),
  ];
}

// What the strip shows, for its colours (style.css .pane.mini[data-min]).
const minKind = (b: Board): string => (waits(b) ? (byHand(b) ? 'ask' : 'turn') : b.state === 'going' ? 'busy' : 'rest');

// The head's 줄이기, on a card whose board has not ended.
// The ⋯ menu of a narrow card: its rows press the buttons it folds. Under the
// ⋯ on the page (a card hides what spills out of it), it goes at a press on a
// row, a press elsewhere, Escape, or when the page scrolls or resizes.
let moreBox: HTMLElement | null = null;
let moreAt: HTMLElement | null = null;
// The marks the week's numbers count (12-25, tally.ts): the session puts them,
// the person takes one off or puts one on with a press.
function markBtn(b: Board, kind: 'fixed' | 'undone', on: boolean, word: string, hint: string): HTMLElement {
  const x = el('button', 'x', word);
  x.dataset.act = `mark-${kind}`;
  x.title = hint;
  x.onclick = (e) => {
    e.stopPropagation();
    void call('boards.mark', { id: b.id, kind, on })
      .catch((err: unknown) => toast('판', errText(err), 'red'))
      .then(() => refresh(b.id));
  };
  return x;
}

// Whether the person's last word corrected the board.
function fixedEl(b: Board): HTMLElement | null {
  const m = b.marks.fixed;
  if (m?.on) {
    const line = el('div', 'prompt mark on', `바로잡음${m.text ? ` · ${m.text}` : ''}`);
    line.append(markBtn(b, 'fixed', false, '떼기', '이 말은 바로잡은 것이 아닙니다(숫자에서 빠짐)'));
    return line;
  }
  if (!b.marks.canFix || b.state === 'going') return null;
  const line = el('div', 'prompt mark');
  line.append(markBtn(b, 'fixed', true, '바로잡음 표시', '내 마지막 말이 판의 말이나 한 일을 바로잡은 것이면 누르세요(숫자에 셈)'));
  return line;
}

// Whether a real change of the board was taken back: a mark once there is one, a press on a board that is done.
function undoneEl(b: Board): HTMLElement | null {
  const m = b.marks.undone;
  if (!m?.on && b.state !== 'done') return null;
  const line = el('div', `mark${m?.on ? ' on' : ''}`, m?.on ? `되돌렸음${m.text ? ` · ${m.text}` : ''}` : '');
  line.append(m?.on ? markBtn(b, 'undone', false, '떼기', '되돌리지 않았습니다(숫자에서 빠짐)') : markBtn(b, 'undone', true, '되돌렸음 표시', '이 판이 실제로 넣은 것을 되돌렸으면 누르세요(숫자에 셈)'));
  return section('', '되돌림', line);
}

function closeMore(): void {
  moreBox?.remove();
  moreBox = null;
  moreAt = null;
  document.removeEventListener('mousedown', awayMore, true);
  document.removeEventListener('scroll', scrollMore, true);
  window.removeEventListener('resize', closeMore);
}
function awayMore(e: MouseEvent): void {
  const t = e.target as Node;
  if (moreBox && !moreBox.contains(t) && !moreAt?.contains(t)) closeMore();
}
// Only a scroll that moves the ⋯ (the page, or a place the ⋯ sits in) leaves
// the menu behind; others, such as the record below scrolling to its end, do not.
function scrollMore(e: Event): void {
  const t = e.target;
  if (moreAt && (t === document || (t instanceof Node && t.contains(moreAt)))) closeMore();
}
function openMore(anchor: HTMLElement, rows: [word: string, on: boolean, press: () => void][]): void {
  const again = moreAt === anchor;
  closeMore();
  if (again) return;
  const m = el('div', 'cmenu');
  m.setAttribute('role', 'menu');
  for (const [word, on, press] of rows) {
    const r = el('button', `mitem${on ? ' on' : ''}`, word);
    r.setAttribute('role', 'menuitem');
    r.onclick = () => {
      closeMore();
      press();
    };
    m.append(r);
  }
  m.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    closeMore();
    anchor.focus();
  });
  document.body.append(m);
  const a = anchor.getBoundingClientRect();
  m.style.top = `${Math.round(a.bottom + 4)}px`;
  m.style.right = `${Math.round(window.innerWidth - a.right)}px`;
  moreBox = m;
  moreAt = anchor;
  document.addEventListener('mousedown', awayMore, true);
  document.addEventListener('scroll', scrollMore, true);
  window.addEventListener('resize', closeMore);
  m.querySelector<HTMLButtonElement>('button')?.focus();
}

function minBtn(id: number): HTMLElement {
  const m = el('button', 'x ic');
  m.append(icon('min'));
  m.dataset.act = 'min';
  named(m, '줄이기', '카드를 자리에 둔 채 얇은 띠로 줄입니다. 띠에 처리 중, 끝나면 내 차례가 뜹니다. 띠를 누르면 펼칩니다.');
  m.onclick = (e) => {
    e.stopPropagation();
    setMini(id, true);
  };
  return m;
}

function setMini(id: number, on: boolean): void {
  if (on) mini.add(id);
  else mini.delete(id);
  keep();
  changed();
}

// A piece to copy, whole, under what it is, with its button.
function copyRow(what: string, text: string, act: string): HTMLElement {
  const row = el('div', 'runrow');
  const head = el('div', 'runh');
  const copy = el('button', 'x', '복사');
  copy.dataset.act = act;
  copy.title = '통째로 복사';
  copy.onclick = () =>
    void copyText(text).then((ok) => {
      copy.textContent = ok ? '복사함' : '복사 못 함';
      setTimeout(() => (copy.textContent = '복사'), 1500);
    });
  head.append(el('span', undefined, what), copy);
  row.append(head, el('pre', 'runcmd', text));
  return row;
}

// What the person sends someone else whose step a board waits for (J-161,
// 12-28 user: "그 남이 반영해달라고 말을 해야 반영을 시키는데 내 차례인줄 몰라서 한참
// 기다리다가 열어보고 알았음").
function wordsEl(words: string | null): HTMLElement[] {
  if (!words) return [];
  const box = el('div', 'run words');
  box.append(copyRow('보낼 말', words, 'copy-words'));
  return [box];
}

// How a board goes on once the step it waits for is done. A Call at Showdown
// may end the board (callOn): the session would not be told then.
function handSays(b: Board, h: NonNullable<Board['hand']>, u: CardUi): string {
  const mine = h.words === null;
  if (h.watched) return mine ? '하시면 판이 알아채고 스스로 이어 갑니다. Call을 누르지 않아도 됩니다.' : `그 사람이 아직 모르면 ${h.words ? '이 말을 보내' : '알려'} 주세요. 그 일이 되면 판이 알아채고 스스로 이어 갑니다. 전했거나 이미 아는 일이면 보류해 두셔도 이어 갑니다.`;
  const none = `지금은 지켜보지 않습니다. ${mine ? '하신 뒤' : '그 일이 되면'} `;
  if (!callOn(b, u).ends) return `${none}Call을 누르세요.`;
  return `${none}Raise로 '${mine ? '했습니다' : '됐습니다'}'라고 알려 주세요. 여기서 Call은 판을 끝냅니다.`;
}

const waitsOnWork = (b: Board): boolean => b.bg.length > 0 && !b.replying;

// The last words of a session since the person's.
function lastWords(items: Item[]): string {
  for (let i = items.length - 1; i >= 0 && items[i]!.kind !== 'me'; i--) {
    const it = items[i]!;
    if (it.kind === 'text') return it.text;
  }
  return '';
}

// What a working board's session says now, in its section of the card.
function nowEl(b: Board, items: Item[]): HTMLElement {
  // Its card block is for Royal (the analysis below shows it), not words to read here.
  const said = withoutBlock(lastWords(items));
  const e =
    // Its session writes the note for a new one (J-120): the last words on the log are of the report before.
    b.takeover.now === 'writing'
      ? el('div', 'muted', '판이 길어져 새 세션에 넘기는 중입니다. 보통 1분 안팎이고, 끝나면 새 세션이 이어서 답합니다.')
      : said
        ? markdown(said)
        : el('div', 'muted', waitsOnWork(b) ? '맡은 세션이 뒤에서 하는 일이 끝나기를 기다립니다.' : '맡은 세션이 일하는 중입니다.');
  e.dataset.now = '';
  return e;
}

function cardEl(b: Board, items: Item[]): HTMLElement {
  const u = uiOf(b.id);
  const ended = b.state === 'done' || b.state === 'folded';
  const going = b.state === 'going';
  // The chosen card's ring is put on in place (renderPanes): choosing is a press on the card.
  const pane = el('div', 'pane');
  pane.dataset.id = String(b.id);
  pane.addEventListener('mousedown', () => setFocus(b.id));
  // Small (줄이기), the card is its strip: the rest stays as it is, out of sight.
  pane.dataset.min = minKind(b);
  pane.append(stripEl(b));

  // The head (12-23 user, of the buttons that went under the title as they
  // grew: "디자인적으로 별론데 개선할 수 없나?"): as a window's title bar, the
  // title with 기록, 터미널, 줄이기 and ✕ on its right; under both, what the
  // board is: its state (멈춤 by it while it works), importance, session and
  // model; then the stages.
  const head = el('div', 'cs head');
  const dh = el('div', 'dh');
  dh.draggable = true;
  dh.dataset.id = String(b.id);
  dh.title = '끌어서 다른 자리로 옮기기';
  const left = el('div', 'dt');
  const l = label(b);
  const w = el('div', 'who');
  // The board's own model and effort level (12-21 user: "모델은 판마다 달라질 수 있으니까"), picked in place.
  const mc = el('button', 'mchip', pickLabel(b.pick));
  mc.dataset.act = 'model';
  mc.title = ended ? '이 판이 쓴 모델' : '이 판의 모델과 effort 고르기(다음 답부터)';
  mc.disabled = ended;
  mc.onclick = (e) => {
    e.stopPropagation();
    void openPicker(e.currentTarget as HTMLElement, b.pick, '이 판에만 걸립니다. 다음 답부터(답하는 중이면 그 답 뒤부터).', async (p) => {
      const nb = await call<Board>('boards.pick', { id: b.id, model: p.model ?? '', effort: p.effort ?? '' });
      await loadView(b.id);
      await loadList();
      drawn = '';
      changed();
      return nb.pick;
    }, { who: calledBy(b), busy: () => (open.get(b.id)?.view ?? b).state === 'going' });
  };
  // Importance is what the board is, not a press: on this line, its meaning by
  // it while the card is wide enough (style.css).
  const rank = el('span', 'rank', b.importance ?? '중요도 정하는 중');
  rank.title = b.meaning ? `중요도: ${b.meaning}` : '중요도';
  if (b.meaning) rank.append(el('span', 'rm', ` · ${short(b.meaning)}`));
  const state = el('span', `lbl ${l.cls}`, l.text);
  if (waits(b)) state.append(' · ', timeEl('ago', b.updatedAt));
  // ■ before the word (J-94): it stops the work behind too, the costliest press
  // here. By the state it ends, so the title line keeps its buttons.
  // Not while the session only writes its note for a new one (J-120): nothing of the board's work runs.
  // By a board that waits for the person's step too, while it watches for it (J-141).
  const stop = (going || (!ended && b.bg.length > 0)) && b.takeover.now !== 'writing' ? el('button', 'x stopb') : null;
  if (stop) {
    stop.append(icon('stop'), '멈춤');
    stop.dataset.act = 'stop';
    stop.title = going ? '도는 답과 뒤에서 도는 일을 모두 멈춥니다(판은 그대로, 다음 단추에서 같은 대화를 이어 감)' : `${onlyWatch(b) ? '지켜보기를' : '뒤에서 도는 일을 모두'} 멈춥니다. 판은 그대로 있${b.hand ? `고, ${b.hand.words === null ? '하신 뒤에' : '그 일이 되면'} 카드에 적힌 대로 알려 주시면 이어 갑니다` : '습니다'}`;
    stop.onclick = () => void stopBoard(b.id);
  }
  w.append(state, ...(stop ? [stop] : []), stageWord(b), rank, el('span', 'mono', who(b)), mc);
  // Shown on the preview card only (style.css .pane.preview).
  const pv = el('span', 'pvtag', '미리 보기');
  pv.title = '끝난 판을 잠깐 보는 카드입니다. 다른 끝난 판을 누르면 이 자리에서 바뀝니다. 계속 두려면 끌어서 놓으세요.';
  // Its name (12-24, user 10:54 via planning: "제목보다 뭔가 핵심단어로"), two
  // lines at most (style.css), and under it the line of what the work is. The
  // number is in the name's hover only, to match the records kept by it. The
  // agents name boards, and the person asks Iris for another name (J-121,
  // 12-24 user, of changing it here: "이거까진 필요없을거같아"). A board with no
  // name yet shows its title there.
  const t = el('div', `title${b.name ? '' : ' noname'}`, calledBy(b));
  t.title = `${aboutBy(b) ? `${aboutBy(b)}\n` : ''}판 번호 ${b.id}`;
  left.append(pv, t);
  if (aboutBy(b)) left.append(el('div', 'desc', aboutBy(b)));
  else if (!b.name && going) left.append(el('div', 'desc', '이름 짓는 중'));
  const hb = el('div', 'hbtn');
  // 기록 (K-84): what this board's session did, its tools included, under the
  // cards. A word: no picture says it to everyone (J-94).
  const rec = el('button', `x recb${termId === b.id ? ' on' : ''}`, W.record);
  rec.dataset.act = 'log';
  rec.title = `${W.record}\n이 판 세션이 한 일(도구 줄까지)을 아래에 엽니다`;
  rec.onclick = () => {
    termId = termId === b.id ? null : b.id;
    drawn = '';
    changed();
  };
  // 터미널 (K-84): this board's own shell tab in the terminal below, where the
  // board's session runs. Talking to the session stays on the card (12-22).
  const term = el('button', 'x ic');
  term.append(icon('term'));
  term.dataset.act = 'term';
  named(term, '터미널', '이 판 세션이 도는 폴더에서 셸을 아래 터미널에 엽니다(다시 누르면 그 탭으로)');
  term.onclick = () => openShellFor(`board-${b.id}`, `${calledBy(b)} · 셸`);
  const x = el('button', 'x ic');
  x.append(icon('close'));
  x.dataset.act = 'close';
  named(x, '카드 닫기', '판은 그대로 남습니다');
  x.onclick = (e) => {
    e.stopPropagation();
    closeCard(b.id);
  };
  // ⋯: in a narrow card 기록 and 터미널 fold into one menu, as a panel's 더
  // 보기 does (VS Code's views), so the title line still holds all its buttons
  // (style.css, below 400).
  const more = el('button', 'x ic more');
  more.append(icon('more'));
  more.dataset.act = 'menu';
  more.setAttribute('aria-haspopup', 'menu');
  named(more, '더 보기', `${W.record} · 터미널`);
  more.onclick = (e) => {
    e.stopPropagation();
    openMore(more, [
      [W.record, termId === b.id, () => rec.click()],
      ['터미널', false, () => term.click()],
    ]);
  };
  hb.append(rec, term, more, ...(ended ? [] : [minBtn(b.id)]), x);
  dh.draggable = true;
  dh.append(left, hb, w);
  head.append(dh, ...(b.steps ? [stepEl(b, b.steps)] : []), stepsEl(b));
  pane.append(head);
  const stale = staleEl(b.id);
  if (stale) pane.append(stale);

  // The person's prompt (and their last Raise), two lines until opened.
  const prompt = el('div', `prompt${u.prompt ? ' open' : ''}`, `${clock(b.createdAt)} · 사용자: ${b.task}`);
  prompt.title = '눌러서 다 보기';
  prompt.onclick = () => {
    u.prompt = !u.prompt;
    drawn = '';
    changed();
  };
  const ps = section('ps', '내 프롬프트', prompt);
  if (b.raised) ps.append(el('div', 'prompt raised', `${clock(b.raised.at)} · Raise: ${b.raised.text}`));
  const fixed = fixedEl(b);
  if (fixed) ps.append(fixed);
  // The material it opened with (a Slack thread others wrote, J-112): PLAN 3's
  // mark on a board, and the thread one press away.
  const mat = b.others ? open.get(b.id)?.view.material : null;
  if (mat) {
    const line = el('div', 'prompt mat', `자료 m-${mat.id} · 슬랙 ${channelLabel(mat.channel)} · 글 ${mat.messages}개 · 남이 쓴 글`);
    const look = el('button', 'x', '보기');
    look.onclick = () => window.dispatchEvent(new CustomEvent('royal:open-material', { detail: mat.id }));
    line.append(look);
    ps.append(line);
  }
  // Side tasks (12-24): the board it was opened for, and those it handed to
  // Iris with what the person said of each; a board still there one press away.
  const goTo = (line: HTMLElement, id: number): void => {
    if (!byId(id)) return;
    const look = el('button', 'x', '보기');
    look.onclick = () => void showBoard(id);
    line.append(look);
  };
  if (b.from) {
    const line = el('div', 'prompt hand', `곁가지 · ${calledBy(b.from)} 판에서 넘어옴`);
    goTo(line, b.from.board);
    ps.append(line);
  }
  for (const h of b.handoffs) {
    const said = h.state === 'asking' ? '답을 기다림' : h.state === 'declined' ? '열지 않음' : h.opened ? `새 판 ${calledBy(h.opened)}` : '새 판 열림(지운 판)';
    const line = el('div', `prompt hand ${h.state}`, `곁가지 넘김 · ${said} · ${h.request}`);
    line.dataset.handoff = String(h.id);
    if (h.opened) goTo(line, h.opened.id);
    else if (h.state === 'asking') {
      const look = el('button', 'x', '보기');
      look.onclick = () => showSide(h.id);
      line.append(look);
    }
    ps.append(line);
  }
  const over = overEl(b);
  if (over) ps.append(over);
  const place = folderEl(b);
  if (place) ps.append(place);
  pane.append(ps);

  // While the session works: what it says it is doing now, and how long it has
  // been quiet; the work it has running in the background, and since when
  // (J-93). Waiting on that work only, it is not thinking: no clock for that.
  if (going) pane.append(section('ana', `지금 · ${who(b)}`, nowEl(b, items), ...bgEl(b), ...(waitsOnWork(b) ? [] : [workingEl()])));

  // What the person is to do themselves, and that the board sees it done and
  // goes on by itself (J-141, 12-27 user: "Pr 머지를 기다리는데 말을 안해줘서 내가
  // 알 수 없었어"); under it the watch, as while it works.
  if (b.hand && !ended && !going)
    pane.append(
      section(
        'hand',
        `${b.hand.words === null ? '내가' : '다른 사람이'} 할 일 · ${who(b)}`,
        el('div', 'handwhat', b.hand.what || (b.card?.run.length ? "아래 '손으로 할 것'에 있습니다" : '보고에 적혀 있습니다')),
        ...wordsEl(b.hand.words),
        el('div', 'muted handsays', handSays(b, b.hand, u)),
        ...bgEl(b),
      ),
    );

  // The analysis from the last report's card (its first rows), or the
  // report's words when it had no card, folded. 더 보기 opens what the agent
  // wrote, whole, not the rest of the summary (J-75 3, 12-21 user: "더 보기는
  // 원본"); with no words of its own, the whole summary.
  const moreLink = (): HTMLElement => {
    const more = el('a', undefined, u.more ? '접기' : '더 보기');
    more.dataset.act = 'more';
    more.onclick = () => {
      u.more = !u.more;
      drawn = '';
      changed();
    };
    return more;
  };
  const whole = b.words.trim();
  // A late report of an earlier step says so (J-159): its options are of that one.
  const aboutStep = b.about ? `스텝 ${b.about}의 보고 · ` : '';
  if (b.card?.analysis.length) {
    const s = section('ana', `분석 · ${aboutStep}${who(b)}`);
    if (whole || b.card.analysis.length > 3) s.querySelector('.sl')!.append(moreLink());
    if (u.more && whole) {
      const md = leads(markdown(whole));
      md.classList.add('orig');
      s.append(md);
    } else {
      const dl = el('dl');
      for (const [k, v] of u.more ? b.card.analysis : b.card.analysis.slice(0, 3)) {
        // The rows' names take the head colour (style.css --lead); 추천 stands out.
        const rec = /^\s*추천/.test(k) ? 'rec' : undefined;
        dl.append(el('dt', rec, k), el('dd', rec, v));
      }
      s.append(dl);
    }
    pane.append(s);
  } else if (whole && !going) {
    const s = section('ana', `보고 · ${aboutStep}${who(b)}`);
    const md = leads(markdown(whole));
    // A long report shows its start until it is opened.
    if (whole.length > 360 || whole.split('\n').length > 6) {
      s.querySelector('.sl')!.append(moreLink());
      if (!u.more) md.classList.add('folded');
    }
    s.append(md);
    pane.append(s);
  }
  // What the person does by hand (commands, values, pieces to change), whole
  // and never folded, each with a copy button (12-21 user: "내가 cli를 받아야하는데
  // 풀로 글이 다 안나오고 요약만 되니까 내가 cli를 받을 수 없는 현상이 나타나";
  // 12-24 user 14:47 via planning: "전부 다 복사할 수 있는 형태로").
  if (b.card?.run.length) pane.append(section('run', `손으로 할 것 · ${who(b)}`, ...b.card.run.map(([what, cmd], i) => copyRow(what || `할 것 ${i + 1}`, cmd, `copy-${i}`))));
  if (b.card?.lines.length) {
    const ul = el('ul', 'lines');
    for (const [k, v] of b.card.lines) {
      const row = el('li');
      row.append(el('b', undefined, k), v);
      ul.append(row);
    }
    pane.append(section('ana', '단계마다 한 줄', ul));
  }

  // Why it is put off, folded or over.
  if (b.state === 'later') pane.append(section('', '상태', el('div', undefined, `보류(Check) · 다시 볼 조건: ${b.note || '(적지 않음)'}`)));
  if (b.state === 'folded') pane.append(section('', '상태', el('div', undefined, `접음(Fold) · 이유: ${b.note || '(적지 않음)'}`)));
  if (b.state === 'done') pane.append(section('', '상태', el('div', undefined, 'Showdown: 끝남. 기록은 남아 있습니다.')));
  const undone = undoneEl(b);
  if (undone) pane.append(undone);

  // The session waits for the person's hand: an approval or its own question.
  if (b.asks.length) pane.append(section('rec', `사람 차례 · ${who(b)}`, ...b.asks.map((a) => askEl(a, (id, allow, ans) => void answer(b.id, id, allow, ans), `'${calledBy(b)}' 판이`, `bd${b.id}`))));

  // The steps the report offers (J-159): what a Call of an option settles.
  if (b.offered && !ended && !going && !b.asks.length) pane.append(section('offer', `${b.steps ? '바뀐 스텝' : `스텝 ${b.offered.list.length}개`} · ${!b.card?.options.length ? '아무것도 적지 않고 ' : b.offered.by.length === b.card.options.length ? '번호를 골라 ' : `${b.offered.by.join(' · ')}번을 `}Call하면 ${b.steps ? '이렇게 바뀝니다' : '이대로 정해집니다'}`, stepRows(b.offered.list, b.offered.from, null)));

  // The options to choose from, the recommended first, and the person's own
  // words: those alone while the board has gone on by itself under them (took).
  if (!ended && !going && !b.asks.length) pane.append(optionsEl(b, u));
  else if (going && u.keep) pane.append(optionsEl(b, u, true));

  // The buttons, and what the person is asked for Check and Fold.
  if (!ended) pane.append(footEl(b, u, going));
  return pane;
}

// working: the board works, so there is nothing to choose, and what the person
// writes waits for their next turn.
function optionsEl(b: Board, u: CardUi, working = false): HTMLElement {
  const opts = working ? [] : (b.card?.options ?? []);
  const s = section('rec', opts.length ? `추천 · ${who(b)}` : '직접 입력');
  const radios: HTMLInputElement[] = [];
  const pickRow = (value: string, on: boolean, body: HTMLElement): HTMLLabelElement => {
    const o = el('label', `opt${on ? ' sel' : ''}`);
    const r = el('input');
    r.type = 'radio';
    r.name = `pick-${b.id}`;
    r.value = value;
    r.checked = on;
    r.onchange = () => {
      u.pick = value;
      drawn = '';
      changed();
    };
    radios.push(r);
    o.append(r, body);
    return o;
  };
  opts.forEach(([what, why], i) => {
    const n = String(i + 1);
    const t = el('div');
    const top = el('div');
    if (i === 0) top.append(el('span', 'badge', '추천'));
    top.append(el('b', undefined, `${n}. `), what);
    t.append(top);
    if (why) t.append(el('div', 'why', why));
    s.append(pickRow(n, u.pick === n, t));
  });
  if (opts.length && offersEnd(b)) {
    const t = el('div');
    t.append(el('b', undefined, '여기서 끝내기'), el('div', 'why', '남은 것은 하지 않고 판을 끝냅니다.'));
    s.append(pickRow('end', u.pick === 'end', t));
  }
  // The own words: a box like the Iris window's (12-21 user: "지금 내가 쓰는 이런
  // 창 같으면 좋겠어 이건 사진첨부도 되니까"): several lines (Enter = Raise,
  // Shift+Enter = a new line), and pictures pasted, dropped or picked with +,
  // shown small with ✕. They go with Raise and with Call on the own plan.
  const free = el('textarea', 'free');
  free.dataset.id = String(b.id);
  free.dataset.act = 'own';
  free.rows = 1;
  free.value = u.own;
  free.placeholder = '직접 입력: 생각 · 질문 · 다른 안 · 사진';
  free.title = 'Enter = Raise, Shift+Enter = 줄바꿈. 사진은 붙여 넣기 · 끌어 놓기 · +';
  free.spellcheck = false;
  // A picture put on or taken off leaves the caret in the box, as in Iris's
  // boxes (talkbox.ts): on the page, the next digit typed would press a button.
  const addPics = (files: File[]): void => {
    readPictures(files, u.pics.length, (why) => toast(calledBy(b), why, 'red'), (p) => {
      u.pics.push(p);
      changed();
    });
    free.focus();
  };
  const plus = el('button', 'x pplus', '+');
  plus.dataset.act = 'pics';
  plus.title = '사진 붙이기(붙여 넣기 · 끌어 놓기도 됨)';
  const file = el('input');
  file.type = 'file';
  file.accept = PICTURE_TYPES;
  file.multiple = true;
  file.hidden = true;
  file.onchange = () => {
    if (file.files) addPics([...file.files]);
    file.value = '';
  };
  plus.onclick = () => file.click();
  const line = el('div', 'freeline');
  line.append(free, plus, file);
  const fw = el('div');
  fw.style.flex = '1';
  fw.style.minWidth = '0';
  if (u.pics.length)
    fw.append(
      thumbsEl(u.pics, (i) => {
        u.pics.splice(i, 1);
        free.focus();
        changed();
      }),
    );
  fw.append(line);
  const own = pickRow('own', u.pick === 'own' || !opts.length, fw);
  // One line until the words need more, up to about ten, then a bar: the page sizes
  // the box to its words whenever it lays it out (style.css field-sizing). Measured
  // once here instead, a box drawn out of sight (a card made small) kept a height of
  // nothing and showed half a line when the card opened (12-22 user's picture).
  free.onpaste = (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    addPics(files);
  };
  // A picture dropped on the options goes with the own words (not taken for a board dragged in).
  s.ondragover = (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  };
  s.ondrop = (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    addPics([...e.dataTransfer.files]);
  };
  free.oninput = () => {
    u.own = free.value;
    if (u.pick !== 'own' && free.value.trim() && opts.length) {
      u.pick = 'own';
      s.querySelectorAll('.opt').forEach((x) => x.classList.toggle('sel', x === own));
      radios.forEach((r) => {
        r.checked = r.value === 'own';
      });
      // The card shows the choice already: it is not drawn again under the caret for it.
      const c = cardNodes.get(b.id);
      if (c) c.ui = cardUi(b.id);
    }
    callSays(s.closest('.pane'), b, u);
  };
  // Writing in the box means a Raise (12-22 user: "빈 칸을 쓴다는건 raise를 하겠다는거니까"):
  // Enter sends the words as a Raise, never as a Call. With the caret in the box
  // a digit is a letter, the box empty or not (J-145, 12-27 user: "그 대화창에
  // 포커싱 가있으면 숫자는 그냥 눌리게 해줘야할듯"): the number keys press the
  // buttons from outside it only (cardKey).
  free.onkeydown = (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    if (!working) void raise(b);
  };
  s.append(own);
  if (working) s.append(el('div', 'muted', '판이 스스로 이어서 일하는 중이라 지금은 보내지 않습니다. 쓰신 글은 그대로 있고, 다음 내 차례에 보낼 수 있습니다.'));
  return s;
}



// Whether a Call goes in the person's own words: that row is chosen, or the
// report has no options and they wrote some (callBoard).
const inOwnWords = (b: Board, u: CardUi): boolean => (b.card?.options.length ? u.pick === 'own' : !!u.own.trim());
// Whether the card shows the end as a choice of its own: at Showdown an option
// of the report is work still to do, and its Call goes on (Boards.callOf).
const offersEnd = (b: Board): boolean => b.stage === 'Showdown' && !!b.card?.options.length;
// What a Call does on the chosen option, as the core will do it (Board.calls).
// Of the person's own words it is known only that they go on.
const callOn = (b: Board, u: CardUi): Board['calls'][number] =>
  u.pick === 'end' && offersEnd(b)
    ? { ends: true, step: null, to: null }
    : ((inOwnWords(b, u) ? null : b.calls[b.card?.options.length ? Number(u.pick) - 1 : 0]) ?? { ends: false, step: null, to: nextStage(b) });

// Where a Call takes the board: the step it starts or goes back to (J-159),
// the earlier stage (J-82), or the next one.
const callTo = (b: Board, u: CardUi): string | null => {
  const c = callOn(b, u);
  return [c.step ? `스텝 ${c.step}` : '', c.to ?? ''].filter(Boolean).join(' ') || null;
};

// Call's small words: where the chosen option takes the board ('1번으로 Flop').
function callText(b: Board, u: CardUi, going: boolean): string {
  const opts = b.card?.options ?? [];
  const how = inOwnWords(b, u) ? '입력한 안으로 ' : opts.length ? `${u.pick}번으로 ` : '';
  return going ? '진행 중' : callOn(b, u).ends ? '끝내기' : `${how}${callTo(b, u) ?? '이어 가기'}`;
}

// The same in place, with the warning by it, as words are typed: a Call in the
// person's own words may do another thing than the option chosen before.
function callSays(pane: Element | null, b: Board, u: CardUi): void {
  const small = pane?.querySelector('[data-act="call"] span');
  const text = callText(b, u, b.state === 'going');
  if (small && small.textContent !== text) small.textContent = text;
  const warn = pane?.querySelector<HTMLElement>('.result.warn');
  if (warn) warn.hidden = !callOn(b, u).ends;
  const says = pane?.querySelector('.handsays');
  if (says && b.hand) says.textContent = handSays(b, b.hand, u);
}

function footEl(b: Board, u: CardUi, going: boolean): HTMLElement {
  const foot = el('div', 'cs foot');
  const btns = el('div', 'btns');
  const canCall = !going && !b.asks.length;
  const sub = callText(b, u, going);
  const mk = (act: string, name: string, small: string, cls: string, on: boolean, run: () => void): void => {
    const x = el('button', `btn ${cls}`.trim());
    x.dataset.act = act;
    x.disabled = !on;
    // The key that presses it on the chosen card (cardKey).
    const key = Object.keys(KEY_ACT).find((k) => KEY_ACT[k] === act);
    if (key) x.title = `${name}: 키 ${key}(고른 판에서)`;
    x.append(el('b', undefined, name), el('span', undefined, small), ...(key ? [el('i', 'kn', key)] : []));
    // A button pressed with the mouse does not keep the keys (12-22 user: Enter
    // went in as a Call), and Enter or Space never press one: the number keys do.
    x.onmousedown = (e) => e.preventDefault();
    x.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') e.preventDefault();
    };
    x.onclick = run;
    btns.append(x);
  };
  mk('call', 'Call', sub, 'call', canCall, () => void callBoard(b));
  mk('raise', 'Raise', '고쳐서 다시', 'raise', canCall, () => void raise(b));
  mk('check', 'Check', '보류', '', canCall && b.state !== 'later', () => askFor(b.id, 'check'));
  mk('fold', 'Fold', '접는다', 'fold', !going, () => askFor(b.id, 'fold'));
  foot.append(btns);
  // A Call that ends a board with steps still to do says so before it is
  // pressed (words typed may make it one that does: callSays).
  if (canCall && b.stage === 'Showdown' && stepsLeft(b)) {
    const warn = el('div', 'result warn', `남은 스텝이 ${stepsLeft(b)}개 있습니다. Call하면 하지 않고 끝냅니다. 더 하시려면 Raise로 말씀해 주세요.`);
    warn.hidden = !callOn(b, u).ends;
    foot.append(warn);
  }
  if (u.ask) {
    const a = el('div', 'ask');
    const inp = el('input');
    inp.id = `ask-${b.id}`;
    inp.value = u.note;
    inp.placeholder = u.ask === 'check' ? '예: 12-23 오전 · 다른 판이 끝나면' : '예: 이번에는 안 하기로 함';
    inp.oninput = () => {
      u.note = inp.value;
    };
    const which = u.ask;
    const go = el('button', 'sb pri', which === 'check' ? '보류' : u.archive ? '접고 보관' : '접기');
    go.dataset.act = which === 'check' ? 'checkOk' : 'foldOk';
    go.onclick = () => void putAside(b, which === 'check' ? 'check' : 'fold');
    inp.onkeydown = (e) => {
      if (e.key === 'Enter' && !e.isComposing) go.click();
      if (e.key === 'Escape') askFor(b.id, '');
    };
    a.append(which === 'check' ? '다시 볼 날짜 · 조건 ' : u.archive ? '아직 안 끝난 판입니다. 접고 보관할까요? 접는 이유 ' : '접는 이유 ', inp, go);
    foot.append(a);
  }
  if (u.result) foot.append(el('div', 'result', u.result));
  return foot;
}

// What a card is drawn from: the board's side (its record, what its session
// said, the model, the 터미널 button) and the person's choices on the card.
// The words being typed are in neither: the boxes keep them, so typing never
// draws the card again under the caret (12-21).
const baseKey = (id: number, o: Open): string => JSON.stringify([o.rev, pickLabel(o.view.pick), termId === id, missed.get(id) ?? null]);
// What its session has said and done so far, which the card shows while it
// works. (The words themselves: a log that is full keeps its length.)
const nowKey = (o: Open): string => (o.view.state === 'going' ? `${o.items.length} ${o.items.at(-1)?.kind} ${lastWords(o.items)}` : '');
const uiKey = (u: CardUi): string => JSON.stringify([u.pick, u.ask, u.archive, u.more, u.prompt, u.result, u.steps, u.pics.length, u.keep]);
// A card's own screen state: its UI, and the background lines opened to their last lines (bgEl).
const cardUi = (id: number): string => uiKey(uiOf(id)) + JSON.stringify([...tailOpen].filter((k) => k.startsWith(`${id}:`)));

// A card is drawn again only when what it shows changed. While a Korean
// syllable is being put together in it, it waits for the syllable: a new box
// in its place would break the syllable off.
function cardFor(id: number): HTMLElement | null {
  const o = open.get(id);
  if (!o) return blankFor(id);
  const base = baseKey(id, o);
  const ui = cardUi(id);
  const now = nowKey(o);
  const had = cardNodes.get(id);
  if (had && had.base === base && had.ui === ui) {
    // Words that come as it works go in their own place: the card stays, and the button under the mouse with it.
    if (had.now !== now) {
      had.now = now;
      had.node.querySelector('[data-now]')?.replaceWith(nowEl(o.view, o.items));
      had.node.querySelector('.imwork')?.replaceWith(workingEl());
    }
    return had.node;
  }
  if (had && composing && had.node.contains(document.activeElement)) {
    late = true;
    return had.node;
  }
  const node = cardEl(o.view, o.items);
  cardNodes.set(id, { base, ui, now, node });
  return node;
}

// On a card whose newest did not come (loadView): what is drawn is the last
// that did, and why, with a press to ask again.
function staleEl(id: number): HTMLElement | null {
  const why = missed.get(id);
  if (!why) return null;
  const s = el('div', 'cs stale');
  const again = el('button', 'x', '다시');
  again.dataset.act = 'again';
  again.onclick = () => {
    missed.delete(id);
    void refresh(id);
  };
  s.append(el('span', undefined, `지금 모습을 가져오지 못해 앞서 가져온 것을 보여 줍니다. 까닭: ${why}`), again);
  return s;
}

// A card in its place while its board has not come: on its way (shown only once
// it takes a while, style.css), or why it did not, with a press to ask again.
function blankFor(id: number): HTMLElement | null {
  const b = boards.find((x) => x.id === id);
  if (!b) return null;
  const why = missed.get(id);
  const base = `blank ${why ?? ''} ${JSON.stringify([label(b), calledBy(b)])}`;
  const had = cardNodes.get(id);
  if (had?.base === base) return had.node;
  const pane = el('div', `pane blank${why ? '' : ' coming'}`);
  pane.dataset.id = String(id);
  pane.dataset.min = minKind(b);
  pane.addEventListener('mousedown', () => setFocus(id));
  const head = el('div', 'cs head');
  const dh = el('div', 'dh');
  const left = el('div', 'dt');
  left.append(el('div', 'title', calledBy(b)));
  const hb = el('div', 'hbtn');
  const x = el('button', 'x ic');
  x.append(icon('close'));
  x.dataset.act = 'close';
  named(x, '카드 닫기', '판은 그대로 남습니다');
  x.onclick = (e) => {
    e.stopPropagation();
    closeCard(id);
  };
  hb.append(x);
  dh.append(left, hb);
  head.append(dh);
  const body = section('why', why ? '이 판을 열지 못했습니다' : '여는 중');
  if (why) {
    const again = el('button', 'sb pri', '다시 열기');
    again.dataset.act = 'again';
    again.onclick = () => {
      missed.delete(id);
      void openBoard(id, false);
    };
    body.append(el('div', undefined, `까닭: ${why}`), el('div', 'muted', '판과 그 기록은 그대로 있습니다. 다시 열어도 같으면 하던 답이 끝난 뒤 Royal을 껐다 켜 보세요.'), again);
  } else body.append(el('div', 'muted', '판의 내용을 가져오고 있습니다.'));
  pane.append(stripEl(b), head, body);
  cardNodes.set(id, { base, ui: '', now: '', node: pane });
  return pane;
}

// Where the person is in a card (a box, a button), to be given back at once
// if that spot is drawn again or moved: the same element when it is still in
// the page, else its new copy in the same card, with the caret where it was.
function typingAt(main: HTMLElement): (() => void) | null {
  const a = document.activeElement;
  if (!(a instanceof HTMLElement) || !main.contains(a)) return null;
  const id = a.closest<HTMLElement>('.pane')?.dataset.id;
  const sel = a.dataset.act
    ? `[data-act="${a.dataset.act}"]`
    : a.id
      ? `#${CSS.escape(a.id)}`
      : a instanceof HTMLInputElement && a.name
        ? `input[name="${CSS.escape(a.name)}"][value="${CSS.escape(a.value)}"]`
        : null;
  const box = a instanceof HTMLInputElement || a instanceof HTMLTextAreaElement ? a : null;
  const caret = box && box.selectionStart !== null ? { from: box.selectionStart, to: box.selectionEnd ?? box.selectionStart, dir: box.selectionDirection ?? 'none', left: box instanceof HTMLInputElement ? box.scrollLeft : 0 } : null;
  return () => {
    if (document.activeElement === a) return;
    const to = a.isConnected ? a : id && sel ? main.querySelector<HTMLElement>(`.pane[data-id="${id}"] ${sel}`) : null;
    if (!to) return;
    to.focus({ preventScroll: true });
    if (caret && (to instanceof HTMLInputElement || to instanceof HTMLTextAreaElement)) {
      try {
        to.setSelectionRange(caret.from, caret.to, caret.dir);
        if (to instanceof HTMLInputElement) to.scrollLeft = caret.left;
      } catch {
        // A kind of box without a caret.
      }
    }
  };
}

// The cards in their columns. What is in place stays in place: Chrome takes
// the focus off an element taken out of the page, even to put it back at
// once, and the screen is drawn again at every event (12-21: a describing
// step every second or two moved every card, and a Raise could not be
// typed). Columns, their handles and the cards are kept and only what
// changed is touched; when the spot the person is in had to change, the
// focus and the caret come back in the same moment.
function renderPanes(): void {
  const main = $('board-main');
  const back = typingAt(main);
  const have = [...main.children] as HTMLElement[];
  const olds = have.filter((n) => n.classList.contains('colx'));
  const sashes = have.filter((n) => n.classList.contains('sash'));
  // A side task's card is at the right end, in a place of its own.
  const side = sideCard((id) => {
    const b = boards.find((x) => x.id === id);
    return b ? { ended: b.state === 'done' || b.state === 'folded', look: () => void showBoard(id) } : null;
  });
  const many = openIds().length + (side ? 1 : 0) > 1;
  const kids: HTMLElement[] = [];
  cols.forEach((c, ci) => {
    if (ci) {
      const sash = sashes[ci - 1] ?? el('div', 'sash');
      sash.dataset.ci = String(ci - 1);
      kids.push(sash);
    }
    const col = olds[ci] ?? el('div', 'colx');
    // Its width, and the narrowest it goes to fit before the cards scroll (READ_W, BAR_W).
    const w = colW[ci] ?? COL_W;
    const bars = c.every((id) => mini.has(id));
    const basis = `${bars ? Math.min(w, BAR_W) : w}px`;
    const least = `${bars ? Math.min(w, BAR_W) : Math.min(w, READ_W)}px`;
    if (col.style.flexBasis !== basis) col.style.flexBasis = basis;
    if (col.style.minWidth !== least) col.style.minWidth = least;
    const cards: HTMLElement[] = [];
    for (const id of c) {
      const node = cardFor(id);
      if (!node) continue;
      node.classList.toggle('focus', many && focusId === id && !sideAt() && !mini.has(id));
      node.classList.toggle('preview', previewId === id);
      node.classList.toggle('mini', mini.has(id));
      cards.push(node);
    }
    place(col, cards);
    kids.push(col);
  });
  if (side) {
    side.classList.toggle('focus', many && sideAt());
    const col = main.querySelector<HTMLElement>(':scope > .sidecol') ?? el('div', 'sidecol');
    place(col, [side]);
    kids.push(col);
  }
  // A card that comes before it (a board Iris opened) does not push it away from
  // under the mouse of the person who reads it.
  const stays = side && sideAt() && side.isConnected && olds.length !== cols.length ? side.getBoundingClientRect().left : null;
  place(main, kids);
  if (stays !== null) main.scrollLeft += side!.getBoundingClientRect().left - stays;
  main.classList.toggle('one', cols.length <= 1 && openIds().length <= 1 && !side);
  back?.();
}

// The keys on the chosen card (J-75 4, 12-21 user: "1은 Call, 2는 Raise"):
// 1 Call · 2 Raise · 3 Check · 4 Fold, as the small numbers on the buttons
// show, and ↑ ↓ through the options (their numbers are 1 · 2 · 3 too, so
// the number keys do not pick them). Only the chosen card when several are
// open; app.ts leaves out typing, the terminal, menus and the greeting.
const KEY_ACT: Record<string, string> = { '1': 'call', '2': 'raise', '3': 'check', '4': 'fold' };

// Presses a button on a board's card, as its key would.
function pressOn(id: number, act: string): boolean {
  const btn = document.querySelector<HTMLButtonElement>(`#board-main .pane[data-id="${id}"] .foot [data-act="${act}"]`);
  if (!btn || btn.disabled) return false;
  btn.click();
  return true;
}

export function cardKey(key: string): boolean {
  // At a side task's card they are for no board's: a digit there would press a
  // button of the board beside it.
  if (sideAt()) return false;
  const ids = openIds();
  const id = focusId !== null && ids.includes(focusId) ? focusId : ids.length === 1 ? ids[0]! : null;
  const o = id === null ? undefined : open.get(id);
  const pane = id === null ? null : document.querySelector<HTMLElement>(`#board-main .pane[data-id="${id}"]`);
  // A small card (줄이기) takes no keys: its buttons are out of sight.
  if (id === null || !o || !pane || mini.has(id)) return false;
  const act = KEY_ACT[key];
  if (act) return pressOn(id, act);
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return false;
  const b = o.view;
  const opts = b.card?.options ?? [];
  if (!opts.length || b.state !== 'mine' || b.asks.length) return false;
  const order = [...opts.map((_, i) => String(i + 1)), ...(offersEnd(b) ? ['end'] : []), 'own'];
  const u = uiOf(id);
  const at = Math.max(0, order.indexOf(u.pick));
  u.pick = order[Math.max(0, Math.min(order.length - 1, at + (key === 'ArrowDown' ? 1 : -1)))]!;
  drawn = '';
  changed();
  return true;
}

// The 기록 panel: what the chosen board's session did, its tools included. It
// follows the end only when it was at the end (reading further up stays put).
let termHead = '';
let termEnd = true;
function renderTerm(): void {
  const t = $('bd-term');
  const o = termId !== null ? open.get(termId) : undefined;
  t.hidden = !o;
  if (!o) {
    termHead = '';
    t.replaceChildren();
    return;
  }
  const head = [calledBy(o.view), aboutBy(o.view), who(o.view)].filter(Boolean).join(' · ');
  // Another board's lines start in a box of their own.
  let body = t.dataset.id === String(termId) ? t.querySelector<HTMLElement>('.tb') : null;
  const fresh = !body;
  if (!body) {
    body = el('div', 'tb');
    const b = body;
    const atEnd = (): void => {
      termEnd = b.scrollTop + b.clientHeight >= b.scrollHeight - 30;
    };
    b.addEventListener('scroll', atEnd);
    // A fold opened to read is where the person is, though nothing scrolled (toggle does not bubble).
    b.addEventListener('toggle', atEnd, true);
    termEnd = true;
    t.dataset.id = String(termId);
    t.replaceChildren(el('div', 'th'), body);
  }
  if (fresh || head !== termHead) {
    termHead = head;
    const close = el('button', undefined, '✕');
    close.onclick = () => {
      termId = null;
      drawn = '';
      changed();
    };
    t.querySelector('.th')!.replaceChildren(el('span', undefined, head), close);
  }
  const none = (): HTMLElement[] => (o.items.length ? [] : [el('div', 'muted', '이 앱을 켠 뒤로 이 판 세션이 한 일이 아직 없습니다.')]);
  if (putLines(body, o.items, { again: fresh, before: none }) && termEnd) body.scrollTop = body.scrollHeight;
}

export function renderBoards(): void {
  const key = JSON.stringify([boards, cols, focusId, [...unfolded], sidesKey()]);
  if (key !== drawn) {
    drawn = key;
    renderList();
  }
  renderPanes();
  renderTerm();
}

// ---- Actions

async function refresh(id: number): Promise<void> {
  await loadView(id);
  await loadList();
  drawn = '';
  changed();
}

// A word that did not go: what the person wrote stays, in its box too when the
// board has just gone on by itself (took).
function notSent(b: Board, e: unknown): void {
  const u = uiOf(b.id);
  sent.delete(b.id);
  u.keep = !!u.own.trim() || u.pics.length > 0;
  toast('판', errText(e) === 'the board is working' ? '판이 방금 이어서 일하기 시작해 보내지 않았습니다. 다음 내 차례에 보내 주세요.' : errText(e), 'red');
}

async function callBoard(b: Board): Promise<void> {
  const u = uiOf(b.id);
  const opts = b.card?.options ?? [];
  const own = u.pick === 'own' || !opts.length;
  if (own && opts.length && !u.own.trim()) {
    u.result = '직접 입력이 비어 있습니다.';
    drawn = '';
    changed();
    return;
  }
  const pick: number | 'own' | 'end' | undefined = own ? (u.own.trim() ? 'own' : undefined) : u.pick === 'end' ? 'end' : Number(u.pick);
  sent.add(b.id);
  try {
    const images = pick === 'own' ? u.pics.map(({ mediaType, data }) => ({ mediaType, data })) : undefined;
    const next = callTo(b, u);
    const { ends } = callOn(b, u);
    await call('boards.press', { id: b.id, button: 'call', pick, text: pick === 'own' ? u.own : undefined, images });
    u.result = ends ? '' : `${pick === 'own' ? '입력한 안' : pick ? `${pick}번` : '추천'}으로 ${next ? `${next}에 갔습니다` : '이어 갑니다'}. 맡은 세션이 일하는 중이고, 결정이 필요하면 다시 내 차례에 올라옵니다.`;
    if (pick === 'own') {
      u.own = '';
      u.pics = [];
    }
    u.pick = '1';
    cardNodes.delete(b.id); // the box is emptied by drawing the card again
  } catch (e) {
    notSent(b, e);
  }
  await refresh(b.id);
  sent.delete(b.id);
}

async function raise(b: Board): Promise<void> {
  const u = uiOf(b.id);
  const text = u.own.trim();
  if (!text && !u.pics.length) {
    u.pick = 'own';
    u.result = '직접 입력에 생각이나 질문을 적거나 사진을 붙이고 Raise를 누르세요. 같은 단계에 머물러 다시 냅니다.';
    drawn = '';
    changed();
    document.querySelector<HTMLInputElement>(`#board-main .pane[data-id="${b.id}"] .free`)?.focus();
    return;
  }
  sent.add(b.id);
  try {
    await call('boards.raise', { id: b.id, text, images: u.pics.map(({ mediaType, data }) => ({ mediaType, data })) });
    u.own = '';
    u.pics = [];
    u.pick = '1';
    cardNodes.delete(b.id); // the box is emptied by drawing the card again
    u.result = `${b.stage ?? '이 단계'}에 머뭅니다. 맡은 세션이 적은 말을 더해 다시 내는 중입니다.`;
  } catch (e) {
    notSent(b, e);
  }
  await refresh(b.id);
  sent.delete(b.id);
}

function askFor(id: number, what: CardUi['ask']): void {
  const u = uiOf(id);
  u.ask = u.ask === what ? '' : what;
  u.archive = false;
  drawn = '';
  changed();
  if (u.ask) document.getElementById(`ask-${id}`)?.focus();
}

async function putAside(b: Board, button: 'check' | 'fold'): Promise<void> {
  const u = uiOf(b.id);
  try {
    // A fold from a drop on the archive folds and puts away in one go.
    if (button === 'fold' && u.archive) await call('boards.archive', { id: b.id, fold: true, note: u.note.trim() || undefined });
    else await call('boards.press', { id: b.id, button, note: u.note.trim() || undefined });
    u.ask = '';
    u.archive = false;
    u.note = '';
    u.result = '';
    cardNodes.delete(b.id);
  } catch (e) {
    toast('판', errText(e), 'red');
  }
  await refresh(b.id);
}

async function stopBoard(id: number): Promise<void> {
  await call('boards.stop', { id }).catch((e: unknown) => toast('판', errText(e), 'red'));
  await refresh(id);
}

async function answer(id: number, askId: number, allow: boolean, answers?: Record<string, string>): Promise<void> {
  try {
    await call('boards.answer', { id, ask: askId, allow, answers });
  } catch (e) {
    toast('판', errText(e), 'red');
  }
  await refresh(id);
}

// ---- Dragging a board to a place, and the column widths

let dragId: number | null = null;

function zoneOf(pane: HTMLElement, e: MouseEvent): Zone {
  const r = pane.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  const y = (e.clientY - r.top) / r.height;
  const d: Record<'left' | 'right' | 'top' | 'bottom', number> = { left: x, right: 1 - x, top: y, bottom: 1 - y };
  let z: Zone = 'center';
  let m = 0.28;
  for (const k of Object.keys(d) as (keyof typeof d)[]) {
    if (d[k] < m) {
      m = d[k];
      z = k;
    }
  }
  return z;
}

function clearZones(): void {
  document.querySelectorAll('.dzov').forEach((x) => x.remove());
  document.querySelectorAll('.dropover').forEach((x) => x.classList.remove('dropover'));
}

function showZone(pane: HTMLElement, z: Zone): void {
  clearZones();
  const o = el('div', 'dzov');
  const at: Record<Zone, string> = {
    left: 'left:0;top:0;width:50%;height:100%',
    right: 'right:0;top:0;width:50%;height:100%',
    top: 'left:0;top:0;width:100%;height:50%',
    bottom: 'left:0;bottom:0;width:100%;height:50%',
    center: 'left:15%;top:15%;width:70%;height:70%',
    end: '',
  };
  o.setAttribute('style', at[z]);
  o.append(el('span', 'tx', ZONE_TEXT[z]));
  pane.append(o);
}

// The archive's line in the list on the left (보관함), and its rows: a board dropped there is put away.
function archiveZone(t: EventTarget | null): HTMLElement | null {
  const e = t as HTMLElement | null;
  const row = e?.closest?.('#boards-side .gl[data-key="archive"], #boards-side .li.arc') as HTMLElement | null;
  return row ? (document.querySelector<HTMLElement>('#boards-side .gl[data-key="archive"]') ?? null) : null;
}

// Where a board can be dropped: on a card, or on the cards' free space (or
// on Iris's screen when no card is open), which opens it at the end.
function dropArea(t: EventTarget | null): HTMLElement | null {
  const e = t as HTMLElement | null;
  const cards = (e?.closest?.('#board-main') as HTMLElement | null) ?? null;
  if (cards) return cards;
  return !anyOpen() ? ((e?.closest?.('#iris-main:not(.float)') as HTMLElement | null) ?? null) : null;
}

function initDrag(): void {
  document.addEventListener('dragstart', (e) => {
    const src = (e.target as HTMLElement).closest?.('#boards-side .li[draggable], #board-main .dh[draggable], #board-main .mstrip[draggable]') as HTMLElement | null;
    if (!src) return;
    dragId = Number(src.dataset.id);
    e.dataTransfer?.setData('text/plain', String(dragId));
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });
  document.addEventListener('dragend', () => {
    dragId = null;
    clearZones();
  });
  document.addEventListener('dragover', (e) => {
    const shelf = archiveZone(e.target);
    if (shelf && dragId !== null) {
      e.preventDefault();
      clearZones();
      shelf.classList.add('dropover');
      return;
    }
    const area = dropArea(e.target);
    if (!area || dragId === null) return;
    e.preventDefault();
    const pane = (e.target as HTMLElement).closest('#board-main .pane:not(.side)') as HTMLElement | null;
    if (pane) {
      const z = zoneOf(pane, e);
      if (pane.dataset.dz !== z || !pane.querySelector('.dzov')) {
        pane.dataset.dz = z;
        showZone(pane, z);
      }
    } else {
      clearZones();
      area.classList.add('dropover');
    }
  });
  document.addEventListener('drop', (e) => {
    const shelf = archiveZone(e.target);
    if (shelf && dragId !== null) {
      e.preventDefault();
      const id = dragId;
      clearZones();
      dragId = null;
      void dropOnArchive(id);
      return;
    }
    const area = dropArea(e.target);
    if (!area) return;
    e.preventDefault();
    const id = Number(e.dataTransfer?.getData('text/plain') || dragId);
    const pane = (e.target as HTMLElement).closest('#board-main .pane:not(.side)') as HTMLElement | null;
    const z = pane ? zoneOf(pane, e) : 'end';
    clearZones();
    dragId = null;
    if (!Number.isInteger(id) || id < 1 || !byId(id)) return;
    // A board put somewhere by hand stays there: the preview card dropped is kept.
    if (id === previewId) previewId = null;
    leaveSide();
    placeAt(id, pane ? Number(pane.dataset.id) : null, z);
    keep();
    void refresh(id);
  });
  let sash: { i: number; x: number; wl: number; wr: number; l: HTMLElement; r: HTMLElement; s: HTMLElement } | null = null;
  document.addEventListener('mousedown', (e) => {
    const s = (e.target as HTMLElement).closest?.('#board-main .sash') as HTMLElement | null;
    if (!s) return;
    e.preventDefault();
    const cs = [...document.querySelectorAll<HTMLElement>('#board-main > .colx')];
    const i = Number(s.dataset.ci);
    const l = cs[i];
    const r = cs[i + 1];
    if (!l || !r) return;
    sash = { i, x: e.clientX, wl: l.getBoundingClientRect().width, wr: r.getBoundingClientRect().width, l, r, s };
    s.classList.add('drag');
  });
  document.addEventListener('mousemove', (e) => {
    if (!sash) return;
    const tot = sash.wl + sash.wr;
    const wl = Math.max(COL_MIN, Math.min(tot - COL_MIN, sash.wl + e.clientX - sash.x));
    colW[sash.i] = wl;
    colW[sash.i + 1] = tot - wl;
    sash.l.style.flexBasis = `${wl}px`;
    sash.r.style.flexBasis = `${tot - wl}px`;
  });
  document.addEventListener('mouseup', () => {
    if (!sash) return;
    sash.s.classList.remove('drag');
    sash = null;
    keep();
  });
}

// ---- Start

// hold: today's greeting is still to come, so the cards of last time wait for it (startDay).
export function initBoards(hold = false): void {
  // The cards' model chips name the model from the agents' menus.
  void modelWindow();
  // A syllable put together in a card's box: the card waits for its end to be drawn again.
  document.addEventListener('compositionstart', () => {
    composing = true;
  }, true);
  document.addEventListener('compositionend', () => {
    composing = false;
    if (!late) return;
    late = false;
    // The next syllable may start in the same key press; the card waits for that one too.
    setTimeout(() => {
      if (composing) late = true;
      else changed();
    }, 0);
  }, true);
  const saved = load<{ cols?: unknown; colW?: unknown; focus?: unknown; preview?: unknown; mini?: unknown }>(LAYOUT, {});
  if (Array.isArray(saved.cols)) cols = saved.cols.map((c) => (Array.isArray(c) ? c.filter((x): x is number => Number.isInteger(x)) : [])).filter((c) => c.length);
  colW = Array.isArray(saved.colW) && saved.colW.length === cols.length ? saved.colW.map((x) => (typeof x === 'number' && x >= COL_MIN ? x : COL_W)) : cols.map(() => COL_W);
  focusId = typeof saved.focus === 'number' ? saved.focus : null;
  previewId = typeof saved.preview === 'number' ? saved.preview : null;
  if (Array.isArray(saved.mini)) for (const x of saved.mini) if (Number.isInteger(x)) mini.add(x as number);
  if (hold) {
    held = cols;
    heldW = colW;
    heldFocus = focusId;
    heldPreview = previewId;
    heldMini = [...mini];
    cols = [];
    colW = [];
    focusId = null;
    previewId = null;
    mini.clear();
  }
  initDrag();
  // A board's news on Iris's screen: 열기 shows that board.
  window.addEventListener('royal:open-board', (e) => void showBoard(Number((e as CustomEvent<number>).detail)));
  onEvent((name, params) => {
    if (name === 'board.opened') {
      // A new board (from '새 작업' or opened by Iris): its card opens at the end.
      // One Iris opens while the person reads another side task comes beside.
      const p = params as { id: number; by: 'person' | 'iris' };
      const writes = document.activeElement instanceof HTMLTextAreaElement || document.activeElement instanceof HTMLInputElement;
      void openBoard(p.id, true, p.by === 'iris' && sideAt() && !sideOpens() && !writes);
      return;
    }
    if (name === 'board.event') {
      const p = params as { id: number; ev: ChatEvent };
      const o = open.get(p.id);
      if (o && p.ev.type !== 'tools') {
        applyEvent(o.items, p.ev);
        changedSoon();
      }
    } else if (name === 'board.removed') {
      const id = (params as { id: number }).id;
      if (isOpen(id)) closeCard(id);
      void loadList().then(() => {
        drawn = '';
        changed();
      });
    } else if (name === 'board.changed' || name === 'board.ask') {
      void look((params as { id: number }).id);
    }
  });
  void (async () => {
    await loadList();
    // The cards open last time come back in their places (the mockup's "그 자리 그대로").
    const known = new Set(boards.map((b) => b.id));
    cols = cols.map((c) => c.filter((id) => known.has(id))).filter((c) => c.length);
    if (held) {
      const before = held.length;
      held = held.map((c) => c.filter((id) => known.has(id))).filter((c) => c.length);
      if (held.length !== before) heldW = [];
    }
    if (colW.length !== cols.length) equalize();
    if (focusId !== null && !isOpen(focusId)) focusId = openIds()[0] ?? null;
    if (previewId !== null && !isOpen(previewId)) previewId = null;
    for (const id of openIds()) await loadView(id);
    drawn = '';
    changed();
  })();
}
