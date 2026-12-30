// How a conversation is drawn, for the Iris window and each board's card:
// the agent's replies (a little Markdown, safely), tool calls folded, the
// /usage card, and approval or question cards.
import { channelLabel, unreadWhy } from '../core/slackwords';
import type { Handoff } from '../core/boards/boards';
import type { Schedule } from '../core/schedules';
import type { Ask, IrisState } from '../core/iris/chat';
import type { BoardFrom, ChatEvent, SlackFrom, UsageRow } from '../core/types';
import { aboutBy, calledBy } from '../core/boards/names';
import { clock, el, place } from './dom';
import { ahead, cameOf, timesOf, writtenBy } from './schedulewords';

export type Item =
  | { kind: 'me'; text: string; images: number }
  // The person's words from elsewhere (their tag in a Slack thread, J-112).
  | { kind: 'slack'; text: string; from: SlackFrom }
  // A side task a board handed on (12-24): what the new board would do, as the board wrote it.
  | { kind: 'handoff'; text: string; from: BoardFrom }
  | { kind: 'text'; text: string; live?: boolean }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; id: string; name: string; summary: string; result?: { error: boolean; text: string } }
  | { kind: 'notice'; text: string }
  // Iris's conversation of another day begins under it (J-165).
  | { kind: 'day' }
  | { kind: 'usage'; rows: UsageRow[]; text: string }
  | { kind: 'board'; id: number; name: string | null; title: string; text: string }
  // A schedule (J-182): one Iris wrote down, with the person's two buttons, or what came of a time.
  | { kind: 'schedule'; id: number; name: string; what: Extract<ChatEvent, { type: 'schedule' }>['what']; board: number | null; why: string };

export function applyEvent(items: Item[], ev: ChatEvent): void {
  const last = items[items.length - 1];
  switch (ev.type) {
    case 'started':
      return;
    case 'delta':
      if (last?.kind === 'text' && last.live) last.text += ev.text;
      else items.push({ kind: 'text', text: ev.text, live: true });
      return;
    case 'text':
      if (last?.kind === 'text' && last.live) {
        last.text = ev.text;
        last.live = false;
      } else items.push({ kind: 'text', text: ev.text });
      return;
    case 'thinking':
      items.push({ kind: 'thinking', text: ev.text });
      return;
    case 'tool':
      items.push({ kind: 'tool', id: ev.id, name: ev.name, summary: ev.summary });
      return;
    case 'toolResult': {
      const t = items.find((x): x is Extract<Item, { kind: 'tool' }> => x.kind === 'tool' && x.id === ev.id);
      if (t) t.result = { error: ev.error, text: ev.text };
      return;
    }
    case 'done':
      if (last?.kind === 'text' && last.live) last.live = false;
      // A stopped reply is said by its own note (멈췄습니다 …).
      // A stop, and a process that ended, each have a line of their own.
      if (!ev.ok && ev.error !== 'stopped' && ev.error !== 'gone') items.push({ kind: 'notice', text: `답이 끝나지 못했습니다(${ev.error ?? '오류'}).` });
      return;
    case 'notice':
      items.push({ kind: 'notice', text: ev.text });
      return;
    case 'day': {
      // The person's words that go to the new one are here as they were sent,
      // before Royal says so, and the end of the last reply may be under them:
      // they move below the line.
      const mine: Item[] = [];
      for (let n = ev.ahead ?? 0; n > 0; n--) {
        const i = items.findLastIndex((x) => x.kind === 'me');
        if (i < 0) break;
        mine.unshift(...items.splice(i, 1));
      }
      items.push({ kind: 'day' }, ...mine);
      return;
    }
    case 'usage':
      items.push({ kind: 'usage', rows: ev.rows, text: ev.text });
      return;
    case 'board': {
      // The live board: one row per board, its latest news, moved to the end. A
      // rename changes the row's name where it is and says nothing new (12-24).
      const before = items.findIndex((x) => x.kind === 'board' && x.id === ev.id);
      if (ev.rename) {
        const row = items[before];
        if (row?.kind === 'board') row.name = ev.name ?? null;
        return;
      }
      if (before !== -1) items.splice(before, 1);
      items.push({ kind: 'board', id: ev.id, name: ev.name ?? null, title: ev.title, text: ev.text });
      return;
    }
    case 'schedule': {
      // The person's answer changes the line that asked, where it is.
      const asked = items.find((x): x is Extract<Item, { kind: 'schedule' }> => x.kind === 'schedule' && x.id === ev.id && x.what === 'asking');
      if (ev.what === 'set' || ev.what === 'dropped') {
        if (asked) asked.what = ev.what;
        return;
      }
      items.push({ kind: 'schedule', id: ev.id, name: ev.name, what: ev.what, board: ev.board ?? null, why: ev.why ?? '' });
    }
  }
}

