// The Iris window (J-57): with no board open, the main area is a conversation
// with Iris, used like the agent's own chat panel in an editor: messages and
// replies as they stream, tool calls as folded rows, pictures pasted or
// dropped in, a command menu on "/", and the agent's approvals and questions
// answered here. The layout follows that kind of panel; the look, the words
// and the icon are Royal's own. The conversation runs in the work folder the
// person set (its rules and hooks apply), with the model for important work.
// With a card open, '＋ 새 작업' opens this window over the cards (12-21
// 사용자: "새 작업을 누르면 이제 저 iris창이 열리는걸로"): its head moves it and
// its edges size it, like the mockup's 새 작업 window, and it does not cover
// the screen. The chatbot (iris.ts) shows the same conversation.
import type { Ask, IrisState } from '../core/iris/chat';
import type { ChatEvent } from '../core/types';
import { call, onEvent } from './bridge';
import type { Handoff } from '../core/boards/boards';
import { applyEvent, askEl, fromItem, handoffKey, type Item, itemEl, itemsFromLog, quietWork, readPictures, setHandoffs, waitingHandoffs, workingEl } from './chatview';
import { $, el, errText, load, onDrag, save } from './dom';
import { icon } from './icons';
import { modelWindow, openPicker, pickLabel } from './pickmodel';
import { changed } from './state';
import { openTab } from './terminals';
import { toast } from './toasts';

let st: IrisState | null = null;
let items: Item[] = [];
// Who hears that Iris said something (the chatbot's number).
const listeners: (() => void)[] = [];
// Over the cards: whether it is open there, and where.
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
const TOP = 47;
const FLOAT = 'royal.irismain.float';
let floating = false;
let floatRect: Rect | null = load<Rect | null>(FLOAT, null);
let attached: { mediaType: string; data: string; name: string }[] = [];
let menuAt = 0;
let stick = true;
let drawn = '';

// Commands that change the agent's own settings when typed in a session go to the window's model chip instead.
const TO_MODEL_WINDOW = ['model', 'effort'];
const IRIS_PICK_NOTE = 'Iris와 앞으로 여는 판에 걸립니다(답하는 중이면 그 답 뒤부터). 열린 판은 카드의 모델 칸에서 바꿉니다.';

export function irisMainShown(): boolean {
  return !$('iris-main').hidden;
}

// ---- What the chatbot shares (the same conversation)

export const irisItems = (): Item[] => items;
export const irisAsks = (): Ask[] => st?.asks ?? [];
export const irisBusy = (): boolean => !!st?.busy;
export function onIrisNews(fn: () => void): void {
  listeners.push(fn);
}
const news = (): void => {
  for (const fn of listeners) fn();
};

// ---- Over the cards

export const irisWindowFloating = (): boolean => floating;
// The app turns it off when no card is open (the window is then the main area).
export function setIrisWindowFloating(on: boolean): void {
  floating = on;
}

// '＋ 새 작업' and the long-writing button: the window, with what was typed in its box.
export function openIrisWindow(text = ''): void {
  floating = true;
  const input = $<HTMLTextAreaElement>('im-in');
  if (text) input.value = input.value.trim() ? `${input.value.replace(/\s+$/, '')}\n${text}` : text;
  changed();
  setTimeout(() => {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, 0);
}

export function closeIrisWindow(): void {
  floating = false;
  changed();
}

function floatDefault(): Rect {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const w = Math.min(560, W - 32);
  const h = Math.min(680, H - 120);
  return { x: Math.round((W - w) / 2), y: 70, w, h };
}

function clampFloat(r: Rect): Rect {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const w = Math.min(Math.max(r.w, 360), W - 16);
  const h = Math.min(Math.max(r.h, 320), H - TOP - 8);
  return { w: Math.round(w), h: Math.round(h), x: Math.round(Math.min(Math.max(r.x, 8), W - w - 8)), y: Math.round(Math.min(Math.max(r.y, TOP), H - h - 4)) };
}

function placeFloat(): void {
  const m = $('iris-main');
  if (!m.classList.contains('float')) {
    m.style.left = m.style.top = m.style.width = m.style.height = '';
    return;
  }
  const r = clampFloat(floatRect ?? floatDefault());
  m.style.left = `${r.x}px`;
  m.style.top = `${r.y}px`;
  m.style.width = `${r.w}px`;
  m.style.height = `${r.h}px`;
}

// The head moves the window over the cards; the edges and corners size it. Where it was left is kept.
function initFloat(): void {
  const m = $('iris-main');
  let base: Rect = { x: 0, y: 0, w: 0, h: 0 };
  const live = (): boolean => m.classList.contains('float');
  const set = (r: Rect): void => {
    floatRect = clampFloat(r);
    placeFloat();
  };
  onDrag(m.querySelector<HTMLElement>('.imhead')!, {
    start: (e) => {
      if (!live() || (e.target as HTMLElement).closest('button')) return false;
      base = clampFloat(floatRect ?? floatDefault());
    },
    move: (dx, dy) => set({ ...base, x: base.x + dx, y: base.y + dy }),
    end: () => save(FLOAT, floatRect),
  });
  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const h = el('div', `rz ${dir}`);
    h.dataset.rz = dir;
    m.append(h);
    onDrag(h, {
      start: () => {
        if (!live()) return false;
        base = clampFloat(floatRect ?? floatDefault());
      },
      move: (dx, dy) => {
        let { x, y, w, h: rh } = base;
        if (dir.includes('e')) w += dx;
        if (dir.includes('s')) rh += dy;
        if (dir.includes('w')) {
          const nw = Math.max(360, w - dx);
          x += w - nw;
          w = nw;
        }
        if (dir.includes('n')) {
          const nh = Math.max(320, rh - dy);
          y += rh - nh;
          rh = nh;
        }
        set({ x, y, w, h: rh });
      },
      end: () => save(FLOAT, floatRect),
    });
  }
  $('im-close').onclick = () => closeIrisWindow();
  window.addEventListener('resize', placeFloat);
}

