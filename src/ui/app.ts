import type { LoginRow } from '../core/types';
import { call, onEvent } from './bridge';
import { $, el, patch } from './dom';
import { anyOpen, cardKey, initBoards, openNewBoard, renderBoards, startDay } from './board';
import { closeDayEnd, dayEndOpen, initDayEnd, renderDayEnd } from './dayend';
import { type BriefLogin, finishMorning, initBrief, morningDue, morningOpen, renderMorning, showMorning } from './brief';
import { initIris, irisEsc, irisSay, refreshBrief, setOpen as setIrisOpen, toggleIris } from './iris';
import { connect, foundLine, initRegister, isRunning, renderRegister } from './register';
import { initDescribe } from './describe';
import { closeIrisWindow, initIrisMain, irisMainModelChanged, irisWindowFloating, openIrisWindow, renderIrisMain, setIrisWindowFloating } from './irismain';
import { modelsShown, renderModels } from './models';
import { initMap, renderMap } from './map';
import { closePicker, pickerOpen } from './pickmodel';
import { initBattery, renderBattery } from './battery';
import { icon, named } from './icons';
import { initRefresh, pressRefresh, refreshRunning, renderRefresh } from './refresh';
import { initScan, renderScan, scanShown } from './scan';
import { closeSchedules, initSchedules, schedulesOpen } from './schedules';
import { closeSlackModals, initSlack, onSlack, slackDown, slackModalOpen, slackRows } from './slack';
import { initSound } from './sound';
import { initSsot, loadSsot, renderSsot, ssotShown } from './ssot';
import { initPlace, placeRows } from './place';
import { busy, down, loadPlugins, onChange, plugins, refreshAll, registered, setRegistered, statusOf, usable, type PluginView } from './state';
import { lookAtSignIn, signIn, signingIn } from './signin';
import { initTerminals, openTab, setDock, toggleDock } from './terminals';
import { closeToolLogin, initToolLogin, LOGIN_LOOK, openToolLogin, toolLoginOpen } from './toollogin';
import { initBell, renderBellList, toast } from './toasts';

type Pop = 'loginlist' | 'belllist' | 'refreshlist' | null;

let home = '';
// The terminal's folder: where the sessions run (the core's work folder) until
// the person picks another with 폴더.
let cwd = '';
let cwdPicked = false;
let wasModelStep = false;
let pop: Pop = null;
// The sign-ins of what was chosen on the first-run screen (GitHub, AWS, the
// agent's MCP tools), next to the agents' own in the login list.
let loginRows: LoginRow[] = [];
let loginRowsBusy = false;
// Asked for while the rows were being read, which may not hold it yet (a
// sign-in that ended meanwhile, 다시 확인): read once more after.
let loginsNext: { again: boolean; read: Promise<void>; end: () => void } | null = null;
// Readings are numbered as they are asked for. A tool's row read by itself
// (J-148) stands until a reading of all of them that was asked for later.
let loginsAsked = 0;
let loginsAskedAt = 0;
const toolRead = new Map<string, { n: number; row: LoginRow }>();
// The first reading of everything has been asked for (init).
let started = false;
// What the greeting says of the sign-ins is asked anew when it is older than this.
const GREETING_OLD = 10 * 60_000;
const toolsDown = (): LoginRow[] => loginRows.filter((r) => r.state === 'out');
// Signed out, agents and chosen tools together: the top button is green with none, red with any.
// A Slack connection that is set up and down counts too (J-112).
const signedOut = (): number => down().length + toolsDown().length + slackDown();

// look: the list was only opened; a reading under way answers it too.
// since: something has happened that one under way may not hold.
// again: the tools' own checks are asked anew as well.
// Over once the rows hold what was asked for.
async function refreshLogins(why: 'look' | 'since' | 'again'): Promise<void> {
  if (loginRowsBusy) {
    if (why === 'look') return;
    if (!loginsNext) {
      let end = (): void => undefined;
      const read = new Promise<void>((r) => (end = r));
      loginsNext = { again: false, read, end };
    }
    loginsNext.again ||= why === 'again';
    return loginsNext.read;
  }
  loginRowsBusy = true;
  loginsAskedAt = Date.now();
  render();
  const n = ++loginsAsked;
  try {
    const rows = await call<LoginRow[]>('logins.state', { again: why === 'again' });
    loginRows = rows.map((r) => {
      const own = toolRead.get(r.id);
      return own && own.n > n ? own.row : r;
    });
  } catch {
    // The last rows stay.
  } finally {
    loginRowsBusy = false;
    const next = loginsNext;
    loginsNext = null;
    render();
    if (next) void refreshLogins(next.again ? 'again' : 'since').then(next.end);
  }
}

