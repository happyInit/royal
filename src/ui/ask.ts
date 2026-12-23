// Asks before something that cannot be undone. While it is open the window
// behind takes no clicks, so quick clicks where a button was never say yes.
// The no button (취소 unless named) has the focus (Enter alone says no), and Esc
// or a click outside says no.
import { el } from './dom';

let open: ((yes: boolean) => void) | null = null;

export function ask(title: string, lines: string[], yes: string, noWord = '취소'): Promise<boolean> {
  open?.(false);
  return new Promise((resolve) => {
    const bg = el('div', 'askbg');
    bg.id = 'ask';
    const box = el('div', 'askbox');
    box.setAttribute('role', 'alertdialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'ask-title');
    const head = el('b', 'askt', title);
    head.id = 'ask-title';
    box.append(head);
    for (const line of lines) box.append(el('p', undefined, line));
    const no = el('button', 'tbtn', noWord);
    no.id = 'ask-no';
    const ok = el('button', 'tbtn askyes', yes);
    ok.id = 'ask-yes';
    const acts = el('div', 'askact');
    acts.append(no, ok);
    box.append(acts);
    bg.append(box);
    // Keys stay in the question: Tab moves between its two buttons, and the
    // window's own keys (N for a new task, Esc for other things) wait.
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.preventDefault();
        done(false);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        (document.activeElement === no ? ok : no).focus();
      } else if (e.key === 'Enter' || e.key === ' ') return;
      e.stopPropagation();
    };
    const done = (v: boolean): void => {
      if (open !== done) return;
      open = null;
      document.removeEventListener('keydown', key, true);
      bg.remove();
      resolve(v);
    };
    open = done;
    no.onclick = () => done(false);
    ok.onclick = () => done(true);
    bg.onclick = (e) => {
      if (e.target === bg) done(false);
    };
    document.addEventListener('keydown', key, true);
    document.body.append(bg);
    no.focus();
  });
}
