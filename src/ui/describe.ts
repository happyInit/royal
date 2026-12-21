// Describing in the background (J-56): a line in the side panel with how many
// items have a description and how many are left. It goes by itself (12-21):
// the places (one per repo) after the SSOT is built and whenever something new
// is read, then, once the map is made (J-64), the items inside. The person can
// hold it ('멈춤') and go on ('이어 하기'); it stops by itself near the end of
// the week's usage.
import type { DescribeState, Estimate } from '../core/ai/describe';
import { call, onEvent } from './bridge';
import { $, el, errText } from './dom';
import { changed } from './state';
import { toast } from './toasts';
import { W } from './words';

let st: DescribeState | null = null;
let drawn = '';

const n = (v: number): string => v.toLocaleString('ko-KR');

export function describeState(): DescribeState | null {
  return st;
}

// What is left would take, said only from what was measured.
export function estimateText(e: Estimate): string {
  if (e.basis === 'no-usage') return '주간 사용량을 읽지 못해 어림을 못 냅니다';
  if (e.percent === null) return '아직 재 본 값이 없습니다';
  return e.percent < 1 ? '주간 사용량의 1% 미만' : `주간 사용량의 약 ${n(Math.round(e.percent))}%`;
}

export function weekText(s: DescribeState): string {
  const w = s.week;
  if (w.start === null) return '';
  return w.now !== null && w.now !== w.start ? `이번 주 사용량 ${w.start}% → ${w.now}%` : `이번 주 사용량 ${w.start}%`;
}

// Goes on after a hold, or tries again what failed or stopped.
async function goOn(): Promise<void> {
  try {
    st = await call<DescribeState>('describe.start');
  } catch (e) {
    toast('설명 달기', errText(e), 'red');
  }
  changed();
}

async function pause(): Promise<void> {
  try {
    st = await call<DescribeState>('describe.pause');
  } catch (e) {
    toast('설명 달기', errText(e), 'red');
  }
  changed();
}

function button(label: string, run: () => void, disabled = false): HTMLButtonElement {
  const b = el('button', 'dbtn', label);
  b.id = 'describe-toggle';
  b.disabled = disabled;
  b.onclick = run;
  return b;
}

export function renderDescribe(): void {
  const key = JSON.stringify(st);
  if (key === drawn) return;
  drawn = key;
  const side = $('describe-side');
  side.replaceChildren();
  if (!st || st.places === 0) return;
  const done = st.described + st.items.described;
  const left = st.left + st.items.left;
  const state = st.blocked ? '멈춤' : st.running ? (st.paused ? '멈추는 중' : '다는 중') : st.starting ? '준비 중' : st.held && left > 0 ? '멈춰 둠' : '';
  const line = el('div', 'gl');
  line.id = 'describe-line';
  line.append(el('span', undefined, `설명${state ? ` (${state})` : ''}`), el('span', 'cnt', `달린 것 ${n(done)} · 남은 것 ${n(left)}`));
  line.title = [`레포 ${n(st.described)}/${n(st.places)} · 안쪽 항목 ${n(st.items.described)}/${n(st.items.total)}`, weekText(st), '사용량 비율에는 이 컴퓨터의 다른 세션 사용도 들어 있습니다.'].filter(Boolean).join('\n');
  side.append(line);

  const sub = el('div', 'dside');
  const say = (text: string, cls?: string): void => void sub.append(el('span', cls, text));
  // What is left, in numbers: repos and items inside, and what they would take once measured.
  const leftText = [st.left ? `레포 ${n(st.left)}개` : '', st.items.left ? `안쪽 항목 ${n(st.items.left)}개(파일 ${n(st.items.filesLeft)}개)` : '', estimateText(st.left ? st.estimate : st.itemsEstimate)].filter(Boolean).join(' · ');
  if (st.running) {
    say([st.phase === 'items' ? '안쪽 항목' : '레포', weekText(st), st.failed ? `못 단 것 ${n(st.failed)}` : ''].filter(Boolean).join(' · '));
    sub.append(button(st.paused ? '멈추는 중' : '멈춤', () => void pause(), st.paused));
  } else if (st.starting) say('곧 시작합니다');
  else if (st.blocked) {
    say(st.blocked, 'dwhy');
    sub.append(button('다시', () => void goOn()));
  } else if (left === 0) say('모두 달렸습니다');
  else if (st.left === 0 && st.itemsWait) say(`안쪽 항목 ${n(st.items.left)}개(파일 ${n(st.items.filesLeft)}개)는 지도(규칙 · 코드 읽기)를 만든 뒤 저절로 답니다`);
  else if (st.held) {
    say(`멈춰 두었습니다 · ${leftText}`);
    sub.append(button('이어 하기', () => void goOn()));
  } else {
    // Left after a run: what failed or was answered in part waits for the next start, or for '다시'.
    say(`못 단 것이 남았습니다 · ${leftText}`);
    sub.append(button('다시', () => void goOn()));
  }
  side.append(sub);
}

export function initDescribe(): void {
  onEvent((name, params) => {
    if (name === 'describe.progress') {
      st = params as DescribeState;
      changed();
    } else if (name === 'ssot.changed') void refresh();
  });
  void refresh();
}

let refreshing = false;
async function refresh(): Promise<void> {
  if (refreshing) return;
  refreshing = true;
  try {
    st = await call<DescribeState>('describe.state');
    changed();
  } catch {
    // The core is not up yet; the next event brings it.
  } finally {
    refreshing = false;
  }
}
