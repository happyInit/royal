// The model chip's menu (12-21 user: "그냥 effort만 바꿀 수 있는 형태로 가야해
// ... 모델은 판마다 달라질 수 있으니까"): the model and effort level of one
// conversation (Iris, or one board), picked in place, the way the agent's
// own chat panel does it. It is the model step's menu, small: the models
// (fixed versions folded), then the effort levels the chosen one takes. The
// first-run picks stay with Royal's own SSOT work; this one never opens them.
import type { ChatPick, ModelWindow } from '../core/models';
import type { ModelMenu, ModelPick } from '../core/types';
import { call } from './bridge';
import { el, errText, patch } from './dom';
import { changed } from './state';
import { toast } from './toasts';

let win: ModelWindow | null = null;
let loading: Promise<ModelWindow | null> | null = null;
let box: HTMLElement | null = null;
let opener: HTMLElement | null = null;
let away: ((e: MouseEvent) => void) | null = null;

// The agents' menus (asked once; again after the model step is closed).
export function modelWindow(again = false): Promise<ModelWindow | null> {
  if (win && !again) return Promise.resolve(win);
  if (loading && !again) return loading;
  loading = call<ModelWindow>('models.window')
    .then((w) => {
      win = w;
      changed();
      return w;
    })
    .catch(() => win)
    .finally(() => {
      loading = null;
    });
  return loading;
}

// What a conversation runs with: its own pick, else the first-run '중요한 일' pick.
const effective = (p: ChatPick | null | undefined): ChatPick | undefined => p ?? win?.picks.important;

// The chip's words: the model's name and the effort level ('Opus 5.5 · xhigh').
export function pickLabel(p: ChatPick | null | undefined): string {
  const e = effective(p);
  if (!e || !win) return '모델';
  const m = win.agents.find((a) => a.id === e.agent)?.menu.models.find((x) => x.id === e.model);
  return `${m?.label ?? '기본값'}${e.effort ? ` · ${e.effort}` : ''}`;
}

function levelsOf(menu: ModelMenu, model: string | undefined): string[] {
  const m = model ? menu.models.find((x) => x.id === model) : undefined;
  return m ? m.efforts : [...new Set(menu.models.flatMap((x) => x.efforts))];
}

// Closed by a choice, ✕ or Esc, the keys go back to the chip that opened it
// (a press outside leaves them where that press puts them).
export function closePicker(refocus = true): void {
  const back = refocus && box?.contains(document.activeElement) ? opener : null;
  box?.remove();
  box = null;
  opener = null;
  if (away) document.removeEventListener('mousedown', away, true);
  away = null;
  if (back?.isConnected) back.focus({ preventScroll: true });
}

export const pickerOpen = (): boolean => !!box;

// Whose conversation the menu is for (for its note) and whether it is
// answering now: a change then waits for that answer to end.
export interface PickerOpts {
  who: string;
  busy: () => boolean;
}

