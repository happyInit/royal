// A board's name (12-24, user 10:54 via planning: "제목보다 뭔가 핵심단어로
// 하는건 어렵나?"): one to three key words it is called by, in place of its
// number. The agent that read the work gives it (Iris as it opens the board,
// or the board's own session when the person opened it from 새 작업), and the
// person may change it. Royal makes no name and cuts none: it takes a name or
// says why not, by its shape only (its length, its letters, the same name on
// another board). The core and the screen check with this same code.

export const NAME_MAX = 20;

export type NameWhy = 'empty' | 'short' | 'long' | 'hidden' | 'dash' | 'number' | 'taken';

// Letters that break the line or do not show (controls, and format letters
// such as zero-width ones and direction marks): refused whoever wrote them. A
// name can come from words others wrote, through Iris reading a Slack thread.
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/u;
// The long dashes, which nothing on Royal's screen uses (a hyphen is fine).
const DASH = /[\u2012-\u2015]/u;
// A number is not a name: the point is to stop calling boards by one.
const NUMBER = /^(?:판|board|#)?\s*\d+$/iu;

// The only change Royal makes: spaces off the ends, and a run of them made one.
export const cleanName = (raw: string): string => raw.replace(/[ \u00a0\u3000]+/gu, ' ').trim();

// Why a name is not taken by its shape, or null when its shape is fine.
export function nameWhy(raw: string): NameWhy | null {
  if (HIDDEN.test(raw)) return 'hidden';
  const name = cleanName(raw);
  const n = [...name].length;
  if (!n) return 'empty';
  if (n < 2) return 'short';
  if (n > NAME_MAX) return 'long';
  if (DASH.test(name)) return 'dash';
  if (NUMBER.test(name)) return 'number';
  return null;
}

// Two names are the same name when they differ only in letter case and spaces.
export const nameKey = (name: string): string => cleanName(name).toLowerCase();

// What a board is called on the screen: its name, or its title until it has one.
export const calledBy = (b: { name: string | null; title: string }): string => b.name ?? b.title;
// The line of what it is about, shown with the name: its title, unless that says the name again.
export const aboutBy = (b: { name: string | null; title: string }): string => (b.name && nameKey(b.name) !== nameKey(b.title) ? b.title : '');

// Why, for the person (the screen).
export const NAME_SAYS: Record<NameWhy, string> = {
  empty: '이름을 적어 주세요.',
  short: '이름은 두 글자 이상이어야 합니다.',
  long: `이름은 ${NAME_MAX}자 안이어야 합니다.`,
  hidden: '줄바꿈이나 보이지 않는 글자는 이름에 쓸 수 없습니다.',
  dash: '긴 줄표는 이름에 쓸 수 없습니다(붙임표 -는 됩니다).',
  number: '번호만으로 된 이름은 쓸 수 없습니다.',
  taken: '목록에 같은 이름의 판이 있습니다.',
};

// Why, for the agent (its tool's answer).
const NAME_TELLS: Record<NameWhy, string> = {
  empty: 'the name is empty',
  short: 'a name has at least 2 characters',
  long: `a name has at most ${NAME_MAX} characters`,
  hidden: 'a name has no line break and no control or invisible character',
  dash: 'a name has no long dash (U+2012 to U+2015); a hyphen (-) is fine',
  number: 'a name is not a number, nor "판" and a number',
  taken: 'another board on the lists has this name',
};

// Royal's answer to a name it does not take. Its first words name the reason,
// so the screen can say it in the person's words (nameWhyOf).
export class NameError extends Error {
  constructor(readonly why: NameWhy, detail = '') {
    super(`bad name (${why}): ${NAME_TELLS[why]}${detail}. Choose other words.`);
  }
}

export const nameWhyOf = (message: string): NameWhy | null => {
  const why = /^bad name \((\w+)\)/.exec(message)?.[1];
  return why && why in NAME_SAYS ? (why as NameWhy) : null;
};
