// A tool's own two commands (J-148, 12-28): a small window its row in the login
// list opens. One tells by its exit code whether the tool is signed in, the
// other signs it in; the person writes both, and they stay on this computer
// (toolsignins.ts). Saving asks the first at once and says here what it said.
import type { LoginRow } from '../core/types';
import { call } from './bridge';
import { $, el, errText, labelled, textInput } from './dom';

// How a sign-in stands, as the login list says it.
export const LOGIN_LOOK: Record<LoginRow['state'], { cls: string; text: string }> = {
  ok: { cls: 'ok', text: '로그인됨' },
  out: { cls: 'bad', text: '로그아웃' },
  unknown: { cls: 'wait', text: '모름' },
};

type Commands = NonNullable<LoginRow['commands']>;

let shown: LoginRow | null = null;
// Keeps a tool's commands; its row as they leave it.
let keep: (name: string, c: Commands) => Promise<LoginRow | null> = () => Promise.resolve(null);

// How the tool of the open window stands, on its first line.
function say(): void {
  const e = document.getElementById('tl-state');
  if (!e || !shown) return;
  e.className = LOGIN_LOOK[shown.state].cls;
  e.textContent = `${LOGIN_LOOK[shown.state].text}${shown.note ? ` · ${shown.note}` : ''}`;
}

export const toolLoginOpen = (): boolean => !$('tool-scrim').hidden;

export function closeToolLogin(): void {
  shown = null;
  $('tool-scrim').hidden = true;
  $('tool-modal').replaceChildren();
}

export async function openToolLogin(row: LoginRow): Promise<void> {
  // As they are kept now: the list may be from before a save.
  const now = await call<Commands>('logins.commands', { name: row.name }).catch(() => row.commands);
  shown = row;
  const state = el('span');
  state.id = 'tl-state';
  const head = el('div', 'skh');
  head.append(el('b', undefined, `${row.name} · 로그인`), state);

  const check = textInput('tl-check', 'text', '예: mytool whoami (끝 코드 0 = 로그인됨)', now?.check);
  check.title = '로그인됐는지 알려 주는 명령. 작업 폴더에서 돌려 끝 코드만 읽습니다(찍는 글은 읽지 않음)';
  const login = textInput('tl-login', 'text', '예: mytool login', now?.login);
  login.title = '로그인을 누르면 터미널 탭에서 도는 명령. 작업 폴더에서 돕니다';
  for (const i of [check, login]) i.classList.add('mono');

  const note = el('div', 'sknote');
  note.id = 'tl-note';
  const save = el('button', 'sb pri', '저장');
  save.id = 'tl-save';
  save.onclick = async () => {
    save.disabled = true;
    state.className = 'wait';
    state.textContent = '확인 중';
    note.textContent = '';
    try {
      const r = await keep(row.name, { check: check.value, login: login.value });
      if (r && shown?.id === r.id) shown = r;
    } catch (e) {
      note.textContent = errText(e);
    }
    save.disabled = false;
    if (shown?.id === row.id) say();
  };
  for (const i of [check, login])
    i.onkeydown = (e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      if (!save.disabled) save.click();
    };
  const close = el('button', 'sb', '닫기');
  close.id = 'tl-close';
  close.onclick = closeToolLogin;
  const btns = el('div', 'rowb');
  btns.append(close, save);

  $('tool-modal').replaceChildren(head, labelled('확인 명령', check), labelled('로그인 명령', login), note, btns);
  say();
  $('tool-scrim').hidden = false;
  check.focus();
}

export function initToolLogin(keeps: typeof keep): void {
  keep = keeps;
  $('tool-scrim').addEventListener('click', (e) => {
    if (e.target === $('tool-scrim')) closeToolLogin();
  });
}