// A message the person did not type in the window, by where it came from.
export function fromItem(text: string, from: SlackFrom | BoardFrom): Item {
  return from.kind === 'board' ? { kind: 'handoff', text, from } : { kind: 'slack', text, from };
}

// The side tasks boards handed on, as they stand (12-24, the Iris window loads
// them): a line shows the person's two buttons until they answer. One not
// loaded yet has just come, and waits for them.
const handoffs = new Map<number, Pick<Handoff, 'id' | 'state' | 'opened' | 'at'>>();
export function setHandoffs(list: Pick<Handoff, 'id' | 'state' | 'opened' | 'at'>[]): void {
  handoffs.clear();
  for (const h of list) handoffs.set(h.id, h);
}
// The schedules as they stand (J-182, schedules.ts loads them), for the lines that ask about one.
const schedules = new Map<number, Schedule>();
export function setSchedules(list: Schedule[]): void {
  schedules.clear();
  for (const s of list) schedules.set(s.id, s);
}
// The lines of those that wait for the person's answer and have none among
// these, the oldest first (12-28: a restart had left three with no button). The
// window's lines last as long as the app runs and the conversation goes on; the
// question lasts until it is answered, in Royal's record.
export function waitingHandoffs(list: Handoff[], items: Item[]): Item[] {
  const here = new Set(items.map((i) => (i.kind === 'handoff' ? i.from.handoff : 0)));
  return list
    .filter((h) => h.state === 'asking' && !here.has(h.id))
    .map((h) => fromItem(h.request, { kind: 'board', board: h.board, name: h.boardName, title: h.boardTitle, handoff: h.id, why: h.why }));
}

export function itemsFromLog(log: IrisState['log']): Item[] {
  const items: Item[] = [];
  for (const e of log) {
    if (e.me) items.push(e.from ? fromItem(e.text, e.from) : { kind: 'me', text: e.text, images: e.images });
    else applyEvent(items, e.ev);
  }
  return items;
}

// ---- A little Markdown, safely: everything is escaped first, then a few forms are drawn.

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function inline(s: string): string {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '$1 <span class="iml">($2)</span>');
}

export function markdown(text: string): HTMLDivElement {
  const box = el('div', 'immd');
  const lines = text.split('\n');
  let html = '';
  let inCode = false;
  let code: string[] = [];
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      if (inCode) {
        html += `<pre><code>${esc(code.join('\n'))}</code></pre>`;
        code = [];
      }
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    const li = /^\s*([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (h) html += `<div class="imh">${inline(h[2]!)}</div>`;
    else if (li) html += `<div class="imli"><span>${/\d/.test(li[1]!) ? esc(li[1]!) : '•'}</span><span>${inline(li[2]!)}</span></div>`;
    else if (!line.trim()) html += '<div class="imgap"></div>';
    else html += `<div>${inline(line)}</div>`;
  }
  if (inCode) html += `<pre><code>${esc(code.join('\n'))}</code></pre>`;
  box.innerHTML = html;
  // Each code block copies whole (12-24, user 14:47 via planning: "직접
  // 수정해야할 부분이나 아니면 cli 명령어 쳐야하는 것들은 전부 다 복사할 수 있는
  // 형태로"): what a board left in its words, not in its card's 손으로 할 것, too.
  for (const pre of [...box.querySelectorAll('pre')]) {
    const wrap = el('div', 'codebox');
    const copy = el('button', 'x copyb', '복사');
    copy.dataset.act = 'copy-code';
    copy.title = '통째로 복사';
    copy.onclick = (e) => {
      e.stopPropagation();
      void copyText(pre.textContent ?? '').then((ok) => {
        copy.textContent = ok ? '복사함' : '복사 못 함';
        setTimeout(() => (copy.textContent = '복사'), 1500);
      });
    };
    pre.replaceWith(wrap);
    wrap.append(copy, pre);
  }
  return box;
}

// Text onto the clipboard, whole.
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const t = el('textarea');
    t.value = text;
    t.style.cssText = 'position:fixed;opacity:0';
    document.body.append(t);
    t.select();
    const ok = document.execCommand('copy');
    t.remove();
    return ok;
  }
}