// One tool's row by itself (J-148): its sign-in ended, its commands were kept,
// or a board's call to it failed. A slow check of another does not hold it.
async function readTool(method: 'logins.tool' | 'logins.setCommands', params: { name: string; again?: boolean; check?: string; login?: string }): Promise<LoginRow | null> {
  const n = ++loginsAsked;
  const row = await call<LoginRow | null>(method, params);
  if (row && (toolRead.get(row.id)?.n ?? 0) < n) {
    toolRead.set(row.id, { n, row });
    loginRows = loginRows.map((r) => (r.id === row.id ? row : r));
    render();
  }
  return row;
}

// A sign-in again, behind (signin.ts): the gh or aws tool's own, or the tool's
// command (J-148). An MCP tool with no command is signed in from the agent's own
// screen in the work folder (its MCP menu), which has to be seen. Read again after.
async function loginTo(r: LoginRow): Promise<void> {
  const l = r.login;
  if (!l) return;
  if (l.kind === 'session') {
    setPop(null);
    await openTab('session', 'claude', `Claude · ${baseName(l.arg)}`, l.arg);
    return refreshLogins('since');
  }
  await signIn(r.id, {
    kind: l.kind,
    title: l.kind === 'gh-login' ? 'GitHub 로그인' : l.kind === 'aws-login' ? 'AWS 로그인' : `${r.name} 로그인`,
    login: l.arg,
    up: l.kind === 'gh-login',
    worked: async (code) => {
      if (l.kind === 'tool-login') {
        const now = await readTool('logins.tool', { name: l.arg, again: true });
        // With no check nothing says whether it is in: its own word for it counts.
        return now?.commands?.check ? now.state === 'ok' : code === 0;
      }
      await refreshLogins('since');
      return !loginRows.some((x) => x.id === r.id && x.state !== 'ok');
    },
  });
}

// Before a board's work, whoever opened it (J-166): what is signed out shows on
// the button. The board does not wait for it, and what was asked within a
// minute is not asked again. (Its own agent is not asked: without it no board
// runs, and the board says so.)
const LOOKED = 60_000;
function lookAtSignIns(): void {
  if (Date.now() - loginsAskedAt >= LOOKED) void refreshLogins('look');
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
  // Drawn aside and laid over what is there (patch): a button under the mouse stays the same button.
  const box = el('div');
  const head = el('div', 'lh');
  const btns = el('span');
  const again = el('button', 'sb', '다시 확인');
  again.disabled = busy() || loginRowsBusy || registered().length === 0;
  again.onclick = () => {
    void refreshAll();
    void refreshLogins('again');
  };
  const all = el('button', 'sb pri', '모두 로그인');
  // Those under way go on; the list stays, and says how each is.
  const tools = toolsDown().filter((r) => r.login && r.login.kind !== 'session' && !signingIn(r.id));
  all.disabled = down().length === 0 && tools.length === 0;
  all.onclick = () => {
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
    if (isRunning(v.id)) {
      acts.append(el('span', 'wait', '진행 중'));
      if (signingIn(`agent:${v.id}`)) acts.append(button(`lv-${v.id}`, '보기', 'x', () => lookAtSignIn(`agent:${v.id}`)));
    }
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
    if (r.commands?.by === 'royal') {
      const found = el('div', 'sc mono', `${r.commands.check} · ${r.commands.login}`);
      found.title = 'Royal이 이 도구의 프로그램에서 찾은 명령입니다(확인 · 로그인). 설정에서 바꾸거나 쓰지 않을 수 있습니다';
      name.append(found);
    }
    const now = signingIn(r.id);
    const st = now ? { cls: 'wait', text: '진행 중' } : { cls: LOGIN_LOOK[r.state].cls, text: r.says ?? LOGIN_LOOK[r.state].text };
    const acts = el('span', 'la');
    if (now) acts.append(button(`lv-${r.id}`, '보기', 'x', () => lookAtSignIn(r.id)));
    if (r.login) acts.append(button(`lt-${r.id}`, now ? '다시' : '로그인', 'sb', () => void loginTo(r)));
    if (r.commands) acts.append(button(`ls-${r.id}`, '설정', 'x', () => void openToolLogin(r)));
    row.append(name, el('span', st.cls, st.text), acts);
    box.append(row);
  }
  // Slack: the person's tag in a thread goes to Iris (J-112).
  box.append(...slackRows());
  // Where the boards' own folders go (J-119).
  box.append(...placeRows());
  patch($('loginlist'), [...box.childNodes]);
}

