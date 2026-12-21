import type { LoginRow } from '../core/types';
import { call } from './bridge';
import { $, el } from './dom';
import { initBoards, openBoardId, openNewBoard, renderBoards } from './board';
import { initIris, irisEsc, irisFloating, irisSay, irisTakeTask, refreshBrief, setOpen as setIrisOpen } from './iris';
import { connect, foundLine, initRegister, isRunning, renderRegister } from './register';
import { initDescribe, renderDescribe } from './describe';
import { initIrisMain, irisMainModelChanged, irisMainSend, irisMainShown, renderIrisMain } from './irismain';
import { modelsShown, renderModels } from './models';
import { initMap, renderMap } from './map';
import { initScan, renderScan, scanShown } from './scan';
import { initSsot, loadSsot, renderSsot, ssotShown } from './ssot';
import { busy, down, loadPlugins, onChange, plugins, refreshAll, registered, setRegistered, statusOf, usable, type PluginView } from './state';
import { initTerminals, openTab, setDock, tabCount, toggleDock } from './terminals';
import { initBell, renderBellList, toast } from './toasts';

type Pop = 'loginlist' | 'belllist' | null;

let home = '';
let cwd = '';
let wasModelStep = false;
let pop: Pop = null;
// The sign-ins of what was chosen on the first-run screen (GitHub, AWS, the
// agent's MCP tools), next to the agents' own in the login list.
let loginRows: LoginRow[] = [];
let loginRowsBusy = false;
const toolsDown = (): LoginRow[] => loginRows.filter((r) => r.state === 'out');
// Signed out, agents and chosen tools together: the top button is green with none, red with any.
const signedOut = (): number => down().length + toolsDown().length;

async function refreshLogins(): Promise<void> {
  if (loginRowsBusy) return;
  loginRowsBusy = true;
  render();
  try {
    loginRows = await call<LoginRow[]>('logins.state');
  } catch {
    // The last rows stay.
  } finally {
    loginRowsBusy = false;
    render();
  }
}

// A sign-in again: the gh or aws tool's own, or the agent's screen in the work
// folder for an MCP tool (its MCP menu signs the tool in). Read again after.
async function loginTo(r: LoginRow): Promise<void> {
  const l = r.login;
  if (!l) return;
  setPop(null);
  if (l.kind === 'session') await openTab('session', 'claude', `Claude · ${baseName(l.arg)}`, l.arg);
  else await openTab(l.kind, '', l.kind === 'gh-login' ? 'GitHub 로그인' : 'AWS 로그인', '', l.arg);
  void refreshLogins();
}

const short = (p: string): string => (home && p.startsWith(home) ? '~' + p.slice(home.length) : p);
const baseName = (p: string): string => p.split('/').filter(Boolean).pop() ?? p;

function renderLoginButton(): void {
  const b = $('loginbtn');
  b.classList.remove('lg-ok', 'lg-bad');
  if (registered().length === 0) {
    b.textContent = '로그인';
    b.title = '등록한 에이전트가 없습니다';
    return;
  }
  if (busy()) {
    b.textContent = '로그인 …';
    return;
  }
  const n = signedOut();
  b.textContent = n ? `로그인 ${n}` : '로그인';
  b.classList.add(n ? 'lg-bad' : 'lg-ok');
  b.title = n ? `로그아웃 ${n}개` : '';
}

function button(id: string, label: string, cls: string, run: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.id = id;
  b.onclick = run;
  return b;
}

function startConnect(v: PluginView): void {
  setPop(null);
  void connect(v.id);
}

async function unregister(v: PluginView): Promise<void> {
  await setRegistered(v.id, false);
  toast('Iris', `${v.name} 등록을 풀었습니다. 열려 있던 세션은 그대로 돕니다.`, 'amber');
}