// Royal's own tools (Iris's board tools, and the map's on a board and Iris), by what they do.
const ROYAL_TOOLS: Record<string, string> = { mcp__royal__open_board: '판 열기', mcp__royal__boards: '판 현황', mcp__royal__board: '판 보기', mcp__royal__rename_board: '판 이름 바꾸기', mcp__royal__schedules: '예약 보기', mcp__royal__propose_schedule: '예약 적기', mcp__royal__answer_schedule: '예약 넣기', mcp__royal__name_board: '판 이름 짓기', mcp__royal__map_find: '지도 찾기', mcp__royal__map_item: '지도 항목' };

export function itemEl(it: Item): HTMLElement {
  switch (it.kind) {
    case 'me': {
      const b = el('div', 'imme');
      if (it.text || !it.images) b.append(el('div', 'imbub', it.text));
      if (it.images) b.append(el('div', 'imsub', `사진 ${it.images}장`));
      return b;
    }
    case 'slack': {
      // From Slack: the person's words with their tag, and the thread others
      // wrote (a material; 보기 shows it, app's slack.ts listens).
      const b = el('div', 'imme imslack');
      b.append(el('div', 'imsrc', `슬랙 · ${channelLabel(it.from.channel)}`), el('div', 'imbub', it.text));
      const line = el('div', 'imsub', it.from.material ? `자료 m-${it.from.material} · 글 ${it.from.messages}개 · 남이 쓴 글` : it.from.error ? `글타래를 읽지 못했습니다 · ${unreadWhy(it.from.error)} (${it.from.error})` : '글타래에 다른 글이 없습니다');
      if (it.from.material) {
        const look = el('button', 'x', '보기');
        const id = it.from.material;
        look.onclick = () => window.dispatchEvent(new CustomEvent('royal:open-material', { detail: id }));
        line.append(look);
      }
      b.append(line);
      return b;
    }
    case 'handoff': {
      // A side task a board handed on (12-24): what the new board would do, as
      // the board wrote it, why it is not that board's work, and the person's
      // answer: 새 판 열기 asks Iris to open it (a turn they typed), 열지 않기
      // closes it (irismain.ts listens).
      const f = it.from;
      const b = el('div', 'imme imslack imhand');
      b.dataset.handoff = String(f.handoff);
      const h = handoffs.get(f.handoff);
      b.append(el('div', 'imsrc', `곁가지 · ${calledBy(f)} 판에서 넘김${h ? ` · ${clock(h.at)}` : ''}`), el('div', 'imbub', it.text), el('div', 'imsub', `따로 하는 까닭: ${f.why}`));
      const row = el('div', 'imsub hand');
      if (!h || h.state === 'asking') {
        const yes = el('button', 'sb pri', '새 판 열기');
        yes.dataset.act = 'handoff-open';
        yes.onclick = () => window.dispatchEvent(new CustomEvent('royal:handoff', { detail: { id: f.handoff, open: true } }));
        const no = el('button', 'sb', '열지 않기');
        no.dataset.act = 'handoff-no';
        no.onclick = () => window.dispatchEvent(new CustomEvent('royal:handoff', { detail: { id: f.handoff, open: false } }));
        row.append(yes, no);
      } else if (h.state === 'declined') row.append('열지 않았습니다');
      else if (h.opened) {
        const opened = h.opened;
        row.append(`새 판을 열었습니다: ${calledBy(opened)}`);
        const look = el('button', 'x', '보기');
        look.onclick = () => window.dispatchEvent(new CustomEvent('royal:open-board', { detail: opened.id }));
        row.append(look);
      } else row.append('새 판을 열었습니다(지금은 지운 판)');
      b.append(row);
      return b;
    }
    case 'text': {
      const b = el('div', `imai${it.live ? ' live' : ''}`);
      b.append(markdown(it.text));
      return b;
    }
    case 'thinking': {
      const d = el('details', 'imfold');
      d.append(el('summary', undefined, '생각'), el('div', 'imfoldb', it.text));
      return d;
    }
    case 'tool': {
      const d = el('details', `imfold tool${it.result?.error ? ' err' : ''}`);
      const s = el('summary');
      s.append(el('b', undefined, ROYAL_TOOLS[it.name] ?? it.name), el('span', 'imsum', it.summary), el('span', 'imst', it.result ? (it.result.error ? '실패' : '끝') : '도는 중'));
      d.append(s, el('pre', 'imfoldb', it.result ? it.result.text || '(결과 없음)' : ''));
      return d;
    }
    case 'notice':
      return el('div', 'imnote', it.text);
    case 'day':
      return el('div', 'imday', '여기부터 새 대화. Iris는 위의 말을 모릅니다');
    case 'usage':
      return usageEl(it.rows, it.text);
    case 'board': {
      // A board's news on Iris's screen; 열기 shows its card (app.ts listens).
      const row = el('div', 'imboard');
      row.dataset.board = String(it.id);
      const open = el('button', 'sb', '열기');
      open.onclick = () => window.dispatchEvent(new CustomEvent('royal:open-board', { detail: it.id }));
      // By its name (12-24), what it is about after it; one with no name yet by its title.
      const about = aboutBy(it);
      const name = el('b', undefined, calledBy(it));
      if (about) name.title = about;
      row.append(name, el('span', 'imbt', about), el('span', 'imbx', it.text), open);
      return row;
    }
    case 'schedule':
      return it.what === 'asking' || it.what === 'set' || it.what === 'dropped' ? askedEl(it) : cameEl(it);
  }
}

