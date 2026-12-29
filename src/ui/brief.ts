// Today's briefing (the plan's 오늘 브리핑: README 12-17 v8 · v9, mockup v17):
// where things stand now, in one card. 1 로그인: what is signed out, each with
// its button, and what is alive in a line. 2 받은 보고: what the boards
// reported in the last day, newest first. 3 내 차례: the boards waiting for
// the person, the longest wait first. Iris 추천: where to begin, by fixed
// rules (no agent call, so it costs nothing and shows at once). It comes once
// a day over the board (좋은 아침입니다, the cards of last time wait behind
// it), and stays at the top of Iris's chat window, folded to a line. The
// mockup's '오늘 기한' waits for a place Royal reads deadlines from.
import type { Board, BoardNews } from '../core/boards/boards';
import type { DiskSaid } from '../core/boards/disk';
import { aboutBy, calledBy } from '../core/boards/names';
import { DAY_STARTS } from '../core/boards/tally';
import { boardList, gb, heldCount, label, rankText, stageText, waits } from './board';
import { call, onEvent } from './bridge';
import { openDayEnd, todayLine } from './dayend';
import { $, ago, avatar, clock, el, hm, load, patch, save, timeEl } from './dom';
import { waitingSides } from './sides';
import { changed } from './state';

export interface BriefLogin {
  name: string;
  state: 'ok' | 'out' | 'wait';
  // How long it stays signed in, or what is wrong.
  left: string;
  login?: () => void;
  // Its sign-in is under way: to look at it (signin.ts).
  look?: () => void;
}

type Start = 'start' | 'last';

const DAY = 'royal.brief.day';
const SHOWN = 6;
let logins: () => BriefLogin[] = () => [];
let news: BoardNews[] = [];
let disk: DiskSaid | null = null;
let newsAt = 0;
let loading = false;
let morning: ((how: Start, picks: number[]) => void) | null = null;

// A day of work goes on past midnight: the next one starts at four, as the numbers count it (tally.ts).
const dayKey = (now = new Date()): string => {
  const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getHours() < DAY_STARTS ? 1 : 0));
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};
const when = (d = new Date()): string =>
  `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} (${'일월화수목금토'[d.getDay()]}) ${hm(d)}`;

// The boards waiting for the person, the longest wait first (the list's own rule).
const waiting = (): Board[] => boardList().filter(waits).sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));

// What the boards reported in the last day. Read again when a board changes, at most every few seconds.
export async function loadNews(force = false): Promise<void> {
  if (loading || (!force && Date.now() - newsAt < 5_000)) return;
  loading = true;
  try {
    news = await call<BoardNews[]>('boards.news', { since: new Date(Date.now() - 86_400_000).toISOString() });
    disk = await call<DiskSaid | null>('boards.disk');
    newsAt = Date.now();
    changed();
  } catch {
    // The core is not up yet; the next change reads again.
  } finally {
    loading = false;
  }
}

// Much of the disk went since the day before (J-160): what is left, and the
// boards whose trials left things there. null: no such thing. An ordinary day
// moves it far less.
const DISK_FELL = 20e9;
const DAY_MS = 86_400_000;
function diskEl(): HTMLElement | null {
  const was = disk?.before;
  if (!disk || !was || was.free - disk.free <= DISK_FELL) return null;
  const s = section('badl', '디스크');
  s.append(el('div', undefined, `디스크가 ${was.yesterday ? '어제' : was.day.slice(5)}보다 ${gb(was.free - disk.free)} 줄었습니다(남음 ${gb(disk.free)}).`));
  const left = boardList().filter((b) => b.folder?.trial && b.state !== 'done' && b.state !== 'folded' && Date.now() - Date.parse(b.folder.trial.oldest) > DAY_MS);
  if (left.length) s.append(el('div', 'bfmut', `하루 넘은 리허설 자리가 있는 판: ${left.map((b) => `${calledBy(b)} ${b.folder!.trial!.n.toLocaleString('en-US')}개`).join(' · ')}`));
  return s;
}

// Where to begin, by fixed rules: sign-ins first, then the boards waiting
// for an answer (approvals and questions, then the person's own steps, before
// decisions), the longest wait first.
function advice(): string {
  const out = logins().filter((l) => l.state === 'out');
  const mine = waiting();
  const hand = mine.filter((b) => b.asks.length);
  const todo = mine.filter((b) => !b.asks.length && b.hand?.words === null);
  const told = mine.filter((b) => !b.asks.length && typeof b.hand?.words === 'string');
  const decide = mine.filter((b) => !b.asks.length && !b.hand);
  const going = boardList().filter((b) => b.state === 'going' && !b.asks.length);
  const parts: string[] = [];
  if (out.length) parts.push(`로그인부터 하세요(${out.map((l) => l.name).join(' · ')}).`);
  if (hand.length) parts.push(`허락이나 답을 기다리는 판 ${hand.length}건이 먼저입니다('${calledBy(hand[0]!)}').`);
  if (todo.length) parts.push(`${hand.length ? '그다음 ' : ''}내가 할 일을 기다리는 판 ${todo.length}건을 보세요('${calledBy(todo[0]!)}'${todo[0]!.hand!.what ? `: ${todo[0]!.hand!.what}` : ''}).`);
  if (told.length) parts.push(`${hand.length || todo.length ? '그다음 ' : ''}다른 사람이 할 일을 기다리는 판 ${told.length}건은 전할 말이 있는지 보세요('${calledBy(told[0]!)}'${told[0]!.hand!.what ? `: ${told[0]!.hand!.what}` : ''}).`);
  if (decide.length) parts.push(`${hand.length || todo.length || told.length ? '그다음 ' : ''}결정을 기다리는 판 ${decide.length}건을 오래된 것부터 보세요('${calledBy(decide[0]!)}', ${ago(decide[0]!.updatedAt)} 기다림).`);
  if (!mine.length) parts.push(going.length ? `지금 내 차례인 판은 없습니다. 진행 중인 판 ${going.length}건은 답이 필요해지면 알려 드립니다.` : '지금 내 차례인 판이 없습니다. 새 일은 ＋ 새 작업으로 시작하세요.');
  return parts.join(' ');
}

