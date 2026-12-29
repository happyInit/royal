export const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const e = document.getElementById(id);
  if (!e) throw new Error(`missing #${id}`);
  return e as T;
};

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

// Makes a box show what freshly drawn nodes show, keeping each node already
// in place (the same tag in the same spot) and changing only its words,
// attributes and handlers. The screen is drawn again at every event (a
// describing step, a board, Iris), and a node replaced under the mouse
// loses the click, one moved under the caret the focus (12-21: a Raise could
// not be typed). Handlers set as on… properties go over to the kept node;
// nodes given listeners with addEventListener are not to be drawn this way.
const HANDLERS = ['onclick', 'ondblclick', 'onmousedown', 'onmouseup', 'onkeydown', 'onkeyup', 'oninput', 'onchange', 'ontoggle', 'onfocus', 'onblur', 'ondragstart'] as const;

// Puts exactly these nodes in a box, in this order, moving only those out of place.
export function place(box: Element, kids: Element[]): void {
  const want = new Set(kids);
  for (const n of [...box.children]) if (!want.has(n)) n.remove();
  let at = box.firstElementChild;
  for (const k of kids) {
    if (k === at) at = at.nextElementSibling;
    else box.insertBefore(k, at);
  }
}

export function patch(box: Element, kids: Node[]): void {
  const old = [...box.childNodes];
  kids.forEach((k, i) => {
    const o = old[i];
    if (!o) box.append(k);
    else if (o.nodeType === k.nodeType && o.nodeName === k.nodeName) morph(o, k);
    else box.replaceChild(k, o);
  });
  for (const o of old.slice(kids.length)) o.remove();
}

// The same for a list whose rows come and go: a row keeps its own node, found by
// its key, as others come before it. By place alone the node under a mouse
// button held down could turn into the row next to it, and get its press.
export function patchRows(box: Element, kids: HTMLElement[], keyOf: (e: HTMLElement) => string): void {
  const old = new Map([...box.children].map((n) => [keyOf(n as HTMLElement), n as HTMLElement]));
  place(
    box,
    kids.map((k) => {
      const o = old.get(keyOf(k));
      if (!o || o.nodeName !== k.nodeName) return k;
      old.delete(keyOf(k));
      morph(o, k);
      return o;
    }),
  );
}

function morph(o: Node, k: Node): void {
  if (!(o instanceof Element) || !(k instanceof Element)) {
    if (o.nodeValue !== k.nodeValue) o.nodeValue = k.nodeValue;
    return;
  }
  for (const a of [...o.attributes]) if (!k.hasAttribute(a.name)) o.removeAttribute(a.name);
  for (const a of [...k.attributes]) if (o.getAttribute(a.name) !== a.value) o.setAttribute(a.name, a.value);
  const oh = o as unknown as Record<string, unknown>;
  const kh = k as unknown as Record<string, unknown>;
  for (const h of HANDLERS) if (oh[h] !== kh[h]) oh[h] = kh[h];
  // A box's words are its own while the person is in it.
  if ((o instanceof HTMLInputElement || o instanceof HTMLTextAreaElement || o instanceof HTMLSelectElement) && o !== document.activeElement) {
    const kv = (k as HTMLInputElement).value;
    if (o.value !== kv) o.value = kv;
    if (o instanceof HTMLInputElement && o.checked !== (k as HTMLInputElement).checked) o.checked = (k as HTMLInputElement).checked;
  }
  patch(o, [...k.childNodes]);
}

export function avatar(src: string, size: number): HTMLImageElement {
  const i = el('img', 'av');
  i.src = src;
  i.width = size;
  i.height = size;
  i.alt = '';
  return i;
}

// A box to write in, in a settings window (Slack's, a tool's sign-in).
export function textInput(id: string, type: string, placeholder: string, value = ''): HTMLInputElement {
  const i = el('input');
  i.id = id;
  i.type = type;
  i.placeholder = placeholder;
  i.value = value;
  i.autocomplete = 'off';
  i.spellcheck = false;
  return i;
}

// A row of such a window: its name, then its boxes.
export function labelled(label: string, ...inputs: HTMLElement[]): HTMLElement {
  const f = el('label', 'skf');
  const box = el('span', 'skin');
  box.append(...inputs);
  f.append(el('span', undefined, label), box);
  return f;
}

export const hm = (d = new Date()): string => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
// When something was: the time, with the date before it on another day (12-26 13:52).
export function clock(iso: string): string {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  const today = d.toDateString() === new Date().toDateString();
  return `${today ? '' : `${p(d.getMonth() + 1)}-${p(d.getDate())} `}${p(d.getHours())}:${p(d.getMinutes())}`;
}
// How long ago something was, and the minutes something has run: kept right
// while they are on the screen (below), whatever else is drawn again or not.
export function ago(iso: string): string {
  const m = Math.floor((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}시간` : `${Math.floor(h / 24)}일`;
}
const TIMES = { ago, nth: (iso: string): string => `${Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 60_000))}분째` };
export function timeEl(kind: keyof typeof TIMES, iso: string): HTMLElement {
  const e = el('span', undefined, TIMES[kind](iso));
  e.dataset[kind] = iso;
  return e;
}
setInterval(() => {
  for (const kind of ['ago', 'nth'] as const)
    for (const e of document.querySelectorAll<HTMLElement>(`[data-${kind}]`)) {
      const now = TIMES[kind](e.dataset[kind]!);
      if (e.textContent !== now) e.textContent = now;
    }
}, 10_000);
export const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function load<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function save(key: string, v: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    // Storage full or disabled: positions are just not remembered.
  }
}

export interface DragHandlers {
  start?(e: PointerEvent): boolean | void;
  move(dx: number, dy: number): void;
  end?(moved: boolean): void;
}

// Pointer drag with a small dead zone so a click is not taken as a drag.
export function onDrag(handle: HTMLElement, h: DragHandlers): void {
  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if (h.start && h.start(e) === false) return;
    const sx = e.clientX;
    const sy = e.clientY;
    let moved = false;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return;
      moved = true;
      h.move(dx, dy);
    };
    const up = (): void => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      h.end?.(moved);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  });
}
