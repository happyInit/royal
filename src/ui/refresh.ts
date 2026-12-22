// The refresh button (J-75 ①, 12-21 user: "최신화 버튼을 만들고 그거 한번 누르면
// 전부 다 진행되면 좋겠는데", "그 위치를 터미널 옆에 버튼으로"). On the top line
// after the battery, first of the buttons in words (12-22 user: "배터리 최신화 로그인
// 터미널 소리 알림 뭐 이런식으로?"). It says when it last went through, the step going and how far, and
// where a stopped run goes on from (refresh.ts in the core does the work). A
// press starts it, or goes on from where it stopped; while it runs, a press
// opens its steps with 멈춤.
import type { RefreshState, StepRow } from '../core/refresh';
import { call, onEvent } from './bridge';
import { describeState, estimateText, weekText } from './describe';
import { $, el, errText, patch } from './dom';
import { icon } from './icons';
import { changed } from './state';
import { toast } from './toasts';
import { W } from './words';

let st: RefreshState | null = null;
let drawn = '';

const n = (v: number): string => v.toLocaleString('ko-KR');
const MARK: Record<StepRow['state'], string> = { wait: '○', run: '●', done: '✓', missed: '!', paused: '‖' };

// When it last went through, the date always first (12-22 user: "시간을 보여주기보다
// 날짜를 찍는게 더 낫지않나? 매일 최신화를 안할 수 있잖아"): '12-22 09:04'.
function whenText(iso: string): string {
  const d = new Date(iso);
  const hm = d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
  return `${d.getMonth() + 1}-${d.getDate()} ${hm}`;
}

export function refreshRunning(): boolean {
  return !!st?.running;
}

// A press: every step from the first, or 이어 하기 from where a run stopped.
export async function pressRefresh(): Promise<void> {
  if (!st || st.running) return;
  try {
    st = await call<RefreshState>(st.step ? 'refresh.resume' : 'refresh.start');
  } catch (e) {
    toast(W.refresh, errText(e), 'red');
  }
  changed();
}

async function pause(): Promise<void> {
  try {
    st = await call<RefreshState>('refresh.pause');
  } catch (e) {
    toast(W.refresh, errText(e), 'red');
  }
  changed();
}

const missed = (s: RefreshState): StepRow[] => s.steps.filter((r) => r.state === 'missed');
const missedText = (s: RefreshState): string => missed(s).map((r) => `${W.refreshSteps[r.step]}: ${r.why ?? '못 함'}`).join('\n');
// What steps that went left behind (places not described, repos not read).
const notesText = (s: RefreshState): string => s.steps.filter((r) => r.note).map((r) => `${W.refreshSteps[r.step]}: ${r.note}`).join('\n');

// What the steps do, for the button's note.
const flowText = (): string => (['fetch', 'new', 'places', 'map', 'items'] as const).map((k) => W.refreshSteps[k]).join(' → ');

export function renderRefresh(): void {
  const d = describeState();
  const key = JSON.stringify([st, d?.week, d?.estimate, d?.itemsEstimate]);
  if (key === drawn) return;
  drawn = key;
  const b = $('refreshbtn');
  if (!st) return;
  const stopped = !st.running && !!st.step;
  const main = st.running ? W.refreshSteps[st.step ?? 'fetch'] : stopped ? '이어 하기' : W.refresh;
  const sub = st.running ? (st.total ? `${n(st.done)}/${n(st.total)}` : '') : stopped ? W.refreshSteps[st.step!] : st.held ? '멈춰 둠' : st.lastAt ? whenText(st.lastAt) : '';
  b.className = `tbtn rf${st.running ? ' run' : stopped ? ' stop' : ''}${!st.running && missed(st).length ? ' warn' : ''}`;
  patch(b, [el('span', 'rm', main), ...(sub ? [el('span', 'rt', sub)] : [])]);
  b.title = st.running
    ? `${W.refresh} 중입니다. 누르면 걸음과 멈춤이 나옵니다.`
    : stopped
      ? `멈춘 곳(${W.refreshSteps[st.step!]})부터 이어 합니다.${missed(st).length ? `\n못 한 것:\n${missedText(st)}` : ''}`
      : [`한 번 누르면 ${flowText()}을 차례로 합니다.`, st.lastAt ? `마지막 ${W.refresh}: ${new Date(st.lastAt).toLocaleString('ko-KR', { hour12: false })}` : `아직 ${W.refresh}한 적이 없습니다.`, missed(st).length ? `지난번에 못 한 것:\n${missedText(st)}` : '', notesText(st) ? `지난번에 남은 것:\n${notesText(st)}` : '']
          .filter(Boolean)
          .join('\n');

  // The steps, while it runs (the list opens from the button).
  const list = el('div');
  list.append(el('div', 'ph', st.pressed ? W.refresh : `${W.refresh}: 읽은 것을 이어서 하는 중`));
  for (const r of st.steps) {
    const row = el('div', `rrow ${r.state}`);
    const now = st.running && st.step === r.step;
    row.append(el('span', 'mk', MARK[r.state]), el('span', 'rs', W.refreshSteps[r.step]), el('span', 'rn', now && st.total ? `${n(st.done)}/${n(st.total)}` : ''));
    list.append(row);
    if (r.state === 'missed' && r.why) list.append(el('div', 'rwhy', r.why));
    if (r.note) list.append(el('div', 'rwhy', r.note));
    if (now && st.name) list.append(el('div', 'rwhy', st.name));
    // Describing: the week's usage so far and what is left would take.
    if (now && d && (r.step === 'places' || r.step === 'items')) {
      const said = [weekText(d), `남은 것 ${estimateText(r.step === 'places' ? d.estimate : d.itemsEstimate)}`].filter(Boolean).join(' · ');
      if (said) list.append(el('div', 'rwhy', said));
    }
  }
  const foot = el('div', 'rfoot');
  const holding = st.running && st.held;
  const stop = el('button', 'dbtn');
  stop.append(icon('stop'), holding ? '멈추는 중' : '멈춤');
  stop.id = 'refresh-pause';
  stop.disabled = holding || !st.running;
  stop.title = '도는 걸음을 마치는 대로 멈춥니다. 다시 누르면 멈춘 곳부터 이어 합니다.';
  stop.onclick = () => void pause();
  foot.append(stop);
  list.append(foot);
  patch($('refreshlist'), [...list.childNodes]);
}

export function initRefresh(): void {
  onEvent((name, params) => {
    // The core was not up at the first ask: asked again with its first news.
    if (name === 'ssot.changed' && !st) void load();
    if (name !== 'refresh.progress') return;
    const was = st;
    st = params as RefreshState;
    // A press that went through every step says so once (a follow goes quietly).
    if (was?.running && !st.running && !st.step && st.pressed) {
      const m = missed(st);
      toast(W.refresh, m.length ? `마쳤습니다. 못 한 것: ${m.map((r) => W.refreshSteps[r.step]).join(' · ')}` : '마쳤습니다.');
    }
    changed();
  });
  void load();
}

async function load(): Promise<void> {
  try {
    st = await call<RefreshState>('refresh.state');
    changed();
  } catch {
    // The core is not up yet; its next news asks again.
  }
}
