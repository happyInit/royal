// Where the boards' own folders go (J-119, 12-25): the login list's row, which
// says the place and takes another. A board that has its folder keeps it.
import type { BoardPlace } from '../core/boards/folders';
import { call } from './bridge';
import { el, errText } from './dom';

let place: BoardPlace | null = null;
let note = '';
let redraw: () => void = () => undefined;

async function set(folder: string | null): Promise<void> {
  try {
    place = await call<BoardPlace>('boards.setPlace', { folder });
    note = '다음에 만드는 판 폴더부터 이 자리에 둡니다';
  } catch (e) {
    note = errText(e);
  }
  redraw();
}

export function placeRows(): HTMLElement[] {
  if (!place) return [];
  const row = el('div', 'lrow');
  row.id = 'lt-place';
  const name = el('div');
  name.append(el('b', undefined, '판 폴더 자리'), el('div', 'sc', place.folder));
  if (note) name.append(el('div', 'sc', note));
  name.title = '판마다 폴더를 하나씩 만들어, 그 판이 받은 레포 복사본과 시험 결과를 모으는 자리입니다. 이미 폴더가 있는 판은 그 폴더를 그대로 씁니다.';
  const acts = el('span', 'la');
  if (place.picked) {
    const back = el('button', 'x', '기본 자리로');
    back.id = 'lt-place-default';
    back.onclick = () => void set(null);
    acts.append(back);
  }
  const pick = el('button', 'sb', '바꾸기');
  pick.id = 'lt-place-pick';
  pick.onclick = () => void call<string | null>('shell.pickFolder').then((dir) => (dir ? set(dir) : undefined));
  acts.append(pick);
  row.append(name, el('span', undefined, ''), acts);
  return [el('div', 'lsub', '판'), row];
}

export function initPlace(draw: () => void): void {
  redraw = draw;
  void call<BoardPlace>('boards.place').then(
    (p) => {
      place = p;
      draw();
    },
    () => undefined,
  );
}
