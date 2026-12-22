// The week's usage as a battery by the refresh button (12-22 user: "최신화
// 옆쪽에 주간사용량도 핸드폰 배터리마냥 표시되면 좋겠어. 퍼센트로."): what is
// left of the week, as a phone shows its charge. Its note says what is used
// (the agent's own /usage counts that way), when the week starts again, and
// when it was read. Hidden until there is a value (core/usage.ts).
import type { WeekUsage } from '../core/usage';
import { call, onEvent } from './bridge';
import { $, el, patch } from './dom';
import { changed } from './state';

let st: WeekUsage | null = null;
let drawn = '';

// The fill's widest, inside the battery's outline (style.css .tbat).
const FULL_PX = 17;

const when = (iso: string): string => {
  const d = new Date(iso);
  return `${d.getMonth() + 1}-${d.getDate()} ${d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
};

export function renderBattery(): void {
  const key = JSON.stringify(st);
  if (key === drawn) return;
  drawn = key;
  const b = $('weekbat');
  if (!st || st.percent === null) {
    b.hidden = true;
    return;
  }
  const used = Math.max(0, Math.min(100, Math.round(st.percent)));
  const left = 100 - used;
  b.hidden = false;
  b.className = `tbat${left < 5 ? ' out' : left < 20 ? ' low' : ''}`;
  const fill = el('span', 'bf');
  fill.style.width = `${((FULL_PX * left) / 100).toFixed(1)}px`;
  const cell = el('span', 'bat');
  cell.append(fill);
  patch(b, [cell, el('span', 'bp', `${left}%`)]);
  b.title = [`이번 주 남은 양 ${left}% (쓴 양 ${used}%)`, st.resetsAt ? `다시 차는 때: ${when(st.resetsAt)}` : '', st.at ? `읽은 때: ${when(st.at)}` : ''].filter(Boolean).join('\n');
}

export function initBattery(): void {
  onEvent((name, params) => {
    if (name !== 'usage.state') return;
    st = params as WeekUsage;
    changed();
  });
  void call<WeekUsage>('usage.state').then(
    (s) => {
      st = s;
      changed();
    },
    () => undefined,
  );
}
