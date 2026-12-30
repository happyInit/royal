// Schedules (J-182, 12-30): their line in the list on the left, with what comes
// next, and the window where the person writes them, turns them on and off, and
// deletes them (the core's schedules.ts opens the boards). One that Iris wrote
// down waits there for the person too, as in her window (chatview.ts). Below
// them stands when Royal's data was last copied (backups.ts).
import type { BackupState } from '../core/backups';
import type { Schedule, When, WhenKind } from '../core/schedules';
import { call, onEvent } from './bridge';
import { setSchedules } from './chatview';
import { $, clock, el, labelled, patch, patchRows, textInput } from './dom';
import { ahead, cameOf, DAYS, scheduleWhy, timesOf, writtenBy, ymd } from './schedulewords';
import { toast } from './toasts';

let list: Schedule[] = [];
let backup: BackupState | null = null;
// What is typed in the window: a new one, or a change of one (id). Left by Esc
// or a click beside the window it is kept as it was, for the next time it is
// opened; 취소 drops it.
interface Form {
  id: number | null;
  name: string;
  request: string;
  when: Required<When>;
  // As it is set (what it was opened with), and whether it was taken up again as it was left.
  was: string;
  kept: boolean;
}
const saying = (f: Pick<Form, 'name' | 'request' | 'when'>): string => JSON.stringify([f.name, f.request, f.when]);
let form: Form | null = null;
const drafts = new Map<number | null, Form>();
let note = '';
// The one whose 지우기 was pressed once.
let sure: number | null = null;
const listeners: (() => void)[] = [];

export const onSchedules = (fn: () => void): void => {
  listeners.push(fn);
};

async function load(): Promise<void> {
  try {
    const r = await call<{ list: Schedule[]; backup: BackupState }>('schedules.list');
    ({ list, backup } = r);
    setSchedules(list);
  } catch {
    return; // The next change loads them again.
  }
  render();
  for (const f of listeners) f();
}

// Something the person pressed: done, and said when it could not be.
async function press(method: string, params: object): Promise<boolean> {
  try {
    await call(method, params);
    note = '';
    return true;
  } catch (e) {
    note = scheduleWhy(e);
    // Pressed twice, or answered in words meanwhile: it is as the person wanted.
    if (method === 'schedules.answer' && note.includes('set already')) note = (params as { yes: boolean }).yes ? '' : '이미 넣은 예약입니다. 예약 창에서 끄거나 지울 수 있습니다';
    if (note && !schedulesOpen()) toast('예약', note, 'red');
    return false;
  } finally {
    await load();
  }
}
// The two buttons of one Iris wrote down, here and in her window.
export const answerSchedule = (id: number, yes: boolean): Promise<boolean> => press('schedules.answer', { id, yes });

// ---- The line on the left

function render(): void {
  const asking = list.filter((s) => s.state === 'asking').length;
  const next = list.flatMap((s) => (s.next ? [s.next] : [])).sort()[0];
  const line = el('div', 'gl tog');
  line.id = 'schedules-open';
  const cnt = el('span', 'cnt');
  if (asking) cnt.append(el('span', 'dot'), `확인할 것 ${asking}`);
  else {
    const now = (what: string): boolean => list.some((s) => s.state === 'on' && s.last?.what === what);
    cnt.textContent = next ? ahead(next) : now('waits') ? '앞 판을 기다림' : now('failed') ? '열지 못함' : list.length ? '꺼 둠' : '없음';
  }
  line.append(el('span', undefined, '예약 ▸'), cnt);
  line.onclick = () => openSchedules();
  patch($('schedules-side'), [line]);
  if (schedulesOpen()) renderWindow();
}

// ---- The window

export const schedulesOpen = (): boolean => !$('schedule-scrim').hidden;

export function openSchedules(): void {
  $('schedule-scrim').hidden = false;
  note = '';
  sure = null;
  form = null;
  renderWindow();
  void load();
}

// Esc: first out of what is being written, then the window.
export function closeSchedules(whole = false): void {
  if (form && !whole) return leaveForm(true);
  leave(true);
  $('schedule-scrim').hidden = true;
  $('schedule-modal').replaceChildren();
}

function leaveForm(keep: boolean): void {
  leave(keep);
  note = '';
  renderWindow();
}

// What was changed is kept (keep); opened and left as it was, there is nothing to.
function leave(keep: boolean): void {
  if (form && keep && saying(form) !== form.was) drafts.set(form.id, form);
  else if (form) drafts.delete(form.id);
  form = null;
}

function write(s: Schedule | null): void {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  const empty: Required<When> = { kind: 'daily', time: '09:00', day: 1, date: ymd(d) };
  const left = drafts.get(s?.id ?? null);
  const set = s ? { id: s.id, name: s.name, request: s.request, when: { ...empty, ...s.when } } : { id: null, name: '', request: '', when: empty };
  form = { ...(left ?? set), was: saying(set), kept: !!left };
  note = '';
  sure = null;
  renderWindow();
  $<HTMLInputElement>('sc-name').focus();
}

