// 하루 마무리 (12-25, PLAN 154 · 212): one window at the day's end. 1 끝낼 판:
// the boards waiting at Showdown, each with what it came to, ended together by
// one press. Nothing is chosen for the person: only what they pick ends. 2
// 내일로 가는 판: the rest, as they are. 3 숫자: the week's numbers, a day a
// row (tally.ts). Then the idle sessions close and the cards are put away; the
// next morning's greeting opens them where they were. The numbers alone open
// from today's briefing (7일 보기).
import type { Board, DayEnd } from '../core/boards/boards';
import { aboutBy, calledBy } from '../core/boards/names';
import type { DayRow } from '../core/boards/tally';
import { boardList, label, putAway, rankText, stageText, stepsLeft, unsent } from './board';
import { dayEnded } from './brief';
import { call, onEvent } from './bridge';
import { $, avatar, el, errText, patch } from './dom';
import { changed } from './state';

const DAYS = 7;
// The boards that go on, in the window: the rest as a number, so the numbers and the button stay near.
const SHOWN = 6;
let mode: 'end' | 'numbers' | null = null;
let picked = new Set<number>();
let rows: DayRow[] | null = null;
let failed = '';
let busy = false;
// What it did, once done: the window says so until it is closed.
let result: { end: DayEnd; names: Map<number, string>; left: number } | null = null;

// ---- The numbers

export const NONE = '없음';
const NOT_KEPT = '안 셈';
// A time as a person says it: 38초 · 2.2분 · 27분 · 2.2시간.
export function span(ms: number): string {
  const one = (n: number): string => (n < 10 ? n.toFixed(1).replace(/\.0$/, '') : String(Math.round(n)));
  if (ms < 59_500) return `${Math.max(1, Math.round(ms / 1000))}초`;
  if (ms < 59.5 * 60_000) return `${one(ms / 60_000)}분`;
  return `${one(ms / 3_600_000)}시간`;
}
const tokens = (n: number): string => (n >= 10_000 ? `${(n / 10_000).toFixed(1).replace(/\.0$/, '')}만` : n.toLocaleString('en-US'));

async function loadDays(): Promise<void> {
  try {
    rows = await call<DayRow[]>('boards.days', { n: DAYS });
    failed = '';
  } catch (e) {
    failed = errText(e);
  }
  changed();
}

// Today in a line, for the briefing. Null until it is read.
export function todayLine(): string | null {
  const t = rows?.[0];
  if (!t) return null;
  if (!t.replies && !t.raises && !t.calls) return '아직 셀 것이 없습니다';
  const parts = [t.replies ? `답 ${t.replies}번, 하나에 ${span(t.replyMs!)}` : '받은 답 없음', `Raise ${t.raises}번${t.fixed ? ` 중 바로잡음 ${t.fixed}` : ''}`];
  if (t.read !== null) parts.push(`한 번에 읽은 양 ${tokens(t.read)}`);
  return parts.join(' · ');
}

const COLS: [string, string][] = [
  ['바로잡음', '내 말이 판의 말이나 한 일을 바로잡은 횟수. 되묻는 말은 세지 않습니다. 옆은 Raise 수입니다.'],
  ['답 하나', '내 말에서 그 답의 마지막 보고까지'],
  ['판 하나', '끝까지 간 판이 열려서 끝날 때까지. 아래는 그중 판이 일한 시간입니다.'],
  ['내가 답한 수', '끝까지 간 판 하나에 내가 답한 횟수(버튼 · Raise · 허락)'],
  ['읽은 양', '판의 에이전트가 모델을 한 번 부를 때 읽은 토큰. 아래는 부른 횟수입니다.'],
  ['되돌림', '실제로 넣은 것을 되돌린 판'],
];

function table(days: DayRow[]): HTMLElement {
  const t = el('table', 'nums');
  const h = el('tr');
  h.append(el('th', undefined, '날'));
  for (const [name, hint] of COLS) {
    const th = el('th', undefined, name);
    th.title = hint;
    h.append(th);
  }
  t.append(h);
  const cell = (main: string, sub = ''): HTMLElement => {
    const td = el('td', main === NONE || main === NOT_KEPT ? 'no' : undefined);
    td.append(el('b', undefined, main));
    if (sub) td.append(el('small', undefined, sub));
    return td;
  };
  days.forEach((d, i) => {
    const r = el('tr', i ? undefined : 'now');
    r.append(
      el('td', 'day', i ? d.day.slice(5) : `오늘 ${d.day.slice(5)}`),
      cell(d.fixed === null ? NOT_KEPT : d.raises || d.fixed ? String(d.fixed) : NONE, d.raises ? `Raise ${d.raises}` : ''),
      cell(d.replyMs === null ? NONE : span(d.replyMs), d.replies ? `${d.replies}번` : ''),
      cell(d.boardMs === null ? NONE : span(d.boardMs), d.boards ? `일 ${span(d.workMs ?? 0)} · ${d.boards}개` : ''),
      cell(d.answers === null ? NONE : `${d.answers}번`),
      cell(d.read === null ? (d.fixed === null ? NOT_KEPT : NONE) : tokens(d.read), d.calls ? `${d.calls}번 부름` : ''),
      cell(d.undone === null ? NOT_KEPT : d.undone ? String(d.undone) : d.boards || d.replies ? '0' : NONE),
    );
    t.append(r);
  });
  return t;
}

