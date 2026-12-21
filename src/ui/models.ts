// The model window. After choosing what to read, the person picks the model
// and effort level for each kind of work. The values come from the agent;
// Royal passes the pick when it launches a run and never changes a running
// session (typing /model or /effort there would save it to the agent's own
// settings). On first run it follows the SSOT step; the side list opens it again.
import type { ModelWindow, WorkPick } from '../core/models';
import type { ModelMenu, WorkKind } from '../core/types';
import { call } from './bridge';
import { $, el, errText, load, patch, save } from './dom';
import { changed, registered, reopenedStep, reopenStep, type SetupStep } from './state';
import { toast } from './toasts';

type Setup = 'open' | 'done';

let win: ModelWindow | null = null;
let saving = false;
// What the window was last drawn from: an open list is not redrawn under the pointer.
let drawn = '';
// The registered agents the window was loaded for: it offers what they offer.
let loadedFor: string | null = null;

const setup = (): Setup => load<Setup>('royal.setup.models', 'open');

export const modelsShown = (): boolean => reopenedStep() === 'models' || (reopenedStep() === null && setup() === 'open');

// Royal sorts its own work into these two.
const WORK: [WorkKind, string, string][] = [
  ['simple', '단순한 일', '목록 만들기 · 내용 정리'],
  ['important', '중요한 일', '판단이 필요한 일'],
];

export async function loadModels(): Promise<void> {
  try {
    win = await call<ModelWindow>('models.window');
  } catch (e) {
    toast('모델', errText(e), 'red');
  }
  changed();
}

const menuOf = (agent: string): ModelMenu | undefined => win?.agents.find((a) => a.id === agent)?.menu;

function levelsOf(menu: ModelMenu, model: string | undefined): string[] {
  const m = model ? menu.models.find((x) => x.id === model) : undefined;
  return m ? m.efforts : [...new Set(menu.models.flatMap((x) => x.efforts))];
}

const keep = (work: WorkKind, p: WorkPick): Promise<unknown> => call('models.set', { work, agent: p.agent, model: p.model ?? '', effort: p.effort ?? '' });

// A changed list is kept at once. An effort level the new model does not take is dropped.
async function pick(work: WorkKind, next: WorkPick): Promise<void> {
  const menu = menuOf(next.agent);
  const p = menu && next.effort && !levelsOf(menu, next.model).includes(next.effort) ? { ...next, effort: undefined } : next;
  try {
    await keep(work, p);
  } catch (e) {
    toast('모델', errText(e), 'red');
  }
  await loadModels();
}

// Leaving the window ("이전", "닫기", "다음") keeps what is shown, the
// suggestions included. On first run "다음" also ends the step; "이전"
// leaves it open, so it comes again after the SSOT step.
async function leave(to: SetupStep | null, end: boolean): Promise<void> {
  if (saving) return;
  saving = true;
  changed();
  try {
    for (const [work] of WORK) {
      const p = win?.picks[work];
      if (p?.suggested) await keep(work, p);
    }
    if (end) save('royal.setup.models', 'done');
    reopenStep(to);
    await loadModels();
  } catch (e) {
    toast('모델', errText(e), 'red');
  } finally {
    saving = false;
    changed();
  }
}

function button(id: string, label: string, cls: string, run: () => void, disabled = false): HTMLButtonElement {
  const b = el('button', cls, label);
  b.id = id;
  b.disabled = disabled;
  b.onclick = run;
  return b;
}

// One card per kind of work, drawn like the agent's own model menu in the
// editor: a row per model (its name, then a short note), the chosen row
// marked, and below a divider an effort row that steps through the levels.
function card(work: WorkKind, label: string, what: string, w: ModelWindow): HTMLDivElement {
  const c = el('div', 'mcard');
  c.id = `model-${work}`;
  const head = el('div', 'mhead');
  head.append(el('b', undefined, label), el('div', 'mdesc', what));
  c.append(head);
  const p = w.picks[work];
  const menu = p && menuOf(p.agent);
  if (!p || !menu) return c;
  if (w.agents.length > 1) {
    const tabs = el('div', 'mtabs');
    for (const a of w.agents) {
      const t = el('button', `mtab${a.id === p.agent ? ' on' : ''}`, a.name);
      t.disabled = saving;
      t.onclick = () => {
        if (a.id !== p.agent) void pick(work, { agent: a.id, ...a.menu.suggested[work], suggested: false });
      };
      tabs.append(t);
    }
    c.append(tabs);
  }
  const name = w.agents.find((a) => a.id === p.agent)?.name ?? p.agent;
  const list = el('div', 'mlist');
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', `${label} 모델`);
  // The names that move to each new model first; fixed versions (Opus 4.7)
  // folded under them, open when one of them is the pick.
  const moving = menu.models.filter((m) => !m.fixed);
  const fixed = menu.models.filter((m) => m.fixed);
  const rows: [string, string, string][] = [['', `${name} 기본값`, '에이전트에 정해 둔 모델'], ...moving.map((m): [string, string, string] => [m.id, m.label, m.note ?? ''])];
  const more = el('details', 'mmore');
  more.open = fixed.some((m) => m.id === p.model);
  more.append(el('summary', 'msec', `다른 버전 ${fixed.length}개`));
  const moreList = el('div', 'mlist');
  more.append(moreList);
  for (const [id, title, note] of [...rows, ...fixed.map((m): [string, string, string] => [m.id, m.label, m.note ?? ''])]) {
    const on = (p.model ?? '') === id;
    const b = el('button', `mitem${on ? ' on' : ''}`);
    b.dataset.model = id;
    b.setAttribute('role', 'option');
    b.setAttribute('aria-selected', String(on));
    b.disabled = saving;
    const text = el('span', 'mtext');
    const top = el('span', 'mname', title);
    if (id && menu.suggested[work].model === id) top.append(el('span', 'mtag', '추천'));
    text.append(top, el('span', 'mdesc', note));
    b.append(text, el('span', 'mcheck', on ? '✓' : ''));
    b.onclick = () => {
      if (!on) void pick(work, { ...p, model: id || undefined });
    };
    (fixed.some((m) => m.id === id) ? moreList : list).append(b);
  }
  if (fixed.length) list.append(more);
  c.append(el('div', 'msec', 'Model'), list, el('div', 'mdiv'), el('div', 'msec', 'Effort'), effortRow(work, p, menu));
  return c;
}