const openCard = (id: number): void => {
  window.dispatchEvent(new CustomEvent('royal:open-board', { detail: id }));
};

function section(cls: string, title: string, right?: HTMLElement | string): HTMLElement {
  const s = el('div', `cs ${cls}`.trim());
  const sl = el('div', 'sl');
  sl.append(el('span', undefined, title));
  if (right) sl.append(typeof right === 'string' ? el('small', undefined, right) : right);
  s.append(sl);
  return s;
}

// The card: 'modal' is the morning's (a big greeting, the day's buttons), 'side' sits in the chat window.
export function briefEl(where: 'modal' | 'side', unfolded: boolean, toggle?: () => void): HTMLElement {
  const modal = where === 'modal';
  const card = el('div', `bmsg bf${modal ? ' bmodal' : ''}`);
  const head = el('div', 'cs head');
  const row = el('div', 'bf-h');
  const text = el('div', 'bft');
  text.append(
    el('div', modal ? 'hi' : 'tt', modal ? '좋은 아침입니다. Iris입니다.' : '오늘 브리핑'),
    el('div', 'sub', modal ? `${when()} · 판 기록과 로그인 상태로 오늘 브리핑을 준비했습니다.` : `${when()} · 지금 상황`),
  );
  row.append(avatar('iris-icon.svg', modal ? 56 : 26), text);
  if (modal) {
    const x = el('button', 'x', '✕');
    x.id = 'brief-close';
    x.title = '닫기 (Esc), 하루 시작과 같음';
    x.onclick = () => finishMorning('start');
    row.append(x);
  } else if (toggle) {
    const a = el('a', 'fl', unfolded ? '접기' : '펼치기');
    a.id = 'brief-fold';
    a.onclick = toggle;
    row.append(a);
  }
  head.append(row);
  card.append(head);

  const all = logins();
  const out = all.filter((l) => l.state === 'out');
  const mine = waiting();
  if (!modal && !unfolded) {
    const line = el('div', 'cs fold1');
    line.id = 'brief-line';
    line.append('로그인 ', el('span', out.length ? 'bad' : 'ok', out.length ? `${out.length}개 끊김` : '모두 살아 있음'), ` · 내 차례 ${mine.length} · 받은 보고 ${news.length}`);
    card.append(line);
    return card;
  }

  const fell = diskEl();
  if (fell) card.append(fell);

  // 1. Sign-ins: those out, each with its button; those alive in a line.
  const lg = section(`lg${out.length ? ' badl' : ''}`, '1. 로그인', el('b', out.length ? 'bad' : 'ok', out.length ? `${out.length}개 끊김` : '모두 살아 있음'));
  for (const l of out) {
    const r = el('div', 'lrow');
    r.append(el('b', undefined, l.name), l.look ? el('span', 'wait', '진행 중') : el('span', 'bad', l.left));
    const acts = el('span', 'la');
    if (l.look) {
      const see = el('button', 'x', '보기');
      see.onclick = l.look;
      acts.append(see);
    }
    if (l.login) {
      const b = el('button', 'sb', l.look ? '다시' : '로그인');
      b.onclick = l.login;
      acts.append(b);
    }
    r.append(acts);
    lg.append(r);
  }
  const alive = all.filter((l) => l.state === 'ok');
  const unsure = all.filter((l) => l.state === 'wait');
  if (alive.length) lg.append(el('div', 'bfmut', `살아 있음: ${alive.map((l) => `${l.name} ${l.left}`).join(' · ')}`));
  if (unsure.length) lg.append(el('div', 'bfmut', `확인 중 · 모름: ${unsure.map((l) => l.name).join(' · ')}`));
  if (!all.length) lg.append(el('div', 'bfmut', '등록한 에이전트가 없습니다.'));
  card.append(lg);

  // 2. What the boards reported in the last day, newest first.
  const rep = section('', '2. 받은 보고', '최근 24시간 · 새것부터');
  if (!news.length) rep.append(el('div', 'bfmut', '없음'));
  else {
    const ul = el('ul', 'bl');
    for (const n of news.slice(0, SHOWN)) {
      const li = el('li');
      // By its name (12-24), what it is about in the hover.
      const a = el('a', 'bfl', calledBy(n));
      if (aboutBy(n)) a.title = aboutBy(n);
      a.onclick = () => openCard(n.id);
      li.append(a, ` · ${n.text} · ${clock(n.at)}`);
      ul.append(li);
    }
    rep.append(ul);
    if (news.length > SHOWN) rep.append(el('div', 'bfmut', `그 밖에 ${news.length - SHOWN}건`));
  }
  card.append(rep);

  // 3. The boards waiting for the person.
  const my = section('', `3. 내 차례 ${mine.length}`, '오래된 것부터');
  if (!mine.length) my.append(el('div', 'bfmut', '없음'));
  for (const b of mine) {
    const l = label(b);
    const r = el('div', 'srow2');
    r.dataset.board = String(b.id);
    if (!modal) r.onclick = () => openCard(b.id);
    r.append(el('span', `dot ${l.dot || 'd-mut'}`), el('span', 't', calledBy(b)), el('span', 'bfmut', `${l.text} · ${stageText(b)} · ${rankText(b)} · ${ago(b.updatedAt)}`));
    my.append(r);
  }
  // The side tasks boards handed on wait in the same list (sides.ts).
  const sides = waitingSides();
  if (sides.length) {
    const r = el('div', 'bfmut sidesum');
    r.append(`곁가지 ${sides.length} · 가장 오래된 것 `, timeEl('ago', sides[0]!.at), ' 전');
    my.append(r);
  }
  card.append(my);

  // 4. Today's numbers in a line, the week behind a press (dayend.ts).
  if (!modal) {
    const more = el('a', 'fl', '7일 보기');
    more.id = 'day-numbers';
    more.onclick = () => openDayEnd('numbers');
    const num = section('', '4. 오늘 숫자', more);
    num.append(el('div', 'bfmut', todayLine() ?? '세는 중'));
    card.append(num);
  }

  // Iris's pick, and in the morning the day's two ways to start.
  const ir = section('ir', 'Iris 추천');
  ir.append(el('div', 'bfadv', advice()));
  if (modal) {
    const rb = el('div', 'rowb');
    const go = el('button', 'sb pri big', '하루 시작');
    go.id = 'brief-start';
    go.onclick = () => finishMorning('start');
    rb.append(go);
    const n = heldCount();
    if (n) {
      const last = el('button', 'sb', `지난번 열어 둔 판 ${n}개 그대로 열기`);
      last.id = 'brief-last';
      last.onclick = () => finishMorning('last');
      rb.append(last);
    }
    ir.append(rb, el('div', 'hint2', `하루 시작 = 추천대로 내 차례 판부터 엶${n ? ' · 지난번 판 그대로 = 지난번에 열려 있던 자리 그대로' : ''} · ✕ · Esc = 하루 시작`));
  }
  card.append(ir);
  if (modal) card.append(el('div', 'note3', '이 인사 창은 하루에 한 번 뜹니다. 그 뒤 Iris는 동그라미에 있습니다(누르면 대화창, 알릴 것이 있으면 숫자). 오늘 브리핑은 대화창 맨 위에서 다시 봅니다.'));
  return card;
}