// ---- The window

// Not one that waits for a step of the person's (J-141), watched or not, nor
// one with steps of its own still to do, or whose Call would start one (J-159),
// nor one whose card holds words the person has not sent: a Call sends them.
// It is not over.
const over = (b: Board): boolean => b.stage === 'Showdown' && b.state === 'mine' && !b.hand && !b.bg.length && !stepsLeft(b) && !unsent(b.id) && b.calls.every((c) => c.ends);
const atShowdown = (): Board[] => boardList().filter((b) => over(b) && !b.archivedAt);
const rest = (): Board[] => boardList().filter((b) => !b.archivedAt && ['going', 'mine', 'later'].includes(b.state) && !over(b));

// What a board came to, in a line: its card's answer, or its first words.
function gist(b: Board): string {
  const a = b.card?.analysis ?? [];
  return (a.find(([k]) => /^(결론|답|결과)/.test(k)) ?? a[0])?.[1] || b.words.split('\n').find((l) => l.trim()) || '보고 없음';
}

function section(title: string, right?: HTMLElement | string): HTMLElement {
  const s = el('div', 'cs');
  const sl = el('div', 'sl');
  sl.append(el('span', undefined, title));
  if (right) sl.append(typeof right === 'string' ? el('small', undefined, right) : right);
  s.append(sl);
  return s;
}