// The effort row, drawn like the editor's radio choices: a circle per level,
// lowest first, with its name in English under it. The agent's suggestion is marked.
function effortRow(work: WorkKind, p: WorkPick, menu: ModelMenu): HTMLDivElement {
  const tip = menu.suggested[work].effort;
  const r = el('div', 'meffort');
  r.dataset.effort = p.effort ?? '';
  r.setAttribute('role', 'radiogroup');
  r.setAttribute('aria-label', 'Effort');
  for (const l of levelsOf(menu, p.model)) {
    const on = p.effort === l;
    const b = el('button', `mradio${on ? ' on' : ''}${l === tip ? ' tip' : ''}`);
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(on));
    b.title = l === tip ? `${l} · 추천` : l;
    b.disabled = saving;
    const ring = el('span', 'mring');
    if (on) ring.append(el('span', 'mdotin'));
    b.append(ring, el('span', 'mrl', l));
    b.onclick = () => {
      if (!on) void pick(work, { ...p, effort: l });
    };
    r.append(b);
  }
  return r;
}

// How Iris and the boards have calls approved: Claude Code's auto mode (its
// own check blocks risky calls, the rest run without asking) or asked each time.
function approvalRow(w: ModelWindow): HTMLDivElement {
  const r = el('div', 'mperm');
  r.id = 'models-permission';
  r.append(el('b', undefined, '허락'));
  for (const [mode, name, what] of [
    ['auto', '자동', 'Claude Code가 위험한 일은 막고 나머지는 묻지 않고 돌립니다'],
    ['manual', '매번 묻기', '규칙에 없는 일은 하나하나 묻습니다'],
  ] as const) {
    const on = w.permissionMode === mode;
    const b = el('button', `mitem${on ? ' on' : ''}`);
    b.dataset.mode = mode;
    b.disabled = saving;
    const text = el('span', 'mtext');
    text.append(el('span', 'mname', name), el('span', 'mdesc', what));
    b.append(text, el('span', 'mcheck', on ? '✓' : ''));
    b.onclick = () => {
      if (on) return;
      void (async () => {
        try {
          await call('models.permission', { mode });
        } catch (e) {
          toast('모델', errText(e), 'red');
        }
        await loadModels();
      })();
    };
    r.append(b);
  }
  r.append(el('span', 'mdesc', 'Iris와 판에 걸립니다. 다음에 여는 대화부터'));
  return r;
}

export function renderModels(): void {
  const agents = registered().map((v) => v.id).join(',');
  if (agents !== loadedFor) {
    loadedFor = agents;
    void loadModels();
  }
  const first = setup() === 'open';
  const key = JSON.stringify([win, saving, first]);
  if (key !== drawn) {
    drawn = key;
    // Drawn aside and laid over what is there (patch): a choice under the mouse stays in place.
    const body = el('div');
    if (!win) body.append(el('div', 'mnote', '불러오는 중'));
    else if (!win.agents.length) body.append(el('div', 'mnote', '모델을 고를 수 있는 에이전트가 없습니다. 에이전트의 기본값으로 일합니다.'));
    else {
      const cards = el('div', 'mcards');
      for (const [work, label, what] of WORK) cards.append(card(work, label, what, win));
      body.append(cards, approvalRow(win));
      // No notes under the cards (12-20 user). The scan step says that the program reads without weekly usage.
      // Only a warning stays: when an environment variable fixes the effort level, the pick here does nothing.
      const fixed = [...new Set(win.agents.flatMap((a) => a.menu.overriddenBy))];
      if (fixed.length) body.append(el('div', 'mnote', `effort는 이 컴퓨터의 환경 변수 ${fixed.join(', ')}가 정합니다.`));
    }
    patch($('models-body'), [...body.childNodes]);
    // The steps go SSOT → 모델 → SSOT 구성, on first run and opened again alike;
    // opened again from the side list, "닫기" closes it too.
    patch($('models-btns'), [
      button('models-back', '이전', 'sb', () => void leave('ssot', false), saving),
      ...(first ? [] : [button('models-close', '닫기', 'sb', () => void leave(null, false), saving)]),
      button('models-next', '다음', 'sb pri', () => void leave('scan', first), saving),
    ]);
  }

  const line = el('div', 'gl tog');
  line.id = 'models-open';
  line.append(el('span', undefined, '모델 ▸'), el('span', 'cnt', win?.agents.length ? `단순 ${label(win.picks.simple)} · 중요 ${label(win.picks.important)}` : '기본값'));
  line.onclick = () => reopenStep('models');
  patch($('models-side'), [line]);
}

function label(p: WorkPick | undefined): string {
  const m = p && menuOf(p.agent)?.models.find((x) => x.id === p.model);
  return m ? m.label : '기본값';
}