// What came of a schedule's time: the board it opened, or why it opened none.
function cameEl(it: Extract<Item, { kind: 'schedule' }>): HTMLElement {
  const row = el('div', `imboard imsch${it.what === 'opened' && !it.why ? '' : ' warn'}`);
  row.dataset.schedule = String(it.id);
  const go = el('button', 'sb', it.board ? '열기' : '예약 보기');
  go.onclick = () => window.dispatchEvent(it.board ? new CustomEvent('royal:open-board', { detail: it.board }) : new CustomEvent('royal:schedule', { detail: { id: it.id } }));
  row.append(el('b', undefined, `예약 · ${it.name}`), el('span', 'imbx', cameOf(it.what, it.why)), go);
  return row;
}

// One Iris wrote down (J-183): all of what a board will be asked, and when, since
// it goes by itself from then on; and the person's two buttons (schedules.ts listens).
function askedEl(it: Extract<Item, { kind: 'schedule' }>): HTMLElement {
  const b = el('div', 'imme imslack imhand');
  b.dataset.schedule = String(it.id);
  const s = schedules.get(it.id);
  b.append(el('div', 'imsrc', `예약 · ${it.what === 'asking' ? '아직 넣지 않음 · ' : ''}${writtenBy(s?.by ?? 'iris')}`), el('div', 'imbub', it.name));
  if (s) b.append(el('div', 'imsub', timesOf(s.when)), el('div', 'imsub schr', s.request));
  const row = el('div', 'imsub hand');
  if (it.what === 'dropped') row.append('넣지 않았습니다');
  else if (it.what === 'set' || (s && s.state !== 'asking')) row.append(s?.next ? `넣었습니다 · 다음 ${ahead(s.next)}` : s ? '넣었습니다' : '넣었습니다(지금은 지운 예약)');
  else {
    const answer = (yes: boolean, cls: string, text: string): HTMLButtonElement => {
      const x = el('button', cls, text);
      x.dataset.act = yes ? 'schedule-set' : 'schedule-drop';
      x.onclick = (e) => {
        if (e.detail < 2) window.dispatchEvent(new CustomEvent('royal:schedule', { detail: { id: it.id, yes } }));
      };
      return x;
    };
    row.append(answer(true, 'sb pri', '넣기'), answer(false, 'sb', '넣지 않기'));
  }
  b.append(row);
  return b;
}

// ---- A conversation's lines in their box

// What a line is drawn from: it is made again when one of these differs.
function drawnFrom(it: Item): unknown[] {
  switch (it.kind) {
    case 'me':
      return [it.kind, it.text, it.images];
    case 'slack':
      return [it.kind, it.text, JSON.stringify(it.from)];
    case 'handoff':
      // (Its time gets a date once it is of another day.)
      return [it.kind, it.text, JSON.stringify(it.from), JSON.stringify(handoffs.get(it.from.handoff)), new Date().toDateString()];
    case 'text':
      return [it.kind, it.text, !!it.live];
    case 'thinking':
    case 'notice':
      return [it.kind, it.text];
    case 'day':
      return [it.kind];
    case 'tool':
      return [it.kind, it.name, it.summary, it.result?.error, it.result?.text];
    case 'usage':
      return [it.kind, it.text, JSON.stringify(it.rows)];
    case 'board':
      return [it.kind, it.id, it.name, it.title, it.text];
    case 'schedule':
      // (오늘 and 내일 turn with the day.)
      return [it.kind, it.id, it.what, it.name, it.why, it.what === 'asking' || it.what === 'set' ? JSON.stringify(schedules.get(it.id)) : '', new Date().toDateString()];
  }
}

