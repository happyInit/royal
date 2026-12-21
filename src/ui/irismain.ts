// The Iris window (J-57): with no board open, the main area is a conversation
// with Iris, used like the agent's own chat panel in an editor: messages and
// replies as they stream, tool calls as folded rows, pictures pasted or
// dropped in, a command menu on "/", and the agent's approvals and questions
// answered here. The layout follows that kind of panel; the look, the words
// and the icon are Royal's own. The conversation runs in the work folder the
// person set (its rules and hooks apply), with the model for important work.
import type { Ask, IrisState } from '../core/iris/chat';
import type { ChatEvent } from '../core/types';
import { call, onEvent } from './bridge';
import { applyEvent, askEl, type Item, itemEl, itemsFromLog, quietWork, workingEl } from './chatview';
import { $, el, errText } from './dom';
import { changed, reopenStep } from './state';
import { openTab } from './terminals';
import { toast } from './toasts';

let st: IrisState | null = null;
let items: Item[] = [];
let modelLabel = '';
let attached: { mediaType: string; data: string; name: string }[] = [];
let menuAt = 0;
let stick = true;
let drawn = '';

const KINDS = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
const MAX_IMAGE = 5 << 20;
// Commands that change the agent's own settings when typed in a session go to Royal's model window instead.
const TO_MODEL_WINDOW = ['model', 'effort'];

export function irisMainShown(): boolean {
  return !$('iris-main').hidden;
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
  if ($('iris-main').hidden || !st) return;
  const key = JSON.stringify([items, st.asks, st.busy, st.folder, modelLabel, attached.length]);
  if (key === drawn) return;
  drawn = key;
  $('im-folder').textContent = st.folder ? `폴더 ${short(st.folder)}` : '작업 폴더 고르기';
  $('im-model').textContent = modelLabel || '모델';
  const box = $('im-msgs');
  box.replaceChildren(...(items.length ? items.map(itemEl) : [hello()]), ...(quietWork(items, st.busy, st.asks.length) ? [workingEl()] : []));
  if (stick) box.scrollTop = box.scrollHeight;
  $('im-asks').replaceChildren(...st.asks.map((a) => askEl(a, (id, allow, ans) => void answer(id, allow, ans))));
  const send = $<HTMLButtonElement>('im-send');
  send.textContent = st.busy ? '멈춤' : '보내기';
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

async function answer(id: number, allow: boolean, answers?: Record<string, string>): Promise<void> {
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

export async function irisMainSend(text: string): Promise<void> {
  const t = text.trim();
  if (!t && !attached.length) return;
  if (!st?.folder && !(await pickFolder())) return;
  const cmd = /^\/([\w:.-]+)/.exec(t)?.[1];
  if (cmd && TO_MODEL_WINDOW.includes(cmd)) {
    toast('Iris', '모델과 effort는 Royal의 모델 창에서 고릅니다. 도는 대화는 바꾸지 않습니다.', 'blue');
    reopenStep('models');
    return;
  }
  if (cmd && st!.commands.length && !st!.commands.includes(cmd)) {
    toast('Iris', `/${cmd}는 이 창에서 쓰지 못하는 커맨드입니다. 터미널의 Claude에서 쓸 수 있습니다.`, 'blue', { label: '터미널에서 Claude 열기', run: () => void openTab('session', 'claude', `Claude · ${short(st!.folder!)}`, st!.folder!) });
    return;
  }
  const images = attached.map(({ mediaType, data }) => ({ mediaType, data }));
  items.push({ kind: 'me', text: t, images: images.length });
  attached = [];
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
  for (const f of files) {
    if (!KINDS.includes(f.type)) {
      toast('Iris', `${f.name}: 붙일 수 있는 것은 PNG · JPEG · GIF · WebP 사진입니다.`, 'red');
      continue;
    }
    if (f.size > MAX_IMAGE) {
      toast('Iris', `${f.name}: 사진은 5MB까지 붙일 수 있습니다.`, 'red');
      continue;
    }
    const r = new FileReader();
    r.onload = () => {
      const url = String(r.result);
      attached.push({ mediaType: f.type, data: url.slice(url.indexOf(',') + 1), name: f.name });
      changed();
    };
    r.readAsDataURL(f);
  }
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

async function loadModelLabel(): Promise<void> {
  try {
    const w = await call<{ agents: { id: string; menu: { models: { id: string; label: string }[] } }[]; picks: Record<string, { agent: string; model?: string; effort?: string } | undefined> }>('models.window');
    const p = w.picks.important;
    const m = p && w.agents.find((a) => a.id === p.agent)?.menu.models.find((x) => x.id === p.model);
    modelLabel = p ? `${m?.label ?? '기본값'}${p.effort ? ` · ${p.effort}` : ''}` : '';
  } catch {
    modelLabel = '';
  }
  changed();
}

export function initIrisMain(): void {
  const input = $<HTMLTextAreaElement>('im-in');
  const grow = (): void => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
  };
  input.addEventListener('input', () => {
    grow();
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
        menu.hidden = true;
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      if (st?.busy) return;
      const t = input.value;
      input.value = '';
      grow();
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
  $('im-model').onclick = () => reopenStep('models');
  $('im-folder').onclick = () => void pickFolder();
  $('im-new').onclick = async () => {
    try {
      const s = await call<IrisState>('iris.reset');
      st = s;
      items = [];
    } catch (e) {
      toast('Iris', errText(e), 'red');
    }
    changed();
  };
  $('im-send').onclick = async () => {
    if (st?.busy) {
      try {
        st = { ...(await call<IrisState>('iris.stop')), log: st.log };
      } catch (e) {
        toast('Iris', errText(e), 'red');
      }
      changed();
      return;
    }
    const t = input.value;
    input.value = '';
    grow();
    void irisMainSend(t);
  };
  onEvent((name, params) => {
    if (name === 'iris.event') {
      apply(params as ChatEvent);
      changed();
    } else if (name === 'iris.state') {
      const s = params as Omit<IrisState, 'log'>;
      st = { ...s, log: st?.log ?? [] };
      changed();
    } else if (name === 'iris.ask' && $('iris-main').hidden) {
      // The card shows in the Iris window; a note only when that window is out of sight.
      toast('Iris', (params as Ask).kind === 'question' ? 'Iris가 묻습니다.' : 'Iris가 허락을 구합니다.', 'blue');
    }
  });
  void (async () => {
    try {
      st = await call<IrisState>('iris.state');
      fromLog(st);
    } catch {
      st = null;
    }
    await loadModelLabel();
  })();
}

// The model window was closed: the label follows the pick.
export function irisMainModelChanged(): void {
  void loadModelLabel();
}