// The rows are laid over by their number: one that comes or goes above another
// does not turn the button under the mouse into its neighbour's (patchRows).
function renderWindow(): void {
  const modal = $('schedule-modal');
  if (form) {
    if (document.getElementById('sc-rows')) modal.replaceChildren();
    return patch(modal, formNodes(form));
  }
  if (!document.getElementById('sc-rows')) {
    const parts = ['sc-top', 'sc-rows', 'sc-rest'].map((id) => {
      const e = el('div', id === 'sc-rows' ? 'schl' : undefined);
      e.id = id;
      return e;
    });
    modal.replaceChildren(...parts);
  }
  const { top, rows, rest } = listNodes();
  patch($('sc-top'), top);
  patchRows($('sc-rows'), rows, (e) => e.dataset.schedule ?? '');
  // A box in use keeps what it shows (dom.ts): one whose press was not taken, or
  // whose schedule went off by itself, says how it stands all the same.
  for (const s of list) {
    const box = document.getElementById(`sc-on-${s.id}`);
    if (box instanceof HTMLInputElement) box.checked = s.state === 'on';
  }
  patch($('sc-rest'), rest);
}

// The box an event came from, as it stands on the screen: drawn again, a box
// keeps its node and takes over the handler of one that never was there (patch).
const boxOf = (e: Event): HTMLInputElement => e.currentTarget as HTMLInputElement;

// The second press of a double click is not one: the row under it can be
// another by then, or 지우기 have turned into 정말 지우기.
function button(id: string, cls: string, text: string, press: () => void): HTMLButtonElement {
  const b = el('button', cls, text);
  b.id = id;
  b.onclick = (e) => {
    if (e.detail < 2) press();
  };
  return b;
}

function listNodes(): { top: HTMLElement[]; rows: HTMLElement[]; rest: HTMLElement[] } {
  const head = el('div', 'skh');
  head.append(el('b', undefined, '예약'), button('sc-new', 'sb', '＋ 새 예약', () => write(null)));
  const none = el('div', 'sknote', list.length ? '' : '정한 때마다 같은 요청으로 새 판을 엽니다. 아침마다 보는 것, 정한 날에 확인할 것을 넣어 두세요. Iris에게 말로 맡겨도 됩니다.');
  const btns = el('div', 'rowb');
  btns.append(button('sc-close', 'sb', '닫기', () => closeSchedules(true)));
  return { top: [head], rows: list.map(rowOf), rest: [none, el('div', 'sknote bad', note), copyLine(), btns] };
}

function rowOf(s: Schedule): HTMLElement {
  const row = el('div', `sch${s.state === 'asking' ? ' asking' : s.state === 'off' ? ' off' : ''}`);
  row.dataset.schedule = String(s.id);
  const head = el('div', 'schh');
  const acts = el('span', 'la');
  if (s.state === 'asking') {
    acts.append(button(`sc-yes-${s.id}`, 'sb pri', '넣기', () => void answerSchedule(s.id, true)), button(`sc-no-${s.id}`, 'sb', '넣지 않기', () => void answerSchedule(s.id, false)));
  } else {
    const on = textInput(`sc-on-${s.id}`, 'checkbox', '');
    on.checked = s.state === 'on';
    on.onchange = (e) => void press('schedules.turn', { id: s.id, on: boxOf(e).checked });
    const l = el('label', 'schon');
    l.append(on, s.state === 'on' ? '켜짐' : '꺼짐');
    acts.append(l);
  }
  acts.append(button(`sc-edit-${s.id}`, 'sb', '고치기', () => write(s)));
  if (s.state !== 'asking') {
    const asked = sure === s.id;
    acts.append(
      button(`sc-del-${s.id}`, `sb${asked ? ' red' : ''}`, asked ? '정말 지우기' : '지우기', () => {
        if (sure === s.id) {
          sure = null;
          return void press('schedules.remove', { id: s.id });
        }
        sure = s.id;
        renderWindow();
      }),
    );
  }
  head.append(el('b', undefined, s.name), acts);
  row.append(head, el('div', 'sc', [...(s.state === 'asking' ? [writtenBy(s.by)] : []), timesOf(s.when), ...(s.next ? [`다음 ${ahead(s.next)}`] : [])].join(' · ')), el('div', 'schr', s.request));
  if (s.last) {
    const last = el('div', 'sc', `지난번 ${clock(s.last.at)} · ${cameOf(s.last.what, s.last.why)}`);
    const id = s.last.board;
    if (id && s.last.called) {
      last.append(
        button(`sc-go-${s.id}`, 'x', '열기', () => {
          closeSchedules(true);
          window.dispatchEvent(new CustomEvent('royal:open-board', { detail: id }));
        }),
      );
    }
    row.append(last);
  }
  return row;
}