function placePop(listId: string, btnId: string): void {
  const r = $(btnId).getBoundingClientRect();
  $(listId).style.right = `${Math.max(14, window.innerWidth - r.right)}px`;
}

function setPop(p: Pop): void {
  pop = p;
  $('loginlist').classList.toggle('show', p === 'loginlist');
  $('belllist').classList.toggle('show', p === 'belllist');
  $('refreshlist').classList.toggle('show', p === 'refreshlist');
  if (p === 'refreshlist') {
    renderRefresh();
    placePop('refreshlist', 'refreshbtn');
  }
  if (p === 'loginlist') {
    renderLoginList();
    placePop('loginlist', 'loginbtn');
    // Opening the list reads the state again.
    void refreshLogins('look');
  }
  if (p === 'belllist') {
    renderBellList();
    placePop('belllist', 'bellbtn');
  }
}

// Laid over what is there (patch): the screen is drawn again at every event,
// and a button replaced under the mouse loses the click.
// What the terminal can open: the person's own shell, which needs no agent
// (K-84), then a session of each agent ready to use.
interface Opener {
  key: string;
  label: string;
  title: string;
  run?: () => void;
}

function openers(ready: PluginView[]): Opener[] {
  const list: Opener[] = [{ key: 'shell', label: '＋ 셸', title: '이 폴더에서 셸을 엽니다(명령을 직접 칩니다)', run: () => void openShell() }];
  if (ready.length === 0) list.push({ key: 'none', label: '＋ 세션', title: '에이전트를 먼저 등록하세요' });
  for (const v of ready) list.push({ key: v.id, label: `＋ ${v.name} 세션`, title: `${v.name}로 새 세션`, run: () => void openSession(v) });
  return list;
}

function openerButtons(prefix: string, list: Opener[]): HTMLButtonElement[] {
  return list.map((o) => {
    const b = o.run ? button(`${prefix}-${o.key}`, o.label, '', o.run) : el('button', undefined, o.label);
    b.disabled = !o.run;
    b.title = o.title;
    return b;
  });
}

function renderNewSessions(ready: PluginView[]): void {
  const list = openers(ready);
  patch($('newsessions'), openerButtons('ns', list));
  // With no tab open, the terminal's middle offers the same (K-87), never an empty box.
  const row = el('div', 'teb');
  row.append(...openerButtons('te', list));
  patch($('tempty'), [el('div', 'tet', '열린 탭이 없습니다'), row]);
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
  // Iris in her three places (12-21 사용자: "챗봇용이랑 판이 하나도 없을때랑 또
  // 다른거야"): with no card open, the main area is the Iris window, the first
  // screen (J-57 ②). With a card open the cards take the middle, and
  // '＋ 새 작업' opens that window over them. The floating circle is the
  // chatbot (J-57 ①, iris.ts), there on every screen after the first-run steps.
  $('empty-ready').hidden = true;
  const setup = ready.length === 0 || ssotStep || modelStep || scanStep;
  const board = anyOpen();
  if (!board || setup) setIrisWindowFloating(false);
  const float = board && !setup && irisWindowFloating();
  document.body.classList.toggle('board-open', board && !setup);
  $('board-main').hidden = setup || !board;
  $('iris-main').hidden = setup || (board && !float);
  $('iris-main').classList.toggle('float', float);
  $('fab').hidden = setup;
  if (wasModelStep && !modelStep) irisMainModelChanged();
  wasModelStep = modelStep;
  $('schedules-side').hidden = ready.length === 0;
  $('ssot-side').hidden = ready.length === 0;
  $('models-side').hidden = ready.length === 0;
  // The refresh button (J-75): with an agent to describe and map.
  $('refreshbtn').hidden = ready.length === 0;
  renderRegister();
  renderSsot();
  renderMap();
  renderModels();
  renderScan();
  renderRefresh();
  renderBattery();
  // The refresh button's steps show only while it runs.
  if (pop === 'refreshlist' && !refreshRunning()) setPop(null);
  renderBoards();
  renderIrisMain();
  renderNewSessions(ready);
  refreshBrief();
  renderMorning();
  renderDayEnd();
  // Today's greeting, once a day, when the first-run steps are done.
  // With the app left open since the day before, every sign-in is asked anew (J-148).
  if (!setup && showMorning((how, picks) => void beginDay(how, picks)) && started) askSignIns();
}