interface Line {
  from: unknown[];
  node: HTMLElement;
}
const linesIn = new WeakMap<Element, Line[]>();
// How many lines of one draw are looked for further on when they are not next.
const LOOKS = 40;

// Puts a conversation's lines in their box, making only the new and the
// changed ones. A reply comes in hundreds of pieces, and a log of a few hundred
// lines made anew at each took longer than the pieces did to come (12-28: the
// page was held 10 s past the end of an 8 s reply). A line that stays also
// keeps what the person did in it: a fold opened, words selected. before and
// after are what goes above and below the lines; they are asked for only when
// something is drawn (again: draw though no line changed). Says whether it drew.
export function putLines(box: Element, items: Item[], o: { again?: boolean; before?: () => HTMLElement[]; after?: () => HTMLElement[] } = {}): boolean {
  const had = linesIn.get(box) ?? [];
  let at = 0;
  let looks = LOOKS;
  const now = items.map((it): Line => {
    const from = drawnFrom(it);
    const same = (l: Line | undefined): boolean => !!l && l.from.length === from.length && l.from.every((x, i) => x === from[i]);
    let i = at;
    // Not the next one: lines before it may have gone (the oldest of a long log, a row that moved to the end).
    if (i < had.length && !same(had[i])) i = looks-- > 0 ? had.findIndex((l, k) => k > at && same(l)) : -1;
    const l = had[i];
    if (!l) return { from, node: itemEl(it) };
    at = i + 1;
    return l;
  });
  if (!o.again && now.length === had.length && now.every((l, i) => l === had[i])) return false;
  linesIn.set(box, now);
  place(box, [...(o.before?.() ?? []), ...now.map((l) => l.node), ...(o.after?.() ?? [])]);
  return true;
}

// Tells what a conversation says last apart from before: a line more, or more of the last one.
export function newestLine(items: Item[]): string {
  const last = items[items.length - 1];
  const text = last && 'text' in last ? last.text : '';
  // (Which one: the news of two boards can be in the same words.)
  return JSON.stringify([items.length, last?.kind, last && 'id' in last ? last.id : 0, text.length, text.slice(-40)]);
}

// While a reply is under way and nothing shows it (the agent thinks before its
// next step): '생각 중' and the seconds since the last thing came, so a long
// think does not look like a stop. A running tool and live text show themselves.
export function quietWork(items: Item[], busy: boolean, asks: number): boolean {
  if (!busy || asks) return false;
  const last = items[items.length - 1];
  if (last?.kind === 'text' && last.live) return false;
  if (last?.kind === 'tool' && !last.result) return false;
  return true;
}

// Pictures for a message (the Iris window, a board's card): PNG · JPEG · GIF ·
// WebP up to 5MB each, ten to a message, read as base64 for the agent.
export interface Picture {
  mediaType: string;
  data: string;
  name: string;
}
const PICTURE_KINDS = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
// What a file picker offers.
export const PICTURE_TYPES = PICTURE_KINDS.join(',');
const MAX_PICTURE = 5 << 20;
export const MAX_PICTURES = 10;

export function readPictures(files: Iterable<File>, have: number, refuse: (why: string) => void, add: (p: Picture) => void): void {
  let n = have;
  for (const f of files) {
    if (!PICTURE_KINDS.includes(f.type)) {
      refuse(`${f.name}: 붙일 수 있는 것은 PNG · JPEG · GIF · WebP 사진입니다.`);
      continue;
    }
    if (f.size > MAX_PICTURE) {
      refuse(`${f.name}: 사진은 5MB까지 붙일 수 있습니다.`);
      continue;
    }
    if (n >= MAX_PICTURES) {
      refuse(`사진은 한 번에 ${MAX_PICTURES}장까지 붙일 수 있습니다.`);
      break;
    }
    n++;
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      add({ mediaType: f.type, data: url.slice(url.indexOf(',') + 1), name: f.name });
    };
    r.readAsDataURL(f);
  }
}