// When the data was last copied. A copy is made each day the app is open.
function copyLine(): HTMLElement {
  const b = backup;
  const last = b?.last ? `마지막 ${clock(b.last.at)} · ${Math.max(1, Math.round(b.last.bytes / 1e6))}MB` : '아직 없음';
  return el('div', `skfacts${b?.failed ? ' bad' : ''}`, b?.failed ? `자료 백업을 하지 못했습니다(${b.failed.why}) · ${last}` : `자료 백업 · 날마다 · ${last}`);
}

const KINDS: [WhenKind, string][] = [
  ['daily', '매일'],
  ['weekdays', '평일(월 ~ 금)'],
  ['weekly', '매주'],
  ['once', '한 번'],
];
function formNodes(f: Form): HTMLElement[] {
  // Changed: why it was not taken before is no word on it now.
  const typed = (set: () => void): void => {
    set();
    if (!note) return;
    note = '';
    renderWindow();
  };
  const head = el('div', 'skh');
  head.append(el('b', undefined, f.id === null ? '새 예약' : '예약 고치기'));
  const name = textInput('sc-name', 'text', '판의 이름이 됩니다 · 20자까지', f.name);
  name.oninput = (e) => typed(() => (f.name = boxOf(e).value));
  const request = el('textarea');
  request.id = 'sc-request';
  request.rows = 5;
  request.spellcheck = false;
  request.placeholder = '무엇을 보고 무엇을 알려 줄지. 판은 이 글만 읽고 시작합니다';
  request.value = f.request;
  request.oninput = (e) => typed(() => (f.request = boxOf(e).value));
  const pick = (id: string, of: [string, string][], value: string, set: (v: string) => void): HTMLSelectElement => {
    const s = el('select');
    s.id = id;
    for (const [v, text] of of) {
      const o = el('option', undefined, text);
      o.value = v;
      s.append(o);
    }
    s.value = value;
    s.onchange = (e) => {
      set(boxOf(e).value);
      note = '';
      renderWindow();
    };
    return s;
  };
  const time = textInput('sc-time', 'time', '', f.when.time);
  time.onchange = (e) => typed(() => (f.when.time = boxOf(e).value));
  const date = textInput('sc-date', 'date', '', f.when.date);
  date.onchange = (e) => typed(() => (f.when.date = boxOf(e).value));
  const btns = el('div', 'rowb');
  btns.append(button('sc-cancel', 'sb', '취소', () => leaveForm(false)), button('sc-save', 'sb pri', '저장', () => void saveForm(f)));
  return [
    head,
    labelled('이름', name),
    labelled('할 일', request),
    labelled(
      '때',
      pick('sc-kind', KINDS, f.when.kind, (v) => (f.when.kind = v as WhenKind)),
      ...(f.when.kind === 'weekly' ? [pick('sc-day', DAYS.map((d, i): [string, string] => [String(i), `${d}요일`]), String(f.when.day), (v) => (f.when.day = Number(v)))] : []),
      ...(f.when.kind === 'once' ? [date] : []),
      time,
    ),
    el('div', 'sknote', '읽기만 하는 동안은 멈추지 않고 결과를 보고합니다. 무엇을 바꿔야 하면 멈추고 묻습니다. 앞 판이 끝나지 않았으면 새로 열지 않습니다.'),
    el('div', 'sknote', f.kept ? `저장하지 않고 두신 글입니다. 취소를 누르면 ${f.id === null ? '지웁니다' : '지금 들어 있는 예약으로 돌아갑니다'}.` : ''),
    el('div', 'sknote bad', note),
    btns,
  ];
}

async function saveForm(f: Form): Promise<void> {
  const ok = await press('schedules.save', { ...(f.id === null ? {} : { id: f.id }), name: f.name, request: f.request, when: f.when });
  if (ok) {
    drafts.delete(f.id);
    if (form === f) form = null;
  }
  if (schedulesOpen()) renderWindow();
}

export function initSchedules(): void {
  onEvent((name) => {
    if (name === 'schedules.changed') void load();
  });
  $('schedule-scrim').addEventListener('mousedown', (e) => {
    if (e.target === $('schedule-scrim')) closeSchedules(true);
  });
  // A line Iris's window shows (chatview.ts): its two buttons, and the window.
  window.addEventListener('royal:schedule', (e) => {
    const d = (e as CustomEvent<{ id: number; yes?: boolean }>).detail;
    if (d.yes === undefined) openSchedules();
    else void answerSchedule(d.id, d.yes);
  });
  // 오늘 and 내일 turn with the day.
  setInterval(render, 60_000);
  void load();
}