// ---- The morning: once a day, over the board

// Whether today's greeting is still to come (the cards of last time then wait behind it).
export function morningDue(): boolean {
  return load<string>(DAY, '') !== dayKey();
}

export function morningOpen(): boolean {
  return !$('scrim').hidden;
}

// Shown once the first-run steps are done; how the person starts the day goes to start().
// Whether it came up just now.
export function showMorning(start: (how: Start, picks: number[]) => void): boolean {
  if (morning || !morningDue()) return false;
  morning = start;
  $('scrim').hidden = false;
  void loadNews(true);
  renderMorning();
  return true;
}

export function renderMorning(): void {
  if ($('scrim').hidden) return;
  // Laid over what is there (patch): 하루 시작 stays the same button while the screen is drawn again.
  patch($('brief-modal'), [briefEl('modal', true)]);
}

export function finishMorning(how: Start): void {
  if ($('scrim').hidden) return;
  save(DAY, dayKey());
  $('scrim').hidden = true;
  // Today's is over: the next day's comes too with the app left open, 하루 마무리 pressed or not (12-28).
  const start = morning;
  morning = null;
  start?.(how, waiting().map((b) => b.id));
}

// 하루 마무리 was pressed: no greeting comes for this day any more.
export function dayEnded(): void {
  save(DAY, dayKey());
}

export function initBrief(opts: { logins: () => BriefLogin[] }): void {
  logins = opts.logins;
  // A click beside the greeting is the same as 하루 시작 (the mockup's).
  $('scrim').addEventListener('click', (e) => {
    if (e.target === $('scrim')) finishMorning('start');
  });
  onEvent((name) => {
    if (name === 'board.changed' || name === 'board.opened') void loadNews(true);
  });
  void loadNews(true);
  // A new day began with the app open: the screen is drawn, and the greeting with it.
  setInterval(() => {
    if (!morning && morningDue()) changed();
  }, 60_000);
}
