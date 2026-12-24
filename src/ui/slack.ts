// Slack (J-112, 12-23): the login list's row, the setup window (the two
// tokens, the person's member ID, the channel to take tags from), and the
// window that shows a material others wrote (a Slack thread) from the Iris
// windows and a board's card. The tokens go to the shell's vault
// (vault.slack.save) and never come back to the screen; the window shows only
// whether there are any.
import type { SlackState, SlackStatus } from '../core/slack';
import { call, onEvent } from './bridge';
import { $, el, errText } from './dom';

let st: SlackState | null = null;
const listeners: (() => void)[] = [];

export const onSlack = (fn: () => void): void => {
  listeners.push(fn);
};
const told = (): void => {
  for (const f of listeners) f();
  if (!$('slack-scrim').hidden) renderSetup();
};

export function slackState(): SlackState | null {
  return st;
}

// A connection that should be up and is not: the login button counts it.
export function slackDown(): number {
  return st?.status === 'down' ? 1 : 0;
}

const LOOK: Record<SlackStatus, { cls: string; text: string }> = {
  off: { cls: 'wait', text: '꺼 둠' },
  unset: { cls: 'wait', text: '설정 전' },
  connecting: { cls: 'wait', text: '잇는 중' },
  connected: { cls: 'ok', text: '연결됨' },
  down: { cls: 'bad', text: '끊김' },
};