// Every sign-in asked anew, for the greeting (J-148).
function askSignIns(): void {
  void refreshAll();
  void refreshLogins('again');
}

// How the day starts, from the greeting: the boards Iris picked, or the cards of last time.
async function beginDay(how: 'start' | 'last', picks: number[]): Promise<void> {
  const n = await startDay(how, picks);
  const msg =
    how === 'last'
      ? `지난번 열어 둔 판 ${n}개를 그 자리 그대로 열었습니다.`
      : n
        ? `하루를 시작했습니다. 추천대로 내 차례 판 ${n}개를 열었습니다.`
        : '하루를 시작했습니다. 지금 내 차례인 판이 없습니다.';
  // The line goes to the chatbot (a number on the circle); no toast over what the person just pressed.
  irisSay(`${msg} 오늘 브리핑은 대화창 맨 위에서 다시 펼쳐 볼 수 있습니다.`);
}

// The briefing's sign-ins: the agents and what was chosen on the first-run screen.
function briefLogins(): BriefLogin[] {
  const agents = registered().map((v): BriefLogin => {
    const st = statusOf(v);
    return { name: v.name, state: st.cls === 'ok' ? 'ok' : st.cls === 'bad' ? 'out' : 'wait', left: st.text, login: isRunning(v.id) ? undefined : () => startConnect(v), look: signingIn(`agent:${v.id}`) ? () => lookAtSignIn(`agent:${v.id}`) : undefined };
  });
  const tools = loginRows.map(
    (r): BriefLogin => ({ name: r.name, state: r.state === 'ok' ? 'ok' : r.state === 'out' ? 'out' : 'wait', left: r.says ?? LOGIN_LOOK[r.state].text, login: r.login ? () => void loginTo(r) : undefined, look: signingIn(r.id) ? () => lookAtSignIn(r.id) : undefined }),
  );
  return [...agents, ...tools];
}

// Until the person picks a folder, the terminal follows the work folder, which
// may be set or changed after the app started.
async function terminalFolder(): Promise<string> {
  if (!cwdPicked) {
    cwd = await call<string>('terminal.folder').catch(() => cwd || home);
    renderCwd();
  }
  return cwd;
}

async function openSession(v: PluginView): Promise<void> {
  const dir = await terminalFolder();
  void openTab('session', v.id, `${v.name} · ${baseName(dir)}`, dir);
}

async function openShell(): Promise<void> {
  const dir = await terminalFolder();
  void openTab('shell', '', `셸 · ${baseName(dir)}`, dir);
}

function renderCwd(): void {
  $('cwd').textContent = cwd ? short(cwd) : '(고르기)';
}