// ---- What the window shows, from the conversation's events

function apply(ev: ChatEvent): void {
  applyEvent(items, ev);
}

function fromLog(s: IrisState): void {
  items = itemsFromLog(s.log);
}

// ---- Drawing

export function renderIrisMain(): void {
  placeFloat();
  if ($('iris-main').hidden || !st) return;
  const key = JSON.stringify([items, st.asks, st.busy, st.folder, pickLabel(st.pick), attached.length, handoffKey()]);
  if (key === drawn) return;
  drawn = key;
  $('im-folder').textContent = st.folder ? `폴더 ${short(st.folder)}` : '작업 폴더 고르기';
  $('im-model').textContent = pickLabel(st.pick);
  const box = $('im-msgs');
  box.replaceChildren(...(items.length ? items.map(itemEl) : [hello()]), ...(quietWork(items, st.busy, st.asks.length) ? [workingEl()] : []));
  if (stick) box.scrollTop = box.scrollHeight;
  $('im-asks').replaceChildren(...st.asks.map((a) => askEl(a, (id, allow, ans) => void irisAnswer(id, allow, ans))));
  const send = $<HTMLButtonElement>('im-send');
  send.replaceChildren(...(st.busy ? [icon('stop'), '멈춤'] : ['보내기']));
  send.classList.toggle('stop', st.busy);
  const att = $('im-att');
  att.replaceChildren(
    ...attached.map((a, i) => {
      const t = el('div', 'imthumb');
      const img = document.createElement('img');
      img.src = `data:${a.mediaType};base64,${a.data}`;
      img.alt = a.name;
      const x = el('button', 'x', '✕');
      x.onclick = () => {
        attached.splice(i, 1);
        changed();
      };
      t.append(img, x);
      return t;
    }),
  );
  att.hidden = attached.length === 0;
}

function hello(): HTMLDivElement {
  const b = el('div', 'imhello');
  const img = document.createElement('img');
  img.src = 'iris-icon.svg';
  img.width = 56;
  img.height = 56;
  img.alt = '';
  b.append(
    img,
    el('div', 't1', '무엇을 도와드릴까요?'),
    el('div', 'imsub', st?.folder ? `일을 말씀하시면 판을 열어 드립니다. 판은 ${short(st.folder)}에서 열리고, 먼저 할 일을 파악해 기획안을 냅니다. 판들이 어떻게 되어 가는지도 물어보세요.` : '먼저 판을 열 작업 폴더를 골라 주세요. 그 폴더의 규칙과 훅이 판마다 걸립니다.'),
  );
  return b;
}

const short = (p: string): string => p.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~');

// ---- Actions

export async function irisAnswer(id: number, allow: boolean, answers?: Record<string, string>): Promise<void> {
  try {
    st = { ...(await call<IrisState>('iris.answer', { id, allow, answers })), log: st?.log ?? [] };
  } catch (e) {
    toast('Iris', errText(e), 'red');
  }
  changed();
}

async function pickFolder(): Promise<boolean> {
  const dir = await call<string | null>('shell.pickFolder');
  if (!dir) return false;
  try {
    const s = await call<IrisState>('iris.folder', { folder: dir });
    st = { ...s, log: st?.log ?? [] };
    changed();
    return true;
  } catch (e) {
    toast('Iris', errText(e), 'red');
    return false;
  }
}

