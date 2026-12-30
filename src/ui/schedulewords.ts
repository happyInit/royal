// Schedules in the person's words, for their window (schedules.ts) and the lines
// in Iris's (chatview.ts).
import { nameWhyOf } from '../core/boards/names';
import type { Schedule, When } from '../core/schedules';
import { errText } from './dom';

export const DAYS = ['일', '월', '화', '수', '목', '금', '토'];
const two = (n: number): string => String(n).padStart(2, '0');
export const ymd = (d: Date): string => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;

// Its times, and a moment ahead, in the person's words.
export function timesOf(w: When | null): string {
  if (!w) return '이 앱이 모르는 때';
  if (w.kind === 'daily') return `매일 ${w.time}`;
  if (w.kind === 'weekdays') return `평일 ${w.time}`;
  if (w.kind === 'weekly') return `매주 ${DAYS[w.day!]}요일 ${w.time}`;
  return `한 번 · ${w.date!.slice(5)} (${DAYS[new Date(`${w.date}T00:00`).getDay()]}) ${w.time}`;
}
export function ahead(iso: string): string {
  const d = new Date(iso);
  const day = new Date();
  const time = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (ymd(d) === ymd(day)) return `오늘 ${time}`;
  day.setDate(day.getDate() + 1);
  if (ymd(d) === ymd(day)) return `내일 ${time}`;
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} (${DAYS[d.getDay()]}) ${time}`;
}

// Why one was not taken, as the person reads it.
export function scheduleWhy(e: unknown): string {
  const t = errText(e);
  const name = nameWhyOf(t);
  if (name) return { empty: '이름을 적어 주세요', long: '이름은 20자까지입니다' }[name as string] ?? '이름을 핵심 낱말로 다시 적어 주세요';
  if (t.startsWith('schedule name')) return '같은 이름의 예약이 있습니다';
  if (t.startsWith('schedule request')) return t.includes('at most') ? '할 일이 너무 깁니다' : '할 일을 적어 주세요';
  if (t.startsWith('schedule past')) return '이미 지난 때입니다. 앞으로 올 때로 바꿔 주세요';
  if (t.startsWith('schedule date')) return '날짜를 골라 주세요';
  if (t.startsWith('schedule time')) return '시각을 골라 주세요';
  return t;
}

const why = (w: string): string => (w === 'no work folder' ? 'Iris 창에서 작업 폴더를 먼저 골라 주세요' : w === 'no registered agent offers models' ? '에이전트를 먼저 등록해 주세요' : w);

// What came of a time.
export function cameOf(what: string, reason = ''): string {
  if (what === 'opened') return reason ? `판을 열었지만 시작하지 못했습니다: ${why(reason)}` : '판을 열었습니다';
  if (what === 'skipped') return '앞 판이 아직 끝나지 않아 열지 않았습니다';
  if (what === 'waits') return '앞 판이 끝나면 엽니다';
  return `판을 열지 못했습니다: ${why(reason)}`;
}

// Who wrote one that waits for the person: with a tag in Slack others' words were by.
export const writtenBy = (by: Schedule['by']): string => (by === 'slack' ? '슬랙에서 부르신 말로 Iris가 적음' : 'Iris가 적음');