function renderLoginList(): void {
  const box = $('loginlist');
  box.replaceChildren();
  const head = el('div', 'lh');
  const btns = el('span');
  const again = el('button', 'sb', '다시 확인');
  again.disabled = busy() || loginRowsBusy || registered().length === 0;
  again.onclick = () => {
    void refreshAll();
    void refreshLogins();
  };
  const all = el('button', 'sb pri', '모두 로그인');
  const tools = toolsDown().filter((r) => r.login && r.login.kind !== 'session');
  all.disabled = down().length === 0 && tools.length === 0;
  all.onclick = () => {
    setPop(null);
    for (const v of down()) void connect(v.id);
    for (const r of tools) void loginTo(r);
  };
  btns.append(again, all);
  head.append(el('b', undefined, '로그인'), btns);
  box.append(head);

  for (const v of plugins.values()) {
    const row = el('div', 'lrow');
    const name = el('div');
    name.append(el('b', undefined, v.name));
    const sel = v.detection?.selected;
    name.append(el('div', 'sc', v.attached && sel ? `${v.publisher} · ${sel.version} · ${short(sel.path)}` : foundLine(v)));
    if (v.error) name.append(el('div', 'sc', `오류: ${v.error}`));
    const st = statusOf(v);
    const acts = el('span', 'la');
    if (isRunning(v.id)) acts.append(el('span', 'wait', '진행 중'));
    else if (!v.attached) acts.append(button(`lr-${v.id}`, '등록하기', 'sb pri', () => startConnect(v)));
    else {
      if (st.cls !== 'ok' && !v.busy) acts.append(button(`lr-${v.id}`, sel ? '로그인' : '설치', 'sb', () => startConnect(v)));
      acts.append(button(`un-${v.id}`, '해제', 'x', () => void unregister(v)));
    }
    row.append(name, el('span', st.cls, st.text), acts);
    box.append(row);
  }

  // What was chosen on the first-run screen, each with its sign-in.
  if (loginRows.length || loginRowsBusy) box.append(el('div', 'lsub', loginRowsBusy ? '고른 것 · 확인 중' : '고른 것'));
  for (const r of loginRows) {
    const row = el('div', 'lrow');
    const name = el('div');
    name.append(el('b', undefined, r.name));
    if (r.note) name.append(el('div', 'sc', r.note));
    const st = r.state === 'ok' ? { cls: 'ok', text: '로그인됨' } : r.state === 'out' ? { cls: 'bad', text: '로그아웃' } : { cls: 'wait', text: '모름' };
    const acts = el('span', 'la');
    if (r.state !== 'ok' && r.login) acts.append(button(`lt-${r.id}`, '로그인', 'sb', () => void loginTo(r)));
    row.append(name, el('span', st.cls, st.text), acts);
    box.append(row);
  }
}

function placePop(listId: string, btnId: string): void {
  const r = $(btnId).getBoundingClientRect();
  $(listId).style.right = `${Math.max(14, window.innerWidth - r.right)}px`;
}

function setPop(p: Pop): void {
  pop = p;
  $('loginlist').classList.toggle('show', p === 'loginlist');
  $('belllist').classList.toggle('show', p === 'belllist');
  if (p === 'loginlist') {
    renderLoginList();
    placePop('loginlist', 'loginbtn');
    // Opening the list reads the state again.
    void refreshLogins();
  }
  if (p === 'belllist') {
    renderBellList();
    placePop('belllist', 'bellbtn');
  }
}

function renderNewSessions(ready: PluginView[]): void {
  const box = $('newsessions');
  box.replaceChildren();
  if (ready.length === 0) {
    const b = el('button', undefined, '＋ 세션');
    b.disabled = true;
    b.title = '에이전트를 먼저 등록하세요';
    box.append(b);
    return;
  }
  for (const v of ready) {
    const b = button(`ns-${v.id}`, `＋ ${v.name} 세션`, '', () => openSession(v));
    b.title = `${v.name}로 새 세션`;
    box.append(b);
  }
}

function render(): void {
  renderLoginButton();
  if (pop === 'loginlist') renderLoginList();
  // First run goes agent → SSOT (choose what to read) → models → reading it all → board, like a setup wizard.
  const ready = usable();
  const ssotStep = ready.length > 0 && ssotShown();
  const modelStep = ready.length > 0 && !ssotStep && modelsShown();
  const scanStep = ready.length > 0 && !ssotStep && !modelStep && scanShown();
  $('empty-register').hidden = ready.length > 0;
  $('setup-ssot').hidden = !ssotStep;
  $('setup-models').hidden = !modelStep;
  $('setup-scan').hidden = !scanStep;
  // With no board open, the main area is Iris, the first screen (J-57). An
  // open board takes the middle; the floating circle is always there and
  // opens Iris on top of the board (12-21 사용자: "걔는 걔대로 떠야지").
  $('empty-ready').hidden = true;
  const setup = ready.length === 0 || ssotStep || modelStep || scanStep;
  const board = openBoardId() !== null;
  document.body.classList.toggle('board-open', board && !setup);
  $('board-main').hidden = setup || !board;
  $('iris-main').hidden = setup || (board && !irisFloating());
  $('iris-main').classList.toggle('float', board && irisFloating());
  $('fab').hidden = setup;
  if (wasModelStep && !modelStep) irisMainModelChanged();
  wasModelStep = modelStep;
  $('ssot-side').hidden = ready.length === 0;
  $('models-side').hidden = ready.length === 0;
  $('describe-side').hidden = ready.length === 0;
  renderRegister();
  renderSsot();
  renderMap();
  renderModels();
  renderScan();
  renderDescribe();
  renderBoards();
  renderIrisMain();
  renderNewSessions(ready);
  refreshBrief();
}

