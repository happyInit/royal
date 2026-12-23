// Pictures on buttons (J-94, 12-22 user: "터미널 로그인 소리 이런거 전부 아이콘으로
// 바꿀까? 멈춤 이런것도 어때?"): 소리, 알림, 터미널 and 줄이기 are pictures, the
// small card's 펼치기 and the card's ✕ go with them, and 멈춤 keeps its word
// after a ■. 로그인 and 최신화 stay words: they say a state and a time.
// Drawn here in SVG, with no font, emoji or file, so they look the same on
// every system. A button with a picture keeps its name in aria-label and in
// the first line of its title (named), for the mouse and for the checks.
const NS = 'http://www.w3.org/2000/svg';

type Shape = [tag: 'path' | 'rect', attrs: Record<string, string>];

// On a 16 by 16 grid, in lines of the button's colour.
const SPEAKER: Shape = ['path', { d: 'M2.5 6H5l3.5-3v10L5 10H2.5z' }];
const SHAPES = {
  // A speaker: two waves when on, a slash across when off.
  sound: [SPEAKER, ['path', { d: 'M10.5 6a2.83 2.83 0 0 1 0 4' }], ['path', { d: 'M12.5 4a5.66 5.66 0 0 1 0 8' }]],
  soundOff: [SPEAKER, ['path', { d: 'M2 2l12 12' }]],
  bell: [['path', { d: 'M4 11V7.5a4 4 0 0 1 8 0V11l1.25 1.5H2.75z' }], ['path', { d: 'M6.5 14a1.5 1.5 0 0 0 3 0' }]],
  // >_
  term: [['path', { d: 'M3 4l4 4-4 4' }], ['path', { d: 'M8.5 12H13' }]],
  // 줄이기 makes the card a line; 펼치기 makes it a box again.
  min: [['path', { d: 'M3.5 8h9' }]],
  expand: [['rect', { x: '3.5', y: '3.5', width: '9', height: '9', rx: '1.5' }]],
  close: [['path', { d: 'M4 4l8 8M12 4l-8 8' }]],
  // 더 보기: three dots in a row (a narrow card's folded buttons).
  more: [
    ['rect', { x: '2.5', y: '7', width: '2', height: '2', rx: '1', fill: 'currentColor', stroke: 'none' }],
    ['rect', { x: '7', y: '7', width: '2', height: '2', rx: '1', fill: 'currentColor', stroke: 'none' }],
    ['rect', { x: '11.5', y: '7', width: '2', height: '2', rx: '1', fill: 'currentColor', stroke: 'none' }],
  ],
  // ■, filled, before the word 멈춤.
  stop: [['rect', { x: '2', y: '2', width: '12', height: '12', rx: '2', fill: 'currentColor', stroke: 'none' }]],
} satisfies Record<string, Shape[]>;

export type IconName = keyof typeof SHAPES;

export function icon(name: IconName): SVGSVGElement {
  const s = document.createElementNS(NS, 'svg');
  const set = (e: Element, attrs: Record<string, string>): void => {
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  };
  set(s, { viewBox: '0 0 16 16', class: `ico ico-${name}`, 'aria-hidden': 'true', focusable: 'false', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  for (const [tag, attrs] of SHAPES[name] as Shape[]) {
    const e = document.createElementNS(NS, tag);
    set(e, attrs);
    s.append(e);
  }
  return s;
}

// A button's name where words used to be: read out and shown on the mouse,
// with what it does on the lines under it.
export function named(b: HTMLElement, name: string, more?: string): void {
  b.setAttribute('aria-label', name);
  b.title = more ? `${name}\n${more}` : name;
}