const clock = (iso: string): string => {
  const d = new Date(iso);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// The login list's section: one row, its 설정 opens the setup window.
export function slackRows(): HTMLElement[] {
  const s = st;
  const row = el('div', 'lrow');
  const name = el('div');
  name.append(el('b', undefined, 'Iris 태그'));
  const sub = [s?.setup.channels.map((c) => `#${c.name}`).join(' ') ?? '', s?.status === 'down' ? (s.why ?? '') : ''].filter(Boolean).join(' · ');
  if (sub) name.append(el('div', 'sc', sub));
  const look = LOOK[s?.status ?? 'unset'];
  const acts = el('span', 'la');
  const b = el('button', 'sb', '설정');
  b.id = 'lt-slack';
  b.onclick = () => openSlackSetup();
  acts.append(b);
  row.append(name, el('span', look.cls, look.text), acts);
  return [el('div', 'lsub', '슬랙'), row];
}

// The core's words for a setup it did not take, as the person reads them.
function said(e: unknown): string {
  const t = errText(e);
  if (t.includes('bad member ID')) return '멤버 ID는 U나 W로 시작합니다';
  if (t.includes('bad channel ID')) return '채널 ID는 C나 G로 시작합니다';
  return t;
}

function input(id: string, type: string, placeholder: string, value = ''): HTMLInputElement {
  const i = el('input') as HTMLInputElement;
  i.id = id;
  i.type = type;
  i.placeholder = placeholder;
  i.value = value;
  i.autocomplete = 'off';
  i.spellcheck = false;
  return i;
}

function field(label: string, ...inputs: HTMLElement[]): HTMLElement {
  const f = el('label', 'skf');
  const box = el('span', 'skin');
  box.append(...inputs);
  f.append(el('span', undefined, label), box);
  return f;
}

export function openSlackSetup(): void {
  $('slack-scrim').hidden = false;
  renderSetup();
  setTimeout(() => $<HTMLInputElement>(st?.tokens ? 'sk-user' : 'sk-app').focus(), 0);
}

export function slackModalOpen(): boolean {
  return !$('slack-scrim').hidden || !$('mat-scrim').hidden;
}

export function closeSlackModals(): void {
  $('slack-scrim').hidden = true;
  $('mat-scrim').hidden = true;
  $('slack-modal').replaceChildren();
  $('mat-modal').replaceChildren();
}

// The setup window. What the person typed stays when it is drawn again (a
// state that came meanwhile), except the tokens once they are saved.
let note = '';
function renderSetup(): void {
  const s = st;
  const keep = (id: string, fallback: string): string => document.getElementById(id) instanceof HTMLInputElement ? (document.getElementById(id) as HTMLInputElement).value : fallback;
  const ch = s?.setup.channels[0];
  const app = input('sk-app', 'password', s?.tokens ? '저장됨 · 바꿀 때만 적기' : 'xapp-…', keep('sk-app', ''));
  const bot = input('sk-bot', 'password', s?.tokens ? '저장됨 · 바꿀 때만 적기' : 'xoxb-…', keep('sk-bot', ''));
  const user = input('sk-user', 'text', 'U…', keep('sk-user', s?.setup.user ?? ''));
  const chId = input('sk-ch', 'text', 'C…', keep('sk-ch', ch?.id ?? ''));
  const chName = input('sk-chn', 'text', '채널 이름', keep('sk-chn', ch && ch.name !== ch.id ? ch.name : ''));
  const on = input('sk-on', 'checkbox', '');
  on.checked = document.getElementById('sk-on') instanceof HTMLInputElement ? (document.getElementById('sk-on') as HTMLInputElement).checked : (s?.setup.on ?? true);

  const look = LOOK[s?.status ?? 'unset'];
  const head = el('div', 'skh');
  head.append(el('b', undefined, '슬랙 · Iris 태그'), el('span', look.cls, `${look.text}${s?.status === 'down' && s.why ? ` · ${s.why}` : ''}`));

  const save = el('button', 'sb pri', '저장');
  save.id = 'sk-save';
  save.onclick = async () => {
    save.disabled = true;
    try {
      if (app.value.trim() || bot.value.trim()) st = await call<SlackState>('vault.slack.save', { app: app.value, bot: bot.value });
      st = await call<SlackState>('slack.setup', { user: user.value.trim(), channels: chId.value.trim() ? [{ id: chId.value.trim(), name: chName.value.trim() }] : [], on: on.checked });
      // The boxes on the screen now (a state that came while saving drew them again).
      for (const id of ['sk-app', 'sk-bot']) {
        const box = document.getElementById(id);
        if (box instanceof HTMLInputElement) box.value = '';
      }
      note = '저장했습니다';
    } catch (e) {
      note = said(e);
    }
    told();
  };
  const btns = el('div', 'rowb');
  if (s?.tokens) {
    const clear = el('button', 'sb', '토큰 지우기');
    clear.id = 'sk-clear';
    clear.onclick = async () => {
      try {
        st = await call<SlackState>('vault.slack.clear');
        note = '토큰을 지웠습니다';
      } catch (e) {
        note = said(e);
      }
      told();
    };
    btns.append(clear);
  }
  const close = el('button', 'sb', '닫기');
  close.id = 'sk-close';
  close.onclick = () => closeSlackModals();
  btns.append(close, save);

  // What came lately, for the person and the first real tag: names only, no words of anyone.
  const facts = el('div', 'skfacts');
  if (s?.lastTag) facts.append(el('div', undefined, `마지막 태그 ${clock(s.lastTag.at)} · ${s.lastTag.inThread ? '글타래 안' : '글타래 밖'} · 받은 칸 ${s.lastTag.fields.join(', ')}`));
  if (s?.lastRead) facts.append(el('div', undefined, `마지막으로 읽은 글타래 ${clock(s.lastRead.at)} · 글 ${s.lastRead.messages}개${s.lastRead.more ? ' · 다 못 읽음' : ''}${s.lastRead.error ? ` · 못 읽음(${s.lastRead.error})` : ''}`));
  if (s?.dropped) facts.append(el('div', undefined, `받지 않은 태그 ${s.dropped}개(남의 태그 · 다른 채널)`));
  for (const g of s?.gaps ?? []) facts.append(el('div', undefined, `끊겼던 때 ${clock(g.from)} ~ ${g.to ? clock(g.to) : '지금'}`));

  $('slack-modal').replaceChildren(
    head,
    field('앱 수준 토큰', app),
    field('봇 토큰', bot),
    field('내 멤버 ID', user),
    field('채널', chId, chName),
    field('태그 받기', on),
    ...(note ? [el('div', 'sknote', note)] : []),
    btns,
    ...(facts.childNodes.length ? [facts] : []),
  );
}

type MaterialView = { id: number; source: string; at: string; meta: { channel: string; link: string | null; messages: number; cut: boolean }; text: string; board: number | null; boardName: string | null };

// A material others wrote: its text as Royal handed it on, where it came from, and a way back to Slack.
export async function openMaterial(id: number): Promise<void> {
  let m: MaterialView;
  try {
    m = await call<MaterialView>('materials.view', { id });
  } catch {
    return;
  }
  const head = el('div', 'skh');
  head.append(el('b', undefined, `자료 m-${m.id} · 남이 쓴 글`), el('span', 'sc', `슬랙 #${m.meta.channel} · 글 ${m.meta.messages}개${m.meta.cut ? ' · 앞부분만' : ''}${m.board ? ` · 판 '${m.boardName ?? ''}'` : ''}`));
  const btns = el('div', 'rowb');
  if (m.meta.link) {
    const go = el('button', 'sb', '슬랙에서 열기');
    go.id = 'mat-open';
    go.onclick = () => void call('shell.openSlack', { url: m.meta.link }).catch(() => undefined);
    btns.append(go);
  }
  const close = el('button', 'sb pri', '닫기');
  close.id = 'mat-close';
  close.onclick = () => closeSlackModals();
  btns.append(close);
  $('mat-modal').replaceChildren(head, el('pre', 'mattext', m.text), btns);
  $('mat-scrim').hidden = false;
}

export function initSlack(): void {
  onEvent((name, params) => {
    if (name !== 'slack.state') return;
    st = params as SlackState;
    told();
  });
  window.addEventListener('royal:open-material', (e) => void openMaterial(Number((e as CustomEvent<number>).detail)));
  for (const id of ['slack-scrim', 'mat-scrim']) {
    $(id).addEventListener('click', (e) => {
      if (e.target === $(id)) closeSlackModals();
    });
  }
  void call<SlackState>('slack.state').then(
    (s) => {
      st = s;
      told();
    },
    () => undefined,
  );
}