function wireNewTask(input: HTMLInputElement): void {
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const text = input.value.trim();
    input.value = '';
    // Shift+Enter writes on at length in the Iris window (the mockup's long writing).
    if (e.shiftKey) {
      e.preventDefault();
      openIrisWindow(text);
      return;
    }
    if (!text) return;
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
  const info = await call<{ home: string }>('app.info');
  home = info.home;
  await terminalFolder();

  initBell();
  initTerminals({ onChange: refreshBrief });
  initRegister({ home });
  initSsot();
  initMap();
  initScan();
  initDescribe();
  initRefresh();
  initBattery();
  initSound();
  initIrisMain();
  // Today's greeting still to come: the cards of last time wait behind it.
  initBoards(morningDue());
  initBrief({ logins: briefLogins });
  initDayEnd();
  initIris();
  initSlack();
  initSchedules();
  onSlack(render);
  initPlace(render);
  initToolLogin((name, c) => readTool('logins.setCommands', { name, ...c }));
  // A tool a board called turned out signed in or out (J-148).
  onEvent((event, p) => {
    if (event === 'logins.changed') void readTool('logins.tool', { name: (p as { name: string }).name }).catch(() => undefined);
    if (event === 'board.opened') lookAtSignIns();
  });
  onChange(render);

  // 최신화: a press starts it (or goes on where it stopped); while it runs, its steps and 멈춤.
  $('refreshbtn').onclick = () => (refreshRunning() ? setPop(pop === 'refreshlist' ? null : 'refreshlist') : void pressRefresh());
  $('termbtn').replaceChildren(icon('term'));
  named($('termbtn'), '터미널', '아래에 터미널(셸 · 세션)을 열고 닫습니다(닫아도 그 안의 것은 그대로 돕니다).');
  $('termbtn').onclick = () => {
    toggleDock();
    void terminalFolder();
  };
  $('termhide').onclick = () => setDock(false);
  $('loginbtn').onclick = () => setPop(pop === 'loginlist' ? null : 'loginlist');
  $('bellbtn').onclick = () => setPop(pop === 'belllist' ? null : 'belllist');
  $('pickcwd').onclick = async () => {
    const dir = await call<string | null>('shell.pickFolder');
    if (dir) {
      cwd = dir;
      cwdPicked = true;
      renderCwd();
    }
  };
  const top = $<HTMLInputElement>('hn-in');
  wireNewTask(top);
  wireNewTask($<HTMLInputElement>('center-in'));
  // '＋ 새 작업' opens the Iris window (over the cards when one is open); ⤢ takes what was typed there.
  $('hn-big').onclick = () => {
    const t = top.value.trim();
    top.value = '';
    openIrisWindow(t);
  };
  $('newhand').onclick = () => openIrisWindow();

  // A new day starts at four, so with the app left open the greeting is up hours
  // before the person: it says how the sign-ins stand as they come to it (12-28).
  const come = (): void => {
    if (started && morningOpen() && Date.now() - loginsAskedAt > GREETING_OLD) askSignIns();
  };
  for (const e of ['mousemove', 'keydown', 'focus']) window.addEventListener(e, come);

  document.addEventListener('mousedown', (e) => {
    const t = e.target as HTMLElement;
    if (pop && !t.closest('#loginlist, #belllist, #refreshlist, #loginbtn, #bellbtn, #refreshbtn, #tool-scrim')) setPop(null);
  });
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    // Keys typed into a terminal belong to the program running there (Esc stops the agent).
    if (t.closest('.tpane')) return;
    // A box for words (a choice's round button is not one: its arrows are its own).
    const choice = t instanceof HTMLInputElement && (t.type === 'radio' || t.type === 'checkbox');
    const typing = (t.tagName === 'INPUT' && !choice) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
    if (e.key === 'Escape') {
      if (e.defaultPrevented) return;
      if (pickerOpen()) closePicker();
      else if (toolLoginOpen()) closeToolLogin();
      else if (pop) setPop(null);
      else if (slackModalOpen()) closeSlackModals();
      else if (schedulesOpen()) closeSchedules();
      else if (dayEndOpen()) closeDayEnd();
      else if (morningOpen()) finishMorning('start');
      else if (irisEsc()) return;
      else if (irisWindowFloating() && anyOpen()) closeIrisWindow();
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
    // The chosen card's keys (board.ts cardKey): 1 · 2 · 3 · 4 press Call · Raise ·
    // Check · Fold, ↑ ↓ go through its options. Only with the keys on the page or
    // on the cards, not in a menu, the greeting or another window.
    const onCards = t === document.body || !!t.closest('#board-main');
    const arrow = e.key === 'ArrowUp' || e.key === 'ArrowDown';
    if (onCards && !pickerOpen() && !morningOpen() && !dayEndOpen() && !schedulesOpen() && !(arrow && choice) && ['1', '2', '3', '4', 'ArrowUp', 'ArrowDown'].includes(e.key) && cardKey(e.key)) {
      // The key is used: no digit goes into a box it opened, the page does not scroll.
      e.preventDefault();
      return;
    }
    if (choice) return;
    if (e.key === 'n' || e.key === 'N') {
      e.preventDefault();
      top.focus();
    }
    // I: the chatbot (the mockup's key).
    if (e.key === 'i' || e.key === 'I') {
      e.preventDefault();
      toggleIris();
    }
  });

  await loadPlugins();
  await Promise.all([refreshAll(), loadSsot()]);
  greet();
  started = true;
  void refreshLogins('look');
}

void init();