function windowEl(): HTMLElement {
  const card = el('div', 'bmsg bf bmodal');
  const head = el('div', 'cs head');
  const row = el('div', 'bf-h');
  const text = el('div', 'bft');
  const title = result ? '오늘 하루를 마무리했습니다.' : mode === 'end' ? '하루 마무리' : '최근 7일';
  const sub = result ? '내일 아침 인사에서 오늘 열려 있던 판을 그 자리 그대로 열 수 있습니다.' : mode === 'end' ? '고른 판을 끝내고, 나머지는 그대로 두고, 쉬는 세션을 닫습니다.' : '판 기록에서 셌습니다. 시간과 양은 가운데값입니다.';
  text.append(el('div', 'hi', title), el('div', 'sub', sub));
  const x = el('button', 'x', '✕');
  x.id = 'day-close';
  x.title = '닫기 (Esc)';
  x.onclick = closeDayEnd;
  row.append(avatar('iris-icon.svg', 44), text, x);
  head.append(row);
  card.append(head);

  if (result) {
    const { end, names, left } = result;
    const s = section('한 일');
    const ul = el('ul', 'bl');
    const line = (t: string): void => void ul.append(el('li', undefined, t));
    if (end.ended.length) line(`끝낸 판 ${end.ended.length}개: ${end.ended.map((id) => names.get(id) ?? id).join(' · ')}`);
    for (const f of end.failed) line(`못 끝낸 판: ${names.get(f.id) ?? f.id}(${f.why === 'not waiting at Showdown' ? '이제 Showdown에서 기다리지 않음' : f.why === 'the board is working' ? '일하는 중' : f.why === 'steps are left' ? '할 일이 남아 있음' : f.why})`);
    line(left ? `내일로 넘긴 판 ${left}개` : '내일로 넘긴 판 없음');
    line(end.closed ? `쉬는 세션 ${end.closed}개를 닫았습니다. 다음에 말을 걸면 같은 대화로 이어집니다.` : '닫을 쉬는 세션이 없었습니다.');
    if (end.working.length) line(`일하는 중이거나 답을 기다려 그대로 둔 세션 ${end.working.length}개: ${end.working.map((id) => names.get(id) ?? id).join(' · ')}`);
    s.append(ul);
    card.append(s);
  } else if (mode === 'end') {
    const ready = atShowdown();
    const all = ready.length > 0 && ready.every((b) => picked.has(b.id));
    const pick = el('a', 'fl', all ? '모두 풀기' : '모두 고르기');
    pick.id = 'day-all';
    pick.onclick = () => {
      picked = all ? new Set() : new Set(ready.map((b) => b.id));
      renderDayEnd();
    };
    const s = section(`1. 끝낼 판 ${ready.length}`, ready.length ? pick : undefined);
    if (!ready.length) s.append(el('div', 'bfmut', 'Showdown에서 기다리는 판이 없습니다.'));
    for (const b of ready) {
      const r = el('label', 'dayrow');
      r.dataset.board = String(b.id);
      const c = el('input');
      c.type = 'checkbox';
      c.checked = picked.has(b.id);
      c.disabled = busy;
      // By what is picked, not by this box: a box drawn again keeps its place and takes the new one's handler (patch).
      c.onchange = () => {
        if (!picked.delete(b.id)) picked.add(b.id);
        renderDayEnd();
      };
      const t = el('span', 't', calledBy(b));
      t.title = aboutBy(b) ?? '';
      r.append(c, t, el('span', 'bfmut', gist(b)));
      s.append(r);
    }
    card.append(s);

    const later = rest();
    const n = section(`2. 내일로 가는 판 ${later.length}`, '그대로 둡니다');
    if (!later.length) n.append(el('div', 'bfmut', NONE));
    for (const b of later.slice(0, SHOWN)) {
      const l = label(b);
      const r = el('div', 'srow2');
      r.dataset.board = String(b.id);
      r.append(el('span', `dot ${l.dot || 'd-mut'}`), el('span', 't', calledBy(b)), el('span', 'bfmut', `${l.text} · ${stageText(b)}${b.stage === 'Showdown' && stepsLeft(b) ? ` · 남은 스텝 ${stepsLeft(b)}개` : ''}${unsent(b.id) ? ' · 보내지 않은 글이 있음' : ''} · ${rankText(b)}${b.state === 'going' || b.asks.length || b.bg.length ? ' · 세션도 그대로 둠' : ''}`));
      n.append(r);
    }
    if (later.length > SHOWN) n.append(el('div', 'bfmut', `그 밖에 ${later.length - SHOWN}개`));
    card.append(n);
  }

  const num = section(mode === 'end' && !result ? '3. 숫자' : '숫자', mode === 'end' ? '가운데값 · 최근 7일' : undefined);
  if (rows) num.append(table(rows));
  else num.append(el('div', 'bfmut', failed ? `숫자를 읽지 못했습니다(${failed})` : '세는 중'));
  num.append(el('div', 'hint2', `바로잡음은 "틀렸다"와 "그렇게 말고 이렇게"만 셉니다. 카드에서 붙이거나 뗄 수 있습니다. ${NOT_KEPT} = Royal이 세기 전. 하루는 새벽 4시에 바뀝니다.`));
  card.append(num);

  const foot = el('div', 'cs');
  const rb = el('div', 'rowb');
  if (mode === 'end' && !result) {
    const k = atShowdown().filter((b) => picked.has(b.id)).length;
    const go = el('button', 'sb pri big', busy ? '마무리하는 중' : k ? `고른 판 ${k}개를 끝내고 마무리` : '마무리');
    go.id = 'day-go';
    go.disabled = busy;
    go.onclick = () => void finish();
    const no = el('button', 'sb', '취소');
    no.onclick = closeDayEnd;
    rb.append(go, no);
  } else {
    const ok = el('button', 'sb', '닫기');
    ok.id = 'day-ok';
    ok.onclick = closeDayEnd;
    rb.append(ok);
  }
  foot.append(rb);
  card.append(foot);
  return card;
}

async function finish(): Promise<void> {
  if (busy) return;
  busy = true;
  failed = '';
  renderDayEnd();
  const chosen = atShowdown().filter((b) => picked.has(b.id)).map((b) => b.id);
  const names = new Map(boardList().map((b) => [b.id, calledBy(b)]));
  try {
    const end = await call<DayEnd>('boards.endDay', { call: chosen });
    await putAway();
    dayEnded();
    result = { end, names, left: atShowdown().length + rest().length };
  } catch (e) {
    failed = errText(e);
  }
  busy = false;
  void loadDays();
  renderDayEnd();
}

export function openDayEnd(what: 'end' | 'numbers'): void {
  mode = what;
  result = null;
  picked = new Set();
  $('day-scrim').hidden = false;
  void loadDays();
  renderDayEnd();
}

export const dayEndOpen = (): boolean => mode !== null;

export function closeDayEnd(): void {
  if (busy) return;
  mode = null;
  result = null;
  $('day-scrim').hidden = true;
}

export function renderDayEnd(): void {
  if (mode === null) return;
  patch($('day-modal'), [windowEl()]);
}

export function initDayEnd(): void {
  // The button at the foot of Iris's chat window, by the briefing's (the mockup's place).
  $('cw-end').onclick = () => openDayEnd('end');
  $('day-scrim').addEventListener('click', (e) => {
    if (e.target === $('day-scrim')) closeDayEnd();
  });
  // Read again as boards change, at most every few seconds.
  let due: ReturnType<typeof setTimeout> | null = null;
  onEvent((name) => {
    if ((name !== 'board.changed' && name !== 'board.removed') || due) return;
    due = setTimeout(() => {
      due = null;
      void loadDays();
    }, 3000);
  });
  void loadDays();
}
