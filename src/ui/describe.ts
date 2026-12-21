// Describing in the background (J-56): how it stands, for the screens that say
// so (the first build's reading, the refresh button's steps). The side panel's
// line for it is gone (J-75: "좌측의 패널에 있는건 잘안보여서"): the refresh
// button on the top line runs it and holds it.
import type { DescribeState, Estimate } from '../core/ai/describe';
import { call, onEvent } from './bridge';
import { changed } from './state';

let st: DescribeState | null = null;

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
