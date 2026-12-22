import { $, avatar, el, hm } from './dom';
import { icon, named } from './icons';

export type Tone = 'blue' | 'red' | 'amber' | 'green';

export interface ToastAction {
  label: string;
  run: () => void;
}

interface Note {
  tm: string;
  title: string;
  text: string;
  tone: Tone;
}

const notes: Note[] = [];
let unseen = 0;

function renderBellButton(): void {
  // A bell (J-94), the number of new ones on its corner.
  const b = $('bellbtn');
  b.replaceChildren(icon('bell'));
  if (unseen > 0) b.append(el('span', 'n', String(unseen)));
  named(b, '알림', unseen > 0 ? `새 알림 ${unseen}개` : undefined);
}

export function toast(title: string, text: string, tone: Tone = 'blue', action?: ToastAction, ms = 9000): void {
  notes.unshift({ tm: hm(), title, text, tone });
  if (notes.length > 50) notes.pop();
  unseen++;
  renderBellButton();

  const t = el('div', `toast ${tone}`);
  const body = el('div', 'tb');
  const line = el('div', undefined, text);
  if (action) {
    const a = el('a', undefined, action.label);
    a.onclick = () => {
      action.run();
      t.remove();
    };
    line.append(a);
  }
  body.append(el('b', undefined, title), line);
  const x = el('button', 'tx', '✕');
  x.title = '닫기';
  x.onclick = () => t.remove();
  t.append(avatar('iris-icon.svg', 22), body, x);
  $('toasts').append(t);
  window.setTimeout(() => t.remove(), ms);
}

export function renderBellList(): void {
  unseen = 0;
  renderBellButton();
  const box = $('belllist');
  box.replaceChildren(el('div', 'ph', '알림'));
  if (notes.length === 0) box.append(el('div', 'emptyl', '알림이 없습니다.'));
  for (const n of notes) {
    const r = el('div', `nitem ${n.tone}`);
    r.append(el('div', 'tm', `${n.tm} · ${n.title}`), el('div', undefined, n.text));
    box.append(r);
  }
}

export function initBell(): void {
  renderBellButton();
}