// The pictures waiting to go with a message, each with ✕ to take it off.
export function thumbsEl(pics: Picture[], remove: (i: number) => void): HTMLElement {
  const box = el('div', 'imatt');
  pics.forEach((a, i) => {
    const t = el('div', 'imthumb');
    const img = document.createElement('img');
    img.src = `data:${a.mediaType};base64,${a.data}`;
    img.alt = a.name;
    const x = el('button', 'x', '✕');
    x.title = '이 사진 빼기';
    x.onclick = () => remove(i);
    t.append(img, x);
    box.append(t);
  });
  return box;
}

export function workingEl(): HTMLElement {
  const w = el('div', 'imwork', '생각 중');
  w.dataset.since = String(Date.now());
  return w;
}

setInterval(() => {
  for (const w of document.querySelectorAll<HTMLElement>('.imwork[data-since]')) {
    const s = Math.floor((Date.now() - Number(w.dataset.since)) / 1000);
    w.textContent = s < 2 ? '생각 중' : `생각 중 · ${s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`}`;
  }
}, 1000);

// /usage as a card: each limit's share in a big number and a bar, when it
// fills again, and the agent's own text folded under it.
export function usageEl(rows: UsageRow[], text: string): HTMLElement {
  const card = el('div', 'imuse');
  card.append(el('div', 'imuset', '사용량'));
  for (const r of rows) {
    const row = el('div', `imuser${r.warn ? ' warn' : ''}`);
    const head = el('div', 'imuseh');
    head.append(el('span', undefined, r.label), el('b', undefined, `${r.percent}%`));
    const fill = el('div', 'imusefill');
    fill.style.width = `${Math.max(0, Math.min(100, r.percent))}%`;
    const bar = el('div', 'imusebar');
    bar.append(fill);
    row.append(head, bar);
    const at = r.resetsAt ? new Date(r.resetsAt) : null;
    if (at && !Number.isNaN(at.getTime())) row.append(el('div', 'imsub', `${at.toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false })}에 다시 찹니다`));
    card.append(row);
  }
  if (text.trim()) {
    const d = el('details', 'imfold');
    d.append(el('summary', undefined, '자세히'), el('pre', 'imfoldb', text.trim()));
    card.append(d);
  }
  return card;
}

// subject: who asks, with its particle ('Iris가', a board's "'이름' 판이"): a
// board's name may end in any letter, and 판 takes 이 whatever it is.
export function askEl(a: Ask, answer: (id: number, allow: boolean, answers?: Record<string, string>) => void, subject = 'Iris가', idPrefix = 'im'): HTMLDivElement {
  const card = el('div', 'imask');
  card.dataset.ask = String(a.id);
  if (a.kind === 'permission') {
    card.append(el('div', 'imaskt', `${subject} 허락을 구합니다 · ${a.tool}`), el('pre', 'imaskb', a.summary));
    const row = el('div', 'rowb');
    const yes = el('button', 'sb pri', '허락');
    yes.id = `${idPrefix}-allow-${a.id}`;
    yes.onclick = () => answer(a.id, true);
    const no = el('button', 'sb', '거절');
    no.id = `${idPrefix}-deny-${a.id}`;
    no.onclick = () => answer(a.id, false);
    row.append(no, yes);
    card.append(row);
    return card;
  }
  card.append(el('div', 'imaskt', `${subject} 묻습니다`));
  const picks = new Map<string, Set<string>>();
  for (const q of a.questions ?? []) {
    const box = el('div', 'imq');
    box.append(el('div', 'imqt', q.question));
    const chosen = new Set<string>();
    picks.set(q.question, chosen);
    for (const o of q.options) {
      const b = el('button', 'imopt');
      b.append(el('b', undefined, o.label), el('span', undefined, o.description ?? ''));
      b.onclick = () => {
        if (!q.multiSelect) {
          chosen.clear();
          box.querySelectorAll('.imopt').forEach((x) => x.classList.remove('on'));
        }
        if (chosen.has(o.label)) chosen.delete(o.label);
        else chosen.add(o.label);
        b.classList.toggle('on', chosen.has(o.label));
      };
      box.append(b);
    }
    card.append(box);
  }
  const row = el('div', 'rowb');
  const send = el('button', 'sb pri', '답하기');
  send.onclick = () => {
    const out: Record<string, string> = {};
    for (const [q, set] of picks) if (set.size) out[q] = [...set].join(', ');
    answer(a.id, true, out);
  };
  const no = el('button', 'sb', '답하지 않기');
  no.onclick = () => answer(a.id, false);
  row.append(no, send);
  card.append(row);
  return card;
}