function openSession(v: PluginView): void {
  void openTab('session', v.id, `${v.name} · ${baseName(cwd)}`, cwd);
}

function renderCwd(): void {
  $('cwd').textContent = cwd ? short(cwd) : '(고르기)';
}

function wireNewTask(input: HTMLInputElement): void {
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    // A new task opens a board of its own (12-21 사용자: Iris is the first screen only).
    void openNewBoard(text);
  });
}

function greet(): void {
  // With nothing registered, the first screen itself says what to do.
  if (registered().length > 0 && down().length === 0) {
    const names = usable().map((v) => `${v.name} ${v.detection?.selected?.version ?? ''}`).join(' · ');
    toast('Iris', `Royal을 열었습니다. ${names} 로그인됨.`, 'blue', { label: '대화창 열기', run: () => setIrisOpen(true) });
  } else if (registered().length > 0) {
    toast('로그인 · 로그아웃된 것이 있음', '로그아웃된 동안 그 에이전트로는 세션을 열 수 없습니다.', 'red', { label: '로그인 열기', run: () => setPop('loginlist') });
  }
  irisSay(
    usable().length > 0
      ? '안녕하세요, Iris입니다. 개인 비서처럼 편하게 일을 맡겨 주세요.'
      : '안녕하세요, Iris입니다. 에이전트를 등록하시면 저를 개인 비서처럼 쓰실 수 있습니다.',
  );
}

async function init(): Promise<void> {
  // Started with --first-run: the first-run steps show again; what was gathered stays.
  if (new URLSearchParams(location.search).has('first-run')) for (const k of ['royal.setup.ssot', 'royal.setup.models', 'royal.setup.scan']) localStorage.removeItem(k);
  const info = await call<{ cwd: string; home: string }>('app.info');
  home = info.home;
  cwd = info.cwd;
  renderCwd();

  initBell();
  initTerminals({ onChange: refreshBrief });
  initRegister({ home });
  initSsot();
  initMap();
  initScan();
  initDescribe();
  initIrisMain();
  initBoards();
  initIris({
    summary: () => {
      // Green when everything is signed in, red when anything is not (12-21, the person).
      const n = signedOut();
      const count = registered().length;
      return [`에이전트 ${count} · `, el('span', count === 0 || busy() ? 'wait' : n ? 'bad' : 'ok', '로그인'), ` · 내 차례 0 · 터미널 ${tabCount()}`];
    },
  });
  onChange(render);

  $('termbtn').onclick = () => toggleDock();
  $('termhide').onclick = () => setDock(false);
  $('loginbtn').onclick = () => setPop(pop === 'loginlist' ? null : 'loginlist');
  $('bellbtn').onclick = () => setPop(pop === 'belllist' ? null : 'belllist');
  $('pickcwd').onclick = async () => {
    const dir = await call<string | null>('shell.pickFolder');
    if (dir) {
      cwd = dir;
      renderCwd();
    }
  };
  const top = $<HTMLInputElement>('hn-in');
  wireNewTask(top);
  wireNewTask($<HTMLInputElement>('center-in'));
  $('hn-big').onclick = () => top.focus();
  $('newhand').onclick = () => top.focus();

  document.addEventListener('mousedown', (e) => {
    const t = e.target as HTMLElement;
    if (pop && !t.closest('#loginlist, #belllist, #loginbtn, #bellbtn')) setPop(null);
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    // Keys typed into a terminal belong to the program running there (Esc stops the agent).
    if (t.closest('.tpane')) return;
    const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable;
    if (e.key === 'Escape') {
      if (pop) setPop(null);
      else irisEsc();
      return;
    }
    if (!typing && (e.key === 'n' || e.key === 'N') && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      top.focus();
    }
  });

  await loadPlugins();
  await Promise.all([refreshAll(), loadSsot()]);
  greet();
  void refreshLogins();
}

void init();
