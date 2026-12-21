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

export function avatar(src: string, size: number): HTMLImageElement {
  const i = el('img', 'av');
  i.src = src;
  i.width = size;
  i.height = size;
  i.alt = '';
  return i;
}

export const hm = (d = new Date()): string => d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false });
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
