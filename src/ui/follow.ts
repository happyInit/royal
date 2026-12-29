// A conversation's box goes along with what comes: the Iris window, the chatbot
// and a board's 기록, one code for the three. While each had its own, the
// chatbot stayed at the first line of a reply (12-29 user: "챗봇쪽에 대화 내용이
// 늘 맨 상단으로 가있어서 불편함"), and the two others drew the person back down as
// they moved up slowly to read: those let go 30px away only, and the next piece
// of the reply came sooner than that.
import { el } from './dom';

// This near its end a box is at its end.
const NEAR = 30;
// Less than this is no move: a rounded pixel, or a finger that touched the trackpad.
const MOVE = 2;
// How long a move up has to show in the box (below).
const BEGINS_MS = 200;

export interface Follow {
  // To the newest, and along with what comes.
  end(): void;
  // To the top, to read there.
  top(): void;
  // The box was drawn. words tells what it says now apart from before (newestLine).
  drew(words: string): void;
}

// The box is in the page already. What came while the person reads further up
// is told by a button over its end.
export function follow(box: HTMLElement): Follow {
  let held = true;
  // Where the box was when looked at last, and where it was put at its end.
  let at = 0;
  let put = 0;
  // What it says, and what it said when its end was in view last.
  let now = '';
  let seen = '';
  let begins: ReturnType<typeof setTimeout> | undefined;

  const button = el('button', 'tonew', '새 글 ↓');
  button.title = '가장 새 글로 내려갑니다';
  button.hidden = true;
  // The caret stays where it is, and Tab goes past the button: on the page, the
  // next digit typed would press a button of a card (app.ts).
  button.onmousedown = (e) => e.preventDefault();
  button.tabIndex = -1;
  const over = el('div', 'tonewbox');
  over.append(button);
  box.after(over);

  const below = (): number => box.scrollHeight - box.clientHeight - box.scrollTop;
  const hold = (on: boolean): void => {
    held = on;
    if (on) seen = now;
    button.hidden = on || now === seen || below() < NEAR;
  };
  const settle = (): void => {
    clearTimeout(begins);
    begins = undefined;
  };
  const end = (): void => {
    settle();
    hold(true);
    box.scrollTop = box.scrollHeight;
    at = put = box.scrollTop;
  };
  button.onclick = end;

  // A notch of the wheel is a smooth move whose first step is a pixel or less.
  // Put back to the end by the next piece of a reply, the rest of it was lost:
  // so nothing moves the box for a moment, and it goes on from there.
  const begin = (): void => {
    settle();
    begins = setTimeout(() => {
      begins = undefined;
      if (held) end();
    }, BEGINS_MS);
  };
  box.addEventListener('wheel', (e) => (e.deltaY < 0 && box.scrollTop > 0 ? begin() : undefined), { passive: true });
  // Let go the moment the person moves up; held again as they come down near the end.
  box.addEventListener('scroll', () => {
    const was = at;
    at = box.scrollTop;
    if (at > was && below() < NEAR) hold(true);
    if (at >= was) return;
    const atEnd = below() <= MOVE; // what it holds got shorter, and its end came up
    if (!held) hold(atEnd);
    else if (atEnd || put - at <= MOVE) begin();
    else hold(false);
  });
  // A fold opened to read is where the person is, though nothing scrolled. Known at once: its
  // toggle event comes later, and begin's end or a new size went to the newest before it.
  new MutationObserver(() => hold(below() < NEAR)).observe(box, { subtree: true, attributeFilter: ['open'] });
  // The window sized, or the box under it grown by a picture: its end stays in view.
  new ResizeObserver(() => {
    if (held && !begins) end();
  }).observe(box);

  return {
    end,
    // (Also when all of it is in view: what comes then goes below what is read.)
    top: () => {
      settle();
      hold(false);
      box.scrollTop = 0;
      at = 0;
    },
    drew: (words) => {
      now = words;
      if (!held) hold(false);
      else if (!begins) end();
    },
  };
}