// 멈춤 in either Iris window: the reply under way and the work it left running
// behind stop; the conversation and its process stay for the next message.
export async function irisMainStop(): Promise<void> {
  if (!st?.busy) return;
  try {
    st = { ...(await call<IrisState>('iris.stop')), log: st.log };
  } catch (e) {
    toast('Iris', errText(e), 'red');
  }
  changed();
}

export async function irisMainSend(text: string, pictures = true): Promise<void> {
  const t = text.trim();
  if (!t && !(pictures && attached.length)) return;
  if (!st?.folder && !(await pickFolder())) return;
  const cmd = /^\/([\w:.-]+)/.exec(t)?.[1];
  if (cmd && TO_MODEL_WINDOW.includes(cmd)) {
    if ($('iris-main').hidden) toast('Iris', '모델과 effort는 Iris 창 아래의 모델 칸에서 고릅니다.', 'blue');
    else void pickModel();
    return;
  }
  if (cmd && st!.commands.length && !st!.commands.includes(cmd)) {
    toast('Iris', `/${cmd}는 이 창에서 쓰지 못하는 커맨드입니다. 터미널의 Claude에서 쓸 수 있습니다.`, 'blue', { label: '터미널에서 Claude 열기', run: () => void openTab('session', 'claude', `Claude · ${short(st!.folder!)}`, st!.folder!) });
    return;
  }
  // A button's word (a side task's 새 판 열기) leaves the pictures put on the box where they are.
  const images = pictures ? attached.map(({ mediaType, data }) => ({ mediaType, data })) : [];
  items.push({ kind: 'me', text: t, images: images.length });
  if (pictures) attached = [];
  stick = true;
  changed();
  try {
    const s = await call<IrisState>('iris.send', { text: t, images });
    st = { ...s, log: st?.log ?? [] };
  } catch (e) {
    items.push({ kind: 'notice', text: `보내지 못했습니다: ${errText(e)}` });
  }
  changed();
}

function addFiles(files: Iterable<File>): void {
  readPictures(files, attached.length, (why) => toast('Iris', why, 'red'), (p) => {
    attached.push(p);
    changed();
  });
}

// The command menu: what the agent's last conversation listed, filtered by what was typed after "/".
function renderMenu(input: HTMLTextAreaElement): void {
  const menu = $('im-menu');
  const m = /^\/([\w:.-]*)$/.exec(input.value);
  const list = m ? (st?.commands ?? []).filter((c) => c.startsWith(m[1]!)).slice(0, 12) : [];
  if (!m) {
    menu.hidden = true;
    return;
  }
  menuAt = Math.min(menuAt, Math.max(0, list.length - 1));
  menu.replaceChildren(
    ...(list.length
      ? list.map((c, i) => {
          const b = el('button', `immi${i === menuAt ? ' on' : ''}`, `/${c}`);
          b.onmousedown = (e) => {
            e.preventDefault();
            input.value = `/${c} `;
            menu.hidden = true;
            input.focus();
          };
          return b;
        })
      : [el('div', 'imsub', st?.commands.length ? '맞는 커맨드가 없습니다' : '첫 메시지를 보내면 커맨드 목록이 옵니다. 그 전에도 /이름 으로 보낼 수 있습니다.')]),
  );
  menu.hidden = false;
}

// The chip under the box: Iris's own model and effort level, picked in place (12-21 user).
function pickModel(): Promise<void> {
  return openPicker($('im-model'), st?.pick, IRIS_PICK_NOTE, async (p) => {
    const s = await call<IrisState>('iris.pick', { model: p.model ?? '', effort: p.effort ?? '' });
    st = { ...s, log: st?.log ?? [] };
    changed();
    return s.pick;
  }, { who: 'Iris', busy: () => !!st?.busy });
}