// Opens the menu beside the chip (above it when the chip is low on the
// screen). save() keeps the pick and gives back what the conversation now
// has. A model leaves the menu open for its effort level; an effort level is
// the last choice and closes it (12-21 user: "누르고 바로 반영이 아니니까
// 뭔가 창을 끌만한 x 버튼이라든가가 있으면 좋을듯 아니면 바꾸면 바로 반영되게
// 하든가"). ✕, Esc and a press outside close it too. The arrow keys go
// through the choices, Enter or Space picks.
export async function openPicker(anchor: HTMLElement, current: ChatPick | null | undefined, note: string, save: (p: ModelPick) => Promise<ChatPick | null>, opts: PickerOpts): Promise<void> {
  if (box) {
    closePicker();
    return;
  }
  const w = await modelWindow();
  let p = effective(current);
  const menu = p && w?.agents.find((a) => a.id === p!.agent)?.menu;
  if (!w || !p || !menu) {
    toast('모델', '모델을 고를 수 있는 에이전트가 없습니다. 에이전트의 기본값으로 일합니다.', 'blue');
    return;
  }
  const b = el('div', 'mpick');
  b.id = 'model-pick';
  b.setAttribute('role', 'dialog');
  b.setAttribute('aria-label', '모델과 effort');
  let saving = false;
  // The pick is kept at the press and the chip shows it. The agent takes it
  // from the next answer: one under way is not cut (the effort level and the
  // model are set when the agent starts), so it is said when one is.
  const keep = async (next: ModelPick, close: boolean): Promise<void> => {
    if (saving) return;
    saving = true;
    try {
      p = effective(await save(next)) ?? p;
      if (opts.busy()) toast(opts.who, `지금 답은 그대로 끝내고, 다음 답부터 바뀝니다: ${pickLabel(p)}`, 'blue');
      if (close) closePicker();
      else draw();
    } catch (e) {
      toast('모델', errText(e), 'red');
    } finally {
      saving = false;
    }
  };
  const draw = (): void => {
    const cur = p!;
    const list = el('div', 'mlist');
    const moving = menu.models.filter((m) => !m.fixed);
    const fixed = menu.models.filter((m) => m.fixed);
    const more = el('details', 'mmore');
    // The other versions stay open once the person opened them.
    more.open = fixed.some((m) => m.id === cur.model) || !!b.querySelector<HTMLDetailsElement>('details.mmore')?.open;
    more.append(el('summary', 'msec', `다른 버전 ${fixed.length}개`));
    const moreList = el('div', 'mlist');
    more.append(moreList);
    const rows: [string, string, string][] = [['', '기본값', '에이전트에 정해 둔 모델'], ...[...moving, ...fixed].map((m): [string, string, string] => [m.id, m.label, m.note ?? ''])];
    for (const [id, title, what] of rows) {
      const on = (cur.model ?? '') === id;
      const r = el('button', `mitem${on ? ' on' : ''}`);
      r.dataset.model = id;
      const text = el('span', 'mtext');
      text.append(el('span', 'mname', title), el('span', 'mdesc', what));
      r.append(text, el('span', 'mcheck', on ? '✓' : ''));
      // A level the new model does not take is dropped (the agent's own default then).
      r.onclick = () => {
        if (!on) void keep({ model: id || undefined, effort: cur.effort && levelsOf(menu, id || undefined).includes(cur.effort) ? cur.effort : undefined }, false);
      };
      (fixed.some((m) => m.id === id) ? moreList : list).append(r);
    }
    if (fixed.length) list.append(more);
    const eff = el('div', 'meffort');
    eff.dataset.effort = cur.effort ?? '';
    for (const l of levelsOf(menu, cur.model)) {
      const on = cur.effort === l;
      const r = el('button', `mradio${on ? ' on' : ''}`);
      r.dataset.level = l;
      r.title = l;
      const ring = el('span', 'mring');
      if (on) ring.append(el('span', 'mdotin'));
      r.append(ring, el('span', 'mrl', l));
      // The level now pressed again only closes the menu.
      r.onclick = () => {
        if (on) closePicker();
        else void keep({ model: cur.model, effort: l }, true);
      };
      eff.append(r);
    }
    const x = el('button', 'mpx', '✕');
    x.title = '닫기(Esc)';
    x.setAttribute('aria-label', '닫기');
    x.onclick = () => closePicker();
    const top = el('div', 'mtop');
    top.append(el('div', 'msec', 'Model'), x);
    // Laid over what is there, so the button just pressed keeps the focus.
    patch(b, [top, list, el('div', 'mdiv'), el('div', 'msec', 'Effort'), eff, el('div', 'mpnote', note)]);
  };
  draw();
  document.body.append(b);
  box = b;
  opener = anchor;
  // Beside the chip: above it when it is in the lower half of the window.
  const r = anchor.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - b.offsetWidth - 8, r.left));
  b.style.left = `${left}px`;
  if (r.top > window.innerHeight / 2) b.style.bottom = `${window.innerHeight - r.top + 6}px`;
  else b.style.top = `${r.bottom + 6}px`;
  away = (e: MouseEvent) => {
    const t = e.target as Node;
    if (!b.contains(t) && !anchor.contains(t)) closePicker(false);
  };
  document.addEventListener('mousedown', away, true);
  b.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const all = [...b.querySelectorAll<HTMLElement>('.mitem, .mmore > summary, .mradio')].filter((x) => x.getClientRects().length);
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[i < 0 ? 0 : (i + step + all.length) % all.length]?.focus();
  });
  // The keys start at the level in use (the change made most often).
  (b.querySelector<HTMLElement>('.mradio.on') ?? b.querySelector<HTMLElement>('.mitem.on'))?.focus({ preventScroll: true });
}