// Gives how many side tasks wait for the person's answer (their number is on the circle, iris.ts).
export function initIrisMain(): Promise<number> {
  const input = $<HTMLTextAreaElement>('im-in');
  initFloat();
  input.addEventListener('input', () => {
    renderMenu(input);
  });
  input.addEventListener('keydown', (e) => {
    const menu = $('im-menu');
    if (!menu.hidden) {
      const n = menu.querySelectorAll('.immi').length;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        menuAt = (menuAt + (e.key === 'ArrowDown' ? 1 : n - 1)) % Math.max(1, n);
        renderMenu(input);
        return;
      }
      if ((e.key === 'Tab' || e.key === 'Enter') && n) {
        e.preventDefault();
        const pick = menu.querySelectorAll<HTMLButtonElement>('.immi')[menuAt];
        input.value = `${pick?.textContent ?? input.value} `;
        menu.hidden = true;
        return;
      }
      if (e.key === 'Escape') {
        // Only the menu closes, not the window under it.
        e.preventDefault();
        menu.hidden = true;
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (st?.busy) return;
      const t = input.value;
      input.value = '';
      void irisMainSend(t);
    }
  });
  input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  });
  const main = $('iris-main');
  main.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
  main.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault();
    addFiles([...e.dataTransfer.files]);
  });
  const msgs = $('im-msgs');
  msgs.addEventListener('scroll', () => {
    stick = msgs.scrollTop + msgs.clientHeight >= msgs.scrollHeight - 30;
  });
  $('im-plus').onclick = () => $<HTMLInputElement>('im-file').click();
  $<HTMLInputElement>('im-file').onchange = (e) => {
    const f = (e.target as HTMLInputElement).files;
    if (f) addFiles([...f]);
    (e.target as HTMLInputElement).value = '';
  };
  $('im-slash').onclick = () => {
    if (!input.value.startsWith('/')) input.value = `/${input.value}`;
    input.focus();
    renderMenu(input);
  };
  $('im-model').onclick = () => void pickModel();
  $('im-folder').onclick = () => void pickFolder();
  $('im-new').onclick = async () => {
    try {
      const s = await call<IrisState>('iris.reset');
      st = s;
      items = [];
      await loadHandoffs(true);
    } catch (e) {
      toast('Iris', errText(e), 'red');
    }
    changed();
  };
  $('im-send').onclick = async () => {
    if (st?.busy) {
      await irisMainStop();
      return;
    }
    const t = input.value;
    input.value = '';
    void irisMainSend(t);
  };
  onEvent((name, params) => {
    if (name === 'iris.event') {
      const ev = params as ChatEvent;
      apply(ev);
      changed();
      // A finished reply or a board's news: the chatbot counts it while it is out of sight.
      if (ev.type === 'text' || ev.type === 'board') news();
    } else if (name === 'iris.inbound') {
      // A message the person did not type here: their tag in a Slack thread
      // (J-112), or a side task a board handed on (12-24).
      const e = params as { text: string; from?: Parameters<typeof fromItem>[1] };
      // A side task that waited its turn while Iris answered may have its line
      // here already, back from the record: it moves to where it is said.
      const id = e.from?.kind === 'board' ? e.from.handoff : 0;
      if (id) items = items.filter((i) => i.kind !== 'handoff' || i.from.handoff !== id);
      if (e.from) items.push(fromItem(e.text, e.from));
      changed();
      news();
    } else if (name === 'handoff.changed') {
      void loadHandoffs();
    } else if (name === 'iris.state') {
      const s = params as Omit<IrisState, 'log'>;
      st = { ...s, log: st?.log ?? [] };
      changed();
    } else if (name === 'iris.ask') {
      news();
      // The card shows in the Iris windows; a note only when both are out of sight.
      if ($('iris-main').hidden && $('chatw').hidden) toast('Iris', (params as Ask).kind === 'question' ? 'Iris가 묻습니다.' : 'Iris가 허락을 구합니다.', 'blue');
    }
  });
  // A side task's two buttons (12-24, chatview.ts): 새 판 열기 is the person's
  // own word to Iris, a turn they typed, in which Iris opens it and names it
  // (pressed while Iris answers, it goes once the answer is over: chat.ts);
  // 열지 않기 closes it here, with no turn.
  window.addEventListener('royal:handoff', (ev) => {
    const d = (ev as CustomEvent<{ id: number; open: boolean }>).detail;
    if (d.open) {
      void irisMainSend(`넘긴 곁가지(넘김 ${d.id})로 새 판을 열어 주세요`, false);
      return;
    }
    void call('boards.declineHandoff', { id: d.id })
      .catch((e: unknown) => toast('Iris', errText(e), 'red'))
      .finally(() => void loadHandoffs());
  });
  const loaded = (async () => {
    try {
      st = await call<IrisState>('iris.state');
      fromLog(st);
    } catch {
      st = null;
    }
    return loadHandoffs(true);
  })();
  void loaded.then(() => modelWindow());
  return loaded;
}

// The side tasks boards handed on, as they stand, for their lines here (12-24).
// back: the window was emptied (a start, 새 대화), so those that wait for the
// person and have no line come back above the others. Gives how many wait.
async function loadHandoffs(back = false): Promise<number> {
  try {
    const list = await call<Handoff[]>('boards.handoffs');
    setHandoffs(list);
    if (back) items = [...waitingHandoffs(list, items), ...items];
    changed();
    return list.filter((h) => h.state === 'asking').length;
  } catch {
    // The lines keep their buttons; the next change loads them again.
    return 0;
  }
}

// The model step was closed: the menus and the first-run pick are read again.
export function irisMainModelChanged(): void {
  void modelWindow(true);
}
