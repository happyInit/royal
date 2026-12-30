// Royal shell: the Electron window. It starts the core as a child process and
// passes messages between the page and the core. Swapping the shell (for
// example to Tauri) should only touch this folder.
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, powerMonitor, shell } from 'electron';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { eachLine, jsonLine, lineId } from '../core/lines';
import { keychain, standIn, Vault } from './vault';

const CORE_METHODS = new Set([
  'plugins.list', 'plugins.attach', 'plugins.detach', 'agent.detect', 'agent.authStatus', 'agent.listMcp',
  'ssot.kinds', 'ssot.summary', 'ssot.add', 'ssot.read', 'ssot.detail', 'ssot.remove', 'ssot.find', 'ssot.choose',
  'models.window', 'models.set', 'models.launch', 'models.permission',
  'ssot.repos', 'ssot.chooseRepo', 'ssot.links', 'ssot.cutLink', 'scan.plan', 'scan.start', 'scan.state',
  // Describing is run and held by the refresh button now (J-75); the screen only reads how it stands.
  'describe.state', 'refresh.state', 'refresh.start', 'refresh.resume', 'refresh.pause',
  // The week's usage for the battery by the refresh button (read by the core only).
  'usage.state',
  'boards.list', 'boards.view', 'boards.open', 'boards.raise', 'boards.press', 'boards.answer', 'boards.stop', 'boards.back', 'boards.news', 'boards.disk', 'boards.days', 'boards.mark', 'boards.endDay', 'boards.pick',
  'boards.archive', 'boards.unarchive', 'boards.remove',
  // Where the boards' own folders go (J-119). One board's folder is opened by the shell (shell.openBoardFolder).
  'boards.place', 'boards.setPlace',
  // The side tasks boards handed on (12-24): their lines in the Iris window, and its 열지 않기.
  'boards.handoffs', 'boards.declineHandoff',
  // The schedules and the daily copy of the data (J-182).
  'schedules.list', 'schedules.save', 'schedules.turn', 'schedules.answer', 'schedules.remove',
  'iris.state', 'iris.folder', 'iris.send', 'iris.stop', 'iris.reset', 'iris.answer', 'iris.pick',
  // The sign-ins; the person's own commands for a tool's (J-148) are written from the window only.
  'logins.state', 'logins.tool', 'logins.commands', 'logins.setCommands',
  // The map in the SSOT window (src/ui/map.ts): its line, finding an item, an item's card.
  'map.state', 'map.find', 'map.item',
  // Slack (J-112): how it stands, the person's setup, and a material's text.
  // Not the tokens: those go through the shell's vault (vault.slack.*).
  'slack.state', 'slack.setup', 'materials.view',
  'terminal.open', 'terminal.write', 'terminal.resize', 'terminal.close', 'terminal.folder', 'terminal.busy',
]);

const smokeArg = process.argv.find((a) => a.startsWith('--smoke-shot'));
const smokeShot = smokeArg ? (smokeArg.split('=')[1] || path.join(os.tmpdir(), 'royal-smoke')) : undefined;
// A check of the window runs the agents found on this computer, with the
// person's own sign-in: it never starts AI work by itself (describing goes by
// itself since 12-21). Only the links check, with a stand-in claude in a
// throwaway home, describes.
const aiWorkOff = !!smokeShot && !process.env.ROYAL_SMOKE_LINKS;
// --first-run: the first-run steps show again (SSOT → models → SSOT 구성), with what
// was gathered kept. For going through the first run once more by hand.
const firstRun = process.argv.includes('--first-run');

class CoreClient {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private nextId = 1;

  constructor(entry: string, onEvent: (name: string, params: unknown) => void) {
    // Run the core with Electron's own Node so native modules match one ABI.
    this.proc = spawn(process.execPath, [entry], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ROYAL_DATA_DIR: app.getPath('userData'), ...(aiWorkOff ? { ROYAL_AI_WORK: 'off' } : {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    eachLine(this.proc.stdout, (line) => {
      let msg: { id?: number; result?: unknown; error?: { message: string }; event?: string; params?: unknown };
      try {
        msg = JSON.parse(line);
      } catch {
        // Never thrown away in silence (12-27): whoever asked is told.
        const id = lineId(line);
        console.error(`[core] a line that cannot be read (${line.length} characters${id === null ? '' : `, the answer to ${id}`})`);
        if (id === null) return;
        this.pending.get(id)?.reject(new Error('앱 안에서 온 답을 읽지 못했습니다'));
        this.pending.delete(id);
        return;
      }
      if (msg.event) return onEvent(msg.event, msg.params);
      const waiter = msg.id !== undefined ? this.pending.get(msg.id) : undefined;
      if (!waiter || msg.id === undefined) return;
      this.pending.delete(msg.id);
      if (msg.error) waiter.reject(new Error(msg.error.message));
      else waiter.resolve(msg.result);
    });
    this.proc.stderr.on('data', (d: Buffer) => process.stderr.write(`[core] ${d}`));
    this.proc.on('exit', (code) => {
      for (const w of this.pending.values()) w.reject(new Error(`core exited (${code})`));
      this.pending.clear();
    });
  }

  call(method: string, params: unknown): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(jsonLine({ id, method, params }));
    });
  }

  stop(): void {
    this.proc.stdin.end();
  }
}

let win: BrowserWindow | null = null;
let core: CoreClient;
// How many times a second start on this data folder was turned away (see the
// single instance lock below); the smoke check counts on it.
let secondStarts = 0;

// Asked before the app quits while a shell tab runs a command (K-84, 12-23 the
// person: 앱을 끌 때도 묻기): quitting closes the terminals, their commands with
// them. Asked once for a window close, ⌘Q, or a quit signal (SIGTERM comes
// through before-quit as well, 12-23 check), in the system's own box so it
// answers even when the page does not.
let quitting = false;
let askingQuit = false;
// The smoke check answers for the person and keeps what was asked.
const smokeQuit: { asked: string[]; reply: 'quit' | 'stay' } = { asked: [], reply: 'quit' };

async function busyShells(): Promise<{ id: string; command: string }[]> {
  if (!core) return [];
  // A core that does not answer must not keep the app from quitting.
  const late = new Promise<[]>((r) => setTimeout(() => r([]), 2_000));
  try {
    return (await Promise.race([core.call('terminal.busy', {}), late])) as { id: string; command: string }[];
  } catch {
    return [];
  }
}

async function askToQuit(): Promise<void> {
  if (askingQuit) return;
  askingQuit = true;
  try {
    const busy = await busyShells();
    let yes = true;
    if (busy.length > 0) {
      const message = '셸에서 명령이 돌고 있습니다';
      const detail = `${busy.length}개 탭에서 도는 명령: ${[...new Set(busy.map((b) => b.command))].join(', ')}\n앱을 끄면 이 명령도 멈춥니다.`;
      if (smokeShot) {
        smokeQuit.asked.push(`${message} / ${detail}`);
        yes = smokeQuit.reply === 'quit';
      } else {
        const opts = { type: 'warning' as const, buttons: ['끄기', '그대로 두기'], defaultId: 1, cancelId: 1, noLink: true, message, detail };
        yes = (await (win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts))).response === 0;
      }
    }
    if (yes) {
      quitting = true;
      app.quit();
    }
  } finally {
    askingQuit = false;
  }
}

function createWindow(): void {
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Royal',
    icon: ICON,
    backgroundColor: dark ? '#141416' : '#f5f5f4',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The smoke check takes pictures while the window may sit behind others.
      backgroundThrottling: !smokeShot,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // Closing the window quits the app (window-all-closed): ask first, while the window is there.
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    void askToQuit();
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.once('ready-to-show', () => win?.show());
  void win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'), { query: { ...(smokeShot ? { smoke: '1' } : {}), ...(firstRun ? { 'first-run': '1' } : {}) } });
  win.on('closed', () => {
    win = null;
  });
  if (smokeShot) {
    // Checks the window end to end, one picture per scene: the first screen,
    // registering Claude Code (found and signed in here, so no install or
    // sign-in runs), a session in the terminal, the login list, and, with
    // ROYAL_FAKE_INSTALL=1, the install step of an agent this computer lacks.
    const prefix = smokeShot.replace(/\.png$/, '');
    // Whatever a scene presses, the person's own clipboard stays as it is: the
    // page's is stood in for at every load (12-28: a scene after a reload, which
    // had taken the stand-in away, copied its words over what the person had there).
    win.webContents.on('did-finish-load', () => {
      void win?.webContents.executeJavaScript(`(() => {
        window.__copied = null;
        const take = (t) => { window.__copied = t; return Promise.resolve(); };
        Object.defineProperty(navigator.clipboard, 'writeText', { configurable: true, value: take });
        Object.defineProperty(navigator.clipboard, 'write', { configurable: true, value: take });
        document.execCommand = () => false;
        return true;
      })()`);
    });
    win.webContents.once('did-finish-load', () => {
      void (async () => {
        const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
        const shot = async (name: string): Promise<void> => {
          // Two animation frames: the last change has been drawn.
          await win?.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
          const image = await win?.webContents.capturePage();
          if (!image) return;
          const file = `${prefix}-${name}.png`;
          await writeFile(file, image.toPNG());
          console.log(`smoke shot: ${file}`);
        };
        const run = (js: string): Promise<unknown> => win?.webContents.executeJavaScript(js) ?? Promise.resolve();
        // Clicks as a person can: only what is on the screen (a hidden window's buttons are not).
        const click = (sel: string): Promise<unknown> => run(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (e && e.getClientRects().length) e.click(); })()`);
        const until = async (js: string, ms: number): Promise<boolean> => {
          const end = Date.now() + ms;
          while (Date.now() < end) {
            if (await run(js)) return true;
            await wait(250);
          }
          return false;
        };
        type Box = { x: number; y: number; w: number; h: number };
        const boxOf = async (sel: string): Promise<Box> =>
          (await run(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }; })()`)) as Box;
        // A person's drag: the mouse pressed at a spot, moved with the button down, and let go (real input events).
        const drag = async (x: number, y: number, dx: number, dy: number): Promise<void> => {
          win?.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
          for (let i = 1; i <= 6; i++) {
            win?.webContents.sendInputEvent({ type: 'mouseMove', x: x + Math.round((dx * i) / 6), y: y + Math.round((dy * i) / 6), modifiers: ['leftbuttondown'] });
            await wait(30);
          }
          win?.webContents.sendInputEvent({ type: 'mouseUp', x: x + dx, y: y + dy, button: 'left', clickCount: 1 });
          await wait(200);
        };
        const looked = await until(`/\\d|없음/.test(document.querySelector('[data-note="claude"]')?.textContent ?? '')`, 20_000);
        console.log(`smoke: first screen ready=${looked}`);
        // tools/iris-shot.mjs: only the Iris window, with a stand-in claude in a throwaway home.
        const irisWork = process.env.ROYAL_SMOKE_IRIS;
        if (irisWork) {
          await click('#reg-claude');
          await until(`!document.getElementById('setup-ssot').hidden`, 30_000);
          await until(`!!document.getElementById('ssot-later') || !!document.getElementById('ssot-next')`, 60_000);
          await click('#ssot-later');
          await click('#ssot-next');
          await until(`!document.getElementById('setup-models').hidden`, 10_000);
          await click('#models-next');
          await until(`!document.getElementById('setup-scan').hidden && !!document.getElementById('scan-later')`, 30_000);
          await click('#scan-later');
          // Today's greeting, once a day, over the board (brief.ts): sign-ins, reports, my turn, Iris's pick.
          const morning = await until(`!document.getElementById('scrim').hidden && !!document.getElementById('brief-start')`, 10_000);
          console.log(`smoke: today's greeting=${morning}: ${String(await run(`document.getElementById('brief-modal').innerText.replace(/\\n+/g, ' / ').slice(0, 300)`))}`);
          await shot('iris-0-morning');
          await click('#brief-start');
          const started = await until(`document.getElementById('scrim').hidden`, 5_000);
          console.log(`smoke: 하루 시작 closes it=${started}`);
          const shown = await until(`!document.getElementById('iris-main').hidden`, 10_000);
          await core.call('iris.folder', { folder: irisWork });
          await until(`/폴더/.test(document.getElementById('im-folder').textContent)`, 5_000);
          console.log(`smoke: Iris window=${shown}`);
          await shot('iris-1-empty');
          // The model chip: its own menu in place, never the first-run steps (12-21 user); Iris's model and effort level.
          await click('#im-model');
          const chipMenu = await until(`!!document.getElementById('model-pick') && document.getElementById('setup-models').hidden && document.getElementById('setup-ssot').hidden && !!document.querySelector('#model-pick .mpx')`, 5_000);
          await shot('iris-1b-model');
          // An effort level is the last choice: kept at the press, and the menu closes (12-21 user).
          await run(`document.querySelector('#model-pick .mradio[data-level="low"]')?.click()`);
          const lowered = await until(`/· low$/.test(document.getElementById('im-model').textContent) && !document.getElementById('model-pick')`, 5_000);
          console.log(`smoke: the model chip opens its own menu, not the first-run steps, with ✕=${chipMenu}, an effort level picked closes it=${lowered}: ${String(await run(`document.getElementById('im-model').textContent`))}`);
          // The keys: the menu opens on the level in use, the arrows go through the
          // levels, Esc closes it and the keys go back to the chip. ✕ closes it too.
          const key = (k: string): void => {
            win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: k });
            win?.webContents.sendInputEvent({ type: 'keyUp', keyCode: k });
          };
          const level = `document.activeElement?.dataset?.level ?? document.activeElement?.id ?? ''`;
          await click('#im-model');
          await until(`!!document.getElementById('model-pick')`, 3_000);
          const atOpen = String(await run(level));
          key('Right');
          await wait(100);
          const right = String(await run(level));
          key('Left');
          await wait(100);
          const left = String(await run(level));
          key('Escape');
          const escBack = await until(`!document.getElementById('model-pick') && document.activeElement?.id === 'im-model' && /· low$/.test(document.getElementById('im-model').textContent)`, 3_000);
          await click('#im-model');
          await until(`!!document.getElementById('model-pick')`, 3_000);
          await click('#model-pick .mpx');
          const xClosed = await until(`!document.getElementById('model-pick')`, 3_000);
          console.log(`smoke: the menu's keys: opens on the level in use=${atOpen === 'low'}, arrows move=${right !== 'low' && left === 'low'}, Esc closes and gives the keys back to the chip=${escBack}, ✕ closes=${xClosed}: ${JSON.stringify([atOpen, right, left])}`);
          const say = async (text: string): Promise<void> => {
            await run(`(() => { const i = document.getElementById('im-in'); i.value = ${JSON.stringify(text)}; document.getElementById('im-send').click(); })()`);
          };
          // The box takes the height of its words (12-22: sized by the page, not measured once).
          const imH = `document.getElementById('im-in').getBoundingClientRect().height`;
          await run(`(() => { const i = document.getElementById('im-in'); i.value = ''; i.dispatchEvent(new Event('input')); return true; })()`);
          const im1 = Number(await run(imH));
          await run(`(() => { const i = document.getElementById('im-in'); i.value = 'a\\nb\\nc'; i.dispatchEvent(new Event('input')); return true; })()`);
          const im3 = Number(await run(imH));
          await run(`(() => { const i = document.getElementById('im-in'); i.value = ''; i.dispatchEvent(new Event('input')); return true; })()`);
          const imBack = Number(await run(imH));
          console.log(`smoke: Iris's box grows with three lines and comes back to one=${im3 > im1 * 2 && Math.abs(imBack - im1) < 1} (${Math.round(im1)} → ${Math.round(im3)} → ${Math.round(imBack)}px)`);
          await say('MD 보여 줘');
          const replied = await until(`!!document.querySelector('#im-msgs .imai pre')`, 15_000);
          console.log(`smoke: a reply drawn from Markdown=${replied}`);
          // Every code block copies whole (12-24, user 14:47 via planning: "전부 다 복사할
          // 수 있는 형태로").
          await run('window.__copied = null; true');
          await click('#im-msgs .imai .codebox .copyb');
          const codeCopied = await until(`window.__copied === 'ls -la' && document.querySelector('#im-msgs .imai .codebox .copyb')?.textContent === '복사함'`, 3_000);
          console.log(`smoke: a code block in a reply has a copy button that copies it whole=${codeCopied}`);
          await shot('iris-2-reply');
          await run(`(() => { const i = document.getElementById('im-in'); i.value = '/'; i.dispatchEvent(new Event('input')); })()`);
          const menu = await until(`!document.getElementById('im-menu').hidden && document.querySelectorAll('#im-menu .immi').length === 3`, 5_000);
          console.log(`smoke: the command menu=${menu}`);
          await shot('iris-3-commands');
          await run(`(() => { const i = document.getElementById('im-in'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
          await say('/usage');
          const usage = await until(`!!document.querySelector('#im-msgs .imuse .imusefill')`, 15_000);
          console.log(`smoke: /usage as a card=${usage}: ${String(await run(`[...document.querySelectorAll('#im-msgs .imuse .imuseh')].map((h) => h.textContent).join(' | ')`))}`);
          await shot('iris-4-usage');
          // A request for work told to Iris: Iris opens a board (판) for it, and its
          // card comes up with the board's Preflop analysis and options (the mockup v17).
          // A board's card once it is drawn: not its place while it comes (board.ts blankFor).
          const P = (id: number): string => `#board-main .pane[data-id="${id}"]:not(.blank)`;
          await say('OPEN BOARD 디스크 경보 보기');
          const opened = await until(`!document.getElementById('board-main').hidden && document.getElementById('iris-main').hidden && document.querySelector('${P(1)} .st.cur')?.title === 'Preflop' && document.querySelectorAll('${P(1)} .opt').length === 3`, 15_000);
          console.log(`smoke: Iris opens a board as a card=${opened}: ${String(await run(`[...document.querySelectorAll('${P(1)} .title, ${P(1)} .lbl, ${P(1)} .rank, ${P(1)} dt')].map((e) => e.textContent).join(' | ')`))}`);
          // Its name on its head (12-24), what it is under it, the number only in the
          // name's hover, no number on the cards and lists (Iris's rows: the chatbot, below).
          const head1 = String(await run(`JSON.stringify([...document.querySelectorAll('${P(1)} .dh .title, ${P(1)} .dh .desc')].map((e) => e.textContent))`));
          const hover1 = String(await run(`document.querySelector('${P(1)} .dh .title')?.title ?? ''`));
          const noNumber = `![...document.querySelectorAll('#board-main .dh, #boards-side .li, .imboard, .mstrip')].some((e) => /판 \\d/.test(e.textContent))`;
          console.log(`smoke: a board by its name on its head, what it is under it, its number only in the hover, none on the cards or lists=${head1 === JSON.stringify(['BOARD 디스크', 'BOARD 디스크 경보 보기']) && hover1.includes('판 번호 1') && (await run(noNumber)) === true}: ${head1} ${JSON.stringify(hover1)}`);
          console.log(`smoke: the stage now, in the stages' purple: ${String(await run(`getComputedStyle(document.querySelector('${P(1)} .st.cur')).backgroundColor`))}`);
          console.log(`smoke: the card's model chip, Iris's pick kept by the board: ${String(await run(`document.querySelector('${P(1)} .mchip')?.textContent`))}`);
          await shot('board-1-preflop');
          // J-75 (12-21 user): Check reads 보류, the buttons carry their keys, 더 보기
          // opens what the agent wrote whole, ↑ ↓ go through the options, 4 opens Fold's
          // reason (no '4' typed into it), and 1 presses Call. Real keys, on the page.
          const keyIn = (k: string, ch = false): void => {
            win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: k });
            if (ch) win?.webContents.sendInputEvent({ type: 'char', keyCode: k });
            win?.webContents.sendInputEvent({ type: 'keyUp', keyCode: k });
          };
          const words = await run(`document.querySelector('${P(1)} [data-act="check"] span')?.textContent === '보류' && [...document.querySelectorAll('${P(1)} .foot .btn .kn')].map((k) => k.textContent).join('') === '1234'`);
          await click(`${P(1)} [data-act="more"]`);
          const orig = await until(`/기획: 상태를 보고 답합니다/.test(document.querySelector('${P(1)} .immd.orig')?.textContent ?? '') && !document.querySelector('${P(1)} .ana dl')`, 3_000);
          await click(`${P(1)} [data-act="more"]`);
          const folded = await until(`!document.querySelector('${P(1)} .immd.orig') && document.querySelectorAll('${P(1)} .ana dl dt').length === 3`, 3_000);
          await run(`document.activeElement?.blur(); true`);
          const sel = `[...document.querySelectorAll('${P(1)} .opt')].findIndex((o) => o.classList.contains('sel'))`;
          const s0 = Number(await run(sel));
          keyIn('Down');
          await wait(150);
          const s1 = Number(await run(sel));
          keyIn('Up');
          await wait(150);
          const s2 = Number(await run(sel));
          keyIn('4', true);
          const foldBox = await until(`document.activeElement?.id === 'ask-1' && document.activeElement.value === ''`, 3_000);
          keyIn('Escape');
          const foldGone = await until(`!document.getElementById('ask-1')`, 3_000);
          console.log(`smoke: 보류 and the keys on the buttons=${String(words)}, 더 보기 opens the agent's own words=${orig} and folds back=${folded}, arrows go through the options=${s1 === s0 + 1 && s2 === s0}, 4 opens Fold's reason with nothing typed=${foldBox}, Esc closes it=${foldGone}: ${JSON.stringify([s0, s1, s2])}`);
          // The own-words box (J-145, 12-27 user: "그 대화창에 포커싱 가있으면 숫자는 그냥
          // 눌리게 해줘야할듯"): with the caret in it a digit is a letter. Each of the
          // four goes into an empty box, the case that pressed a button before. From
          // outside it 3 opens Check's reason with nothing typed, and 2 with no words
          // yet puts the caret in the box, where the next digit is a letter too. A Call
          // button holding the keys is never pressed by Enter or Space. Real keys; the
          // option picked goes back to 1.
          const own1 = `document.querySelector('${P(1)} .free')`;
          const emptied = (then: 'focus' | 'blur'): Promise<unknown> => run(`(() => { const f = ${own1}; f.value = ''; f.dispatchEvent(new Event('input')); f.${then}(); return true; })()`);
          const asLetter = (k: string): Promise<boolean> => until(`${own1}?.value === '${k}' && document.activeElement === ${own1} && !document.getElementById('ask-1')`, 3_000);
          let letters = '';
          for (const k of ['1', '2', '3', '4']) {
            await emptied('focus');
            keyIn(k, true);
            if (await asLetter(k)) letters += k;
          }
          await emptied('blur');
          keyIn('3', true);
          const checkBox = await until(`document.activeElement?.id === 'ask-1' && document.activeElement.value === '' && ${own1}?.value === ''`, 3_000);
          keyIn('Escape');
          await until(`!document.getElementById('ask-1')`, 3_000);
          await run(`document.activeElement?.blur(); true`);
          keyIn('2', true);
          const caretIn = await until(`document.activeElement === ${own1} && ${own1}.value === ''`, 3_000);
          keyIn('3', true);
          const after2 = await asLetter('3');
          await emptied('blur');
          await run(`document.querySelector('${P(1)} .opt input[value="1"]').click(); document.querySelector('${P(1)} [data-act="call"]').focus(); true`);
          keyIn('Enter');
          keyIn('Space', true);
          await wait(700);
          const held = (await core.call('boards.view', { id: 1 })) as { state: string; stage: string | null };
          await run(`document.activeElement?.blur(); true`);
          console.log(`smoke: a digit is a letter in the own-words box, empty too=${letters === '1234'}, from outside it 3 opens Check's reason=${checkBox} and 2 puts the caret in it, the next digit a letter=${caretIn && after2}, Enter and Space never press the Call button=${held.state === 'mine' && held.stage === 'Preflop'}: ${JSON.stringify(letters)}`);
          // A command the person runs: on the card whole (not folded, not cut), and its copy
          // button copies it whole.
          const cmd = ((await core.call('boards.view', { id: 1 })) as { card?: { run?: [string, string][] } }).card?.run?.[0]?.[1] ?? '';
          await run('window.__copied = null; true');
          const cmdShown = await run(`(() => { const p = document.querySelector('${P(1)} .run .runcmd'); return !!p && p.textContent === ${JSON.stringify(cmd)} && p.getClientRects().length > 0; })()`);
          await click(`${P(1)} [data-act="copy-0"]`);
          const copied = await until(`window.__copied === ${JSON.stringify(cmd)} && document.querySelector('${P(1)} [data-act="copy-0"]')?.textContent === '복사함'`, 3_000);
          console.log(`smoke: the command to run is on the card whole=${String(cmdShown) === 'true' && cmd.length > 200 && !cmd.includes('...')} and copied whole=${copied}: ${cmd.length} chars`);
          await run(`document.activeElement?.blur(); true`);
          keyIn('1', true);
          const next = await until(`document.querySelector('${P(1)} .st.cur')?.title === 'Showdown' && /끝내기/.test(document.querySelector('${P(1)} [data-act="call"]')?.textContent ?? '')`, 15_000);
          console.log(`smoke: Call with the recommended option goes on=${next}: ${String(await run(`[...document.querySelectorAll('${P(1)} dd')].map((e) => e.textContent).join(' | ')`))}`);
          await shot('board-2-call');
          // The chatbot: the circle opens its own small window (not the Iris window),
          // today's briefing folded on top and the board's news under it (the live board).
          await click('#fab');
          const chat = await until(`!document.getElementById('chatw').hidden && document.getElementById('iris-main').hidden && !!document.getElementById('brief-line') && [...document.querySelectorAll('#msgs .imboard')].some((r) => r.textContent.includes('Showdown 보고'))`, 5_000);
          console.log(`smoke: the circle opens the chatbot, not the Iris window=${chat}: ${String(await run(`document.getElementById('brief-line').textContent`))}`);
          await shot('board-3-chatbot');
          await click('#cw-brief');
          const brief = await until(`/받은 보고/.test(document.getElementById('msgs').textContent) && /Iris 추천/.test(document.getElementById('msgs').textContent)`, 5_000);
          console.log(`smoke: the briefing unfolds=${brief}: ${String(await run(`[...document.querySelectorAll('#msgs .bf .cs')].map((c) => c.innerText.replace(/\\n+/g, ' / ')).join(' || ')`))}`);
          // The briefing and the chatbot's rows call boards by name, not number (12-24).
          const briefNames = String(await run(`JSON.stringify([[...document.querySelectorAll('#msgs .bfl')].map((a) => a.textContent), [...document.querySelectorAll('#msgs .imboard b')].map((b) => b.textContent)])`));
          console.log(`smoke: the briefing's reports and the chatbot's rows by the boards' names=${briefNames.includes('BOARD 디스크') && !/판 \\d/.test(briefNames)}: ${briefNames}`);
          await shot('board-3b-brief');
          await click('#cw-brief');
          // 12-23 the person ("iris는 중간에 명령을 멈출 방법이 없네"): while Iris answers,
          // ■ 멈춤 is in the chatbot's bottom row; it stops her answer, says so, and goes.
          const noStop = await run(`document.getElementById('cw-stop').hidden`);
          await run(`(() => { const i = document.getElementById('irisin'); i.focus(); i.value = 'SLOW 작은 창에서 멈춤'; return true; })()`);
          keyIn('Enter');
          const stopShown = await until(`!document.getElementById('cw-stop').hidden && document.getElementById('cw-stop').textContent.trim() === '멈춤' && !!document.querySelector('#cw-stop svg.ico-stop')`, 10_000);
          await shot('board-3c-chatbot-stop');
          await click('#cw-stop');
          const stopGone = await until(`document.getElementById('cw-stop').hidden && /멈췄습니다/.test(document.getElementById('msgs').textContent)`, 10_000);
          const irisIdle = !((await core.call('iris.state', {})) as { busy: boolean }).busy;
          console.log(`smoke: while Iris answers the chatbot has ■ 멈춤 (none before)=${noStop === true && stopShown}, it stops her and says so, then goes=${stopGone && irisIdle}`);
          // 12-28 the person ("지금 그 챗봇모양의 iris를 누르면 사진첨부가 안돼. 새 창에서는
          // 되는데"): both boxes to talk to Iris are one code (src/ui/talkbox.ts), so the same
          // steps run on each: what one is missing reads false here.
          interface TalkAt {
            name: string;
            win: string;
            msgs: string;
            input: string;
            plus: string;
            busy: string; // how it shows that Iris is answering
          }
          const CHATBOT: TalkAt = { name: 'the chatbot', win: '#chatw', msgs: '#msgs', input: '#irisin', plus: '#cw-plus', busy: `!document.getElementById('cw-stop').hidden` };
          const WINDOW: TalkAt = { name: 'the Iris window', win: '#iris-main', msgs: '#im-msgs', input: '#im-in', plus: '#im-plus', busy: `document.getElementById('im-send').textContent.includes('멈춤')` };
          // A picture as a person's clipboard or drag brings it, handed to `js` as dt.
          const PNG = `new File([Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mOoibmGFTEMLQkA6q9rgb2x7X8AAAAASUVORK5CYII='), (c) => c.charCodeAt(0))], 'shot.png', { type: 'image/png' })`;
          const holding = (file: string, js: string): Promise<unknown> => run(`(() => { const dt = new DataTransfer(); dt.items.add(${file}); ${js} })()`);
          const picturesOn = async (b: TalkAt, other: TalkAt, press: () => unknown, picture: string): Promise<void> => {
            const pasteOn = (at: TalkAt, file = PNG): Promise<unknown> => holding(file, `return document.querySelector('${at.input}').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));`);
            const count = (at: TalkAt): string => `document.querySelectorAll('${at.win} .imthumb').length`;
            const caret = `document.activeElement === document.querySelector('${b.input}')`;
            const away = (): Promise<unknown> => run(`document.activeElement?.blur(); true`);
            const type = (text: string): Promise<unknown> => run(`(() => { const i = document.querySelector('${b.input}'); i.focus(); i.value = ${JSON.stringify(text)}; return true; })()`);
            type Said = { me: boolean; text?: string; images?: number };
            const irisNow = async (): Promise<{ busy: boolean; last: Said | undefined }> => {
              const s = (await core.call('iris.state', {})) as { busy: boolean; log: Said[] };
              return { busy: s.busy, last: s.log.filter((l) => l.me).at(-1) };
            };
            const idle = async (): Promise<void> => {
              for (let i = 0; i < 40 && (await irisNow()).busy; i++) await wait(250);
              await until(`!(${b.busy})`, 5_000);
            };
            // Pasted: shown, on this box alone. ✕ takes it off and the caret is in the box, so a
            // digit typed next is a letter (on the page it presses a card's button).
            await pasteOn(b);
            const pasted = await until(`${count(b)} === 1 && ${count(other)} === 0 && [...document.querySelectorAll('${b.win} .imthumb img')].every((i) => i.complete && i.naturalWidth === 8)`, 3_000);
            await away();
            await run(`document.querySelector('${b.win} .imthumb .x')?.click(); true`);
            const off = await until(`${count(b)} === 0 && ${caret}`, 2_000);
            if (off) keyIn('1', true);
            const letter = off && (await until(`document.querySelector('${b.input}').value === '1'`, 2_000));
            await type('');
            // Dropped on the conversation, not on the box itself.
            await away();
            const taken = await holding(PNG, `const at = document.querySelector('${b.msgs}'); return ['dragover', 'drop'].every((t) => !at.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true })));`);
            const dropped = taken === true && (await until(`${count(b)} === 1 && ${caret}`, 3_000));
            // ＋ asks for files (the system's own panel is stood in for).
            const asked = await holding(PNG, `const f = document.querySelector('${b.win} input[type="file"]'); if (!f) return false; let n = 0; f.click = () => { n++; }; document.querySelector('${b.plus}')?.click(); delete f.click; f.files = dt.files; f.dispatchEvent(new Event('change')); return n === 1;`);
            const picked = asked === true && (await until(`${count(b)} === 2`, 3_000));
            await type('사진 두 장');
            await shot(picture);
            // What is no picture is refused, in words.
            await pasteOn(b, `new File(['a'], '${b.input.slice(1)}.txt', { type: 'text/plain' })`);
            const refused = await until(`document.getElementById('toasts').textContent.includes('${b.input.slice(1)}.txt: 붙일 수 있는 것은') && ${count(b)} === 2`, 3_000);
            console.log(`smoke: ${b.name} takes pictures, pasted=${pasted}, dropped on it=${dropped} and picked with ＋=${picked}; ✕ takes one off with the caret in the box=${off && letter}; a file that is no picture is refused=${refused}`);
            // While she answers, the words and the pictures wait on the box, then go. A picture on
            // the other box is not theirs to take.
            await pasteOn(other);
            await until(`${count(other)} === 1`, 3_000);
            await core.call('iris.send', { text: 'SLOW 사진이 기다림' });
            await until(b.busy, 5_000);
            keyIn('Enter');
            await wait(400);
            const waits = (await run(`document.querySelector('${b.input}').value === '사진 두 장' && ${count(b)} === 2`)) === true && (await irisNow()).last?.text === 'SLOW 사진이 기다림';
            await core.call('iris.stop', {});
            await idle();
            // Said from further up the conversation, it comes into view.
            await run(`document.querySelector('${b.msgs}').scrollTop = 0; true`);
            await wait(100);
            await press();
            const inView = `(() => { const m = document.querySelector('${b.msgs}').getBoundingClientRect(); const e = [...document.querySelectorAll('${b.msgs} .imme')].find((x) => x.querySelector('.imsub')?.textContent === '사진 2장')?.getBoundingClientRect(); return !!e && e.top >= m.top - 1 && e.bottom <= m.bottom + 1; })()`;
            const shown = await until(`${count(b)} === 0 && document.querySelector('${b.input}').value === '' && ${inView}`, 5_000);
            await idle();
            const went = (await irisNow()).last;
            const kept = Number(await run(count(other)));
            console.log(`smoke: on ${b.name} words and pictures wait while Iris answers=${waits}, then go together=${shown && went?.text === '사진 두 장' && went.images === 2}, and the other box keeps its own picture=${kept === 1}: ${JSON.stringify([went?.text, went?.images, kept])}`);
            await run(`document.querySelector('${other.win} .imthumb .x')?.click(); true`);
            // A picture goes without words too.
            await type('');
            await pasteOn(b);
            await until(`${count(b)} === 1`, 3_000);
            await press();
            await until(`${count(b)} === 0`, 5_000);
            await idle();
            const alone = (await irisNow()).last;
            const noBubble = await run(`(() => { const e = [...document.querySelectorAll('${b.msgs} .imme')].at(-1); return e?.textContent === '사진 1장' && !e.querySelector('.imbub'); })()`);
            console.log(`smoke: on ${b.name} a picture goes without words=${alone?.text === '' && alone.images === 1}, with no empty bubble=${noBubble === true}`);
          };
          await picturesOn(CHATBOT, WINDOW, () => keyIn('Enter'), 'board-3d-chatbot-pictures');
          // Moved by its head and sized by its corner, with the mouse.
          const c0 = await boxOf('#chatw');
          await drag(c0.x + 70, c0.y + 18, -240, -60);
          const c1 = await boxOf('#chatw');
          await drag(c1.x + c1.w - 5, c1.y + c1.h - 5, 90, 50);
          const c2 = await boxOf('#chatw');
          console.log(`smoke: the chatbot moves by its head=${c1.x < c0.x && c1.y < c0.y} and sizes by its corner=${c2.w > c1.w && c2.h > c1.h}: ${JSON.stringify([c0, c1, c2])}`);
          await click('#cw-big');
          const big = await until(`document.getElementById('chatw').classList.contains('wbig') && getComputedStyle(document.getElementById('fab')).display === 'none'`, 3_000);
          console.log(`smoke: 키우기 = a big window, the circle steps aside=${big}`);
          await click('#cw-small');
          await click('#cw-close');
          // '＋ 새 작업' with a card open: the Iris window over the cards, moved by its head; ✕ closes it.
          await click('#newhand');
          const over = await until(`!document.getElementById('iris-main').hidden && document.getElementById('iris-main').classList.contains('float') && !document.getElementById('board-main').hidden && document.activeElement?.id === 'im-in'`, 5_000);
          console.log(`smoke: 새 작업 opens the Iris window over the cards=${over}`);
          await shot('board-3c-new-task');
          await picturesOn(WINDOW, CHATBOT, () => click('#im-send'), 'board-3d-window-pictures');
          const f0 = await boxOf('#iris-main');
          await drag(f0.x + 44, f0.y + 22, 180, 40);
          const f1 = await boxOf('#iris-main');
          console.log(`smoke: that window moves by its head=${f1.x > f0.x && f1.y > f0.y}: ${JSON.stringify([f0, f1])}`);
          await click('#im-close');
          const gone = await until(`document.getElementById('iris-main').hidden && !document.getElementById('board-main').hidden`, 3_000);
          console.log(`smoke: ✕ closes it, the cards stay=${gone}`);
          // A new task opens a second card beside the first; its approval comes on its card.
          await run(`(() => { const i = document.getElementById('hn-in'); i.value = 'TOUCH'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })()`);
          const two = await until(`document.querySelectorAll('#board-main > .colx').length === 2 && !!document.querySelector('${P(2)} .imask button[id^="bd2-allow-"]')`, 15_000);
          console.log(`smoke: a second card beside the first, its approval on it=${two}`);
          await shot('board-4-two-cards');
          // A board the person opened is named by its own session (12-24). A press on
          // the name changes nothing (J-121); told in words, Iris renames it, and its
          // card, its approval and Iris's row for it say the new name in place.
          const named2 = await until(`document.querySelector('${P(2)} .dh .title')?.textContent === 'TOUCH'`, 15_000);
          await click(`${P(2)} .dh .title`);
          await wait(300);
          const noBox = String(await run(`!document.querySelector('${P(2)} .dh input') && document.querySelector('${P(2)} .dh .title')?.title === '판 번호 2'`)) === 'true';
          // The longest name (20 Korean letters, the widest), so the narrow cards below are seen with it.
          await core.call('iris.send', { text: 'RENAME 2 스무 글자 꽉 채운 이름입니다요 네요' });
          const renamed = await until(`document.querySelector('${P(2)} .dh .title')?.textContent === '스무 글자 꽉 채운 이름입니다요 네요' && document.querySelector('${P(2)} .dh .desc')?.textContent === 'TOUCH' && /^'스무 글자 꽉 채운 이름입니다요 네요' 판이 허락을 구합니다/.test(document.querySelector('${P(2)} .imaskt')?.textContent ?? '')`, 15_000);
          await shot('board-4n-renamed');
          // Iris's row for it, in the chatbot (drawn while it shows), changed in place.
          await click('#fab');
          const irisRow2 = await until(`!document.getElementById('chatw').hidden && document.querySelector('#msgs .imboard[data-board="2"] b')?.textContent === '스무 글자 꽉 채운 이름입니다요 네요'`, 5_000);
          await click('#cw-close');
          console.log(`smoke: a board the person opened named by its session; a press on the name opens nothing, and renamed by Iris its card, its approval and Iris's row change in place=${named2 && noBox && renamed && irisRow2}: ${named2} ${noBox} ${renamed} ${irisRow2}`);
          // Cards side by side in the narrowest window (900) keep a width a card reads well
          // at (480, its head still wide) and the cards scroll sideways (12-22 user: "옆으로도
          // 스크롤이 되야할 거 같긴한대"). A card made narrower by hand (a column's least by
          // its edge, 320) shapes itself (12-21 user, three boards: "이렇게 최적화 안되는게
          // 좀 보기싫긴하네"):
          // the title keeps the whole line with the importance and the buttons under it,
          // the importance is its name only, the model chip stays one line, and the
          // stages are the one now by name and the others short, none cut (a stage is
          // cut when its text, measured on a copy, is wider than its box less the
          // arrow's notches or its padding: the text sits in the middle, so it spills
          // out on both sides). Narrower
          // still (a card forced to 230), the stages go and the stage now stays as a
          // word by the state.
          const headOf = `((id) => { const p = document.querySelector('#board-main .pane[data-id="' + id + '"]'); const t = p.querySelector('.dh .title'); const dh = p.querySelector('.dh'); const hb = p.querySelector('.hbtn'); const who = p.querySelector('.dh > .who'); const st = [...p.querySelectorAll('.steps .st')]; const word = p.querySelector('.stw'); const R = (e) => e.getBoundingClientRect(); const tr = R(t); const hr = R(hb); const wr = R(who); const dr = R(dh); return { w: Math.round(R(p).width), titleLines: Math.round(tr.height / parseFloat(getComputedStyle(t).lineHeight)), under: hr.top >= tr.bottom - 1, overlap: tr.right > hr.left + 0.5, whoUnder: wr.top >= Math.max(tr.bottom, hr.bottom) - 1, whoWide: wr.width >= dr.width - 1, shown: [...hb.children].filter((e) => getComputedStyle(e).display !== 'none').map((e) => e.dataset.act).join(','), chipH: Math.round(p.querySelector('.mchip').getBoundingClientRect().height), rank: p.querySelector('.rank').innerText, cut: st.filter((s, i) => { const c = s.cloneNode(true); c.style.cssText = 'position:absolute;visibility:hidden;width:auto;flex:none;left:0;top:0'; s.parentElement.append(c); const cs = getComputedStyle(c); const pl = parseFloat(cs.paddingLeft); const pr = parseFloat(cs.paddingRight); const need = c.getBoundingClientRect().width - pl - pr; c.remove(); return need > s.clientWidth - Math.max(pl, i ? 8 : 0) - Math.max(pr, 8) + 0.5; }).map((s) => s.title), now: p.querySelector('.steps .st.cur')?.title ?? null, stages: getComputedStyle(p.querySelector('.steps')).display !== 'none', word: word && getComputedStyle(word).display !== 'none' ? word.innerText : null }; })`;
          const wideHead = JSON.parse(String(await run(`JSON.stringify([1, 2].map(${headOf}))`))) as { chipH: number }[];
          const size = win?.getContentSize() ?? [1280, 820];
          win?.setContentSize(900, size[1]);
          const keepsRead = await until(`[1, 2].every((id) => document.querySelector('#board-main .pane[data-id="' + id + '"]').getBoundingClientRect().width >= 479) && document.getElementById('board-main').scrollWidth > document.getElementById('board-main').clientWidth + 10`, 3_000);
          console.log(`smoke: in the narrowest window the cards keep 480 and scroll sideways=${keepsRead}`);
          await run(`[1, 2].forEach((id) => { document.querySelector('#board-main .pane[data-id="' + id + '"]').style.width = '320px'; }); true`);
          await run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
          const narrow = JSON.parse(String(await run(`JSON.stringify([1, 2].map(${headOf}))`))) as { w: number; titleLines: number; under: boolean; overlap: boolean; whoUnder: boolean; whoWide: boolean; shown: string; chipH: number; rank: string; cut: string[]; stages: boolean }[];
          // The buttons stay on the title line (12-23 user: "디자인적으로 별론데"): below 400
          // 기록 and 터미널 fold into ⋯; the line of what the board is goes under both.
          const inMore = (s: string): boolean => s.split(',').includes('menu') && !s.split(',').some((a) => a === 'log' || a === 'term') && s.endsWith('close');
          const shaped = narrow.every((h, i) => h.w < 340 && !h.under && !h.overlap && h.whoUnder && h.whoWide && h.titleLines <= 2 && inMore(h.shown) && h.chipH === wideHead[i]!.chipH && !h.rank.includes(' · ') && !h.cut.length && h.stages);
          console.log(`smoke: a narrow card keeps its head in shape (the buttons on the title line, 기록 and 터미널 folded into ⋯, the title in two lines at most, the line of the board under both as wide as the card, importance by name, model chip one line, stages by the one now and none cut)=${shaped}: ${JSON.stringify({ wide: wideHead, narrow })}`);
          await shot('board-4b-narrow');
          // ⋯ opens under itself; its 기록 row opens and closes the record as the button does; Escape closes it.
          // A card drawn anew (a press on 기록) loses the width put on it here by hand, so it is put back before each ⋯.
          const narrowAgain = (): Promise<unknown> => run(`[1, 2].forEach((id) => { document.querySelector('#board-main .pane[data-id="' + id + '"]').style.width = '320px'; }); new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))`);
          await narrowAgain();
          await click(`${P(1)} [data-act="menu"]`);
          const menuRows = await until(`[...document.querySelectorAll('.cmenu .mitem')].map((e) => e.textContent).join() === '기록,터미널'`, 3_000);
          await shot('board-4c-narrow-more');
          await click('.cmenu .mitem');
          const recOpen = await until(`!document.querySelector('.cmenu') && !document.getElementById('bd-term').hidden`, 5_000);
          await narrowAgain();
          await click(`${P(1)} [data-act="menu"]`);
          const recOn = await until(`!!document.querySelector('.cmenu .mitem.on')`, 3_000);
          await click('.cmenu .mitem');
          const recShut = await until(`!document.querySelector('.cmenu') && document.getElementById('bd-term').hidden`, 5_000);
          await narrowAgain();
          await click(`${P(1)} [data-act="menu"]`);
          await until(`!!document.querySelector('.cmenu')`, 3_000);
          keyIn('Escape');
          const escShut = await until(`!document.querySelector('.cmenu')`, 3_000);
          console.log(`smoke: in a narrow card ⋯ holds 기록 and 터미널, its 기록 opens and closes the record as the button does, Escape closes it=${menuRows && recOpen && recOn && recShut && escShut}: ${JSON.stringify({ menuRows, recOpen, recOn, recShut, escShut })}`);
          // Between 400 and 480 the title line keeps 기록 and 터미널 themselves.
          await run(`[1, 2].forEach((id) => { document.querySelector('#board-main .pane[data-id="' + id + '"]').style.width = '440px'; }); true`);
          await run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
          const mid = JSON.parse(String(await run(`JSON.stringify([1, 2].map(${headOf}))`))) as { w: number; under: boolean; overlap: boolean; whoUnder: boolean; shown: string }[];
          const midOk = mid.every((h) => h.w >= 430 && h.w < 460 && !h.under && !h.overlap && h.whoUnder && h.shown.split(',').includes('log') && h.shown.split(',').includes('term') && !h.shown.split(',').includes('menu'));
          console.log(`smoke: a card between 400 and 480 keeps 기록 and 터미널 on the title line=${midOk}: ${JSON.stringify(mid)}`);
          await run(`[1, 2].forEach((id) => { document.querySelector('#board-main .pane[data-id="' + id + '"]').style.width = '320px'; }); true`);
          // A small card follows its column too (줄이기, 12-22 user: "반응형으로 움직여야"):
          // its column of small cards narrows (320), the bar stays one line, drops 펼치기
          // and cuts the title short.
          await run(`document.querySelector('${P(2)}').style.width = ''; true`);
          await click(`${P(2)} [data-act="min"]`);
          const minNarrow = await until(`(() => { const p = document.querySelector('${P(2)}'); const r = p.getBoundingClientRect(); return p.classList.contains('mini') && r.width < 340 && r.height < 60 && getComputedStyle(p.querySelector('.mstrip .mgo')).display === 'none'; })()`, 3_000);
          console.log(`smoke: narrow, a small card's bar follows its column, one line, without 펼치기=${minNarrow}`);
          await shot('board-4d-narrow-small');
          await click(`${P(2)} .mstrip`);
          await until(`!document.querySelector('${P(2)}').classList.contains('mini')`, 3_000);
          await run(`document.querySelector('${P(1)}').style.width = '230px'`);
          await run('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
          const tiny = JSON.parse(String(await run(`JSON.stringify(${headOf}(1))`))) as { stages: boolean; word: string | null; now: string | null };
          const stageNow = String(await run(`document.querySelector('${P(1)} .steps .st.cur')?.title ?? ''`));
          console.log(`smoke: narrower still, the stages go and the stage now stays as a word by the state=${!tiny.stages && !!tiny.word && tiny.word === stageNow}: ${JSON.stringify({ tiny, stageNow })}`);
          await shot('board-4c-tiny');
          await run(`[1, 2].forEach((id) => { document.querySelector('#board-main .pane[data-id="' + id + '"]').style.width = ''; }); true`);
          win?.setContentSize(size[0]!, size[1]!);
          await until(`document.querySelector('${P(1)}').getBoundingClientRect().width > 400`, 3_000);
          await run(`document.querySelector('${P(2)} button[id^="bd2-allow-"]').click()`);
          const ran = await until(`/done/.test(document.querySelector('${P(2)}')?.textContent ?? '') && !document.querySelector('${P(2)} .imask')`, 15_000);
          console.log(`smoke: allowed and answered=${ran}`);
          // Typing in a card while the screen is drawn again (12-21 user: "자꾸 초점이
          // 벗어나서 채팅을 칠 수가 없는데"): a real click into card 1's box (card 2 is
          // the chosen one, so the click also chooses card 1), real keys with i and n
          // in them (the page's own keys), and both boards' events between the keys.
          // The box, the card and the list row stay the same elements, the box keeps
          // the focus and every key, and the chatbot does not open.
          await until(`!!document.querySelector('${P(1)} .free') && !!document.querySelector('${P(2)} .free')`, 10_000);
          await run(`(() => { window.__f1 = document.querySelector('${P(1)} .free'); window.__p1 = document.querySelector('${P(1)}'); window.__li1 = document.getElementById('board-1'); return true; })()`);
          const fb = await boxOf(`${P(1)} .free`);
          win?.webContents.sendInputEvent({ type: 'mouseDown', x: fb.x + 24, y: fb.y + Math.round(fb.h / 2), button: 'left', clickCount: 1 });
          win?.webContents.sendInputEvent({ type: 'mouseUp', x: fb.x + 24, y: fb.y + Math.round(fb.h / 2), button: 'left', clickCount: 1 });
          await wait(200);
          const typed = 'raise라이즈in';
          for (const ch of typed) {
            const ascii = /^[a-z]$/.test(ch);
            if (ascii) win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch });
            win?.webContents.sendInputEvent({ type: 'char', keyCode: ch });
            if (ascii) win?.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch });
            win?.webContents.send('royal:event', 'board.changed', { id: 2 });
            win?.webContents.send('royal:event', 'board.changed', { id: 1 });
            await wait(80);
          }
          await wait(400);
          const keptTyping = await run(`(() => { const f = document.querySelector('${P(1)} .free'); return f === window.__f1 && document.activeElement === f && f.value === ${JSON.stringify(typed)} && document.querySelector('${P(1)}') === window.__p1 && document.getElementById('board-1') === window.__li1 && document.getElementById('chatw').hidden && document.querySelector('${P(1)}').classList.contains('focus'); })()`);
          console.log(`smoke: typing in a card while both boards' events draw the screen again keeps the box, the focus and every key=${String(keptTyping)}: ${String(await run(`JSON.stringify({ value: document.querySelector('${P(1)} .free')?.value, active: document.activeElement?.className || document.activeElement?.tagName, sameBox: document.querySelector('${P(1)} .free') === window.__f1, chatbot: !document.getElementById('chatw').hidden })`))}`);
          await run(`(() => { const f = document.querySelector('${P(1)} .free'); f.value = ''; f.dispatchEvent(new Event('input')); f.blur(); return true; })()`);
          const raise = async (text: string): Promise<void> => {
            await until(`!!document.querySelector('${P(2)} .free') && !document.querySelector('${P(2)} [data-act="raise"]')?.disabled`, 10_000);
            await run(`(() => { const i = document.querySelector('${P(2)} .free'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); document.querySelector('${P(2)} [data-act="raise"]').click(); })()`);
          };
          // The card's box takes pictures like the Iris window's (12-21 user): pasted, shown small,
          // ✕ takes one off; they go with the Raise and the board's record says how many.
          await until(`!!document.querySelector('${P(2)} textarea.free')`, 10_000);
          const pics2 = `document.querySelectorAll('${P(2)} .imthumb').length`;
          const caret2 = `document.activeElement === document.querySelector('${P(2)} .free')`;
          await holding(PNG, `return document.querySelector('${P(2)} .free').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));`);
          const pic1 = await until(`${pics2} === 1`, 3_000);
          // ✕ and a drop leave the caret in the box: on the page, a digit typed next would
          // press one of the card's buttons (12-28, as in Iris's boxes above).
          await run(`document.activeElement?.blur(); document.querySelector('${P(2)} .imthumb .x').click()`);
          const pic0 = await until(`${pics2} === 0 && ${caret2}`, 3_000);
          await run(`document.activeElement?.blur(); true`);
          await holding(PNG, `return document.querySelector('${P(2)} .opt').dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));`);
          const picDropped = await until(`${pics2} === 1 && ${caret2}`, 3_000);
          await raise('ASK');
          const question = await until(`!!document.querySelector('${P(2)} .imopt')`, 15_000);
          console.log(`smoke: a question on the card=${question}`);
          const picSaid = await until(`/Raise: ASK · 사진 1장/.test(document.querySelector('${P(2)} .prompt.raised')?.textContent ?? '') && !document.querySelector('${P(2)} .imthumb')`, 5_000);
          console.log(`smoke: the card's box takes a picture (pasted, shown, ✕ takes it off)=${pic1 && pic0}, one dropped on it too, the caret in the box=${picDropped}, it goes with the Raise and the record says so=${picSaid}`);
          await shot('board-5-question');
          // 줄이기 (12-22 user, a trial): a question on a small card makes its strip 내 차례
          // in the blue of 사람 차례; it opens only when pressed.
          await click(`${P(2)} [data-act="min"]`);
          const minAsk = await until(`(() => { const p = document.querySelector('${P(2)}'); return p.classList.contains('mini') && p.dataset.min === 'ask' && /내 차례/.test(p.querySelector('.mstrip').textContent) && getComputedStyle(p.querySelector('.mstrip')).display === 'flex'; })()`, 3_000);
          await shot('board-5b-small-question');
          await click(`${P(2)} .mstrip`);
          await until(`!document.querySelector('${P(2)}').classList.contains('mini')`, 3_000);
          await run(`(() => { [...document.querySelectorAll('${P(2)} .imopt')].find((b) => b.textContent.startsWith('Blue')).click(); [...document.querySelectorAll('${P(2)} button')].find((b) => b.textContent === '답하기').click(); })()`);
          const answered = await until(`/Blue/.test(document.querySelector('${P(2)}')?.textContent ?? '') && !document.querySelector('${P(2)} .imask')`, 15_000);
          console.log(`smoke: the answer came back=${answered}`);
          // Enter in the own-words box sends what is in it as a Raise, never as a Call (12-22 user).
          await until(`!!document.querySelector('${P(2)} .free') && !document.querySelector('${P(2)} [data-act="raise"]')?.disabled`, 10_000);
          await run(`(() => { const i = document.querySelector('${P(2)} .free'); i.value = 'SLOW'; i.dispatchEvent(new Event('input')); i.focus(); return true; })()`);
          keyIn('Enter');
          const byEnter = await until(`/Raise: SLOW/.test(document.querySelector('${P(2)} .prompt.raised')?.textContent ?? '')`, 10_000);
          console.log(`smoke: Enter in the own-words box sends its words as a Raise=${byEnter}`);
          // A long think shows itself on the card: what the session says it is doing, and the seconds.
          const thinking = await until(`/생각 중 · \\d+초/.test(document.querySelector('${P(2)} .imwork')?.textContent ?? '')`, 10_000);
          console.log(`smoke: a quiet think shows its seconds=${thinking}: ${String(await run(`document.querySelector('${P(2)} .imwork')?.textContent ?? ''`))}`);
          await shot('board-6-thinking');
          // Pictures on the buttons (J-94, 12-22 user: "터미널 로그인 소리 이런거 전부 아이콘으로
          // 바꿀까? 멈춤 이런것도 어때?"): 터미널 · 소리 · 알림 on the top line and 터미널 ·
          // 줄이기 · ✕ on the card are pictures without words, named in aria-label and the
          // title's first line. A top one is as high as 로그인 beside it; a card's is at
          // least 24 by 24 and as high as 멈춤, which keeps its word after a ■; ✕ stands
          // apart from 줄이기. Dark screen and light.
          type Pics = { top: boolean; topSize: boolean; topNums: string; card: boolean; cardSize: boolean; cardBoxed: boolean; cardNums: string; stop: boolean; rec: boolean; apart: number; strip: boolean };
          const readPics = async (): Promise<Pics> =>
            JSON.parse(
              String(
                await run(`JSON.stringify((() => {
                  const q = (s) => document.querySelector(s);
                  const r = (e) => e.getBoundingClientRect();
                  const pic = (e, name) => !!e && !!e.querySelector('svg.ico') && e.getAttribute('aria-label') === name && e.title.split('\\n')[0] === name && e.textContent.replace(/[0-9]/g, '').trim() === '';
                  const head = (a) => q('${P(2)} [data-act="' + a + '"]');
                  const login = r(q('#loginbtn'));
                  const tops = ['termbtn', 'soundbtn', 'bellbtn'].map((id) => r(q('#' + id)));
                  const cards = ['term', 'min', 'close'].map((a) => r(head(a)));
                  const stop = head('stop');
                  const sh = stop ? r(stop).height : -1;
                  const n = (v) => Math.round(v * 10) / 10;
                  return {
                    top: pic(q('#termbtn'), '터미널') && pic(q('#soundbtn'), '소리') && pic(q('#bellbtn'), '알림'),
                    topSize: tops.every((b) => Math.abs(b.height - login.height) <= 0.5 && b.width >= 30),
                    topNums: '로그인 ' + n(login.height) + ', ' + tops.map((b) => n(b.width) + '×' + n(b.height)).join(' '),
                    card: pic(head('term'), '터미널') && pic(head('min'), '줄이기') && pic(head('close'), '카드 닫기'),
                    cardSize: cards.every((b) => b.width >= 28 && b.height >= 26 && Math.abs(b.height - sh) <= 0.5),
                    cardBoxed: ['log', 'term', 'min', 'close', 'stop'].every((a) => { const c = getComputedStyle(head(a)); return c.borderTopStyle === 'solid' && c.borderTopColor !== 'rgba(0, 0, 0, 0)' && c.borderTopColor !== c.backgroundColor; }),
                    cardNums: cards.map((b) => n(b.width) + '×' + n(b.height)).join(' ') + ', 멈춤 ' + n(sh),
                    stop: !!stop && !!stop.querySelector('svg.ico-stop') && stop.textContent.trim() === '멈춤',
                    rec: !!head('log') && head('log').textContent.trim() === '기록' && !head('log').querySelector('svg') && head('log').title.split('\\n')[0] === '기록',
                    apart: Math.round(r(head('close')).left - r(head('min')).right),
                    strip: !!q('${P(2)} .mstrip .mgo svg.ico-expand'),
                  };
                })())`),
              ),
            ) as Pics;
          nativeTheme.themeSource = 'dark';
          await until(`matchMedia('(prefers-color-scheme: dark)').matches`, 3_000);
          await wait(300);
          const pics = await readPics();
          await shot('board-icons-dark');
          nativeTheme.themeSource = 'light';
          await until(`!matchMedia('(prefers-color-scheme: dark)').matches`, 3_000);
          await wait(300);
          const picsLight = await readPics();
          await shot('board-icons-light');
          nativeTheme.themeSource = 'system';
          console.log(`smoke: the top line's 터미널 · 소리 · 알림 are pictures named in title and aria-label, without words=${pics.top && picsLight.top}, as high as 로그인 beside them=${pics.topSize} (${pics.topNums}), the card's 터미널 · 줄이기 · ✕ too=${pics.card}, at least 28 by 26 and as high as 멈춤=${pics.cardSize} (${pics.cardNums}), each in a box of its own=${pics.cardBoxed && picsLight.cardBoxed}, 멈춤 keeps its word after a ■=${pics.stop}, 기록 a word=${pics.rec}, ✕ apart from 줄이기=${pics.apart >= 8} (${pics.apart}px), the small card's 펼치기 a box=${pics.strip}`);
          // The card's model menu while its session answers: the level is kept at the
          // press, the menu closes, and a note says the answer under way goes on as it is.
          await click(`${P(2)} .mchip`);
          await until(`!!document.getElementById('model-pick')`, 3_000);
          await run(`[...document.querySelectorAll('#model-pick .mradio')].find((r) => !r.classList.contains('on'))?.click()`);
          const busyNote = await until(`!document.getElementById('model-pick') && [...document.querySelectorAll('.toast')].some((t) => /다음 답부터 바뀝니다/.test(t.textContent))`, 5_000);
          console.log(`smoke: an effort level picked while the board answers closes the menu and says the answer goes on=${busyNote}: ${String(await run(`[...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | ')`))} / chip ${String(await run(`document.querySelector('${P(2)} .mchip')?.textContent`))}`);
          await run(`document.querySelectorAll('.toast').forEach((t) => t.remove())`);
          // A working card made small (줄이기, 12-22 user, a trial): it keeps its place as a
          // bar one line high that says it works; its column, small cards only, narrows to
          // 320 ("딱 이 가로길이정도로 … 좀 더 줄어도 상관없고"). When the board waits for the
          // person (here: the answer stopped), the bar says 내 차례 in amber and stays small
          // until pressed; the layout keeps it small.
          const box2 = `JSON.stringify((() => { const r = document.querySelector('${P(2)}').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })())`;
          const [w0, h0] = JSON.parse(String(await run(box2))) as number[];
          await click(`${P(2)} [data-act="min"]`);
          const minBusy = await until(`(() => { const p = document.querySelector('${P(2)}'); const r = p.getBoundingClientRect(); return p.classList.contains('mini') && p.dataset.min === 'busy' && /처리 중/.test(p.querySelector('.mstrip').textContent) && getComputedStyle(p.querySelector('.cs.head')).display === 'none' && getComputedStyle(p.querySelector('.mstrip')).writingMode === 'horizontal-tb' && r.height < 60 && Math.abs(r.width - Math.min(${w0}, 320)) <= 1; })()`, 3_000);
          const [w1, h1] = JSON.parse(String(await run(box2))) as number[];
          await shot('board-6b-small-busy');
          await core.call('boards.stop', { id: 2 });
          const minTurn = await until(`(() => { const p = document.querySelector('${P(2)}'); return p.classList.contains('mini') && p.dataset.min === 'turn' && /내 차례/.test(p.querySelector('.mstrip').textContent); })()`, 10_000);
          const minSaved = (JSON.parse(String(await run(`localStorage.getItem('royal.boards.layout') || '{}'`))) ?? {}) as { mini?: unknown };
          await shot('board-6c-small-turn');
          await click(`${P(2)} .mstrip`);
          const minOpen = await until(`(() => { const p = document.querySelector('${P(2)}'); return !p.classList.contains('mini') && getComputedStyle(p.querySelector('.cs.head')).display !== 'none'; })()`, 3_000);
          console.log(`smoke: 줄이기 makes a working card a bar one line high that says it works, its column of small cards narrowed to 320=${minBusy} (${w0}×${h0} → ${w1}×${h1}px), a question makes the bar 내 차례 in blue=${minAsk}, the end of the work 내 차례 in amber without opening it=${minTurn}, the layout keeps it=${Array.isArray(minSaved.mini) && minSaved.mini.includes(2)}, pressed it opens again=${minOpen}`);
          await click(`${P(2)} [data-act="stop"]`);
          await until(`!document.querySelector('${P(2)} [data-act="stop"]')`, 10_000);
          // 기록 (K-84, was 터미널): what the session did, its tools included, under the cards (not on the card).
          const noTools = await run(`!/touch x/.test(document.querySelector('${P(2)}')?.textContent ?? '')`);
          await click(`${P(2)} [data-act="log"]`);
          const term = await until(`!document.getElementById('bd-term').hidden && /touch x/.test(document.getElementById('bd-term').textContent)`, 5_000);
          console.log(`smoke: tools not on the card=${String(noTools)}, in its 기록=${term}`);
          await shot('board-7-record');
          // A reply comes in hundreds of pieces (12-28 user: "순간적으로 키가 아예 안먹히는
          // 경우가 있네"): what is on the screen stays, a fold the person opened to read too,
          // where it is; only the line being written is drawn again, once a frame at most.
          interface Calm {
            came: boolean;
            kept: boolean;
            fold: boolean;
            still: boolean;
            draws: number;
            cards: number;
          }
          const pieces = async (box: string, send: () => Promise<unknown>, end: string): Promise<Calm> => {
            // At the end of a low window, as one that follows what comes, with the fold the
            // last line of it (those after it out of sight): opened, it pushes the end away.
            await run(`(() => {
              const box = document.querySelector('${box}');
              const f = [...box.querySelectorAll('details')].at(-1);
              for (let n = [...box.children].find((x) => x.contains(f)).nextElementSibling; n; n = n.nextElementSibling) n.style.display = 'none';
              box.style.maxHeight = '140px';
              box.scrollTop = box.scrollHeight;
              return true;
            })()`);
            await wait(100);
            // (The page is at work as the fold is opened, so a timer due meanwhile comes before the fold's toggle event.)
            await run(`new Promise((done) => {
              const open = () => {
                const box = document.querySelector('${box}');
                const f = [...box.querySelectorAll('details')].at(-1);
                const long = document.createElement('div');
                long.style.height = '300px';
                f.append(long);
                f.open = true;
                // (The briefing on top says the time, and that goes on.)
                const w = (window.__pieces = { at: [...box.children].filter((n) => !n.classList.contains('imwork') && !n.classList.contains('bf')), fold: f, top: f.getBoundingClientRect().top, draws: 0, cards: 0 });
                w.seen = new MutationObserver((l) => {
                  for (const m of l) for (const n of m.addedNodes) {
                    if (n.classList?.contains('live')) w.draws++;
                    if (n.classList?.contains('pane')) w.cards++;
                  }
                });
                w.seen.observe(document.body, { childList: true, subtree: true });
                done(true);
              };
              const c = new MessageChannel();
              c.port1.onmessage = open;
              c.port2.postMessage(0);
              for (const t = performance.now(); performance.now() - t < 200; );
            })`);
            await wait(200);
            await send();
            const came = await until(end, 15_000);
            const w = (await run(`(() => { const w = window.__pieces; w.seen.disconnect(); const still = Math.abs(w.fold.getBoundingClientRect().top - w.top) < 2; document.querySelector('${box}').style.maxHeight = ''; for (const n of w.at) n.style.display = ''; return { still, kept: w.at.length > 0 && w.at.every((n) => n.isConnected), fold: w.fold.isConnected && w.fold.open, draws: w.draws, cards: w.cards }; })()`)) as Omit<Calm, 'came'>;
            return { came, ...w };
          };
          const calm = (r: Calm): boolean => r.came && r.kept && r.fold && r.still && r.draws >= 5 && r.draws < 200 && r.cards * 2 < r.draws;
          // The newest stays in view (follow.ts; 12-29 user: "챗봇쪽에 대화 내용이 늘 맨 상단으로
          // 가있어서 불편함"), in both of Iris's windows and in a board's 기록: as the person
          // sends and as the reply comes. It lets go the moment they move up, however
          // little, a button tells what came meanwhile, and a press on it goes back. A box
          // made lower (a picture put on under it, a question of hers) keeps its end too.
          interface Along {
            sent: boolean;
            stays: boolean;
            told: boolean;
            back: boolean;
            along: boolean;
            sized: boolean;
          }
          const goesAlong = async (box: string, send: (text: string) => Promise<unknown>, idle: string, name = ''): Promise<Along> => {
            const B = `document.querySelector('${box}')`;
            const below = `(${B}.scrollHeight - ${B}.clientHeight - ${B}.scrollTop)`;
            const button = `${B}.nextElementSibling.querySelector('.tonew')`;
            // The last reply is written to its n-th piece, and the one under way has come to it.
            const said = (n: number): string => `/\\D${n}번째 조각입니다\\.?\\s*$/.test([...${B}.children].filter((l) => /번째 조각입니다/.test(l.textContent)).at(-1)?.textContent ?? '')`;
            const comes = (n: number): string => `/\\D${n}번째 조각입니다/.test(${B}.querySelector('.live')?.textContent ?? '')`;
            await run(`(${B}.scrollTop = 0, true)`);
            await wait(100);
            await send('PIECES 60');
            const sent = await until(`${said(60)} && ${idle} && ${below} < 2`, 15_000);
            await send('PIECES 700');
            const going = await until(comes(20), 10_000);
            const [x = 0, y = 0] = JSON.parse(String(await run(`(() => { const r = ${B}.getBoundingClientRect(); return JSON.stringify([Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]); })()`))) as number[];
            for (let i = 0; i < 6; i++) {
              win?.webContents.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: 6, canScroll: true });
              await wait(60);
            }
            await wait(300);
            const at = Number(await run(`${B}.scrollTop`));
            const told = await until(`!${button}.hidden`, 3_000);
            if (name) await shot(name);
            await wait(200);
            const stays = Math.abs(Number(await run(`${B}.scrollTop`)) - at) < 2 && Number(await run(below)) > 30;
            await run(`(${button}.click(), true)`);
            const back = await until(`${below} < 2 && ${button}.hidden`, 1_000);
            const along = await until(`${said(700)} && ${idle} && ${below} < 2 && ${button}.hidden`, 15_000);
            await run(`(${B}.style.maxHeight = '120px', true)`);
            const sized = await until(`${B}.clientHeight <= 120 && ${below} < 2`, 1_000);
            await run(`(${B}.style.maxHeight = '', true)`);
            return { sent: sent && going, stays, told, back, along, sized };
          };
          const all = (r: object): boolean => Object.values(r).every((v) => v === true);
          const sayIn = (input: string) => (text: string): Promise<unknown> =>
            run(`(() => { const i = document.querySelector('${input}'); i.focus(); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); return true; })()`);
          let nowSaid = '';
          const inLog = await pieces(
            '#bd-term .tb',
            async () => {
              await core.call('boards.raise', { id: 2, text: 'PIECES 400' });
              // News of the board in the middle of it: the words so far stay whole on the card.
              await wait(400);
              win?.webContents.send('royal:event', 'board.changed', { id: 2 });
              await wait(400);
              nowSaid = String(await run(`document.querySelector('${P(2)} [data-now]')?.textContent ?? ''`));
            },
            `/400번째 조각입니다/.test(document.querySelector('#bd-term .tb')?.textContent ?? '') && !!document.querySelector('${P(2)} .foot [data-act="call"]')`,
          );
          const nowWhole = /조각 시험입니다/.test(nowSaid) && /\D1번째 조각입니다/.test(nowSaid) && /\D\d\d번째 조각입니다/.test(nowSaid);
          console.log(`smoke: while a reply of 400 pieces comes, the lines of 기록 stay, a fold opened to read stays where it is, and neither the line being written nor the card is drawn once a piece=${calm(inLog)} (${JSON.stringify(inLog)}), and news of the board in the middle cuts nothing off the words so far=${nowWhole} (${nowSaid.length})`);
          // (What the person says there is said on the card, so it starts from the end.)
          const logAlong = await goesAlong(
            '#bd-term .tb',
            async (text) => {
              await run(`(document.querySelector('#bd-term .tb').scrollTop = 1e9, true)`);
              await wait(100);
              await core.call('boards.raise', { id: 2, text });
            },
            `!!document.querySelector('${P(2)} .foot [data-act="call"]')`,
          );
          await click(`${P(2)} [data-act="log"]`);
          await click('#newhand');
          await until(`!document.getElementById('iris-main').hidden`, 5_000);
          const inWindow = await pieces('#im-msgs', () => core.call('iris.send', { text: 'PIECES 400' }), `/400번째 조각입니다/.test(document.getElementById('im-msgs').textContent) && document.getElementById('im-send').textContent.includes('보내기')`);
          const windowAlong = await goesAlong('#im-msgs', sayIn('#im-in'), `document.getElementById('im-send').textContent.includes('보내기')`);
          await click('#im-close');
          await click('#fab');
          await until(`!document.getElementById('chatw').hidden`, 5_000);
          const inChatbot = await pieces('#msgs', () => core.call('iris.send', { text: 'PIECES 401' }), `/401번째 조각입니다/.test(document.getElementById('msgs').textContent) && document.getElementById('cw-stop').hidden`);
          const chatAlong = await goesAlong('#msgs', sayIn('#irisin'), `document.getElementById('cw-stop').hidden`, 'iris-7-new-words');
          // The chatbot opens at the newest, left open at its top or not: only 펼치기 goes up to the briefing.
          const chatEnd = `(() => { const m = document.getElementById('msgs'); return m.scrollHeight - m.clientHeight - m.scrollTop < 2; })()`;
          const briefSays = (word: string): string => `document.getElementById('cw-brief').textContent.includes('${word}')`;
          await click('#cw-brief');
          const unfolds = await until(`document.getElementById('msgs').scrollTop === 0 && ${briefSays('접기')}`, 2_000);
          await click('#cw-brief');
          const folds = await until(`${chatEnd} && ${briefSays('펼치기')}`, 2_000);
          await click('#cw-brief');
          await click('#cw-close');
          await wait(100);
          await click('#fab');
          await wait(300);
          const opens = (await run(`${chatEnd} && ${briefSays('펼치기')}`)) === true;
          await click('#cw-close');
          console.log(`smoke: so do the lines of Iris's window=${calm(inWindow)} (${JSON.stringify(inWindow)}), and of the chatbot=${calm(inChatbot)} (${JSON.stringify(inChatbot)})`);
          console.log(`smoke: the newest stays in view in the chatbot=${all(chatAlong)}, in Iris's window=${all(windowAlong)} and in 기록=${all(logAlong)}, let go as the person moves up however little; the chatbot opens at it, and only 펼치기 goes up to the briefing=${unfolds && folds && opens}: ${JSON.stringify([chatAlong, windowAlong, logAlong, { unfolds, folds, opens }])}`);
          // K-84: a shell to type commands in. 터미널 on the top line, then ＋ 셸: the
          // person's login shell in the work folder, with nothing of the app's own
          // environment (this check runs inside an agent session, so CLAUDECODE is
          // set around it). What it prints proves the shell ran the line.
          const typeLine = async (line: string): Promise<void> => {
            for (const ch of line) {
              win?.webContents.sendInputEvent({ type: 'char', keyCode: ch });
              await wait(4);
            }
            keyIn('Enter');
          };
          // A typed command runs once the core sees it in front of its shell
          // (terminal.busy): waited for, not a fixed time (12-24: 0.8 s was at
          // times too short, and the app quit without asking).
          const commandRuns = async (command: string, ms = 10_000): Promise<boolean> => {
            const end = Date.now() + ms;
            while (Date.now() < end) {
              const b = (await core.call('terminal.busy', {})) as { command: string }[];
              if (b.some((x) => x.command === command)) return true;
              await wait(200);
            }
            return false;
          };
          const screenText = `(document.querySelector('.tpane:not([hidden]) .xterm-rows')?.textContent ?? '')`;
          const workTail = `${path.basename(path.dirname(irisWork))}/${path.basename(irisWork)}`;
          if (await run(`document.getElementById('termp').hidden`)) await click('#termbtn');
          await click('#ns-shell');
          const shellUp = await until(`document.querySelector('#ttabs .ttab.on')?.dataset.kind === 'shell' && /셸 · /.test(document.querySelector('#ttabs .ttab.on').textContent) && ${screenText}.trim().length > 0`, 15_000);
          await wait(500);
          await typeLine('echo royal-$((40+2)) "[${CLAUDECODE-none}]" "$PWD"');
          const shellRan = await until(`${screenText}.includes('royal-42 [none] ') && ${screenText}.includes(${JSON.stringify(workTail)})`, 10_000);
          console.log(`smoke: ＋ 셸 opens the login shell in the work folder, a typed line runs, nothing of the app's own environment in it=${shellUp && shellRan}: ${String(await run(`${screenText}.replace(/\\s+/g, ' ').slice(-160)`))}`);
          await shot('terminal-1-shell');
          // The card's 터미널: this board's own shell tab, where its session runs; a
          // second press comes back to it.
          const tabCount = `document.querySelectorAll('#ttabs .ttab').length`;
          const tabs0 = Number(await run(tabCount));
          await click(`${P(2)} [data-act="term"]`);
          const boardShell = await until(`document.querySelector('#ttabs .ttab.on')?.dataset.key === 'board-2' && /스무 글자 꽉 채운 이름입니다요 네요 · 셸/.test(document.querySelector('#ttabs .ttab.on').textContent) && ${screenText}.trim().length > 0`, 15_000);
          await click(`${P(2)} [data-act="term"]`);
          await wait(400);
          const oneTab = Number(await run(tabCount)) === tabs0 + 1 && (await run(`document.querySelector('#ttabs .ttab.on')?.dataset.key === 'board-2'`)) === true;
          console.log(`smoke: the card's 터미널 opens that board's shell tab=${boardShell}, a second press comes back to it, no new tab=${oneTab}`);
          // Closing a shell tab while a command runs asks first; 그대로 두기 keeps
          // it, 닫기 ends the tab and the command.
          await wait(500);
          await typeLine('sleep 31');
          const shRunning = await commandRuns('sleep');
          await click('#ttabs .ttab.on .x');
          const shAsked = await until(`!!document.getElementById('ask') && /sleep/.test(document.getElementById('ask').textContent) && document.getElementById('ask-no').textContent === '그대로 두기' && document.activeElement?.id === 'ask-no'`, 5_000);
          await shot('terminal-2-ask');
          await click('#ask-no');
          await until(`!document.getElementById('ask')`, 3_000);
          const shKept = Number(await run(tabCount)) === tabs0 + 1 && ((await core.call('terminal.busy', {})) as unknown[]).length === 1;
          await click('#ttabs .ttab.on .x');
          await until(`!!document.getElementById('ask')`, 5_000);
          await click('#ask-yes');
          const closed = await until(`![...document.querySelectorAll('#ttabs .ttab')].some((t) => t.dataset.key === 'board-2')`, 5_000);
          await wait(800);
          const leftOver = (() => {
            try {
              return execFileSync('/usr/bin/pgrep', ['-f', '^sleep 31$']).toString().trim();
            } catch {
              return '';
            }
          })();
          const busyAfter = ((await core.call('terminal.busy', {})) as unknown[]).length;
          console.log(`smoke: closing a shell tab with a command in front asks first (그대로 두기 has the keys)=${shRunning && shAsked}, 그대로 두기 keeps the tab and the command=${shKept}, 닫기 ends both=${closed && leftOver === '' && busyAfter === 0}`);
          // K-87: ✕ on the last tab closes the terminal with it. Opened again with no
          // tab, its middle offers what it can open (not an empty box), and ＋ 셸
          // there opens one.
          await click('#ttabs .ttab.on .x');
          const lastClosed = await until(`document.querySelectorAll('#ttabs .ttab').length === 0 && document.getElementById('termp').hidden`, 5_000);
          await click('#termbtn');
          const offered = await until(`!document.getElementById('termp').hidden && !document.getElementById('tempty').hidden && /열린 탭이 없습니다/.test(document.getElementById('tempty').textContent) && (document.querySelector('#tempty #te-shell')?.getClientRects().length ?? 0) > 0 && !!document.querySelector('#tempty #te-claude')`, 5_000);
          await shot('terminal-3-empty');
          await click('#tempty #te-shell');
          const fromEmpty = await until(`document.querySelector('#ttabs .ttab.on')?.dataset.kind === 'shell' && document.getElementById('tempty').hidden && ${screenText}.trim().length > 0`, 15_000);
          await click('#ttabs .ttab.on .x');
          const closedAgain = await until(`document.querySelectorAll('#ttabs .ttab').length === 0 && document.getElementById('termp').hidden`, 5_000);
          console.log(`smoke: ✕ on the last tab closes the terminal with it=${lastClosed && closedAgain}, opened with no tab it offers what it can open=${offered}, ＋ 셸 there opens one=${fromEmpty}`);
          // Dragging the first board from the list onto the lower half of the second card stacks it there.
          await run(`(() => { const dt = new DataTransfer(); const src = document.getElementById('board-1'); src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt })); const p = document.querySelector('${P(2)}'); const r = p.getBoundingClientRect(); const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.bottom - 8 }; p.dispatchEvent(new DragEvent('dragover', at)); p.dispatchEvent(new DragEvent('drop', at)); src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt })); })()`);
          const order = `[...document.querySelectorAll('#board-main > .colx')].map((c) => [...c.querySelectorAll('.pane')].map((p) => p.dataset.id).join('+')).join(' | ')`;
          const stacked = await until(`${order} === '2+1'`, 5_000);
          console.log(`smoke: dragged under another card, stacked there=${stacked}`);
          await shot('board-8-stacked');
          // The own-words boxes' height while the cards are open, to compare after they were
          // drawn small (12-22 user's picture: the box cut to half a line after a card opened).
          const freeHs = `[1, 2].map((id) => Math.round(document.querySelector('#board-main .pane[data-id="' + id + '"] .free')?.getBoundingClientRect().height ?? -1)).join(',')`;
          const freeOpen = String(await run(freeHs));
          // Stacked in a column (줄이기): the top card made small, the card under it comes up;
          // both small, they are two bars one above the other, as wide as the column.
          const top1 = `Math.round(document.querySelector('${P(1)}').getBoundingClientRect().top)`;
          const t0 = Number(await run(top1));
          await click(`${P(2)} [data-act="min"]`);
          const minBar = await until(`(() => { const p = document.querySelector('${P(2)}'); const r = p.getBoundingClientRect(); return p.classList.contains('mini') && r.height < 60 && r.width > 300 && ${top1} < ${t0} - 100; })()`, 3_000);
          await shot('board-8b-small-bar');
          await click(`${P(1)} [data-act="min"]`);
          const minBoth = await until(`[...document.querySelector('${P(2)}').closest('.colx').querySelectorAll('.pane')].every((p) => { const r = p.getBoundingClientRect(); return p.classList.contains('mini') && r.height < 60 && r.width > 300; })`, 3_000);
          await shot('board-8c-small-both');
          // The cards open come back in their places when the window loads again.
          win?.webContents.reload();
          await wait(1500);
          const kept = await until(`!document.getElementById('board-main').hidden && ${order} === '2+1'`, 15_000);
          console.log(`smoke: the cards come back in their places=${kept}`);
          const minBack = await until(`[1, 2].every((id) => document.querySelector('#board-main .pane[data-id="' + id + '"]')?.classList.contains('mini'))`, 3_000);
          console.log(`smoke: in a column the card under a small one comes up=${minBar}, both small are two bars as wide as the column=${minBoth}, small again when the window loads again=${minBack}`);
          await click(`${P(1)} .mstrip`);
          await click(`${P(2)} .mstrip`);
          await until(`!document.querySelector('${P(1)}').classList.contains('mini') && !document.querySelector('${P(2)}').classList.contains('mini')`, 3_000);
          // Drawn small after the reload and opened now: the own-words boxes are as high as before.
          const freeBack = String(await run(freeHs));
          console.log(`smoke: own-words boxes drawn while their cards were small have their whole height when opened=${freeBack === freeOpen && !freeOpen.includes('-1')} (${freeOpen} → ${freeBack}px)`);
          // Closing every card goes back to Iris; the circle stays; Iris's screen has one line per board.
          await click(`${P(1)} [data-act="close"]`);
          await click(`${P(2)} [data-act="close"]`);
          const home = await until(`document.getElementById('board-main').hidden && !document.getElementById('iris-main').hidden && !document.getElementById('iris-main').classList.contains('float') && !document.getElementById('fab').hidden && [...document.querySelectorAll('#im-msgs .imboard')].map((r) => r.dataset.board).join() === '1,2'`, 5_000);
          await shot('iris-5-news');
          console.log(`smoke: closing the card goes back to Iris, the circle stays=${home}`);
          // 최신화 (J-75 ①) on the top line by 터미널; the side panel's 설명 line is gone.
          // A press goes through its steps (AI work is off in this check, so the steps
          // that need it say why) and the button says when it went through.
          const buildNotes = `[...document.querySelectorAll('.toast')].filter((t) => /구성을 마쳤습니다/.test(t.textContent)).length`;
          const notesBefore = Number(await run(buildNotes));
          // The battery leads the buttons on the right, not between them (12-22 user: "제일좌측에 있으면 좋겠어"),
          // then the buttons in words, then the pictures (12-22 user: "배터리 최신화 로그인 터미널 소리 알림 뭐 이런식으로?").
          const byTerm = await until(`!document.getElementById('refreshbtn').hidden && [...document.querySelector('.tright').children].map((e) => e.id).join() === 'weekbat,refreshbtn,loginbtn,termbtn,soundbtn,bellbtn' && !document.getElementById('describe-side')`, 5_000);
          await click('#refreshbtn');
          // When it went through, the date first (12-22 user): '최신화' then '12-22 09:04'.
          const went = await until(`/^최신화\\d{1,2}-\\d{1,2} \\d\\d:\\d\\d$/.test(document.getElementById('refreshbtn').textContent) && document.getElementById('refreshbtn').classList.contains('warn')`, 20_000);
          const rs = (await core.call('refresh.state', {})) as { lastAt: string | null; steps: { step: string; state: string }[] };
          const noBuildNote = Number(await run(buildNotes)) <= notesBefore;
          console.log(`smoke: the battery first, then 최신화 · 로그인 · 터미널 · 소리 · 알림, and no 설명 line=${byTerm}, a press goes through and says when, the AI steps why not=${went && !!rs.lastAt}, its own reading tells no 'SSOT 구성' notice=${noBuildNote}: ${String(await run(`document.getElementById('refreshbtn').textContent`))} · ${rs.steps.map((x) => `${x.step}:${x.state}`).join(' ')}`);
          // The week's usage as a battery by 최신화 (12-22 user): what is left, from the
          // core's own news (a check reads no plan, so the news is made here).
          const weekNews = (percent: number): void => void win?.webContents.send('royal:event', 'usage.state', { percent, resetsAt: '2026-12-26T00:00:00.000Z', at: new Date().toISOString() });
          const batHidden = await until(`document.getElementById('weekbat').hidden`, 1_000);
          weekNews(37);
          const bat = await until(`!document.getElementById('weekbat').hidden && document.getElementById('weekbat').textContent === '63%' && document.getElementById('weekbat').title.startsWith('이번 주 남은 양 63% (쓴 양 37%)') && !document.getElementById('weekbat').classList.contains('low')`, 3_000);
          await shot('refresh-0-battery');
          weekNews(85);
          const low = await until(`document.getElementById('weekbat').textContent === '15%' && document.getElementById('weekbat').classList.contains('low')`, 3_000);
          console.log(`smoke: the week's usage as a battery by 최신화: hidden before a value=${batHidden}, what is left=${bat}, amber under 20%=${low}: ${String(await run(`document.getElementById('weekbat').title.replace(/\\n/g, ' / ')`))}`);
          weekNews(37);
          // While it runs and when it stopped, drawn from the core's own news.
          const running = { running: true, held: false, pressed: true, steps: [{ step: 'fetch', state: 'done' }, { step: 'new', state: 'done' }, { step: 'places', state: 'done' }, { step: 'map', state: 'run' }, { step: 'items', state: 'wait' }], step: 'map', done: 3, total: 16, name: 'gitops', lastAt: rs.lastAt };
          win?.webContents.send('royal:event', 'refresh.progress', running);
          const runLabel = await until(`document.getElementById('refreshbtn').textContent === '지도3/16' && document.getElementById('refreshbtn').classList.contains('run')`, 3_000);
          await click('#refreshbtn');
          const steps = await until(`document.getElementById('refreshlist').classList.contains('show') && document.querySelectorAll('#refreshlist .rrow').length === 5 && !document.getElementById('refresh-pause').disabled`, 3_000);
          console.log(`smoke: while it runs the button says the step and how far, a press opens its steps with 멈춤=${runLabel && steps}`);
          await shot('refresh-1-running');
          const stopped = { ...running, running: false, held: true, steps: running.steps.map((x) => (x.step === 'map' ? { ...x, state: 'paused' } : x)), done: 0, total: 0, name: null };
          win?.webContents.send('royal:event', 'refresh.progress', stopped);
          const stopLabel = await until(`document.getElementById('refreshbtn').textContent === '이어 하기지도' && !document.getElementById('refreshlist').classList.contains('show')`, 3_000);
          console.log(`smoke: a stopped run says 이어 하기 and where, its steps close=${stopLabel}`);
          await shot('refresh-2-stopped');
          // 이어 하기 asks the core to go on; the core's own state answers it (nothing stopped there: a press).
          await click('#refreshbtn');
          const back = await until(`/^최신화\\d{1,2}-\\d{1,2} \\d\\d:\\d\\d$/.test(document.getElementById('refreshbtn').textContent)`, 20_000);
          console.log(`smoke: 이어 하기 goes on and ends as the core says=${back}`);
          // The archive (보관함, 12-22 user): a board dragged from the list on the left onto
          // its line is put away; out again with 꺼내기; 지우기 asks once, then deletes it.
          // A board not ended opens with the Fold box that folds and puts away.
          await core.call('boards.press', { id: 1, button: 'call' });
          await until(`/끝남 1/.test(document.querySelector('#boards-side .gl[data-key="done"]')?.textContent ?? '')`, 5_000);
          await click('#boards-side .gl[data-key="done"]');
          await until(`!!document.getElementById('board-1')`, 3_000);
          // A board row dragged onto a target, as the card drag above: the page's own drag
          // events (a real mouse drag is the system's own loop, which input events do not drive).
          // Says whether the target lit up while the board was over it.
          const dragTo = async (from: string, to: string): Promise<boolean> =>
            (await run(`(() => { const dt = new DataTransfer(); const src = document.querySelector(${JSON.stringify(from)}); src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt })); const t = document.querySelector(${JSON.stringify(to)}); const r = t.getBoundingClientRect(); const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 20, clientY: r.top + r.height / 2 }; t.dispatchEvent(new DragEvent('dragover', at)); const lit = t.classList.contains('dropover'); t.dispatchEvent(new DragEvent('drop', at)); src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt })); return lit; })()`)) === true;
          const shelf = '#boards-side .gl[data-key="archive"]';
          const lit = await dragTo('#board-1', shelf);
          const putAway = await until(`/보관함 1/.test(document.querySelector('${shelf}')?.textContent ?? '') && /끝남 0/.test(document.querySelector('#boards-side .gl[data-key="done"]')?.textContent ?? '')`, 5_000);
          const away = (await core.call('boards.view', { id: 1 })) as { archivedAt: string | null };
          await click(shelf);
          const rowBtns = await until(`[...document.querySelectorAll('#boards-side .li.arc .arcb .x')].map((x) => x.textContent).join() === '꺼내기,지우기'`, 3_000);
          await run(`[...document.querySelectorAll('#boards-side .li.arc .arcb .x')].find((x) => x.textContent === '꺼내기').click(); true`);
          const takenOut = await until(`/보관함 0/.test(document.querySelector('${shelf}')?.textContent ?? '') && /끝남 1/.test(document.querySelector('#boards-side .gl[data-key="done"]')?.textContent ?? '')`, 5_000);
          await dragTo('#board-1', shelf);
          await until(`!!document.querySelector('#boards-side .li.arc')`, 5_000);
          await run(`[...document.querySelectorAll('#boards-side .li.arc .arcb .x')].find((x) => x.textContent === '지우기').click(); true`);
          const asked = await until(`/되돌릴 수 없습니다/.test(document.querySelector('#boards-side .li.arc .arcw')?.textContent ?? '') && [...document.querySelectorAll('#boards-side .li.arc .arcb .x')].map((x) => x.textContent).join() === '꺼내기,정말 지우기,취소'`, 3_000);
          await shot('board-archive');
          await run(`[...document.querySelectorAll('#boards-side .li.arc .arcb .x')].find((x) => x.textContent === '정말 지우기').click(); true`);
          const deleted = await until(`/보관함 0/.test(document.querySelector('${shelf}')?.textContent ?? '') && !document.getElementById('board-1')`, 5_000);
          const noBoard1 = !((await core.call('boards.list', {})) as { id: number }[]).some((x) => x.id === 1);
          console.log(`smoke: dragged onto 보관함, it lights up=${lit} and puts the board away=${putAway && !!away.archivedAt}, its row takes it out=${rowBtns && takenOut}, 지우기 asks once=${asked} and deletes it=${deleted && noBoard1}`);
          await dragTo('#board-2', shelf);
          const foldAsk = await until(`document.activeElement?.id === 'ask-2' && /접고 보관할까요/.test(document.querySelector('${P(2)} .ask')?.textContent ?? '') && /접고 보관/.test(document.querySelector('${P(2)} [data-act="foldOk"]')?.textContent ?? '')`, 5_000);
          await shot('board-archive-fold');
          keyIn('Escape');
          await until(`!document.getElementById('ask-2')`, 3_000);
          const stays = (await core.call('boards.view', { id: 2 })) as { state: string; archivedAt: string | null };
          console.log(`smoke: a board not ended dropped there asks to fold and put away=${foldAsk}, nothing done without the answer=${stays.state === 'mine' && !stays.archivedAt}`);
          // The preview card (12-22 user: "기존에 있던게 없어지면서 붙는건 좀 별로"): an ended
          // board opened from the list leaves the chosen card where it is and opens as the
          // preview; the next ended board takes the preview's place; dropped by hand, it stays.
          const ended: number[] = [];
          for (const task of ['BOARD preview a', 'BOARD preview b']) {
            const nb = (await core.call('boards.open', { task })) as { id: number };
            await until(`/결정 기다림/.test(document.querySelector('${P(nb.id)} .lbl')?.textContent ?? '')`, 15_000);
            await core.call('boards.archive', { id: nb.id, fold: true, note: 'smoke' });
            await run(`document.querySelector('${P(nb.id)} [data-act="close"]').click(); true`);
            await until(`!document.querySelector('${P(nb.id)}') && !!document.getElementById('board-${nb.id}')`, 5_000);
            ended.push(nb.id);
          }
          const [pa, pb] = ended as [number, number];
          await run(`document.querySelector('${P(2)}').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); true`);
          const cardsBefore = Number(await run(`document.querySelectorAll('#board-main .pane').length`));
          await run(`document.getElementById('board-${pa}').click(); true`);
          const pvA = await until(`!!document.querySelector('${P(pa)}.preview') && !!document.querySelector('${P(2)}') && document.querySelectorAll('#board-main .pane').length === ${cardsBefore + 1}`, 5_000);
          await run(`document.getElementById('board-${pb}').click(); true`);
          const pvB = await until(`!!document.querySelector('${P(pb)}.preview') && !document.querySelector('${P(pa)}') && !!document.querySelector('${P(2)}') && document.querySelectorAll('#board-main .pane').length === ${cardsBefore + 1}`, 5_000);
          const pvTag = String(await run(`getComputedStyle(document.querySelector('${P(pb)} .pvtag')).display`));
          await shot('board-preview');
          await dragTo(`${P(pb)} .dh`, '#board-main');
          const pvKept = await until(`!!document.querySelector('${P(pb)}') && !document.querySelector('${P(pb)}.preview') && getComputedStyle(document.querySelector('${P(pb)} .pvtag')).display === 'none'`, 3_000);
          await run(`document.getElementById('board-${pa}').click(); true`);
          const pvNew = await until(`!!document.querySelector('${P(pa)}.preview') && !!document.querySelector('${P(pb)}') && !!document.querySelector('${P(2)}')`, 5_000);
          const layout = (JSON.parse(String(await run(`localStorage.getItem('royal.boards.layout') || '{}'`))) ?? {}) as { preview?: unknown };
          console.log(`smoke: an ended board from the list opens as the preview, the chosen card stays=${pvA}, the next one takes the preview's place=${pvB} (tag ${pvTag}), dropped by hand it stays=${pvKept} and the next opens a new preview=${pvNew}, the layout keeps it=${layout.preview === pa}`);
          // A board not ended, opened from the list or from Iris's line for it, comes at the
          // end and every card there stays (12-22 user: "기존에 있는게 없어져 누르면 새로
          // 가서 붙어야하는데"; it took the chosen card's place before).
          const lc = ((await core.call('boards.open', { task: 'BOARD list c' })) as { id: number }).id;
          await until(`/결정 기다림/.test(document.querySelector('${P(lc)} .lbl')?.textContent ?? '')`, 15_000);
          const ids = `[...document.querySelectorAll('#board-main .pane')].map((p) => p.dataset.id).sort().join()`;
          const opensAtEnd = async (how: string): Promise<boolean> => {
            await run(`document.querySelector('${P(lc)} [data-act="close"]').click(); true`);
            await until(`!document.querySelector('${P(lc)}') && !!document.getElementById('board-${lc}')`, 5_000);
            await run(`document.querySelector('${P(2)}').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); true`);
            const want = [...String(await run(ids)).split(',').filter(Boolean), String(lc)].sort().join();
            await run(how);
            return until(`${ids} === '${want}' && !document.querySelector('${P(lc)}.preview')`, 5_000);
          };
          const fromList = await opensAtEnd(`document.getElementById('board-${lc}').click(); true`);
          const fromIris = await opensAtEnd(`window.dispatchEvent(new CustomEvent('royal:open-board', { detail: ${lc} })); true`);
          await shot('board-list-end');
          console.log(`smoke: a board not ended opens at the end and every card there stays, from the list=${fromList}, from Iris's line=${fromIris}`);
          // Past the window the columns go on to the right and the cards scroll sideways
          // (12-22 user: "옆으로도 스크롤이 되야할 거 같긴한대"): each new board in a column
          // of its own, none put under another, no open card narrower than 480 to fit,
          // and the cards slide to the new one.
          const layoutOf = `JSON.stringify((() => { const m = document.getElementById('board-main'); const v = m.getBoundingClientRect(); const cs = [...m.querySelectorAll(':scope > .colx')]; const seen = (p) => { const r = p.getBoundingClientRect(); return Math.min(r.right, v.right) - Math.max(r.left, v.left) > 80; }; return { cols: cs.length, scroll: m.scrollWidth > m.clientWidth + 10, narrowest: Math.round(Math.min(...cs.filter((c) => c.querySelector('.pane:not(.mini)')).map((c) => c.getBoundingClientRect().width))), alone: Object.fromEntries([...m.querySelectorAll('.pane')].map((p) => [p.dataset.id, p.closest('.colx').querySelectorAll('.pane').length === 1])), seen: Object.fromEntries([...m.querySelectorAll('.pane')].map((p) => [p.dataset.id, seen(p)])) }; })())`;
          type Lay = { cols: number; scroll: boolean; narrowest: number; alone: Record<string, boolean>; seen: Record<string, boolean> };
          const lay0 = JSON.parse(String(await run(layoutOf))) as Lay;
          const wide: number[] = [];
          for (const task of ['BOARD wide d', 'BOARD wide e', 'BOARD wide f']) {
            const id = ((await core.call('boards.open', { task })) as { id: number }).id;
            await until(`/결정 기다림/.test(document.querySelector('${P(id)} .lbl')?.textContent ?? '')`, 15_000);
            wide.push(id);
          }
          await wait(800);
          const lay1 = JSON.parse(String(await run(layoutOf))) as Lay;
          const ownCols = lay1.cols === lay0.cols + 3 && wide.every((id) => lay1.alone[String(id)]);
          console.log(`smoke: past the window each new board takes a column of its own on the right=${ownCols}, the cards scroll sideways=${lay1.scroll}, no open card narrower than 480=${lay1.narrowest >= 479} (narrowest ${lay1.narrowest}px), the cards slid to the new one=${lay1.seen[String(wide[2])] === true}, an older one out of sight=${lay1.seen[String(lc)] === false}`);
          await shot('board-sideways');
          // The list goes to a card off the screen; a second press on the chosen card's row
          // closes it, as ✕ does (12-22 user: "한번 더 클릭하면 닫히면 좋겠는데"); a double
          // click does not, nor words not sent; chosen but off the screen or small, a press
          // goes to it first.
          const press = (id: number, detail = 1): Promise<unknown> => run(`document.getElementById('board-${id}').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: ${detail} })); true`);
          const inSight = (id: number): string => `(() => { const p = document.querySelector('${P(id)}'); if (!p) return false; const r = p.getBoundingClientRect(); const v = document.getElementById('board-main').getBoundingClientRect(); return Math.min(r.right, v.right) - Math.max(r.left, v.left) > 80; })()`;
          await press(lc);
          const goTo = await until(`!!document.querySelector('${P(lc)}') && ${inSight(lc)}`, 3_000);
          await wait(800);
          await press(lc);
          const closedByRow = await until(`!document.querySelector('${P(lc)}') && !!document.getElementById('board-${lc}')`, 3_000);
          await press(lc, 1);
          await press(lc, 2);
          await wait(800);
          const dblOpen = await until(`!!document.querySelector('${P(lc)}') && ${inSight(lc)}`, 3_000);
          await until(`!!document.querySelector('${P(lc)} .free')`, 5_000);
          await run(`(() => { const f = document.querySelector('${P(lc)} .free'); f.value = '아직 안 보낸 말'; f.dispatchEvent(new Event('input')); return true; })()`);
          await press(lc);
          const keptWords = await until(`!!document.querySelector('${P(lc)}') && [...document.querySelectorAll('.toast')].some((t) => /보내지 않은 글/.test(t.textContent))`, 3_000);
          await run(`(() => { const f = document.querySelector('${P(lc)} .free'); f.value = ''; f.dispatchEvent(new Event('input')); document.querySelectorAll('.toast').forEach((t) => t.remove()); return true; })()`);
          // Reopened, it is at the right end: the cards are scrolled to the left end to put it out of sight.
          await run(`(() => { const m = document.getElementById('board-main'); m.scrollTo({ left: 0, behavior: 'instant' }); return true; })()`);
          await wait(200);
          const awayAgain = !(await run(inSight(lc)));
          await press(lc);
          await wait(800);
          const backInSight = await until(`!!document.querySelector('${P(lc)}') && ${inSight(lc)}`, 3_000);
          await click(`${P(lc)} [data-act="min"]`);
          await until(`document.querySelector('${P(lc)}').classList.contains('mini')`, 3_000);
          // board.ts BAR_W: a column of small cards only.
          const BAR_COL_PX = 320;
          const barCol = Number(await run(`Math.round(document.querySelector('${P(lc)}').closest('.colx').getBoundingClientRect().width)`));
          await press(lc);
          const smallOpens = await until(`!!document.querySelector('${P(lc)}') && !document.querySelector('${P(lc)}').classList.contains('mini')`, 3_000);
          console.log(`smoke: a press on the row of a card off the screen slides to it=${goTo}, a second press on the chosen card closes it=${closedByRow}, a double click opens it and leaves it open=${dblOpen}, words not sent keep it open with a note=${keptWords}, chosen but off the screen (${awayAgain}) a press slides back=${backInSight}, chosen but small a press opens it=${smallOpens}, a column of small cards only is ${BAR_COL_PX} wide=${barCol === BAR_COL_PX} (${barCol}px)`);
          // The 내 차례 sound (12-22 user: "소리만 나게하자"): a board that comes to the
          // person sounds once, turns close together once, 소리 끔 none and is kept, and
          // the card being looked at none. Counted by the notes made (Web Audio, two a
          // sound), the window taken as behind others unless said.
          await run(`(() => { const make = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { window.__notes = (window.__notes ?? 0) + 1; return make.call(this); }; window.__notes = 0; document.hasFocus = () => false; return true; })()`);
          const notes = async (): Promise<number> => Number(await run('window.__notes'));
          const turnOf = async (task: string): Promise<number> => {
            const id = ((await core.call('boards.open', { task })) as { id: number }).id;
            await until(`/결정 기다림/.test(document.querySelector('${P(id)} .lbl')?.textContent ?? '')`, 15_000);
            return id;
          };
          await turnOf('BOARD sound a');
          await wait(500);
          const soundOne = (await notes()) === 2;
          await wait(4200);
          await Promise.all([turnOf('BOARD sound b'), turnOf('BOARD sound c')]);
          await wait(500);
          const soundTogether = (await notes()) === 4;
          await wait(4200);
          await click('#soundbtn');
          // Off, its picture has a slash; its name stays 소리 and says 꺼짐 under it (J-94).
          const offKept = String(await run(`localStorage.getItem('royal.sound')`)) === '"off"' && String(await run(`(() => { const b = document.getElementById('soundbtn'); return [b.getAttribute('aria-label'), b.getAttribute('aria-pressed'), b.classList.contains('off'), !!b.querySelector('svg.ico-soundOff'), /^꺼짐/.test(b.title.split('\\n')[1] ?? '')].join(' '); })()`)) === '소리 false true true true';
          await shot('board-sound-off');
          await turnOf('BOARD sound d');
          await wait(500);
          const soundOff = (await notes()) === 4;
          await click('#soundbtn');
          const soundSample = (await notes()) === 6;
          await wait(4200);
          // The card being looked at (the window in front, its card chosen and in sight):
          // it goes to work and comes back to the person while they watch it.
          const look = await turnOf('BOARD sound e');
          await wait(4200);
          const heard = await notes();
          await run('document.hasFocus = () => true; true');
          await until(`!!document.querySelector('${P(look)} .free') && !document.querySelector('${P(look)} [data-act="raise"]')?.disabled`, 10_000);
          await run(`(() => { const i = document.querySelector('${P(look)} .free'); i.value = 'SLOW'; i.dispatchEvent(new Event('input')); document.querySelector('${P(look)} [data-act="raise"]').click(); return true; })()`);
          await until(`!!document.querySelector('${P(look)} [data-act="stop"]')`, 10_000);
          await core.call('boards.stop', { id: look });
          await until(`/결정 기다림/.test(document.querySelector('${P(look)} .lbl')?.textContent ?? '')`, 10_000);
          await wait(500);
          const soundLooked = (await notes()) === heard;
          await run('delete document.hasFocus; true');
          console.log(`smoke: a board's turn makes one short sound=${soundOne}, turns close together one=${soundTogether}, 소리 끔 none=${soundOff} and is kept=${offKept}, turned on again one to hear=${soundSample}, the card being looked at none=${soundLooked} (notes ${await notes()})`);
          await shot('board-sound');
          // The heads in an agent's words (12-22 user: "분석에서 요약으로 되는 글자는 좀 색이
          // 다르면 좋겠어 … 추천도 좀 눈에 띄게", "약간 붉은계열"): bold words that start a line
          // and end in a colon take the head colour, bold words inside a line do not, the 추천
          // line stands out, and the summary rows' names take it too. Dark screen and light.
          const ld = ((await core.call('boards.open', { task: 'BOARD LEADS 머리말' })) as { id: number }).id;
          await until(`/결정 기다림/.test(document.querySelector('${P(ld)} .lbl')?.textContent ?? '')`, 15_000);
          await run(`document.querySelector('${P(ld)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await wait(300);
          const dtLead = String(await run(`getComputedStyle(document.querySelector('${P(ld)} .cs.ana dt')).color`));
          await shot('board-heads-summary');
          await click(`${P(ld)} [data-act="more"]`);
          await until(`!!document.querySelector('${P(ld)} .immd.orig')`, 3_000);
          type Heads = { lead: string[]; plain: string[]; rec: string | null; leadC: string | null; plainC: string | null };
          const heads = JSON.parse(String(await run(`JSON.stringify((() => { const md = document.querySelector('${P(ld)} .immd.orig'); const c = (e) => (e ? getComputedStyle(e).color : null); return { lead: [...md.querySelectorAll('b.lead')].map((b) => b.textContent), plain: [...md.querySelectorAll('b:not(.lead)')].map((b) => b.textContent), rec: md.querySelector('.recline')?.textContent ?? null, leadC: c(md.querySelector('b.lead')), plainC: c(md.querySelector('b:not(.lead)')) }; })())`))) as Heads;
          const headsOk = heads.lead.join('|') === '이해한 일:|중요도:|이전 기록:|추천:' && heads.plain.join('|') === '가운데 굵은 말' && /^추천:/.test(heads.rec ?? '') && heads.leadC !== heads.plainC && dtLead === heads.leadC;
          await shot('board-heads-dark');
          nativeTheme.themeSource = 'light';
          await until(`!matchMedia('(prefers-color-scheme: dark)').matches`, 3_000);
          await wait(300);
          const lightLead = String(await run(`getComputedStyle(document.querySelector('${P(ld)} .immd.orig b.lead')).color`));
          await shot('board-heads-light');
          nativeTheme.themeSource = 'system';
          console.log(`smoke: a line's bold head ending in a colon takes the head colour, bold inside a line does not, the 추천 line stands out, the summary names too=${headsOk}: ${JSON.stringify({ ...heads, dtLead, lightLead })}`);
          // A line all in bold is a title over the lines under it (12-22 user: "1번 첫줄은
          // 좀 강조되면 좋겠어 그럼 눈에 잘띌듯"): numbered or not, a numbered item all in
          // bold and a Markdown heading too; one ending in a colon stays a head and a bold
          // sentence stays bold. Bigger than the text and heavier, in the brightest text
          // colour over a coral rule (12-22 user: "나로 해보자"). Dark screen and light.
          const tl = ((await core.call('boards.open', { task: 'BOARD TITLES 제목' })) as { id: number }).id;
          await until(`/결정 기다림/.test(document.querySelector('${P(tl)} .lbl')?.textContent ?? '')`, 15_000);
          await run(`document.querySelector('${P(tl)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await click(`${P(tl)} [data-act="more"]`);
          await until(`!!document.querySelector('${P(tl)} .immd.orig')`, 3_000);
          await run(`document.querySelector('${P(tl)} .cs.ana').scrollIntoView({ inline: 'nearest', block: 'start' }); true`);
          await wait(400);
          type Titles = { titles: string[]; lead: string[]; plain: string[]; size: number; body: number; weight: string; rule: string; colour: string; ruleColour: string; text: string; head: string };
          const readTitles = async (): Promise<Titles> => JSON.parse(String(await run(`JSON.stringify((() => { const md = document.querySelector('${P(tl)} .immd.orig'); const s = getComputedStyle(md.querySelector('.title')); return { titles: [...md.querySelectorAll(':scope > .title')].map((d) => d.textContent), lead: [...md.querySelectorAll('b.lead')].map((b) => b.textContent), plain: [...md.querySelectorAll('b:not(.lead)')].filter((b) => !b.closest('.title')).map((b) => b.textContent), size: parseFloat(s.fontSize), body: parseFloat(getComputedStyle(md).fontSize), weight: s.fontWeight, rule: s.borderBottomStyle + ' ' + s.borderBottomWidth, colour: s.color, ruleColour: s.borderBottomColor, text: getComputedStyle(md).color, head: getComputedStyle(md.querySelector('b.lead')).color }; })())`))) as Titles;
          const looksRight = (t: Titles, white: string): boolean =>
            t.titles.join('|') === '1. 저장 공간: 먼저 재 보고, 위험이 조금이라도 보이면 그대로 둡니다|2. 계정 나누기: 저는 나누지 않는 쪽을 추천합니다|지금 아는 것|마크다운 제목|1.번호 목록의 굵은 줄' &&
            t.lead.join('|') === '이해한 일:|잴 것(읽기만):|그대로 둘 기준(제안):|찾은 것:|추천:' &&
            t.plain.join('|') === '큰 공사는 지금 하지 않습니다.|이 줄은 굵게 쓴 문장입니다.' &&
            t.size > t.body &&
            t.weight === '800' &&
            t.rule === 'solid 2px' &&
            t.colour === white &&
            t.ruleColour === t.head;
          nativeTheme.themeSource = 'dark';
          await until(`matchMedia('(prefers-color-scheme: dark)').matches`, 3_000);
          await wait(300);
          const titlesDark = await readTitles();
          await shot('board-titles-dark');
          nativeTheme.themeSource = 'light';
          await until(`!matchMedia('(prefers-color-scheme: dark)').matches`, 3_000);
          await wait(300);
          const titlesLight = await readTitles();
          await shot('board-titles-light');
          nativeTheme.themeSource = 'system';
          const titlesOk = looksRight(titlesDark, 'rgb(255, 255, 255)') && looksRight(titlesLight, 'rgb(0, 0, 0)');
          console.log(`smoke: a line all in bold is a title (numbered or not, a numbered item all in bold, a Markdown heading), one ending in a colon stays a head, a bold sentence stays bold, bigger, heavier, brightest, over a coral rule=${titlesOk}: ${JSON.stringify({ ...titlesDark, light: { colour: titlesLight.colour, ruleColour: titlesLight.ruleColour, head: titlesLight.head } })}`);
          // J-93 (12-22 user: "독립 뭐 검사? 그거 하는동안 기다려야하는데 이러면 내 차례가
          // 아닌데 자꾸 내차례라고해"): a reply that ends with work in the background
          // leaves the card working, the work and its start shown and no thinking
          // clock, no sound; the session's own turn after that work makes the
          // report, and only then is it the person's turn, with one sound.
          await run('(() => { window.__notes = 0; document.hasFocus = () => false; return true; })()');
          const bw = ((await core.call('boards.open', { task: 'BOARD BGWAIT 4' })) as { id: number }).id;
          await until(`!!document.querySelector('${P(bw)} .bgwork')`, 15_000);
          await run(`document.querySelector('${P(bw)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await wait(300);
          type BgCard = { label: string; line: string; clock: boolean; notes: number; block: boolean };
          const bgCard = async (id: number): Promise<BgCard> => JSON.parse(String(await run(`JSON.stringify({ label: document.querySelector('${P(id)} .lbl')?.textContent ?? '', line: document.querySelector('${P(id)} .bgwork')?.textContent ?? '', clock: !!document.querySelector('${P(id)} .imwork'), notes: window.__notes ?? 0, block: document.querySelector('${P(id)}').textContent.includes('"analysis"') })`))) as BgCard;
          const bgWaiting = await bgCard(bw);
          await shot('board-bgwork');
          await until(`/결정 기다림/.test(document.querySelector('${P(bw)} .lbl')?.textContent ?? '')`, 15_000);
          await wait(300);
          const bgAfter = await bgCard(bw);
          type BgView = { state: string; words: string; bg: unknown[]; records: { kind: string }[] };
          const bwv = (await core.call('boards.view', { id: bw })) as BgView;
          const bgOk =
            /^진행 중/.test(bgWaiting.label) &&
            /^뒤에서 일하는 중: 독립 검토\(\d\d:\d\d부터 · \d+분째\)$/.test(bgWaiting.line) &&
            !bgWaiting.clock &&
            !bgWaiting.block &&
            bgWaiting.notes === 0 &&
            bgAfter.line === '' &&
            bgAfter.notes === 2 &&
            bwv.words.includes('OWN-AFTER-WORK');
          console.log(`smoke: work left in the background keeps the card working (the work and its start, no thinking clock, no sound), the session's own turn after it reports and then it is the person's turn, one sound=${bgOk}: ${JSON.stringify({ bgWaiting, bgAfter, words: bwv.words.slice(0, 60) })}`);
          // 멈춤 on such a card ends the background work too (12-22 user: 멈추면 뒤에서
          // 도는 것도): the person's turn at once, the work gone, and no report from
          // the turn the session starts itself after it.
          const bs = ((await core.call('boards.open', { task: 'BOARD BGWAIT 30' })) as { id: number }).id;
          await until(`!!document.querySelector('${P(bs)} .bgwork')`, 15_000);
          await run(`document.querySelector('${P(bs)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await wait(300);
          const stopTitle = String(await run(`document.querySelector('${P(bs)} [data-act="stop"]')?.title ?? ''`));
          await click(`${P(bs)} [data-act="stop"]`);
          await until(`/결정 기다림/.test(document.querySelector('${P(bs)} .lbl')?.textContent ?? '')`, 5_000);
          await wait(2500);
          const bsv = (await core.call('boards.view', { id: bs })) as BgView;
          const bsLine = String(await run(`!!document.querySelector('${P(bs)} .bgwork')`));
          await shot('board-bgwork-stopped');
          const bgStopOk = /뒤에서 도는 일/.test(stopTitle) && bsv.state === 'mine' && bsv.bg.length === 0 && !bsv.words.includes('OWN-AFTER-STOP') && bsv.records.filter((r) => r.kind === 'report').length === 1 && bsLine === 'false';
          console.log(`smoke: 멈춤 on a card with background work: the person's turn at once, the work gone, no report from the session's own turn after it=${bgStopOk}: ${JSON.stringify({ stopTitle, state: bsv.state, bg: bsv.bg.length, reports: bsv.records.filter((r) => r.kind === 'report').length, line: bsLine })}`);
          // A wait as a watch (12-24, user: "vscode 여기서 일할때도 머지기다리면 watch 돌려놓고
          // 있다가 머지되면 이제 알아서 그 뒤에 확인할거하고"): the card says what ends it,
          // since when and how long, and what it saw last; a press shows its last
          // lines; when it ends, the board goes on by itself.
          const bwatch = ((await core.call('boards.open', { task: 'BOARD BGWATCH 6' })) as { id: number }).id;
          const watchUp = await until(`/지금: \\d+번째 확인/.test(document.querySelector('${P(bwatch)} .bgwork .bglast')?.textContent ?? '')`, 15_000);
          await run(`document.querySelector('${P(bwatch)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          const watchLine = String(await run(`(document.querySelector('${P(bwatch)} .bgwork')?.innerText ?? '').replace(/\\n+/g, ' / ')`));
          await click(`${P(bwatch)} .bglast`);
          const tailShown = await until(`/번째 확인/.test(document.querySelector('${P(bwatch)} .bgtail')?.textContent ?? '')`, 5_000);
          await shot('board-bgwatch');
          const watchGone = await until(`!document.querySelector('${P(bwatch)} .bgwork')`, 20_000);
          // The session's own turn after the watch reports a moment later.
          let watchWords = '';
          for (let i = 0; i < 40 && !watchWords.includes('OWN-AFTER-WATCH'); i++) {
            watchWords = ((await core.call('boards.view', { id: bwatch })) as { words: string }).words;
            if (!watchWords.includes('OWN-AFTER-WATCH')) await wait(250);
          }
          console.log(`smoke: a watch on the card says what ends it, since when and how long, and what it saw last; a press shows its last lines; when it ends the board goes on=${watchUp && /PR이 머지되면 끝 · 2시간 뒤 포기\(\d\d:\d\d부터 · \d+분째\)/.test(watchLine) && tailShown && watchGone && watchWords.includes('OWN-AFTER-WATCH')}: ${watchLine.slice(0, 200)}`);
          // A card whose board does not come (12-27 user: "판이 열리질 않아"): its place
          // says why at once, the cards beside it stay, and 다시 열기 opens it once it
          // can come. A line of its record that cannot be read keeps it from coming here.
          const { DatabaseSync } = await import('node:sqlite');
          const odd = new DatabaseSync(path.join(app.getPath('userData'), 'royal.db'));
          // Drawn already, a card keeps what it shows, and the box the person is writing in.
          await run(`(() => { const f = document.querySelector('${P(bs)} .free'); f.focus(); f.value = '쓰는 중'; f.dispatchEvent(new Event('input')); return true; })()`);
          odd.prepare("INSERT INTO board_log (board_id, at, kind, text) VALUES (?, ?, 'map', '{not json')").run(bs, new Date().toISOString());
          win?.webContents.send('royal:event', 'board.changed', { id: bs });
          const writing = `document.activeElement === document.querySelector('${P(bs)} .free') && document.activeElement.value === '쓰는 중'`;
          const staleUp = await until(`/지금 모습을 가져오지 못해.*까닭: ./.test(document.querySelector('${P(bs)} .cs.stale')?.textContent ?? '')`, 5_000);
          const staleKept = String(await run(`${writing} && !!document.querySelector('${P(bs)} .foot [data-act="call"]')`));
          await run(`document.querySelector('${P(bs)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await wait(300);
          await shot('board-stale');
          odd.prepare("DELETE FROM board_log WHERE board_id = ? AND kind = 'map' AND text = '{not json'").run(bs);
          win?.webContents.send('royal:event', 'board.changed', { id: bs });
          const staleGone = await until(`!document.querySelector('${P(bs)} .cs.stale') && ${writing}`, 5_000);
          await run(`(() => { const f = document.querySelector('${P(bs)} .free'); f.value = ''; f.dispatchEvent(new Event('input')); f.blur(); return true; })()`);
          console.log(`smoke: a card drawn already whose newest does not come stays with the box the person writes in, says so in a line, and is itself again once it comes=${staleUp && staleKept === 'true' && staleGone}: ${JSON.stringify({ staleUp, staleKept, staleGone })}`);
          odd.prepare("INSERT INTO board_log (board_id, at, kind, text) VALUES (?, ?, 'map', '{not json')").run(bs, new Date().toISOString());
          await click(`${P(bs)} [data-act="close"]`);
          const place = `#board-main .pane.blank[data-id="${bs}"]`;
          await click(`#board-${bs}`);
          const blankUp = await until(`/이 판을 열지 못했습니다/.test(document.querySelector('${place} .cs.why')?.textContent ?? '')`, 5_000);
          await run(`document.querySelector('${place}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await wait(600);
          const blank = JSON.parse(String(await run(`(() => { const c = document.querySelector('${place}'); return JSON.stringify({ title: c.querySelector('.title').textContent, why: c.querySelector('.cs.why div:nth-child(2)').textContent, beside: !!document.querySelector('${P(bwatch)} .foot'), seen: getComputedStyle(c.querySelector('.cs.why')).opacity }); })()`))) as { title: string; why: string; beside: boolean; seen: string };
          await shot('board-blank');
          odd.prepare("DELETE FROM board_log WHERE board_id = ? AND kind = 'map' AND text = '{not json'").run(bs);
          odd.close();
          await click(`${place} [data-act="again"]`);
          const blankBack = await until(`!!document.querySelector('${P(bs)} .foot [data-act="call"]')`, 5_000);
          console.log(`smoke: a card whose board does not come says why in its place, the others stay, and 다시 열기 opens it once it can=${blankUp && !!blank.title && /^까닭: ./.test(blank.why) && blank.beside && blank.seen === '1' && blankBack}: ${JSON.stringify(blank)}`);
          // A wait for the person's own step (J-141, 12-27 user: "Pr 머지를 기다리는데 말을
          // 안해줘서 내가 알 수 없었어"): the board comes to them with one sound, blue on
          // the list, says what they are to do and that it goes on by itself, its watch
          // under it and its buttons live; done, it goes on, and reports with a sound.
          await wait(4200);
          await run('(() => { window.__notes = 0; document.hasFocus = () => false; return true; })()');
          const bh = ((await core.call('boards.open', { task: 'BOARD BGWATCH 9 FOR-PERSON WITH-RUN' })) as { id: number }).id;
          const handUp = await until(`/^할 일 기다림/.test(document.querySelector('${P(bh)} .lbl')?.textContent ?? '') && /지금: \\d+번째 확인/.test(document.querySelector('${P(bh)} .cs.hand .bglast')?.textContent ?? '')`, 15_000);
          await run(`document.querySelector('${P(bh)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await wait(600);
          const handCard = JSON.parse(String(await run(`(() => { const c = document.querySelector('${P(bh)}'); const r = document.getElementById('board-${bh}'); return JSON.stringify({ what: c.querySelector('.cs.hand .handwhat').textContent, says: c.querySelector('.cs.hand .muted').textContent, line: c.querySelector('.cs.hand .bgwork').firstChild.textContent, list: r?.closest('#boards-side') ? r.querySelector('.m').textContent + ' ' + !!r.querySelector('.dot.d-blue') : '', head: document.querySelector('#boards-side .gl[data-key="mine"] .cnt')?.textContent ?? '', run: c.querySelector('.runcmd')?.textContent ?? '', live: ['call', 'raise', 'check', 'fold', 'stop'].every((a) => !c.querySelector('[data-act="' + a + '"]').disabled), notes: window.__notes }); })()`))) as { what: string; says: string; line: string; list: string; head: string; run: string; live: boolean; notes: number };
          await shot('board-hand');
          // Small, its bar is the person's too, blue.
          await click(`${P(bh)} [data-act="min"]`);
          const handBar = await until(`document.querySelector('${P(bh)}').dataset.min === 'ask' && /내 차례/.test(document.querySelector('${P(bh)} .mstrip').textContent)`, 3_000);
          await run(`document.querySelector('${P(bh)} .mstrip').click(); true`);
          // The person writes as the watch ends: the box stays under them, and what
          // they type goes into it (a digit on the page would press a button).
          await until(`!!document.querySelector('${P(bh)} .free')?.getClientRects().length`, 3_000);
          await run(`document.querySelector('${P(bh)} .free').focus(); true`);
          const write = async (text: string): Promise<void> => {
            for (const ch of text) {
              if (/^[a-z0-9]$/.test(ch)) win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch });
              win?.webContents.sendInputEvent({ type: 'char', keyCode: ch });
              if (/^[a-z0-9]$/.test(ch)) win?.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch });
              await wait(40);
            }
          };
          const box = async (): Promise<string> => String(await run(`(() => { const f = document.querySelector('${P(bh)} .free'); return JSON.stringify([f?.value ?? null, !!f && document.activeElement === f, document.querySelector('${P(bh)} input[value="1"]')?.checked ?? null, /다음 내 차례에 보낼 수 있습니다/.test(document.querySelector('${P(bh)}').textContent)]); })()`));
          await write('배포는 ');
          const wroteWatched = await box();
          await until(`/^진행 중/.test(document.querySelector('${P(bh)} .lbl')?.textContent ?? '')`, 15_000);
          await write('1시 n');
          await run(`document.querySelector('${P(bh)} .free')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); true`);
          const wroteGoing = await box();
          const handGone = await until(`/^결정 기다림/.test(document.querySelector('${P(bh)} .lbl')?.textContent ?? '') && !document.querySelector('${P(bh)} .cs.hand')`, 25_000);
          await wait(500);
          const handNotes = Number(await run('window.__notes'));
          const wroteAfter = await box();
          const wroteOk = wroteWatched === '["배포는 ",true,false,false]' && wroteGoing === '["배포는 1시 n",true,null,true]' && wroteAfter === '["배포는 1시 n",true,true,false]' && String(await run(`document.activeElement?.closest('.pane')?.dataset.id`)) === String(bh);
          console.log(`smoke: a board that goes on by itself while the person writes leaves them their box, every key in it and nothing sent, and gives it back with the recommended option chosen=${wroteOk}: ${JSON.stringify({ wroteWatched, wroteGoing, wroteAfter })}`);
          await run(`(() => { const f = document.querySelector('${P(bh)} .free'); f.value = ''; f.dispatchEvent(new Event('input')); f.blur(); return true; })()`);
          const handWords = ((await core.call('boards.view', { id: bh })) as { words: string }).words;
          const handOk = handUp && handCard.what === 'PR 1 머지' && /스스로 이어 갑니다/.test(handCard.says) && /^지켜보는 중: PR이 머지되면 끝/.test(handCard.line) && /^할 일 기다림.* true$/.test(handCard.list) && /사람 차례/.test(handCard.head) && handCard.run === 'gh pr merge 1 --squash' && handCard.live && handCard.notes === 2 && handBar && handGone && handNotes === 4 && handWords.includes('OWN-AFTER-WATCH');
          console.log(`smoke: a board that waits for the person's own step comes to them with one sound, blue, saying what to do and that it goes on by itself, its watch and live buttons with it; done, it goes on and reports with a sound=${handOk}: ${JSON.stringify({ ...handCard, handBar, handGone, handNotes })}`);
          // At Showdown a Call ends the board: with nothing watching, the card says to
          // tell it with a Raise. 멈춤 stops the watch and leaves the step to do.
          const bd = ((await core.call('boards.open', { task: 'BOARD BGWATCH 60 FOR-PERSON AT-SHOWDOWN' })) as { id: number }).id;
          await until(`/스스로 이어 갑니다/.test(document.querySelector('${P(bd)} .cs.hand .muted')?.textContent ?? '')`, 15_000);
          const downTitle = String(await run(`document.querySelector('${P(bd)} [data-act="stop"]')?.title ?? ''`));
          await click(`${P(bd)} [data-act="stop"]`);
          const downSays = await until(`/^지금은 지켜보지 않습니다. 하신 뒤 Raise로 .* Call은 판을 끝냅니다.$/.test(document.querySelector('${P(bd)} .cs.hand .muted')?.textContent ?? '')`, 5_000);
          // Words typed go to the board there, and the line says so with the button; taken out again, it ends it again.
          const typeAt = (id: number, words: string): Promise<unknown> => run(`(() => { const f = document.querySelector('${P(id)} .free'); f.focus(); f.value = ${JSON.stringify(words)}; f.dispatchEvent(new Event('input')); return true; })()`);
          await typeAt(bd, '했습니다');
          const lineFollows = (await run(`/하신 뒤 Call을 누르세요.$/.test(document.querySelector('${P(bd)} .handsays')?.textContent ?? '') && document.querySelector('${P(bd)} [data-act="call"] span').textContent === '입력한 안으로 이어 가기'`)) === true;
          await typeAt(bd, '');
          const lineBack = (await run(`/Call은 판을 끝냅니다.$/.test(document.querySelector('${P(bd)} .handsays')?.textContent ?? '')`)) === true;
          await run(`document.querySelector('${P(bd)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await wait(600);
          const downCard = JSON.parse(String(await run(`(() => { const c = document.querySelector('${P(bd)}'); return JSON.stringify({ label: c.querySelector('.lbl').textContent, what: c.querySelector('.cs.hand .handwhat').textContent, call: c.querySelector('[data-act="call"] span').textContent, stop: !!c.querySelector('[data-act="stop"]') }); })()`))) as { label: string; what: string; call: string; stop: boolean };
          await shot('board-hand-alone');
          // With an option there the Call goes on, and tells the board.
          const bopt = ((await core.call('boards.open', { task: 'BOARD BGWATCH 60 FOR-PERSON AT-SHOWDOWN WITH-OPTION' })) as { id: number }).id;
          await until(`/스스로 이어 갑니다/.test(document.querySelector('${P(bopt)} .cs.hand .muted')?.textContent ?? '')`, 15_000);
          await click(`${P(bopt)} [data-act="stop"]`);
          const callSaysIt = await until(`/^지금은 지켜보지 않습니다. 하신 뒤 Call을 누르세요.$/.test(document.querySelector('${P(bopt)} .cs.hand .muted')?.textContent ?? '') && document.querySelector('${P(bopt)} [data-act="call"] span').textContent === '1번으로 이어 가기'`, 5_000);
          await core.call('boards.press', { id: bopt, button: 'fold' });
          await click(`${P(bopt)} [data-act="close"]`);
          console.log(`smoke: 멈춤 on a board that waits for the person's step at Showdown stops the watch, keeps the step, and says to tell it with a Raise, as Call ends it there=${/^지켜보기를 멈춥니다.*카드에 적힌 대로/.test(downTitle) && downSays && lineFollows && lineBack && /^할 일 기다림/.test(downCard.label) && downCard.what === 'PR 1 머지' && downCard.call === '끝내기' && !downCard.stop && callSaysIt}: ${JSON.stringify({ downTitle, ...downCard })}`);
          // A watch that dies with its session's process: the person was told that the
          // board goes on by itself, so they are told once that it does not.
          const bk = ((await core.call('boards.open', { task: 'BOARD BGWATCH 61 FOR-PERSON' })) as { id: number }).id;
          await until(`/스스로 이어 갑니다/.test(document.querySelector('${P(bk)} .cs.hand .muted')?.textContent ?? '')`, 15_000);
          await wait(4200);
          const before = Number(await run('window.__notes'));
          const said = fs.readFileSync(path.join(os.homedir(), '..', 'rec', 'said'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { pid: number; text: string });
          process.kill(said.findLast((x) => x.text.includes('BGWATCH 61'))!.pid, 'SIGKILL');
          const deadSays = await until(`document.querySelector('${P(bk)} .cs.hand .muted')?.textContent === '지금은 지켜보지 않습니다. 하신 뒤 Call을 누르세요.'`, 5_000);
          await wait(400);
          const deadNotes = Number(await run('window.__notes')) - before;
          console.log(`smoke: a watch that dies before the person's step is done calls them once, and the card says that nothing watches=${deadSays && deadNotes === 2}: ${JSON.stringify({ deadSays, deadNotes })}`);
          // Someone else's step (J-161, 12-28 user: "그 남이 반영해달라고 말을 해야 반영을
          // 시키는데 내 차례인줄 몰라서 한참 기다리다가 열어보고 알았음"): the person is called
          // the same, sees whose step it is, and copies the words to send whole.
          await wait(4200);
          const otherBefore = Number(await run('window.__notes'));
          const bo = ((await core.call('boards.open', { task: 'BOARD BGWATCH 60 FOR-OTHER' })) as { id: number }).id;
          const otherUp = await until(`/^남을 기다림/.test(document.querySelector('${P(bo)} .lbl')?.textContent ?? '') && !!document.querySelector('${P(bo)} .cs.hand [data-act="copy-words"]')`, 15_000);
          await run(`document.querySelector('${P(bo)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await wait(600);
          const otherCard = JSON.parse(String(await run(`(() => { const c = document.querySelector('${P(bo)}'); const h = c.querySelector('.cs.hand'); return JSON.stringify({ title: h.querySelector('.sl').textContent, what: h.querySelector('.handwhat').textContent, words: h.querySelector('.runcmd').textContent, says: h.querySelector('.muted').textContent, list: document.getElementById('board-${bo}').querySelector('.m').textContent, side: document.getElementById('board-${bo}').closest('.grp, #boards-side') !== null, live: !c.querySelector('[data-act="call"]').disabled }); })()`))) as { title: string; what: string; words: string; says: string; list: string; side: boolean; live: boolean };
          await run('window.__copied = null; true');
          await click(`${P(bo)} [data-act="copy-words"]`);
          const otherCopied = await until(`window.__copied === ${JSON.stringify(otherCard.words)} && document.querySelector('${P(bo)} [data-act="copy-words"]').textContent === '복사함'`, 3_000);
          await shot('board-other');
          const otherNotes = Number(await run('window.__notes')) - otherBefore;
          console.log(`smoke: a board that waits for someone else's step comes to the person with one sound, says whose step it is, and gives the words to send, copied whole=${otherUp && /^다른 사람이 할 일/.test(otherCard.title) && otherCard.what === '동료: PR 1 리뷰' && otherCard.words.split('\n').length === 3 && /스스로 이어 갑니다.*보류해 두셔도/.test(otherCard.says) && /^남을 기다림/.test(otherCard.list) && otherCard.side && otherCard.live && otherCopied && otherNotes === 2}: ${JSON.stringify({ ...otherCard, otherCopied, otherNotes })}`);
          for (const id of [bd, bk, bo]) await core.call('boards.press', { id, button: 'fold' });
          // A long board goes on in a new session (J-120, user 12-24 16:42: "백그라운드에서
          // 알아서 새롭게 열어주는걸로"): the card stays as it is, one line says so, a word
          // sent while the note is written is taken, and 앞 세션으로 goes back.
          const longId = ((await core.call('boards.open', { task: 'BOARD 이어받는 판' })) as { id: number }).id;
          const overBox = `${P(longId)} .prompt.over`;
          const overCard = `(() => { const c = document.querySelector('${P(longId)}'); return JSON.stringify([c.querySelector('.dh .title').textContent, c.querySelector('.st.cur')?.textContent ?? '', [...c.querySelectorAll('.cs.ana dd')].map((d) => d.textContent), c.querySelectorAll('.opt').length]); })()`;
          await until(`/결정 기다림/.test(document.querySelector('${P(longId)} .lbl')?.textContent ?? '')`, 15_000);
          await core.call('boards.raise', { id: longId, text: 'BOARD NOTELATE SIZE 260000' });
          const overWriting = await until(`/^새 세션에 넘기는 중 · 지금 답해도 됩니다/.test(document.querySelector('${overBox}')?.textContent ?? '') && /결정 기다림/.test(document.querySelector('${P(longId)} .lbl')?.textContent ?? '')`, 15_000);
          await run(`document.querySelector('${P(longId)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          const overFree = String(await run(`!document.querySelector('${P(longId)} [data-act="call"]').disabled && !document.querySelector('${P(longId)} [data-act="back"]')`)) === 'true';
          const overAs = String(await run(overCard));
          await wait(200);
          await shot('board-over-writing');
          await core.call('boards.raise', { id: longId, text: 'BOARD 넘기는 중에 한 말' });
          const overHeld = await until(`/^새 세션에 넘기는 중 · 보낸 말은 새 세션이 이어서 답합니다/.test(document.querySelector('${overBox}')?.textContent ?? '') && !document.querySelector('${P(longId)} [data-act="stop"]')`, 5_000);
          const overDone = await until(`/^세션 이어받음 · \\d\\d:\\d\\d · 한 번에 읽는 양 26만 → 6만 토큰/.test(document.querySelector('${overBox}')?.textContent ?? '') && /결정 기다림/.test(document.querySelector('${P(longId)} .lbl')?.textContent ?? '')`, 20_000);
          const overSame = String(await run(overCard)) === overAs;
          const overLine = String(await run(`document.querySelector('${overBox}')?.textContent ?? ''`));
          await wait(200);
          await shot('board-over');
          await click(`${overBox} [data-act="back"]`);
          const overBack = await until(`/^앞 세션으로 돌아옴 · \\d\\d:\\d\\d$/.test(document.querySelector('${overBox}')?.textContent ?? '')`, 5_000);
          console.log(`smoke: a long board handed to a new session: the card says the note is being written with its buttons live, a word sent meanwhile is taken, then one line says a session took over with the rest of the card as it was, and 앞 세션으로 goes back=${overWriting && overFree && overHeld && overDone && overSame && overBack}: ${JSON.stringify({ overWriting, overFree, overHeld, overDone, overSame, overBack, overLine })}`);
          // The board's own folder (J-119, 12-25): one line with its path, whole, and
          // a press that opens it (here: says what would open). This home has no git
          // name, and the card says nothing of it (12-25 user: the person's own setting).
          const placeBox = `${P(longId)} .prompt.place`;
          const placeLine = String(await run(`(() => { const p = document.querySelector('${placeBox}'); return JSON.stringify([p?.textContent ?? '', !!p && p.scrollWidth <= p.clientWidth && p.scrollHeight <= p.clientHeight + 1]); })()`));
          await click(`${placeBox} [data-act="folder"]`);
          for (let i = 0; i < 40 && !openedFolder; i++) await wait(50);
          const placeWhole = path.join(fs.realpathSync(os.homedir()), '.royal', 'boards', `b${longId}`);
          console.log(`smoke: a board's card says its own folder, whole, 폴더 열기 opens that folder, and nothing is said of git=${placeLine === JSON.stringify([`판 폴더 · ~/.royal/boards/b${longId}폴더 열기`, true]) && openedFolder === placeWhole && fs.existsSync(placeWhole)}: ${placeLine}`);
          // What the board's end deletes there (J-119, clean.ts): said at Showdown
          // beforehand, and once it is over what went and what stayed, and why.
          const tidyId = ((await core.call('boards.open', { task: 'BOARD 끝나면 치우는 판' })) as { id: number }).id;
          const tidyDir = path.join(path.dirname(placeWhole), `b${tidyId}`);
          const tidyLine = `[...document.querySelectorAll('${P(tidyId)} .prompt.place .cleaned')].map((x) => x.textContent).join(' | ')`;
          await until(`/결정 기다림/.test(document.querySelector('${P(tidyId)} .lbl')?.textContent ?? '')`, 15_000);
          for (const d of ['t/node_modules/p', 'mine/.git/objects', 'mine/.git/refs']) fs.mkdirSync(path.join(tidyDir, d), { recursive: true });
          for (const [f, words] of [['t/package.json', '{}'], ['t/package-lock.json', '{}'], ['t/node_modules/p/package.json', '{"version":"1.0.0"}'], ['t/node_modules/.package-lock.json', '{"packages":{"node_modules/p":{"version":"1.0.0"}}}'], ['result.json', '{}'], ['mine/note.md', 'x'], ['mine/.git/HEAD', 'ref: refs/heads/main\n'], ['mine/.git/config', '[core]\n\trepositoryformatversion = 0\n']] as const) fs.writeFileSync(path.join(tidyDir, f), words);
          // What trials left goes whole (J-160): how many, and since when the oldest, once that is over a day.
          const aged = (dir: string): void => {
            fs.mkdirSync(path.join(dir, 'x'), { recursive: true });
            // (Nothing in the folder is older than the folder.)
            for (const [at, days] of [[dir, 3], [path.dirname(dir), 4]] as const) fs.utimesSync(at, new Date(Date.now() - days * 86_400_000), new Date(Date.now() - days * 86_400_000));
          };
          aged(path.join(tidyDir, 'trial', '첫 시험'));
          await core.call('boards.press', { id: tidyId, button: 'call' });
          const tidyBefore = await until(`/^리허설 자리 1개 · 가장 오래된 것 \\d\\d-\\d\\d \\| 끝내면 이 폴더에서 리허설 자리는 통째로 지우고, 그 밖에는 다시 받을 수 있는 것\\(설치된 꾸러미, 원격에 다 있는 레포 복사본\\)만 지우고 나머지는 둡니다$/.test(${tidyLine})`, 15_000);
          await run(`document.querySelector('${P(tidyId)}').scrollIntoView({ inline: 'nearest', block: 'nearest' }); true`);
          await wait(200);
          await shot('board-clean-before');
          await core.call('boards.press', { id: tidyId, button: 'call' });
          const tidyAfter = await until(`/^리허설 자리를 통째로 지움 \\| 정리함 · 1MB 지움 · 설치된 꾸러미 1개 · 남은 것 1MB \\| 남긴 레포 복사본 1개: 커밋하지 않은 새 파일 1$/.test(${tidyLine})`, 20_000);
          // What the disk got back is said when it is much (this one was small), and
          // what was saved from there, or could not be.
          const freed = new DatabaseSync(path.join(process.env.ROYAL_SMOKE_DATA ?? app.getPath('userData'), 'royal.db'));
          freed.prepare("UPDATE settings SET value = json_set(value, '$.trial', json(?)) WHERE key = ?").run(JSON.stringify({ state: 'gone', free: [500e9, 731e9], kept: 2, lost: 1, keep: '~/Library/Application Support/Royal/cleaned/b23-commits' }), `board.${tidyId}.cleaned`);
          freed.close();
          await core.call('boards.unarchive', { id: tidyId });
          const tidyMuch = await until(`${tidyLine}.startsWith('리허설 자리를 통째로 지움 · 디스크 남음 500GB → 731GB | 그 안에서 원격에 없던 커밋은 파일로 건져 둠 · 2개 · ~/Library/Application Support/Royal/cleaned/b23-commits | 다 건지지 못한 레포 1개 · 이름과 까닭은 ~/Library/Application Support/Royal/cleaned/b23-commits/not-kept.txt | 정리함 · ')`, 10_000);
          const tidyFits = String(await run(`(() => { const p = document.querySelector('${P(tidyId)} .prompt.place'); return !!p && p.scrollWidth <= p.clientWidth && p.scrollHeight <= p.clientHeight + 1; })()`)) === 'true';
          await wait(200);
          await shot('board-cleaned');
          console.log(`smoke: a board at Showdown says what its end deletes in its folder, and once over what went and what stayed=${tidyBefore && tidyAfter && tidyMuch && tidyFits && !fs.existsSync(path.join(tidyDir, 'trial')) && !fs.existsSync(path.join(tidyDir, 't', 'node_modules')) && fs.existsSync(path.join(tidyDir, 't', 'package.json')) && fs.existsSync(path.join(tidyDir, 'mine', 'note.md'))}: ${String(await run(tidyLine))}`);
          await run('delete document.hasFocus; true');
          // A tool's own sign-in (J-148): tools/iris-shot.mjs has a stand-in tool,
          // signer, that is in or out by a file (ROYAL_SMOKE_TOOL). The person
          // writes its two commands in the window its row opens; one that is out
          // counts on the top button, and 모두 로그인 signs it in with the others.
          const signed = process.env.ROYAL_SMOKE_TOOL ?? '';
          const byId = (id: string): string => `[id="${id}"]`;
          const toolRow = (n: string): string => `(document.querySelector('${byId(`ls-mcp:${n}`)}')?.closest('.lrow')?.innerText ?? '').replace(/\\s+/g, ' ').replace(/\\b\\d\\d:\\d\\d\\b/g, 'HH:MM').trim()`;
          const loginTop = `(document.getElementById('loginbtn').textContent + (document.getElementById('loginbtn').classList.contains('lg-ok') ? ' ok' : ''))`;
          const chooseTools = async (on: boolean): Promise<void> => {
            for (const name of ['alpha', 'beta']) await core.call('ssot.choose', { kind: 'mcp', name, on });
          };
          if (signed) {
            await chooseTools(true);
            await click('#loginbtn');
            await until(`/설정$/.test(${toolRow('alpha')}) && /설정$/.test(${toolRow('beta')})`, 10_000);
            const asReported = String(await run(`${toolRow('alpha')} + ' | ' + ${toolRow('beta')} + ' | ' + ${loginTop}`));
            console.log(`smoke: a tool with no command of its own stands as the board's session said, its 설정 beside it=${asReported === 'alpha HH:MM 판에서 봄 로그인됨 설정 | beta HH:MM 판에서 봄 로그아웃 로그인 설정 | 로그인 1'}: ${asReported}`);
            const write = (check: string, login: string): Promise<unknown> =>
              run(`(() => { for (const [id, x] of ${JSON.stringify([['tl-check', check], ['tl-login', login]])}) document.getElementById(id).value = x; document.getElementById('tl-login').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; })()`);
            const said = `(document.querySelector('#tool-modal .skh')?.lastChild?.textContent ?? '')`;
            await click(byId('ls-mcp:alpha'));
            const writes = await until(`document.activeElement?.id === 'tl-check'`, 5_000);
            await write('signerr whoami alpha', 'signer login alpha');
            const notFound = await until(`${said} === '모름 · 명령을 찾지 못함'`, 10_000);
            await write('signer whoami alpha', 'signer login alpha');
            await until(`${said} === '로그아웃'`, 10_000);
            await write(`signer whoami --with ${['gh', 'p_', 'A1b2C3d4E5'.repeat(3)].join('')}`, '');
            const noKey = await until(`/^키나 토큰은 적지 않습니다/.test(document.getElementById('tl-note').textContent) && ${said} === '로그아웃'`, 10_000);
            await write('signer whoami alpha', 'signer login alpha');
            const saysOut = await until(`${said} === '로그아웃' && document.getElementById('tl-note').textContent === ''`, 10_000);
            await shot('login-1-tool');
            await run(`(document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
            const backToList = await until(`document.getElementById('tool-scrim').hidden && document.getElementById('loginlist').classList.contains('show')`, 3_000);
            await click(byId('ls-mcp:alpha'));
            const kept = await until(`document.getElementById('tl-check')?.value === 'signer whoami alpha' && document.getElementById('tl-login').value === 'signer login alpha' && ${said} === '로그아웃'`, 5_000);
            await click('#tl-close');
            console.log(`smoke: a tool's 설정 takes its two commands and says at once what the check said, a wrong command and a key refused included, Esc goes back to the list, and opened again it shows them=${writes && notFound && noKey && saysOut && backToList && kept}: ${JSON.stringify({ writes, notFound, noKey, saysOut, backToList, kept })}`);
            await click(byId('ls-mcp:beta'));
            await until(`document.activeElement?.id === 'tl-check'`, 5_000);
            await write('signer whoami beta', 'signer login beta');
            await until(`${said} === '로그아웃'`, 10_000);
            await click('#tl-close');
            const counted = await until(`${toolRow('alpha')} === 'alpha 로그아웃 로그인 설정' && ${toolRow('beta')} === 'beta HH:MM 판에서 로그인 필요 로그아웃 로그인 설정' && ${loginTop} === '로그인 2'`, 10_000);
            const fits = (await run(`(() => { const box = document.getElementById('loginlist').getBoundingClientRect(); return [...document.querySelectorAll('#loginlist .lrow button')].every((b) => { const r = b.getBoundingClientRect(); return r.right <= box.right && r.left >= box.left && r.height < 40; }); })()`)) === true;
            await shot('login-2-out');
            console.log(`smoke: a tool that is out counts on the top button, its sign-in to press beside it=${counted && fits}: ${String(await run(`${toolRow('alpha')} + ' | ' + ${toolRow('beta')} + ' | ' + ${loginTop}`))}`);
            // Saved while the list is being read, which takes until the slowest tool
            // has answered and holds what this one's old check said.
            await click(byId('ls-mcp:alpha'));
            await until(`document.activeElement?.id === 'tl-check'`, 5_000);
            await click('#loginlist .lh .sb');
            await write('true', 'signer login alpha');
            const savedIn = await until(`${said} === '로그인됨'`, 5_000);
            const reading = await run(`document.querySelector('#loginlist .lh .sb').disabled`);
            await until(`!document.querySelector('#loginlist .lh .sb').disabled`, 5_000);
            const stands = String(await run(toolRow('alpha')));
            console.log(`smoke: a list read from before a save does not put the tool's row back=${savedIn && reading === true && stands === 'alpha 로그인됨 설정'}: ${JSON.stringify({ savedIn, reading, stands })}`);
            await write('signer whoami alpha', 'signer login alpha');
            await until(`${said} === '로그아웃'`, 5_000);
            await click('#tl-close');
            // Behind (J-166): the list stays and says each is under way, no terminal
            // comes up, and each tab goes once its tool is in.
            const dockDown = `document.getElementById('termp').hidden`;
            const loginTabs = `[...document.querySelectorAll('#ttabs .ttab .t')].map((t) => t.textContent).filter((t) => / 로그인$/.test(t)).join()`;
            if (!(await run(dockDown))) await click('#termhide');
            await click('#loginlist .lh .sb.pri');
            const under = await until(`${toolRow('alpha')} === 'alpha 진행 중 보기 다시 설정' && ${toolRow('beta')} === 'beta HH:MM 판에서 로그인 필요 진행 중 보기 다시 설정' && ${loginTabs} === 'alpha 로그인,beta 로그인' && ${dockDown}`, 5_000);
            await shot('login-3-all');
            const inNow = await until(`${loginTop} === '로그인 ok' && ${toolRow('alpha')} === 'alpha 로그인됨 설정' && ${toolRow('beta')} === 'beta HH:MM 판에서 로그인 필요 로그인됨 설정'`, 15_000);
            const goneTabs = await until(`${loginTabs} === '' && ${dockDown} && document.getElementById('loginlist').classList.contains('show')`, 3_000);
            console.log(`smoke: 모두 로그인 signs every tool in behind: each row says it is under way, no terminal comes up, and each is in and its tab gone, also of two that end close together=${under && inNow && goneTabs}: ${JSON.stringify({ under, inNow, goneTabs, top: await run(loginTop) })}`);
            // One that does not work comes up with its words, and the keys stay where the person writes.
            const setTool = async (login: string): Promise<void> => {
              fs.rmSync(path.join(signed, 'alpha'), { force: true });
              await core.call('logins.setCommands', { name: 'alpha', check: 'signer whoami alpha', login });
              await click('#loginlist .lh .sb');
              await until(`${toolRow('alpha')} === 'alpha 로그아웃 로그인 설정' && !document.querySelector('#loginlist .lh .sb').disabled`, 10_000);
            };
            await setTool('signer refused alpha');
            await click(byId('lt-mcp:alpha'));
            await run(`(document.getElementById('hn-in').focus(), true)`);
            const failedUp = await until(`!${dockDown} && ${screenText}.includes('the page said no to alpha') && ${screenText}.includes('끝남 · 코드 1')`, 10_000);
            const keysStay = (await run(`document.activeElement?.id`)) === 'hn-in' && (await run(toolRow('alpha'))) === 'alpha 로그아웃 로그인 설정';
            await shot('login-5-refused');
            await click('#ttabs .ttab.on .x');
            const downAgain = await until(`${dockDown} && ${loginTabs} === ''`, 3_000);
            console.log(`smoke: a sign-in that did not work comes up with its words, and the keys stay where the person writes=${failedUp && keysStay && downAgain}: ${JSON.stringify({ failedUp, keysStay, downAgain })}`);
            // 보기: the tab with all it said while it was out of sight; one the person looked at stays when it is over.
            await setTool('signer slow alpha');
            await click(byId('lt-mcp:alpha'));
            await until(`${toolRow('alpha')} === 'alpha 진행 중 보기 다시 설정'`, 5_000);
            await wait(500);
            await click(byId('lv-mcp:alpha'));
            const looked = await until(`!${dockDown} && ${screenText}.includes('waiting for the browser for alpha')`, 5_000);
            const wide = Number(await run(`document.querySelector('#tpanes .tpane:not([hidden]) .xterm-screen')?.getBoundingClientRect().width ?? 0`)) > 300;
            await shot('login-6-look');
            const stays = await until(`${loginTop} === '로그인 ok' && ${loginTabs} === 'alpha 로그인' && ${screenText}.includes('끝남 · 코드 0')`, 10_000);
            await click('#ttabs .ttab.on .x');
            console.log(`smoke: 보기 shows a sign-in's tab with all it said so far, and one looked at stays when it is over=${looked && wide && stays}: ${JSON.stringify({ looked, wide, stays })}`);
            // Not over in two minutes (made short here): it comes up by itself, and goes by itself once it worked.
            await run(`(() => { const t = window.setTimeout; window.setTimeout = (f, ms, ...a) => t(f, ms === 120000 ? 900 : ms, ...a); window.royalTimeout = t; return true; })()`);
            await setTool('signer slow alpha');
            await click(byId('lt-mcp:alpha'));
            await run(`(window.setTimeout = window.royalTimeout, document.getElementById('hn-in').focus(), true)`);
            const lateDown = Boolean(await run(dockDown));
            const lateUp = await until(`!${dockDown} && ${screenText}.includes('waiting for the browser for alpha')`, 5_000);
            const lateKeys = (await run(`document.activeElement?.id`)) === 'hn-in';
            const lateGone = await until(`${loginTop} === '로그인 ok' && ${dockDown} && ${loginTabs} === ''`, 10_000);
            console.log(`smoke: a sign-in that takes long comes up by itself, the keys left alone, and goes with the terminal once it worked=${lateDown && lateUp && lateKeys && lateGone}: ${JSON.stringify({ lateDown, lateUp, lateKeys, lateGone })}`);
            // Two that take long: the terminal goes when the last of them has worked, not before.
            fs.rmSync(path.join(signed, 'beta'), { force: true });
            await core.call('logins.setCommands', { name: 'beta', check: 'signer whoami beta', login: 'signer slower beta' });
            await setTool('signer slow alpha');
            await until(`${loginTop} === '로그인 2'`, 10_000);
            await run(`(() => { const t = window.setTimeout; window.setTimeout = (f, ms, ...a) => t(f, ms === 120000 ? 900 : ms, ...a); return true; })()`);
            await click('#loginlist .lh .sb.pri');
            await run(`(window.setTimeout = window.royalTimeout, true)`);
            const bothUp = await until(`!${dockDown} && ${loginTabs} === 'alpha 로그인,beta 로그인'`, 4_000);
            const oneLeft = await until(`${loginTabs} === 'beta 로그인' && !${dockDown} && ${screenText}.includes('waiting longer for the browser for beta')`, 8_000);
            const noneLeft = await until(`${loginTabs} === '' && ${dockDown} && ${loginTop} === '로그인 ok'`, 8_000);
            // Approved in the browser and its tab closed before it ended: the row is read again all the same.
            await setTool('signer slow alpha');
            await click(byId('lt-mcp:alpha'));
            await until(`${toolRow('alpha')} === 'alpha 진행 중 보기 다시 설정'`, 5_000);
            await click(byId('lv-mcp:alpha'));
            await until(`!${dockDown}`, 3_000);
            fs.writeFileSync(path.join(signed, 'alpha'), '');
            await click('#ttabs .ttab.on .x');
            const closedIn = await until(`${loginTop} === '로그인 ok' && ${toolRow('alpha')} === 'alpha 로그인됨 설정' && ${dockDown}`, 5_000);
            console.log(`smoke: of two sign-ins that take long the terminal goes after the last, and one closed after its approval is read again=${bothUp && oneLeft && noneLeft && closedIn}: ${JSON.stringify({ bothUp, oneLeft, noneLeft, closedIn })}`);
            // The person types in a tab of their own as one fails: it stays before
            // them with the keys, which would answer the boards from the page, and
            // the other's name calls from the bar.
            await setTool('signer refused-late alpha');
            await click('#termbtn');
            await click('#ns-shell');
            await until(`document.querySelector('#ttabs .ttab.on')?.dataset.kind === 'shell' && ${screenText}.trim().length > 0`, 15_000);
            await click(byId('lt-mcp:alpha'));
            await run(`(document.querySelector('.tpane:not([hidden]) textarea').focus(), true)`);
            const calls = await until(`/alpha 로그인/.test(document.querySelector('#ttabs .ttab.calls')?.textContent ?? '')`, 8_000);
            const keysKept = Boolean(await run(`document.querySelector('#ttabs .ttab.on')?.dataset.kind === 'shell' && document.activeElement === document.querySelector('.tpane:not([hidden]) textarea')`));
            await shot('login-8-calls');
            await click('#ttabs .ttab.calls');
            const saysWhy = await until(`${screenText}.includes('the page said no to alpha in the end') && !document.querySelector('#ttabs .ttab.calls')`, 3_000);
            for (let i = 0; i < 2; i++) await click('#ttabs .ttab.on .x').then(() => wait(300));
            console.log(`smoke: a sign-in that fails as the person types in a tab of their own leaves it before them with the keys, and calls from the bar=${calls && keysKept && saysWhy}: ${JSON.stringify({ calls, keysKept, saysWhy, down: await run(dockDown) })}`);
            // Found by Royal (J-166): the tool is served by a program of this computer,
            // whose help has both. A board opens, and what is out shows on the button.
            await core.call('logins.setCommands', { name: 'alpha', check: '', login: '' });
            fs.writeFileSync(path.join(process.env.ROYAL_SMOKE_REC ?? '', 'programs'), JSON.stringify({ alpha: 'acme' }));
            await click('#loginbtn');
            await run(`(() => { const n = Date.now; Date.now = () => n.call(Date) + 120000; window.royalNow = n; return true; })()`);
            const finder = (await core.call('boards.open', { task: 'BOARD 도구를 띄우는 판' })) as { id: number };
            const foundOut = await until(`${loginTop} === '로그인 1'`, 20_000);
            await run(`(Date.now = window.royalNow, true)`);
            await click('#loginbtn');
            const foundRow = await until(`${toolRow('alpha')} === 'alpha acme whoami · acme login 로그아웃 로그인 설정'`, 10_000);
            await click(byId('ls-mcp:alpha'));
            const foundSays = await until(`document.getElementById('tl-check')?.value === 'acme whoami' && /찾은 명령입니다/.test(document.getElementById('tl-whose').textContent)`, 5_000);
            await shot('login-7-found');
            await click('#tl-close');
            await click('#loginlist .lh .sb.pri');
            const foundIn = await until(`${loginTop} === '로그인 ok' && ${loginTabs} === '' && ${dockDown}`, 15_000);
            // Turned off, and back by 이것으로.
            await click(byId('ls-mcp:alpha'));
            await until(`document.activeElement?.id === 'tl-check'`, 5_000);
            await write('', '');
            const off = await until(`!!document.getElementById('tl-take') && /판에서 봄/.test(${said})`, 5_000);
            await click('#tl-take');
            await click('#tl-save');
            const back = await until(`/찾은 명령입니다/.test(document.getElementById('tl-whose').textContent) && ${said} === '로그인됨'`, 5_000);
            await click('#tl-close');
            console.log(`smoke: as a board opens, a tool's commands found in its program's help tell that it is out, nobody writing any, one press signs it in, and they can be turned off and back=${foundOut && foundRow && foundSays && foundIn && off && back}: ${JSON.stringify({ foundOut, foundRow, foundSays, foundIn, off, back, row: await run(toolRow('alpha')) })}`);
            await core.call('boards.press', { id: finder.id, button: 'fold' });
            // (The person's own again, for the scenes after this one.)
            fs.rmSync(path.join(process.env.ROYAL_SMOKE_REC ?? '', 'programs'));
            fs.writeFileSync(path.join(signed, 'alpha'), '');
            await core.call('logins.setCommands', { name: 'alpha', check: 'signer whoami alpha', login: 'signer login alpha' });
            await click('#loginlist .lh .sb');
            await until(`${toolRow('alpha')} === 'alpha 로그인됨 설정' && !document.querySelector('#loginlist .lh .sb').disabled`, 10_000);
            await click('#loginbtn');
            // GitHub's sign-in ends while the list, opened meanwhile, is being read.
            fs.writeFileSync(path.join(signed, 'gh-on'), '');
            await core.call('ssot.choose', { kind: 'github', name: 'octo', on: true });
            await click('#loginbtn');
            const ghOut = await until(`${loginTop} === '로그인 1'`, 10_000);
            await click(byId('lt-gh:github.com/octo'));
            // Its words have to be read: its tab is up from the start.
            const ghUp = await until(`!${dockDown} && document.querySelector('#ttabs .ttab.on .t')?.textContent === 'GitHub 로그인'`, 3_000);
            await click('#loginlist .lh .sb');
            const ghIn = await until(`${loginTop} === '로그인 ok'`, 12_000);
            console.log(`smoke: a sign-in that ends while the list is being read shows once it is read again, and GitHub's tab is up from the start=${ghOut && ghUp && ghIn}: ${JSON.stringify({ ghOut, ghUp, ghIn, top: await run(loginTop) })}`);
            await click('#loginbtn');
            await core.call('ssot.choose', { kind: 'github', name: 'octo', on: false });
            fs.rmSync(path.join(signed, 'gh-on'));
            await run(`([...document.querySelectorAll('#ttabs .ttab')].filter((t) => / 로그인$/.test(t.querySelector('.t').textContent)).forEach((t) => t.querySelector('.x').click()), true)`);
            await chooseTools(false);
          }
          // Slack (J-112): tools/iris-shot.mjs runs a stand-in Slack on this
          // computer (ROYAL_SLACK_API) that tags Iris once the app connects. The
          // person sets it up from the login list; the tag reaches Iris, Iris
          // opens a board with the thread as its material, and the material shows.
          const slackSmoke = process.env.ROYAL_SMOKE_SLACK ? (JSON.parse(process.env.ROYAL_SMOKE_SLACK) as { app: string; bot: string; user: string; channel: string }) : null;
          if (slackSmoke) {
            await click('#loginbtn');
            const row = await until(`!!document.getElementById('lt-slack')`, 5_000);
            await shot('slack-0-login');
            console.log(`smoke: the login list has the Slack row=${row}`);
            // Where the boards' folders go (J-119): the row says the place, takes
            // another, says why one is refused, and goes back to Royal's own.
            const placeRow = `[...document.querySelectorAll('#lt-place .sc')].map((x) => x.textContent).join(' | ')`;
            const placeWas = String(await run(placeRow));
            smokePick = process.env.ROYAL_SMOKE_IRIS ?? '';
            await click('#lt-place-pick');
            const placeNo = await until(`${placeRow} === '~/.royal/boards | 작업 폴더 안에는 둘 수 없습니다. 레포 복사본이 작업 폴더에 섞입니다'`, 5_000);
            smokePick = path.join(app.getPath('userData'), '..', 'my boards');
            fs.mkdirSync(smokePick, { recursive: true });
            await click('#lt-place-pick');
            const placeYes = await until(`/\\/my boards \\| 다음에 만드는 판 폴더부터 이 자리에 둡니다$/.test(${placeRow}) && !!document.getElementById('lt-place-default')`, 5_000);
            const placeFits = String(await run(`(() => { const box = document.getElementById('loginlist').getBoundingClientRect(); return [...document.querySelectorAll('#lt-place button')].every((b) => { const r = b.getBoundingClientRect(); return r.right <= box.right && r.left >= box.left && r.height < 40; }); })()`)) === 'true';
            await shot('place-login');
            await click('#lt-place-default');
            const placeOwn = await until(`/^~\\/\\.royal\\/boards/.test(${placeRow}) && !document.getElementById('lt-place-default')`, 5_000);
            smokePick = '';
            console.log(`smoke: the login list says where the boards' folders go, takes another place, says why one is refused, and goes back to Royal's own=${placeWas === '~/.royal/boards' && placeNo && placeYes && placeFits && placeOwn}: ${JSON.stringify({ placeWas, placeNo, placeYes, placeFits, placeOwn })}`);
            await click('#lt-slack');
            await until(`!document.getElementById('slack-scrim').hidden`, 5_000);
            await run(`(() => { const v = ${JSON.stringify(slackSmoke)}; const set = (id, x) => { document.getElementById(id).value = x; }; set('sk-app', v.app); set('sk-bot', v.bot); set('sk-user', v.user); return true; })()`);
            await click('#sk-save');
            const connected = await until(`/연결됨/.test(document.querySelector('#slack-modal .skh')?.textContent ?? '')`, 15_000);
            const emptied = (await run(`document.getElementById('sk-app').value === '' && document.getElementById('sk-bot').value === ''`)) === true;
            await shot('slack-1-setup');
            console.log(`smoke: set up from the login list, connected, the token boxes emptied=${connected && emptied}`);
            // No channel is asked for (J-122), and what an app made earlier lacks is said with what it is for.
            const lackSaid = String(await run(`(document.querySelector('#slack-modal .sklack')?.innerText ?? '').replace(/\\n+/g, ' / ')`));
            const noChannel = (await run(`!document.getElementById('sk-ch') && /채널은 따로 적지 않습니다/.test(document.getElementById('slack-modal').innerText)`)) === true;
            console.log(`smoke: the setup asks for no channel and says what the app lacks=${noChannel && /groups:history · 비공개 채널의 글타래 읽기/.test(lackSaid) && /groups:read · 비공개 채널 이름 보기/.test(lackSaid) && !/channels:read/.test(lackSaid)}: ${lackSaid.slice(0, 200)}`);
            await click('#sk-close');
            await click('#loginbtn');
            if (await run(`document.getElementById('iris-main').hidden`)) await click('#newhand');
            const tagged = await until(`!!document.querySelector('#im-msgs .imslack')`, 20_000);
            const bubble = String(await run(`(document.querySelector('#im-msgs .imslack')?.innerText ?? '').replace(/\\n+/g, ' / ')`));
            await shot('slack-2-iris');
            console.log(`smoke: the tag shows in the Iris window as from Slack, with its material=${tagged && /슬랙 · #help/.test(bubble) && /자료 m-\d+ · 글 2개/.test(bubble)}: ${bubble.slice(0, 160)}`);
            const carded = await until(`!!document.querySelector('#board-main .prompt.mat')`, 20_000);
            const matLine = String(await run(`document.querySelector('#board-main .prompt.mat')?.textContent ?? ''`));
            // The card with its material line in sight: the Iris window closed, the card brought in.
            await click('#im-close');
            await run(`(document.querySelector('#board-main .prompt.mat')?.scrollIntoView({ block: 'center', inline: 'end' }), true)`);
            await shot('slack-3-board');
            console.log(`smoke: the board Iris opened names its material, others' text=${carded && /남이 쓴 글/.test(matLine)}: ${matLine.slice(0, 120)}`);
            await click('#board-main .prompt.mat .x');
            const shownMat = await until(`!document.getElementById('mat-scrim').hidden && /사람1/.test(document.querySelector('#mat-modal .mattext')?.textContent ?? '')`, 5_000);
            await shot('slack-4-material');
            console.log(`smoke: 보기 shows the thread as Royal handed it on=${shownMat}`);
            const screen = String(await run(`document.body.innerText + [...document.querySelectorAll('input')].map((i) => i.value).join(' ')`));
            console.log(`smoke: no token on the screen=${!screen.includes(slackSmoke.app) && !screen.includes(slackSmoke.bot)}`);
            await click('#mat-close');
          }
          // A board's side task to Iris (12-24, user 12:24 via planning: "곁가지로
          // 나온것들 … 바로 iris에게 전달하고 iris가 나에게 물어보고 진행할지 말지
          // 결정하면 좋겠어"): the Iris window shows what the board wrote with
          // 새 판 열기 · 열지 않기; the one opens it as the person's word, the
          // other closes it, and both boards' cards say so.
          const hb = (await core.call('boards.open', { task: 'HANDOFF2 화면 곁가지' })) as { id: number };
          await until(`!!document.querySelector('#board-main .pane[data-id="${hb.id}"]')`, 10_000);
          if (await run(`document.getElementById('iris-main').hidden`)) await click('#newhand');
          const irisQuiet = async (): Promise<boolean> => {
            const end = Date.now() + 20_000;
            while (Date.now() < end) {
              const s = (await core.call('iris.state', {})) as { busy: boolean };
              if (!s.busy) return true;
              await wait(250);
            }
            return false;
          };
          const twoHands = await until(`document.querySelectorAll('#im-msgs .imhand').length === 2 && document.querySelectorAll('#im-msgs .imhand [data-act="handoff-open"]').length === 2 && document.querySelectorAll('#im-msgs .imhand [data-act="handoff-no"]').length === 2`, 20_000);
          const quiet1 = await irisQuiet();
          await run(`(document.querySelector('#im-msgs .imhand')?.scrollIntoView({ block: 'start' }), true)`);
          const handText = String(await run(`(document.querySelector('#im-msgs .imhand')?.innerText ?? '').replace(/\\n+/g, ' / ')`));
          await shot('iris-6-handoff');
          console.log(`smoke: a board's side task shows in the Iris window as the board's, with 새 판 열기 · 열지 않기=${twoHands && quiet1 && /판에서 넘김/.test(handText) && /따로 하는 까닭/.test(handText)}: ${handText.slice(0, 160)}`);
          await click('#im-msgs .imhand [data-act="handoff-open"]');
          const openedOne = await until(`/새 판을 열었습니다/.test(document.querySelector('#im-msgs .imhand .hand')?.textContent ?? '')`, 20_000);
          await irisQuiet();
          await click('#im-msgs .imhand [data-act="handoff-no"]');
          const closedOne = await until(`[...document.querySelectorAll('#im-msgs .imhand .hand')].some((h) => /열지 않았습니다/.test(h.textContent))`, 10_000);
          const handAnswers = String(await run(`[...document.querySelectorAll('#im-msgs .imhand .hand')].map((h) => h.textContent).join(' | ')`));
          await run(`(document.querySelector('#im-msgs .imhand')?.scrollIntoView({ block: 'start' }), true)`);
          await shot('iris-6b-handoff-answered');
          console.log(`smoke: 새 판 열기 opens it as the person's word, 열지 않기 closes the other, and each line says so=${openedOne && closedOne && !/handoff-open/.test(String(await run(`document.getElementById('im-msgs').innerHTML`)))}: ${handAnswers.slice(0, 160)}`);
          const newId = Number(await run(`(() => { const h = [...document.querySelectorAll('#board-main .pane')].map((p) => Number(p.dataset.id)); return Math.max(...h); })()`));
          await click('#im-close');
          const cardsSay = await until(`document.querySelectorAll('#board-main .pane[data-id="${hb.id}"] .prompt.hand').length === 2 && /넘어옴/.test(document.querySelector('#board-main .pane[data-id="${newId}"] .prompt.hand')?.textContent ?? '')`, 10_000);
          const cardLines = String(await run(`JSON.stringify([[...document.querySelectorAll('#board-main .pane[data-id="${hb.id}"] .prompt.hand')].map((l) => l.textContent), document.querySelector('#board-main .pane[data-id="${newId}"] .prompt.hand')?.textContent ?? ''])`));
          await run(`(document.querySelector('#board-main .pane[data-id="${hb.id}"] .prompt.hand')?.scrollIntoView({ block: 'center', inline: 'end' }), true)`);
          await shot('board-9-handoff');
          console.log(`smoke: the cards say it, the board that handed them on (opened · not opened) and the new one (where it came from)=${cardsSay && /새 판/.test(cardLines) && /열지 않음/.test(cardLines)}: ${cardLines.slice(0, 220)}`);
          // One that waits for the person outlives the window's lines (12-28: a
          // restart had left three with no button): 새 대화 and a start bring its
          // line back from Royal's record, when it was handed on and both buttons
          // with it, and not the answered ones. The list on the left counts it, the
          // circle does not (12-29).
          const asking = (box: string): string => `[...document.querySelectorAll('#${box} .imhand')].filter((l) => l.querySelector('[data-act="handoff-open"]') && l.querySelector('[data-act="handoff-no"]'))`;
          const circle = `(document.getElementById('fabbadge').hidden ? '0' : document.getElementById('fabbadge').textContent)`;
          const windowAgain = async (): Promise<void> => {
            win?.webContents.reload();
            await wait(1500);
            await until(`!document.getElementById('board-main').hidden && !document.getElementById('fabbadge').hidden`, 15_000);
          };
          await click('#newhand');
          await core.call('boards.open', { task: 'HANDOFF1 기다리는 곁가지' });
          const cameOne = (await until(`${asking('im-msgs')}.length === 1`, 20_000)) && (await irisQuiet());
          await click('#im-new');
          const afterNew = await until(`${asking('im-msgs')}.length === 1 && document.getElementById('im-msgs').children.length === 1`, 5_000);
          // The core has no line of it left, as after a restart of the app.
          const coreLines = ((await core.call('iris.state', {})) as { log: unknown[] }).log.length;
          await windowAgain();
          const inHead = (n: number): string => `(document.querySelector('#boards-side .gl[data-key="mine"] .sn')?.textContent ?? '') === '${n ? `곁가지 ${n}` : ''}'`;
          const counted = await until(`${circle} === '1' && ${inHead(1)}`, 5_000);
          await click('#fab');
          const inChat = await until(`${asking('msgs')}.length === 1 && document.querySelectorAll('#msgs .imhand').length === 1`, 5_000);
          const backText = String(await run(`(document.querySelector('#msgs .imhand')?.innerText ?? '').replace(/\\n+/g, ' / ')`));
          await shot('iris-6c-handoff-back');
          await click('#cw-close');
          console.log(`smoke: a side task that waits comes back after 새 대화 and a start, with when it was handed on and both buttons, the answered ones do not, and the list on the left counts it, not the circle=${cameOne && afterNew && coreLines === 0 && counted && inChat && /판에서 넘김 · \d\d:\d\d \/ /.test(backText)}: ${JSON.stringify({ cameOne, afterNew, coreLines, counted, inChat, backText: backText.slice(0, 120) })}`);
          // One that waits its turn while Iris answers has its line from the record
          // when the window loads again; said at last, it moves there, not twice.
          await core.call('iris.send', { text: 'SLOW 곁가지가 차례를 기다림' });
          await core.call('boards.open', { task: 'HANDOFF1 차례를 기다리는 곁가지' });
          const inRecord = async (n: number): Promise<boolean> => {
            const end = Date.now() + 15_000;
            while (Date.now() < end) {
              if (((await core.call('boards.handoffs', {})) as { state: string }[]).filter((h) => h.state === 'asking').length === n) return true;
              await wait(250);
            }
            return false;
          };
          const twoWait = await inRecord(2);
          await windowAgain();
          await click('#newhand');
          const bothBack = await until(`${asking('im-msgs')}.length === 2 && ${circle} === '1' && ${inHead(2)}`, 5_000);
          await core.call('iris.stop', {});
          const saidAtLast = (await until(`/^board turn/.test([...document.querySelectorAll('#im-msgs > *')].at(-1)?.textContent ?? '')`, 20_000)) && (await irisQuiet());
          const handIds = String(await run(`JSON.stringify(${asking('im-msgs')}.map((l) => l.dataset.handoff))`));
          const movedDown = Boolean(await run(`(() => { const all = [...document.querySelectorAll('#im-msgs > *')]; const l = all.filter((x) => x.classList.contains('imhand')); return l.length === 2 && all.indexOf(l[0]) === 0 && all.indexOf(l[1]) > 1; })()`));
          for (let i = 0; i < 2; i++) await click('#im-msgs .imhand [data-act="handoff-no"]').then(() => wait(400));
          const noneWait = await inRecord(0);
          await click('#im-close');
          await windowAgain();
          await click('#newhand');
          const noneBack = await until(`${circle} === '1' && ${asking('im-msgs')}.length === 0 && ${inHead(0)}`, 5_000);
          await click('#im-close');
          console.log(`smoke: a side task that waited its turn has one line when it is said, and none comes back once answered=${twoWait && bothBack && saidAtLast && movedDown && noneWait && noneBack}: ${JSON.stringify({ twoWait, bothBack, saidAtLast, movedDown, noneWait, noneBack, handIds })}`);
          // The day turned with the app left open (J-165): what was said stays, and a
          // line above the day's first words says where the new conversation begins,
          // in both windows, also when the window loads again.
          const irisDb = new DatabaseSync(path.join(process.env.ROYAL_SMOKE_DATA ?? app.getPath('userData'), 'royal.db'));
          const irisWas = JSON.parse((irisDb.prepare("SELECT value FROM settings WHERE key = 'iris.days'").get() as { value: string }).value) as { day: string | null }[];
          irisDb.prepare("UPDATE settings SET value = ? WHERE key = 'iris.days'").run(JSON.stringify(irisWas.map((d) => ({ ...d, day: '2000-01-01' }))));
          irisDb.close();
          await click('#newhand');
          const linesNow = Number(await run(`document.querySelectorAll('#im-msgs > *').length`));
          await run(`(() => { const i = document.getElementById('im-in'); i.value = '새 날의 첫마디'; document.getElementById('im-send').click(); })()`);
          const lastThree = (box: string): string => `[...document.querySelectorAll('#${box} > *')].slice(-3).map((x) => x.className.split(' ')[0] + ':' + x.textContent.trim()).join(' | ')`;
          const dayLines = `imday:여기부터 새 대화. Iris는 위의 말을 모릅니다 | imme:새 날의 첫마디 | imai:echo: 새 날의 첫마디`;
          const dayShown = await until(`${lastThree('im-msgs')} === ${JSON.stringify(dayLines)}`, 20_000);
          const keptAbove = Number(await run(`document.querySelectorAll('#im-msgs > *').length`)) === linesNow + 3;
          await shot('iris-6d-day');
          await irisQuiet();
          await click('#im-close');
          await windowAgain();
          await click('#fab');
          const dayInChat = await until(`${lastThree('msgs')} === ${JSON.stringify(dayLines)} && document.querySelectorAll('#msgs .imday').length === 1`, 5_000);
          await click('#cw-close');
          console.log(`smoke: the day turned with the app open: a line above the day's first words says a new conversation begins, what was said stays above it, in both windows and after a reload=${dayShown && keptAbove && dayInChat}: ${JSON.stringify({ dayShown, keptAbove, dayInChat })} ${String(await run(lastThree('im-msgs'))).slice(0, 160)}`);
          // The side tasks where the boards are (sides.ts, 12-29 user: "그 판이 접히는
          // 모양으로 밑에 붙으면 좀 덜깨지지 않을까?"): one folded line under the row of the
          // board that handed them on, with one sound as they come, and a card of their
          // own at the right end.
          await run(`(() => { const make = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { window.__rung = (window.__rung ?? 0) + 1; return make.call(this); }; window.__rung = 0; return true; })()`);
          const rung = async (): Promise<number> => Number(await run('window.__rung'));
          const foldAt = (key: number | string): string => `document.querySelector('#boards-side .sfold[data-side="${key}"]')`;
          const handsOf = async (id: number): Promise<number[]> => ((await core.call('boards.handoffs', {})) as { id: number; board: number; state: string }[]).filter((h) => h.board === id && h.state === 'asking').map((h) => h.id);
          const sideCard = `document.querySelector('#board-main > .sidecol:last-child > .pane.side')`;
          const sideText = async (): Promise<string> => String(await run(`(${sideCard}?.innerText ?? '').replace(/\\n+/g, ' / ')`));
          const recordsOf = async (id: number): Promise<number> => ((await core.call('boards.view', { id })) as { records: unknown[] }).records.length;
          // The board's own turn makes no sound here (its card is looked at), and what
          // its news adds to Iris's circle is the same with side tasks and without:
          // the sound is theirs, and the circle counts none of them nor her words on them.
          await run('document.hasFocus = () => true; true');
          const sd = (await core.call('boards.open', { task: 'BOARD 곁가지를 목록에서' })) as { id: number };
          const turnOfSd = `/결정 기다림/.test(document.getElementById('board-${sd.id}')?.textContent ?? '') && document.getElementById('board-${sd.id}').classList.contains('sel')`;
          await until(turnOfSd, 15_000);
          const counts = async (text: string): Promise<string> => {
            if (await run(`document.getElementById('chatw').hidden`)) await click('#fab');
            await click('#cw-close');
            await run(`(document.querySelector('#board-main .pane[data-id="${sd.id}"]').scrollIntoView({ block: 'nearest', inline: 'end' }), true)`);
            await wait(4200);
            await run('window.__rung = 0; true');
            const had = await recordsOf(sd.id);
            await core.call('boards.raise', { id: sd.id, text });
            for (let n = 0; n < 60 && (await recordsOf(sd.id)) < had + 2; n++) await wait(250);
            await until(turnOfSd, 5_000);
            await irisQuiet();
            await wait(300);
            return String(await run(circle));
          };
          const without = await counts('그냥 물음');
          const silentTurn = (await rung()) === 0;
          const arrives = until(`${foldAt(sd.id)}?.classList.contains('new')`, 20_000);
          const withThem = await counts('HANDOFF3 곁가지');
          const markedAs = await arrives;
          const oneLine = await until(`document.getElementById('board-${sd.id}')?.nextElementSibling === ${foldAt(sd.id)} && /^곁가지 3 ▸/.test(${foldAt(sd.id)}?.textContent ?? '') && ${inHead(3)} && !document.querySelector('#boards-side .sline')`, 5_000);
          const rangOnce = silentTurn && (await rung()) === 2;
          const notCounted = without === withThem && Number(without) > 0;
          const fades = await until(`!${foldAt(sd.id)}.classList.contains('new')`, 6_000);
          const [hand1 = 0, hand2 = 0, hand3 = 0] = await handsOf(sd.id);
          const sideRow = (h: number): string => `#boards-side .sline[data-hand="${h}"]`;
          await click(`#boards-side .sfold[data-side="${sd.id}"]`);
          const opened2 = await until(`document.querySelectorAll('#boards-side .sline').length === 3 && /^↳ /.test(document.querySelector('${sideRow(hand1)}')?.textContent ?? '')`, 3_000);
          await click(sideRow(hand1));
          const cardUp = await until(`!!${sideCard} && document.querySelector('${sideRow(hand1)}').classList.contains('sel') && !document.querySelector('#boards-side .li.sel')`, 3_000);
          const cardSays = await sideText();
          await run(`(document.getElementById('board-${sd.id}').scrollIntoView({ block: 'center' }), true)`);
          await wait(800);
          await shot('board-10-sides');
          console.log(`smoke: a board's side tasks are one folded line under its row, counted in the head of 내 차례 and not by Iris's circle, with one sound as they come=${markedAs && oneLine && rangOnce && notCounted && fades}: ${JSON.stringify({ markedAs, oneLine, rangOnce, without, withThem, fades })}; a press shows them, and one on a side task its card=${opened2 && cardUp && /곁가지/.test(cardSays) && /부탁한 일/.test(cardSays) && /따로 하는 까닭/.test(cardSays) && /판에서 넘김/.test(cardSays)}: ${cardSays.slice(0, 140)}`);
          // The number keys are for no board's card meanwhile: the one beside it is
          // open, and a 1 there would be its Call.
          const before1 = await recordsOf(sd.id);
          await run(`(document.activeElement?.blur(), true)`);
          for (const k of ['1', '3']) {
            win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: k });
            win?.webContents.sendInputEvent({ type: 'keyUp', keyCode: k });
          }
          await wait(600);
          const keysOff = (await recordsOf(sd.id)) === before1 && !!(await run(`!document.getElementById('ask-${sd.id}')`));
          // Nor is that board what they look at: as it comes back to them it sounds.
          await wait(1500);
          await run('window.__rung = 0; true');
          const hadOf = await recordsOf(sd.id);
          await core.call('boards.raise', { id: sd.id, text: '옆의 판' });
          for (let n = 0; n < 60 && (await recordsOf(sd.id)) < hadOf + 2; n++) await wait(250);
          await wait(600);
          const ringsBeside = (await rung()) === 2;
          await click(sideRow(hand1));
          const shutByRow = await until(`!document.querySelector('#board-main .pane.side')`, 3_000);
          // From the card of the board that handed it on, too (chosen again now).
          await until(`document.getElementById('board-${sd.id}').classList.contains('sel')`, 3_000);
          await run(`(document.querySelector('#board-main .pane[data-id="${sd.id}"] .prompt.hand.asking .x')?.click(), true)`);
          const fromCard = await until(`${sideCard}?.dataset.hand === '${hand1}'`, 3_000);
          await wait(800);
          // 열지 않기 leaves its card a moment longer: the second press of a double click
          // lands on it, not on the card that comes in its place.
          const [noX = 0, noY = 0] = JSON.parse(String(await run(`(() => { const r = document.querySelector('#board-main .pane.side [data-act="side-no"]').getBoundingClientRect(); return JSON.stringify([r.left + r.width / 2, r.top + r.height / 2]); })()`))) as number[];
          await click('#board-main .pane.side [data-act="side-no"]');
          await wait(200);
          const onIts = (await run(`(() => { const e = document.elementFromPoint(${noX}, ${noY}); e?.click?.(); return /열지 않기로 했습니다/.test(e?.closest('.pane.side')?.textContent ?? ''); })()`)) === true;
          const saidNo = onIts && (await until(`!document.querySelector('#board-main .pane.side') && document.querySelectorAll('#boards-side .sline').length === 2 && ${inHead(2)} && !document.querySelector('.toast.red')`, 5_000));
          // 새 판 열기 on one and the other read meanwhile: the new board's card comes
          // beside it, and neither the card read nor the keys go to the new one.
          const boardCards = `document.querySelectorAll('#board-main .pane[data-id]')`;
          await click(sideRow(hand2));
          await until(`${sideCard}?.dataset.hand === '${hand2}'`, 3_000);
          const cardsWere = Number(await run(`${boardCards}.length`));
          await click('#board-main .pane.side [data-act="side-open"]');
          const openingNow = await until(`(() => { const b = document.querySelector('#board-main .pane.side [data-act="side-open"]'); return b?.disabled && b.textContent === '여는 중'; })()`, 1_500);
          await click(sideRow(hand3));
          await until(`${sideCard}?.dataset.hand === '${hand3}'`, 3_000);
          const leftOf = async (): Promise<number> => Number(await run(`${sideCard}?.getBoundingClientRect().left ?? -1`));
          await until(`${boardCards}.length === ${cardsWere + 1} && document.querySelectorAll('#boards-side .sline').length === 1 && ${inHead(1)}`, 20_000);
          const readAt = await leftOf();
          await irisQuiet();
          await wait(600);
          const leftAlone = readAt > 0 && Math.abs((await leftOf()) - readAt) < 3 && (await run(`${sideCard}.dataset.hand === '${hand3}' && ${sideCard}.classList.contains('focus') && ![...${boardCards}].some((p) => p.classList.contains('focus')) && !document.querySelector('#boards-side .li.sel')`)) === true;
          // (The list was read anew under this card as the other opened: its buttons still work.)
          await click('#board-main .pane.side [data-act="side-no"]');
          const noAfter = await until(`!${foldAt(sd.id)} && ${inHead(0)} && !document.querySelector('#board-main .pane.side')`, 5_000);
          // Its line was open: the next one that comes does not open by itself. And one
          // waited for at its own card gives its place to the board that opens for it.
          await core.call('boards.raise', { id: sd.id, text: 'HANDOFF1 하나 더' });
          const foldedAgain = await until(`/^곁가지 1 ▸/.test(${foldAt(sd.id)}?.textContent ?? '') && !document.querySelector('#boards-side .sline')`, 15_000);
          await until(`/결정 기다림/.test(document.getElementById('board-${sd.id}')?.textContent ?? '')`, 10_000);
          await irisQuiet();
          await click(`#boards-side .sfold[data-side="${sd.id}"]`);
          await click('#boards-side .sline');
          await until(`!!${sideCard}`, 3_000);
          await click('#board-main .pane.side [data-act="side-open"]');
          const takesPlace = await until(`!document.querySelector('#board-main .pane.side') && ${inHead(0)} && (() => { const n = Math.max(...[...${boardCards}].map((p) => Number(p.dataset.id))); return n > ${sd.id} && document.getElementById('board-' + n)?.classList.contains('sel') === true; })()`, 20_000);
          console.log(`smoke: at a side task's card the number keys press no board's buttons=${keysOff}, and the board beside it sounds as it comes=${ringsBeside}; a second press on its row closes it=${shutByRow}, and the card of its board opens it=${fromCard}; 열지 않기 and 새 판 열기 answer it there, a double click too=${saidNo && openingNow && noAfter && takesPlace}; a board that opens meanwhile leaves the card read where it is=${leftAlone}; the next one comes folded=${foldedAgain}`);
          await irisQuiet();
          // Under a folded group the head of the group says how many wait; a press on
          // the count goes to the oldest, its group and its line opened, which is kept.
          const se = (await core.call('boards.open', { task: 'HANDOFF1 접힌 묶음 안의 곁가지' })) as { id: number };
          await until(`/결정 기다림/.test(document.getElementById('board-${se.id}')?.textContent ?? '') && ${inHead(1)}`, 15_000);
          await irisQuiet();
          if (await run(`/▾/.test(document.querySelector('#boards-side .gl[data-key="going"]').textContent)`)) await click('#boards-side .gl[data-key="going"]');
          void core.call('boards.raise', { id: se.id, text: 'SLOW 일하는 중' });
          const inFolded = await until(`/^진행 중 \\d+ ▸곁가지 1$/.test(document.querySelector('#boards-side .gl[data-key="going"]')?.textContent ?? '') && !${foldAt(se.id)}`, 5_000);
          await click('#boards-side .gl[data-key="mine"] .sn');
          const [handE = 0] = await handsOf(se.id);
          const wentTo = await until(`document.getElementById('board-${se.id}')?.nextElementSibling === ${foldAt(se.id)} && !!document.querySelector('${sideRow(handE)}') && !document.querySelector('#board-main .pane.side')`, 3_000);
          const keptOpen = /"going"/.test(String(await run(`localStorage.getItem('royal.boards.unfolded')`)));
          await shot('board-11-sides-going');
          await core.call('boards.stop', { id: se.id });
          await until(`/결정 기다림/.test(document.getElementById('board-${se.id}')?.textContent ?? '')`, 10_000);
          // Its board over, it moves to the line for those, marked and with no sound.
          await wait(4300);
          const quietly = await rung();
          await core.call('boards.press', { id: se.id, button: 'fold' });
          const movedOver = await until(`/^끝난 판의 곁가지 1 ▸/.test(${foldAt('ended')}?.textContent ?? '') && ${foldAt('ended')}.classList.contains('new') && !${foldAt(se.id)} && ${inHead(1)}`, 5_000);
          await click('#boards-side .sfold[data-side="ended"]');
          await click(sideRow(handE));
          const saysEnded = await until(`/· 끝난 판/.test(${sideCard}?.querySelector('.who')?.textContent ?? '') && !!${sideCard}.querySelector('[data-act="from"]') && /에서$/.test(document.querySelector('${sideRow(handE)} .m')?.textContent ?? '')`, 3_000);
          await wait(800);
          await shot('board-12-sides-ended');
          // Today's briefing says it with its own list of the person's turns.
          if (await run(`document.getElementById('chatw').hidden`)) await click('#fab');
          if (await run(`/펼치기/.test(document.getElementById('cw-brief').textContent)`)) await click('#cw-brief');
          const inBrief = await until(`/^곁가지 1 · 가장 오래된 것 .+ 전$/.test(document.querySelector('#msgs .sidesum')?.textContent ?? '')`, 3_000);
          await click('#cw-close');
          await core.call('boards.archive', { id: se.id });
          await core.call('boards.remove', { id: se.id });
          const saysGone = await until(`/· 지운 판/.test(${sideCard}?.querySelector('.who')?.textContent ?? '') && !${sideCard}.querySelector('[data-act="from"]')`, 5_000);
          const silent = (await rung()) === quietly;
          await click('#board-main .pane.side [data-act="side-no"]');
          const allDone = await until(`!${foldAt('ended')} && ${inHead(0)}`, 5_000);
          // The group opened stays so over a start.
          await windowAgain();
          const keptOver = await until(`/▾/.test(document.querySelector('#boards-side .gl[data-key="going"]')?.textContent ?? '')`, 5_000);
          await click('#boards-side .gl[data-key="going"]');
          console.log(`smoke: a folded group says how many wait under its boards=${inFolded}, and a press on the count goes to the oldest, kept open over a start=${wentTo && keptOpen && keptOver}; those of a board that has ended are one line under 내 차례, with no sound=${movedOver && saysEnded && inBrief && saysGone && silent && allDone}: ${JSON.stringify({ inFolded, wentTo, keptOpen, keptOver, movedOver, saysEnded, inBrief, saysGone, silent, allDone })}`);
          // 하루 마무리 and the week's numbers (12-25): a mark on a card taken
          // off and put on, then the window: nothing chosen for the person, the
          // chosen board ends, the others stay, the cards are put away, and the
          // next day's greeting opens them in their places.
          const card = (id: number): string => `#board-main .pane[data-id="${id}"]`;
          const reported = (id: number, words: string): Promise<boolean> => until(`(document.querySelector('${card(id)}')?.textContent ?? '').includes(${JSON.stringify(words)}) && !document.querySelector('${card(id)} .stopb')`, 15_000);
          const mk = (await core.call('boards.open', { task: 'BOARD 표시 시험' })) as { id: number };
          await reported(mk.id, '시험 요청입니다');
          await core.call('boards.raise', { id: mk.id, text: 'MARK {"fixed":"다른 파일을 보고 있었음"} 그 파일이 아니라 배포 파일이야' });
          const markOn = await until(`/^바로잡음 · 다른 파일을 보고 있었음/.test(document.querySelector('${card(mk.id)} .prompt.mark')?.textContent ?? '')`, 15_000);
          await run(`(document.querySelector('${card(mk.id)}')?.scrollIntoView({ block: 'nearest', inline: 'end' }), true)`);
          await shot('board-10-mark');
          await click(`${card(mk.id)} [data-act="mark-fixed"]`);
          const markOff = await until(`document.querySelector('${card(mk.id)} .prompt.mark')?.textContent === '바로잡음 표시'`, 5_000);
          await click(`${card(mk.id)} [data-act="mark-fixed"]`);
          const markBack = await until(`/^바로잡음/.test(document.querySelector('${card(mk.id)} .prompt.mark.on')?.textContent ?? '')`, 5_000);
          console.log(`smoke: a card says what the person corrected, 떼기 takes the mark off and a press puts it back=${markOn && markOff && markBack}`);
          // A large board's steps (J-159): the plan's report offers their list, a Call
          // settles it, and each step goes through the stages once. The card says which
          // it is in and where each option goes, before it is pressed.
          const rec = process.env.ROYAL_SMOKE_REC ?? '';
          const says = (header: string, block: object, of = ''): void =>
            fs.writeFileSync(path.join(rec, `next-reply${of}`), `[${header}] 시험 보고입니다.\n\n\`\`\`royal\n${JSON.stringify({ analysis: [['지금', `${header}까지 했습니다`]], ...block })}\n\`\`\``);
          says('Flop · One Pair', { steps: [['설정 넣기', '새 설정으로 떠 있음'], ['첫 서비스 옮기고 하루 동안 요청과 오류를 지켜보기', '새 길로 요청이 들어옴'], ['나머지 옮기고 옛 길 치우기', '옛 길에 요청이 없음']], options: [['이 계획으로 간다', '스텝마다 넣고 확인합니다'], ['한 번에 넣는다', '']] });
          const st = (await core.call('boards.open', { task: 'BOARD 옛 길을 새 길로 옮기기' })) as { id: number };
          const C = card(st.id);
          const small = `document.querySelector('${C} [data-act="call"] span')?.textContent`;
          const line = `document.querySelector('${C} .wsn')?.textContent ?? ''`;
          const pickOne = (n: number): Promise<unknown> => run(`document.querySelector('${C} .opt input[value="${n}"]')?.click(); true`);
          const seen = (): Promise<unknown> => run(`(document.querySelector('${C}')?.scrollIntoView({ block: 'nearest', inline: 'end' }), document.querySelector('${C}').scrollTop = 0, true)`);
          await reported(st.id, 'Flop · One Pair까지');
          const listShown = await until(`/^스텝 3개 · 번호를 골라 Call하면 이대로 정해집니다/.test(document.querySelector('${C} .cs.offer')?.textContent ?? '') && document.querySelectorAll('${C} .cs.offer .wsr').length === 3 && !document.querySelector('${C} .wsn') && ${small} === '1번으로 스텝 1'`, 5_000);
          await seen();
          await shot('steps-1-offered');
          says('River · One Pair · 스텝 1/3', { options: [['첫 서비스를 옮긴다', '설정이 떠 있어서', 'next step'], ['설정을 고친다', '', 'Turn'], ['더 지켜본다', '']] }, `.b${st.id}`);
          await click(`${C} [data-act="call"]`);
          await reported(st.id, 'River · One Pair · 스텝 1/3까지');
          const settled = await until(`(${line}).startsWith('스텝 1/3설정 넣기') && !document.querySelector('${C} .cs.offer') && document.querySelector('${C} .st.cur')?.title === 'River' && ${small} === '1번으로 스텝 2'`, 5_000);
          await pickOne(2);
          const fix = await until(`${small} === '2번으로 Turn'`, 3_000);
          await pickOne(3);
          const plainOne = await until(`${small} === '3번으로 이어 가기'`, 3_000);
          await pickOne(1);
          await until(`${small} === '1번으로 스텝 2'`, 3_000);
          const inList = await until(`/^스텝 1\\/3 · River/.test(document.querySelector('#board-${st.id} .m2')?.textContent ?? '')`, 3_000);
          console.log(`smoke: a list of steps is offered on the card, and a Call settles it=${listShown && settled}; Call says where each option goes, the next step or back to a stage=${fix && plainOne}; the list on the left names the step=${inList}: ${String(await run(`document.querySelector('#board-${st.id} .m2')?.textContent`))}`);
          says('Turn · One Pair · 스텝 2/3', { options: [['넣는다', '']] }, `.b${st.id}`);
          await click(`${C} [data-act="call"]`);
          const said2 = await until(`/^1번으로 스텝 2에 갔습니다/.test(document.querySelector('${C} .result')?.textContent ?? '') && (${line}).startsWith('스텝 2/3첫 서비스 옮기고')`, 5_000);
          await reported(st.id, 'Turn · One Pair · 스텝 2/3까지');
          await click(`${C} .wsn`);
          const whole = await until(`document.querySelectorAll('${C} .ws .wsr').length === 3 && document.querySelectorAll('${C} .ws .wsr.done').length === 1 && document.querySelector('${C} .ws .wsr.cur')?.textContent.includes('끝: 새 길로 요청이 들어옴')`, 3_000);
          await seen();
          await shot('steps-2-list');
          // In a narrow card the line keeps to the card, the name cut short.
          const narrowFits = await run(`(() => { const p = document.querySelector('${C}'); p.style.width = '300px'; const l = p.querySelector('.wsn'); const n = l.querySelector('.wst'); const ok = n.scrollWidth > n.clientWidth && l.scrollWidth <= l.clientWidth && l.getBoundingClientRect().right <= p.getBoundingClientRect().right; p.style.width = ''; return ok; })()`);
          await click(`${C} .wsn`);
          const folded2 = await until(`!document.querySelector('${C} .ws .wsr')`, 3_000);
          console.log(`smoke: the next step starts at the Call=${said2}; a press shows the whole list, done, now and to come=${whole && folded2}, and the line keeps to a narrow card=${narrowFits === true}`);
          says('Showdown · One Pair · 스텝 2/3', { options: [['나머지를 옮긴다', '', 'next step'], ['옮긴 것을 고친다', '', 'Turn']] }, `.b${st.id}`);
          await click(`${C} [data-act="call"]`);
          await reported(st.id, 'Showdown · One Pair · 스텝 2/3까지');
          // What is Called at Showdown is done, an option or words of the person's own
          // (12-29 user: "하나가 남아서 거기서 call을 하는데 그냥 끝나버려"). The end is a
          // choice of its own there, which says first that a step is left.
          const noWarn = `document.querySelector('${C} .result.warn')?.hidden === true`;
          const goesOn = await until(`(${line}).includes('남은 스텝 1개') && ${small} === '1번으로 스텝 3' && ${noWarn}`, 5_000);
          const typeIn = (t: string): Promise<unknown> => run(`(() => { const f = document.querySelector('${C} .free'); f.focus(); f.value = ${JSON.stringify(t)}; f.dispatchEvent(new Event('input')); return true; })()`);
          await typeIn('이것도 해 주세요');
          const typedGoes = (await run(`${small} === '입력한 안으로 이어 가기' && ${noWarn}`)) === true;
          await typeIn('');
          await run(`document.querySelector('${C} .opt input[value="end"]')?.click(); true`);
          const warned = await until(`${small} === '끝내기' && document.querySelector('${C} .result.warn')?.hidden === false && /^남은 스텝이 1개 있습니다/.test(document.querySelector('${C} .result.warn').textContent) && /여기서 끝내기/.test(document.querySelector('${C} .opt.sel')?.textContent ?? '')`, 3_000);
          await seen();
          await shot('steps-3-left');
          if (await run(`document.getElementById('chatw').hidden`)) await click('#fab');
          await click('#cw-end');
          const notOver = await until(`/스텝 2\\/3 · Showdown · 남은 스텝 1개/.test(document.querySelector('#day-modal .srow2[data-board="${st.id}"]')?.textContent ?? '') && !document.querySelector('#day-modal .dayrow[data-board="${st.id}"]')`, 10_000);
          await click('#day-close');
          console.log(`smoke: Showdown with a step still to do says so before a Call ends the board=${goesOn && warned}, and 하루 마무리 does not offer to end it=${notOver}`);
          says('River · One Pair · 스텝 2/3', { options: [['나머지를 옮긴다', '', 'next step']] }, `.b${st.id}`);
          await pickOne(2);
          const backTo = await until(`${small} === '2번으로 Turn'`, 3_000);
          await click(`${C} [data-act="call"]`);
          const wentBack = await until(`/^2번으로 Turn에 갔습니다/.test(document.querySelector('${C} .result')?.textContent ?? '')`, 5_000);
          await reported(st.id, 'River · One Pair · 스텝 2/3까지');
          const worked = await until(`document.querySelector('${C} .st.cur')?.title === 'River' && !document.querySelector('${C} .opt input[value="end"]')`, 3_000);
          // And ended by its own choice, reached with ↓ like the others.
          says('Showdown · High Card', { options: [['커밋하고 올린다', '', 'Turn']] });
          const en = (await core.call('boards.open', { task: 'BOARD 끝에서 고르기' })) as { id: number };
          await reported(en.id, 'Showdown · High Card까지');
          const E = card(en.id);
          const smallE = `document.querySelector('${E} [data-act="call"] span')?.textContent`;
          const threeOf = await until(`${smallE} === '1번으로 Turn' && document.querySelectorAll('${E} .opt').length === 3`, 3_000);
          const reportsAt = async (id: number): Promise<number> => ((await core.call('boards.view', { id })) as { records: { kind: string }[] }).records.filter((r) => r.kind === 'report').length;
          // Asks it again, its next report written here, and waits for that.
          const againAt = async (block: object, send: () => Promise<unknown> = () => core.call('boards.raise', { id: en.id, text: '다시' })): Promise<void> => {
            const had = await reportsAt(en.id);
            says('Showdown · High Card', block, `.b${en.id}`);
            await send();
            for (let n = 0; n < 60 && (await reportsAt(en.id)) === had; n++) await wait(200);
            await until(`/결정 기다림/.test(document.getElementById('board-${en.id}')?.textContent ?? '')`, 5_000);
            await wait(300);
          };
          await typeAt(en.id, '이것도 해 주세요');
          const wordsSay = (await run(`${smallE} === '입력한 안으로 이어 가기'`)) === true;
          await againAt({ options: [['올린다', '', 'Turn'], ['더 본다', '']] }, () => click(`${E} [data-act="call"]`));
          const wordsGo = wordsSay && (await until(`/^입력한 안으로 이어 갑니다/.test(document.querySelector('${E} .result')?.textContent ?? '') && document.querySelectorAll('${E} .opt').length === 4 && document.querySelector('${E} .free')?.value === ''`, 5_000));
          // The end picked and not pressed is of that report: with another come while
          // the card was closed, the recommended option is the one chosen.
          await run(`document.querySelector('${E} .opt input[value="end"]')?.click(); true`);
          const endPicked = await until(`${smallE} === '끝내기'`, 3_000);
          await click(`${E} [data-act="close"]`);
          await againAt({ options: [['남은 것을 한다', '', 'Turn']] });
          await click(`#board-${en.id}`);
          const ofThatReport = endPicked && (await until(`${smallE} === '1번으로 Turn' && document.querySelector('${E} .opt input[value="1"]')?.checked === true`, 5_000));
          // Words not sent keep it from the day's end, which would drop them: a Call sends them.
          await againAt({});
          await typeAt(en.id, '아직 보내지 않은 말');
          if (await run(`document.getElementById('chatw').hidden`)) await click('#fab');
          await click('#cw-end');
          const unsentStays = await until(`/보내지 않은 글이 있음/.test(document.querySelector('#day-modal .srow2[data-board="${en.id}"]')?.textContent ?? '') && !document.querySelector('#day-modal .dayrow[data-board="${en.id}"]')`, 10_000);
          await click('#day-close');
          await typeAt(en.id, '');
          await againAt({ options: [['커밋하고 올린다', '', 'Turn']] });
          await click(`${E} .title`);
          await run(`(document.activeElement?.blur(), true)`);
          win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
          win?.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
          const down = await until(`${smallE} === '끝내기' && document.querySelector('${E} .opt input[value="end"]')?.checked === true`, 3_000);
          if (!(await run(`document.getElementById('chatw').hidden`))) await click('#cw-close');
          await run(`(document.querySelector('${E}').scrollIntoView({ block: 'nearest', inline: 'end' }), true)`);
          await shot('steps-4-end');
          await click(`${E} [data-act="call"]`);
          const endedByIt = await until(`/Showdown: 끝남/.test(document.querySelector('${E}')?.textContent ?? '')`, 5_000);
          console.log(`smoke: at Showdown what is Called is done, an option and the person's own words=${typedGoes && wordsGo && backTo && wentBack && worked}, and 여기서 끝내기 ends the board=${threeOf && down && endedByIt}; what was picked is of its report=${ofThatReport}, and words not sent keep it from the day's end=${unsentStays}: ${JSON.stringify({ typedGoes, wordsGo, backTo, wentBack, worked, threeOf, down, endedByIt, ofThatReport, unsentStays })}`);
          await core.call('boards.archive', { id: en.id });
          await core.call('boards.remove', { id: en.id });
          await core.call('boards.press', { id: st.id, button: 'fold' });
          await until(`document.getElementById('day-scrim').hidden`, 3_000);
          const ends: number[] = [];
          for (const t of ['BOARD 저장 공간 줄이기', 'BOARD 경보 기준 고치기']) {
            const b = (await core.call('boards.open', { task: t })) as { id: number };
            ends.push(b.id);
            await reported(b.id, '시험 요청입니다');
            await core.call('boards.press', { id: b.id, button: 'call' });
            await reported(b.id, '다 했습니다');
          }
          const [endA, endB] = ends as [number, number];
          if (await run(`document.getElementById('chatw').hidden`)) await click('#fab');
          await click('#cw-end');
          const dayUp = await until(`!document.getElementById('day-scrim').hidden && !!document.querySelector('#day-modal .dayrow[data-board="${endA}"]') && !!document.querySelector('#day-modal .dayrow[data-board="${endB}"]') && !!document.querySelector('#day-modal .srow2[data-board="${mk.id}"]') && document.querySelectorAll('#day-modal .nums tr').length === 8`, 10_000);
          const noneChosen = !(await run(`[...document.querySelectorAll('#day-modal .dayrow input')].some((c) => c.checked)`)) && (await run(`document.getElementById('day-go').textContent`)) === '마무리';
          await click(`#day-modal .dayrow[data-board="${endA}"] input`);
          const oneChosen = await until(`document.getElementById('day-go')?.textContent === '고른 판 1개를 끝내고 마무리'`, 5_000);
          await wait(300);
          await shot('day-1-end');
          const fits = await run(`(() => { const m = document.getElementById('day-modal'); return m.scrollWidth <= m.clientWidth && [...m.querySelectorAll('.nums td, .nums th')].every((c) => c.scrollWidth <= c.clientWidth + 1); })()`);
          console.log(`smoke: 하루 마무리 lists the boards at Showdown, the rest and seven days of numbers, with nothing chosen for the person=${dayUp && noneChosen && oneChosen && fits === true}: ${String(await run(`document.querySelector('#day-modal .nums tr.now').innerText.replace(/\\s+/g, ' ')`))}`);
          await click('#day-go');
          const dayDone = await until(`/마무리했습니다/.test(document.querySelector('#day-modal .hi')?.textContent ?? '') && document.querySelectorAll('#board-main .pane').length === 0`, 15_000);
          await wait(300);
          await shot('day-2-done');
          const after = (await core.call('boards.list', {})) as { id: number; state: string }[];
          const stateOf = (id: number): string => after.find((b) => b.id === id)?.state ?? '';
          console.log(`smoke: the chosen board ended, the other stays, and the cards are put away=${dayDone && stateOf(endA) === 'done' && stateOf(endB) === 'mine'}: ${String(await run(`[...document.querySelectorAll('#day-modal .bl li')].map((l) => l.textContent).join(' | ')`)).slice(0, 300)}`);
          await click('#day-ok');
          // The next day, with the app left open. A tool's sign-in ran out meanwhile (J-148).
          if (signed) {
            await chooseTools(true);
            await click('#loginbtn');
            await until(`${toolRow('alpha')} === 'alpha 로그인됨 설정'`, 10_000);
            await click('#loginbtn');
            fs.rmSync(path.join(signed, 'alpha'));
          }
          // Much of the disk went since the day before (J-160): the day's reading of it, written in its record.
          aged(path.join(path.dirname(tidyDir), `b${mk.id}`, 'trial', '큰 시험'));
          const days = new DatabaseSync(path.join(process.env.ROYAL_SMOKE_DATA ?? app.getPath('userData'), 'royal.db'));
          const { free } = (await core.call('boards.disk', {})) as { free: number };
          const dayNow = Object.keys(JSON.parse((days.prepare("SELECT value FROM settings WHERE key = 'disk.days'").get() as { value: string }).value) as object).at(-1)!;
          const dayBefore = new Date(`${dayNow}T12:00:00Z`);
          dayBefore.setUTCDate(dayBefore.getUTCDate() - 1);
          days.prepare("UPDATE settings SET value = ? WHERE key = 'disk.days'").run(JSON.stringify({ [dayBefore.toISOString().slice(0, 10)]: free + 163e9, [dayNow]: free }));
          days.close();
          await run(`(localStorage.setItem('royal.brief.day', '"2000-1-1"'), true)`);
          await core.call('boards.mark', { id: mk.id, kind: 'undone', on: false });
          const nextDay = await until(`!document.getElementById('scrim').hidden && !!document.getElementById('brief-last')`, 10_000);
          if (signed) {
            const greeting = `(document.querySelector('#brief-modal .lg')?.innerText ?? '').replace(/\\s+/g, ' ')`;
            const ranOut = await until(`/^1\\. 로그인 1개 끊김 alpha 로그아웃 로그인/.test(${greeting})`, 10_000);
            await shot('login-4-morning');
            console.log(`smoke: the next day's greeting reads the sign-ins again, and says which ran out=${ranOut}: ${String(await run(greeting))}`);
          }
          const diskSaid = `[...document.querySelectorAll('#brief-modal .cs')].map((x) => x.innerText.replace(/\\s+/g, ' ')).find((x) => x.startsWith('디스크')) ?? ''`;
          const fell = await until(`/^디스크 디스크가 어제보다 16[234]GB 줄었습니다\\(남음 [\\d,]+GB\\)\\. 하루 넘은 리허설 자리가 있는 판: .*BOARD 표시 1개/.test(${diskSaid})`, 10_000);
          await shot('trial-2-morning');
          console.log(`smoke: the greeting says how much of the disk went since the day before, and which boards' trials left things=${fell}: ${String(await run(diskSaid))}`);
          await click('#brief-last');
          const inPlace = await until(`!!document.querySelector('${card(endB)}') && !!document.querySelector('${card(mk.id)}') && !document.querySelector('${card(endA)}')`, 10_000);
          console.log(`smoke: the next day's greeting comes with the app left open and opens the boards left, in their places=${nextDay && inPlace}: ${String(await run(`JSON.stringify([...document.querySelectorAll('#board-main .pane')].map((p) => Number(p.dataset.id)))`))}, ended ${endA}`);
          // The night passes again with the app left open and 하루 마무리 not pressed
          // (12-28: no greeting came then). It comes, and offers the cards on the
          // screen as they are: 그대로 열기 moves none, 하루 시작 puts its picks
          // first and closes none, and what was being written in a card stays.
          const nightPasses = async (): Promise<boolean> => {
            await run(`(localStorage.setItem('royal.brief.day', '"2000-1-1"'), true)`);
            await core.call('boards.mark', { id: mk.id, kind: 'undone', on: false });
            return until(`!document.getElementById('scrim').hidden`, 10_000);
          };
          const ownWords = `document.querySelector('${card(mk.id)} .free')`;
          const written = '밤새 쓰다 만 글';
          const cardsNow = `[...document.querySelectorAll('#board-main > .colx')].map((c) => [...c.querySelectorAll('.pane')].map((p) => p.dataset.id).join('+')).join(' ')`;
          await run(`(() => { const f = ${ownWords}; f.value = '${written}'; f.dispatchEvent(new Event('input')); return true; })()`);
          // The board that has waited longest is closed: 하루 시작 would open it first, 그대로 열기 leaves it closed.
          const longest = Number(await run(`document.querySelector('#board-main .pane').dataset.id`));
          await click(`${card(longest)} [data-act="close"]`);
          await until(`!document.querySelector('${card(longest)}')`, 5_000);
          const leftOpen = String(await run(cardsNow));
          const openBefore = Number(await run(`document.querySelectorAll('#board-main .pane').length`));
          const night1 = await nightPasses();
          const asTheyAre = await until(`document.getElementById('brief-last')?.textContent === '지난번 열어 둔 판 ${openBefore}개 그대로 열기'`, 5_000);
          await shot('day-4-left-open');
          // It may be hours old when the person comes to it (a day starts at four):
          // the first move over it asks the sign-ins anew, not every move.
          let anew = 'no tool';
          if (signed) {
            const greeting = `(document.querySelector('#brief-modal .lg')?.innerText ?? '').replace(/\\s+/g, ' ')`;
            const move = `(document.body.dispatchEvent(new MouseEvent('mousemove', { bubbles: true })), true)`;
            const out0 = await until(`/alpha 로그아웃/.test(${greeting})`, 10_000);
            fs.writeFileSync(path.join(signed, 'alpha'), '');
            await wait(1_100);
            await run(move);
            await wait(1_500);
            const still = await run(`/alpha 로그아웃/.test(${greeting})`);
            await run(`((window.__now = Date.now), (Date.now = () => window.__now.call(Date) + 11 * 60_000), true)`);
            await run(move);
            const in1 = await until(`/alpha 로그인됨/.test(${greeting}) && !/로그아웃/.test(${greeting})`, 10_000);
            await run(`((Date.now = window.__now), true)`);
            anew = `${out0} ${still} ${in1}`;
          }
          await click('#brief-last');
          await wait(1_500); // cards that moved are drawn once their boards are read
          const lastMoves = !((await until(`document.getElementById('scrim').hidden`, 5_000)) && String(await run(cardsNow)) === leftOpen && (await run(`${ownWords}.value`)) === written);
          const night2 = await nightPasses();
          await click('#brief-start');
          const startKeeps = await until(`document.getElementById('scrim').hidden && ${JSON.stringify(leftOpen.split(/[ +]/))}.every((id) => !!document.querySelector('#board-main .pane[data-id="' + id + '"]')) && document.querySelector('#board-main .pane').dataset.id === '${longest}' && ${ownWords}?.value === '${written}'`, 15_000);
          const sameDay = !(await run(`!document.getElementById('scrim').hidden`));
          await run(`(() => { const f = ${ownWords}; f.value = ''; f.dispatchEvent(new Event('input')); return true; })()`);
          console.log(`smoke: a night with the app left open and no 하루 마무리 brings the greeting too: the cards stay as they are or behind its picks, nothing written is lost, and the sign-ins are asked anew when the person comes=${night1 && asTheyAre && !lastMoves && night2 && startKeeps && sameDay && (!signed || anew === 'true true true')}: ${JSON.stringify({ night1, asTheyAre, openBefore, lastMoves, night2, startKeeps, sameDay, anew })}`);
          if (await run(`document.getElementById('chatw').hidden`)) await click('#fab');
          await until(`!!document.getElementById('brief-fold')`, 5_000);
          if (await run(`!document.getElementById('day-numbers')`)) await click('#cw-brief');
          await until(`!!document.getElementById('day-numbers')`, 5_000);
          const today = String(await run(`document.getElementById('day-numbers').closest('.cs').innerText.replace(/\\s+/g, ' ')`));
          await click('#day-numbers');
          const alone = await until(`!document.getElementById('day-scrim').hidden && !!document.querySelector('#day-modal .nums') && !document.getElementById('day-go')`, 5_000);
          await shot('day-3-numbers');
          await run(`(document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })), true)`);
          const shut = await until(`document.getElementById('day-scrim').hidden`, 3_000);
          console.log(`smoke: the briefing says today's numbers in a line, 7일 보기 opens the week alone, and Esc closes it=${alone && shut && /답 \d+번/.test(today)}: ${today}`);
          await click('#cw-brief');
          await click('#fab');
          // A tool that is out when a board calls it: the call fails, and the top
          // button says so with the list closed (J-148).
          if (signed) {
            fs.writeFileSync(path.join(signed, 'alpha'), '');
            await wait(1_100); // an answer of this second is not asked for twice
            await click('#loginbtn');
            const inAgain = await until(`${loginTop} === '로그인 ok'`, 10_000);
            await click('#loginbtn');
            fs.rmSync(path.join(signed, 'alpha'));
            await core.call('boards.raise', { id: mk.id, text: 'CALLFAILS mcp__alpha__read' });
            const caught = await until(`${loginTop} === '로그인 1' && !document.getElementById('loginlist').classList.contains('show')`, 15_000);
            console.log(`smoke: a board's call to a tool that is out shows on the top button, the list closed=${inAgain && caught}: ${JSON.stringify({ inAgain, caught, top: await run(loginTop), row: await run(toolRow('alpha')) })}`);
          }
          // Schedules (J-182 · J-183): their line on the left, and the window where one
          // is written, changed, turned off and on, and deleted.
          {
            const side = `(document.getElementById('schedules-open')?.textContent ?? '')`;
            const text = `(document.getElementById('schedule-modal')?.innerText ?? '').replace(/\\s+/g, ' ')`;
            const shut = `document.getElementById('schedule-scrim').hidden`;
            const esc = (): Promise<unknown> => run(`(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
            const type = (id: string, v: string, ev = 'input'): Promise<unknown> => run(`(() => { const i = document.getElementById('${id}'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('${ev}', { bubbles: true })); return true; })()`);
            const saved = async (js: string): Promise<boolean> => {
              await click('#sc-save');
              return until(js, 10_000);
            };
            const noneYet = await until(`${side} === '예약 ▸없음'`, 10_000);
            await click('#schedules-open');
            const hint = await until(`!${shut} && /정한 때마다 같은 요청으로 새 판을 엽니다/.test(${text}) && /자료 백업 · 날마다 · 마지막 \\d\\d:\\d\\d · \\d+MB/.test(${text})`, 10_000);
            await shot('schedule-1-empty');
            console.log(`smoke: the line 예약 on the left opens its window, which says what a schedule is and when the data was last copied=${noneYet && hint}: ${String(await run(text)).slice(0, 200)}`);
            await click('#sc-new');
            const asksName = await saved(`/이름을 적어 주세요/.test(${text})`);
            await type('sc-name', '아침 기한 훑기');
            const asksWork = await saved(`/할 일을 적어 주세요/.test(${text})`);
            await type('sc-request', '오늘이 기한인 일과 기한이 지난 일을 세어 알려 줘.\n기한 표만 읽고 아무것도 고치지 않는다.');
            await type('sc-kind', 'weekly', 'change');
            const week = await until(`!!document.getElementById('sc-day') && !document.getElementById('sc-date')`, 10_000);
            await type('sc-kind', 'once', 'change');
            await type('sc-date', '2020-01-01', 'change');
            const past = await saved(`/이미 지난 때입니다/.test(${text}) && !!document.getElementById('sc-date') && !document.getElementById('sc-day')`);
            await type('sc-kind', 'weekdays', 'change');
            const noted = await until(`!/이미 지난 때입니다/.test(${text})`, 10_000);
            await type('sc-time', '08:00', 'change');
            await esc();
            const backInList = await until(`!${shut} && !document.getElementById('sc-save')`, 10_000);
            await click('#sc-new');
            const keptTyped = (await run(`document.getElementById('sc-name').value === '아침 기한 훑기' && document.getElementById('sc-request').value.includes('아무것도 고치지 않는다') && document.getElementById('sc-kind').value === 'weekdays' && document.getElementById('sc-time').value === '08:00'`)) === true;
            await shot('schedule-2-form');
            console.log(`smoke: a schedule is not taken without a name, words or a time ahead, and Esc loses nothing typed=${asksName && asksWork && week && past && noted && backInList && keptTyped}: ${JSON.stringify({ asksName, asksWork, week, past, noted, backInList, keptTyped })}`);
            const row = `(document.querySelector('#schedule-modal .sch')?.innerText ?? '').replace(/\\s+/g, ' ')`;
            const inList = await saved(`/^아침 기한 훑기 켜짐 고치기 지우기 평일 08:00 · 다음 .+08:00 오늘이 기한인 일과/.test(${row})`);
            const nextLeft = await until(`/^예약 ▸(오늘|내일|\\d\\d-\\d\\d \\(.\\)) 08:00$/.test(${side})`, 10_000);
            await shot('schedule-3-list');
            const id = String(await run(`document.querySelector('#schedule-modal .sch').dataset.schedule`));
            await click(`#sc-on-${id}`);
            const off = await until(`/꺼짐/.test(${row}) && !/다음/.test(${row}) && ${side} === '예약 ▸꺼 둠'`, 10_000);
            await click(`#sc-on-${id}`);
            const on = await until(`/켜짐/.test(${row}) && /다음/.test(${row})`, 10_000);
            await click(`#sc-edit-${id}`);
            await type('sc-kind', 'daily', 'change');
            const changed = await saved(`/매일 08:00/.test(${row}) && document.querySelectorAll('#schedule-modal .sch').length === 1`);
            // Left with something changed: it says so as it is taken up again, and 취소 goes back to what is set.
            await click(`#sc-edit-${id}`);
            await type('sc-time', '03:00', 'change');
            await esc();
            await click(`#sc-edit-${id}`);
            const leftSaid = await until(`/저장하지 않고 두신 글입니다/.test(${text}) && document.getElementById('sc-time').value === '03:00'`, 10_000);
            await click('#sc-cancel');
            await click(`#sc-edit-${id}`);
            const asSet = await until(`!/저장하지 않고 두신 글입니다/.test(${text}) && document.getElementById('sc-time').value === '08:00'`, 10_000);
            await esc();
            const leftOk = leftSaid && asSet;
            await click('#sc-close');
            console.log(`smoke: one written shows in the list and what comes next on the left, and is turned off, on and changed there=${inList && nextLeft && off && on && changed && leftOk && (await until(shut, 10_000))}: ${JSON.stringify({ inList, nextLeft, off, on, changed, leftSaid, asSet })} ${String(await run(side))}`);

            // Asked of Iris in words: she writes it down, and it is set by the person's press.
            const lead = `(document.querySelector('#im-msgs .imhand[data-schedule]')?.innerText ?? '').replace(/\\s+/g, ' ')`;
            const day = new Date(Date.now() + 86_400_000);
            const two = (n: number): string => String(n).padStart(2, '0');
            const date = `${day.getFullYear()}-${two(day.getMonth() + 1)}-${two(day.getDate())}`;
            await click('#newhand');
            await irisQuiet();
            await run(`(() => { const i = document.getElementById('im-in'); i.value = ${JSON.stringify(`PROPOSE ${JSON.stringify({ name: '배포 확인', request: '내일 열 시에 배포가 끝났는지 보고 알려 줘', kind: 'once', time: '10:00', date })}`)}; document.getElementById('im-send').click(); })()`);
            const asked = await until(`/^예약 · 아직 넣지 않음 · Iris가 적음 배포 확인 한 번 · .+10:00 내일 열 시에 배포가 끝났는지 보고 알려 줘 넣기 넣지 않기$/.test(${lead}) && ${side} === '예약 ▸확인할 것 1'`, 15_000);
            await irisQuiet();
            await run(`document.querySelector('#im-msgs .imhand[data-schedule]')?.scrollIntoView({ block: 'center' })`);
            await shot('schedule-4-asked');
            await click('#im-msgs .imhand[data-schedule] [data-act="schedule-set"]');
            const set = await until(`/넣었습니다 · 다음 내일 10:00$/.test(${lead}) && !/확인할 것/.test(${side})`, 10_000);
            console.log(`smoke: asked in words, Iris writes a schedule down and it is set as the person presses 넣기=${asked && set}: ${String(await run(lead)).slice(0, 200)}`);

            // Its time comes: a board opens in the list, not over what is on the
            // screen; and none beside one that is not over.
            const cardsNow = Number(await run(`document.querySelectorAll('#board-main .pane').length`));
            const cameLines = `[...document.querySelectorAll('#im-msgs .imsch')].map((x) => x.innerText.replace(/\\s+/g, ' ').trim())`;
            const due = async (): Promise<void> => {
              const sdb = new DatabaseSync(path.join(process.env.ROYAL_SMOKE_DATA ?? app.getPath('userData'), 'royal.db'));
              sdb.exec('PRAGMA busy_timeout = 3000');
              // Its boards are of an earlier time too: one made since would be taken for this one's.
              sdb.prepare("UPDATE boards SET created_at = '2000-01-01T00:00:00.000Z' WHERE schedule = ?").run(Number(id));
              sdb.prepare("UPDATE schedules SET seen = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(Number(id));
              sdb.close();
            };
            await due();
            const openedOne = await until(`JSON.stringify(${cameLines}) === ${JSON.stringify(JSON.stringify(['예약 · 아침 기한 훑기 판을 열었습니다 열기']))}`, 15_000);
            const listed = await until(`[...document.querySelectorAll('#boards-side .li')].some((x) => x.innerText.includes('아침 기한 훑기'))`, 10_000);
            const noCard = Number(await run(`document.querySelectorAll('#board-main .pane').length`)) === cardsNow;
            await due();
            const skipped = await until(`${cameLines}.at(-1) === '예약 · 아침 기한 훑기 앞 판이 아직 끝나지 않아 열지 않았습니다 열기' && ${cameLines}.length === 2`, 15_000);
            await run(`document.querySelector('#im-msgs').scrollTop = 1e9`);
            await shot('schedule-5-came');
            await click('#im-close');
            await click('#schedules-open');
            const lastSaid = await until(`/지난번 .+ · 앞 판이 아직 끝나지 않아 열지 않았습니다 ?열기/.test(${row})`, 10_000);
            await click(`#sc-go-${id}`);
            const showsCard = await until(`${shut} && [...document.querySelectorAll('#board-main .pane')].some((x) => x.innerText.includes('아침 기한 훑기'))`, 10_000);
            console.log(`smoke: its time comes: a board in the list and a line in Iris's window, no card over what is open, none beside one that is not over, and 열기 shows it=${openedOne && listed && noCard && skipped && lastSaid && showsCard}: ${JSON.stringify({ openedOne, listed, noCard, skipped, lastSaid, showsCard })} ${JSON.stringify(await run(cameLines))}`);
            await click('#schedules-open');
            // One whose only time is over is not turned on: its box says so, in use as it is. And a
            // row that goes from above another leaves that one's buttons where they are.
            const other = `[...document.querySelectorAll('#schedule-modal .sch')].find((x) => x.dataset.schedule !== '${id}').dataset.schedule`;
            const once = String(await run(other));
            {
              const sdb = new DatabaseSync(path.join(process.env.ROYAL_SMOKE_DATA ?? app.getPath('userData'), 'royal.db'));
              sdb.exec('PRAGMA busy_timeout = 3000');
              sdb.prepare(`UPDATE schedules SET when_value = '{"time":"08:00","date":"2020-01-01"}', state = 'off' WHERE id = ?`).run(Number(once));
              sdb.close();
            }
            await run(`(() => { window.keptNode = document.getElementById('sc-edit-${once}'); const b = document.getElementById('sc-on-${once}'); b.focus(); return true; })()`);
            await click(`#sc-on-${once}`);
            await click(`#sc-on-${once}`);
            const notTaken = await until(`/이미 지난 때입니다/.test(${text}) && document.getElementById('sc-on-${once}').checked === false && document.activeElement.id === 'sc-on-${once}'`, 10_000);
            // (The second press of a double click is none.)
            await run(`(() => { const press = (n) => document.getElementById('sc-del-${id}').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: n })); press(1); press(2); return true; })()`);
            const sure = await until(`/정말 지우기/.test(${row}) && document.querySelectorAll('#schedule-modal .sch').length === 2`, 10_000);
            await click(`#sc-del-${id}`);
            const gone = await until(`document.querySelectorAll('#schedule-modal .sch').length === 1 && !/아침 기한 훑기/.test(${text})`, 10_000);
            const stays = (await run(`window.keptNode.isConnected && window.keptNode === document.getElementById('sc-edit-${once}')`)) === true;
            await esc();
            const boardStays = await until(`${shut} && [...document.querySelectorAll('#boards-side .li')].some((x) => x.innerText.includes('아침 기한 훑기'))`, 10_000);
            console.log(`smoke: 지우기 asks once more and deletes the schedule, not its board=${notTaken && stays && sure && gone && boardStays}: ${JSON.stringify({ notTaken, stays, sure, gone, boardStays })}`);
          }
          // One app per data folder (12-23): a second start on this check's own
          // folder ends at once, and the window comes forward (made small
          // first, so coming forward shows).
          win?.minimize();
          for (let i = 0; i < 30 && !win?.isMinimized(); i++) await wait(100);
          const turnedBefore = secondStarts;
          const second = spawn(process.execPath, [...(app.isPackaged ? [] : [app.getAppPath()]), smokeArg ?? '--smoke-shot'], { env: process.env, stdio: 'ignore' });
          const secondCode = await new Promise<number | null>((done) => {
            const t = setTimeout(() => {
              second.kill();
              done(null);
            }, 20_000);
            second.on('exit', (c) => {
              clearTimeout(t);
              done(c);
            });
          });
          for (let i = 0; i < 30 && (secondStarts === turnedBefore || win?.isMinimized()); i++) await wait(100);
          const cameForward = secondStarts === turnedBefore + 1 && !!win && !win.isDestroyed() && !win.isMinimized() && win.isVisible();
          console.log(`smoke: a second start on the same data folder ends at once and the window comes forward=${secondCode === 0 && cameForward}: exit ${secondCode}`);
          // K-84: quitting while a shell tab runs a command asks first; 그대로 두기
          // keeps the app, 끄기 quits and the command ends with it (tools/iris-shot.mjs
          // looks for it after the app is gone).
          if (await run(`document.getElementById('termp').hidden`)) await click('#termbtn');
          await click('#ns-shell');
          await until(`document.querySelector('#ttabs .ttab.on')?.dataset.kind === 'shell' && ${screenText}.trim().length > 0`, 15_000);
          await wait(500);
          await typeLine('sleep 32');
          if (!(await commandRuns('sleep'))) {
            const where = String(await run(`JSON.stringify({ active: (document.activeElement?.tagName ?? '') + '.' + (document.activeElement?.className ?? ''), screen: ${screenText}.slice(-200), tabs: document.querySelectorAll('#ttabs .ttab').length })`));
            console.log(`smoke: quitting while a shell tab runs a command asks first, 그대로 두기 keeps the app=false: sleep 32 did not start: ${where}`);
            app.quit();
            return;
          }
          smokeQuit.reply = 'stay';
          app.quit();
          await wait(1_500);
          const stayed = smokeQuit.asked.length === 1 && /sleep/.test(smokeQuit.asked[0] ?? '') && !!win && !win.isDestroyed();
          console.log(`smoke: quitting while a shell tab runs a command asks first, 그대로 두기 keeps the app=${stayed}: ${smokeQuit.asked[0] ?? '(not asked)'}`);
          smokeQuit.reply = 'quit';
          app.quit();
          return;
        }
        // tools/links-shot.mjs: the SSOT window's deploy links (J-55), the stand-in claude describing and checking them.
        const linkRepos = process.env.ROYAL_SMOKE_LINKS;
        if (linkRepos) {
          await click('#reg-claude');
          await until(`!document.getElementById('setup-ssot').hidden`, 30_000);
          for (const name of ['shop', 'shop-api', 'deploys']) await core.call('ssot.add', { kind: 'repo', location: path.join(linkRepos, name) });
          await until(`!!document.getElementById('ssot-next')`, 30_000);
          await click('#ssot-next');
          await until(`!document.getElementById('setup-models').hidden`, 10_000);
          await click('#models-next');
          await until(`!document.getElementById('setup-scan').hidden && !!document.getElementById('scan-later')`, 30_000);
          await click('#scan-later');
          await until(`!document.getElementById('scrim').hidden`, 10_000);
          await click('#brief-start');
          // The sources added follow by themselves (J-75: places, map, items; the map
          // is off in this check, links-shot.mjs): waited for until all rests.
          let st = { running: true, starting: false, links: { confirmed: -1 } };
          for (let i = 0, quiet = 0; i < 300 && quiet < 3; i++) {
            await wait(200);
            const rs = (await core.call('refresh.state', {})) as { running: boolean };
            st = (await core.call('describe.state', {})) as typeof st;
            quiet = rs.running || st.running || st.starting ? 0 : quiet + 1;
          }
          console.log(`smoke: described=${!st.running}, links by document=${st.links.confirmed}`);
          await click('#ssot-open');
          // What was read is one folded line; pressing it opens the list.
          const folded = await until(`!!document.getElementById('ssot-total') && document.querySelectorAll('#ssot-body .srow').length === 0`, 10_000);
          console.log(`smoke: read list folded=${folded}: ${String(await run(`document.getElementById('ssot-total').textContent`))}`);
          await shot('links-1-folded');
          await click('#ssot-total');
          const heads = `[...document.querySelectorAll('[id^="ssot-links-"]')]`;
          const rows = await until(`document.querySelectorAll('#ssot-body .srow').length === 3 && ${heads}.length === 2`, 10_000);
          console.log(`smoke: opened rows=${rows}: ${String(await run(`${heads}.map((b) => b.textContent).join(' | ')`))} · guess words on screen=${String(await run(`/추정|AI로 확인|틀렸다고/.test(document.getElementById('setup-ssot').innerText)`))}`);
          await run(`${heads}.forEach((b) => b.click())`);
          const opened = await until(`document.querySelectorAll('.slink').length === 2`, 5_000);
          console.log(`smoke: links=${opened}: ${String(await run(`[...document.querySelectorAll('.slink')].map((r) => r.querySelector('.sln').textContent + ' = ' + r.querySelector('.slr').textContent + ' [' + r.querySelector('button').textContent + ']').join(' | ')`))}`);
          await shot('links-2-open');
          await run(`[...document.querySelectorAll('.slink')].find((r) => r.querySelector('.sln').textContent.includes('shop-web'))?.querySelector('button')?.click()`);
          const cut = await until(`document.querySelectorAll('.slink').length === 1 && ${heads}.length === 1`, 5_000);
          console.log(`smoke: cut=${cut}: ${String(await run(`${heads}.map((b) => b.textContent).join(' | ')`))}`);
          await shot('links-3-cut');
          // Taking a source out is asked first. Real mouse clicks on one spot:
          // a second quick click where '빼기' was lands outside the question and
          // says no, so nothing is taken out without pressing the question's own button.
          const at = (await run(`(() => { const b = document.querySelector('[id^="ssot-drop-"]').getBoundingClientRect(); return [Math.round(b.x + b.width / 2), Math.round(b.y + b.height / 2)]; })()`)) as [number, number];
          const tapAt = async ([x, y]: [number, number]): Promise<void> => {
            win?.webContents.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
            win?.webContents.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
            await wait(300);
          };
          const rowCount = `document.querySelectorAll('#ssot-body .srow').length`;
          await tapAt(at);
          const asked = await until(`!!document.getElementById('ask')`, 5_000);
          console.log(`smoke: asked before taking out=${asked}: ${String(await run(`document.getElementById('ask')?.innerText.replace(/\\n+/g, ' / ')`))}`);
          await shot('links-4-ask');
          await tapAt(at);
          console.log(`smoke: a second click on the same spot says no=${String(await run(`!document.getElementById('ask') && ${rowCount} === 3`))}`);
          await tapAt(at);
          await until(`!!document.getElementById('ask')`, 5_000);
          await click('#ask-yes');
          const gone = await until(`!document.getElementById('ask') && ${rowCount} === 2`, 10_000);
          console.log(`smoke: its own button takes it out=${gone}`);
          await wait(500); // the screen's last reads end before the core does
          app.quit();
          return;
        }
        await shot('1-first');
        await click('#fab');
        await shot('1b-iris');
        await click('#fab');
        await click('#reg-claude');
        const registered = await until(`!document.getElementById('setup-ssot').hidden`, 30_000);
        console.log(`smoke: claude registered, SSOT step shown=${registered}`);
        await shot('2-ssot-step');
        // What this computer has, found by name only (real tools here; read-only calls).
        const looked2 = await until(`document.querySelectorAll('#ssot-found .frow').length === 5 && !document.getElementById('ssot-refind')?.disabled`, 90_000);
        console.log(`smoke: found on this computer=${looked2}`);
        // What is shown never carries an AWS account number (twelve digits), from cluster names or accounts.
        console.log(`smoke: account numbers on screen=${String(await run(`/\\b\\d{12}\\b/.test(document.getElementById('ssot-found').innerText)`))}`);
        await shot('2a-found');
        // Choosing only marks: a repo folder chosen here is not read. Choosing the
        // GitHub accounts marks the folders whose repos sit under them (dashed).
        if (await run(`(() => { const b = document.querySelector('.frow[data-found="repo"] .chip:not(.on)'); b?.click(); return !!b; })()`)) {
          const marked = await until(`!!document.querySelector('.frow[data-found="repo"] .chip.on')`, 5_000);
          console.log(`smoke: a chosen repo folder is marked=${marked}, nothing read=${String(await run(`document.querySelectorAll('#ssot-body .srow').length === 0`))}`);
        }
        await run(`document.querySelectorAll('.frow[data-found="github"] .chip:not(.on)').forEach((b) => b.click())`);
        await until(`document.querySelectorAll('.frow[data-found="github"] .chip:not(.on)').length === 0`, 5_000);
        console.log(`smoke: folders read with the chosen GitHub=${String(await run(`document.querySelectorAll('.frow[data-found="repo"] .chip.via').length`))}`);
        await shot('2a2-chosen');
        // A real drop cannot be made here; this checks the helper that turns a dropped file into a path.
        const helper = await run(`(() => { try { return 'ok ' + JSON.stringify(window.royal.pathOf(new File([], 'x'))); } catch (e) { return 'error ' + e.message; } })()`);
        console.log(`smoke: drop path helper=${String(helper)}`);
        // The example repo goes in through the address box, as a person types it.
        if (process.env.ROYAL_SMOKE_SSOT) {
          await run(`document.getElementById('ssot-path').value = ${JSON.stringify(process.env.ROYAL_SMOKE_SSOT)}`);
          await click('#ssot-add');
          const counted = await until(`!!document.getElementById('ssot-total')`, 20_000);
          console.log(`smoke: SSOT counted=${counted}`);
          await shot('2b-ssot-counted');
          await click('#ssot-next');
        } else await click('#ssot-later');
        // Then the model window: one model and effort level per kind of work, the agent's suggestion first.
        const models = await until(`!document.getElementById('setup-models').hidden && !!document.querySelector('#model-simple .mitem.on')`, 10_000);
        const picked = await run(`['simple', 'important'].map((w) => document.querySelector('#model-' + w + ' .mitem.on')?.dataset.model + '/' + document.querySelector('#model-' + w + ' .meffort')?.dataset.effort).join(' ')`);
        console.log(`smoke: model window shown=${models}, picks=${String(picked)}`);
        await shot('2b2-models');
        // Every step has a way back and on (12-20 user): back to the SSOT step and on again, on first run.
        const btns = (box: string): Promise<unknown> => run(`[...document.querySelectorAll('#${box} button')].map((b) => b.textContent + (b.disabled ? '(꺼짐)' : '')).join(' ')`);
        const shown = (step: string): Promise<boolean> => until(`!document.getElementById('setup-${step}').hidden`, 5_000);
        const m0 = await btns('models-btns');
        await click('#models-back');
        const s0 = (await shown('ssot')) && (await btns('ssot-btns'));
        await click('#ssot-next');
        const again = await until(`!document.getElementById('setup-models').hidden && !!document.getElementById('models-next')`, 5_000);
        console.log(`smoke: first run: 모델 [${String(m0)}] → 이전 → SSOT [${String(s0)}] → 다음 → 모델 again=${again}`);
        await click('#models-next');
        // Then what will be read, all together. The check does not start it (it would fetch real repos).
        const planned = await until(`!document.getElementById('setup-scan').hidden && document.querySelectorAll('#scan-body .frow').length > 0`, 60_000);
        const rows = await run(`document.querySelectorAll('#scan-body .frow').length + ' rows, start=' + !!document.getElementById('scan-start')`);
        console.log(`smoke: scan step shown=${planned}, ${String(rows)}`);
        await shot('2b3-scan');
        await click('#scan-later');
        // Today's greeting comes once, after the first-run steps.
        const greeted = await until(`!document.getElementById('scrim').hidden`, 10_000);
        console.log(`smoke: today's greeting=${greeted}`);
        await shot('2c0-morning');
        await click('#brief-start');
        // With no board open, the main area is the Iris window (J-57); the floating circle stays (12-21 사용자).
        const board = await until(`!document.getElementById('iris-main').hidden && !document.getElementById('fab').hidden && !!document.getElementById('im-in')`, 5_000);
        const hello = await run(`(document.querySelector('#im-msgs .imhello .t1')?.textContent ?? '') + ' | ' + document.getElementById('im-send').textContent`);
        console.log(`smoke: Iris window shown=${board}, ${String(hello)}`);
        await shot('2c-board');
        // Opened again from the side list, the steps go both ways and close.
        await click('#ssot-open');
        const s1 = (await shown('ssot')) && (await btns('ssot-btns'));
        await click('#ssot-next');
        const m1 = (await shown('models')) && (await btns('models-btns'));
        await click('#models-next');
        const c1 = (await shown('scan')) && (await btns('scan-btns'));
        await shot('2c2-reopened-scan');
        await click('#scan-back');
        const m2 = await shown('models');
        await click('#models-back');
        const s2 = await shown('ssot');
        await click('#ssot-close');
        const closed = await until(`!document.getElementById('iris-main').hidden`, 5_000);
        console.log(`smoke: steps opened again: SSOT [${String(s1)}] → 모델 [${String(m1)}] → SSOT 구성 [${String(c1)}] · back ${m2 && s2} · closed=${closed}`);
        // A session, the way a person opens one: the terminal from the top bar, then its "＋ 세션" button.
        // The terminal opens in the work folder (K-84): an empty one of the check's
        // own, so the agent never starts in the person's home folder.
        await core.call('iris.folder', { folder: await mkdtemp(path.join(os.tmpdir(), 'royal-smoke-work-')) });
        await click('#termbtn');
        await until(`!document.getElementById('termp').hidden`, 5_000);
        await click('#ns-claude');
        const drawn = await until(`(document.querySelector('.tpane:not([hidden]) .xterm-rows')?.textContent ?? '').trim().length > 80`, 20_000);
        console.log(`smoke: session drew its screen=${drawn}`);
        await wait(1_500);
        await shot('3-session');
        await click('#loginbtn');
        await shot('4-loginlist');
        const codex = (await core.call('agent.detect', { plugin: 'codex' })) as { installs: unknown[] };
        if (process.env.ROYAL_FAKE_INSTALL === '1' && codex.installs.length === 0) {
          await click('#lr-codex');
          const failed = await until(`!!document.querySelector('[data-note="codex"].bad')`, 30_000);
          console.log(`smoke: codex install step ended and was shown=${failed}`);
          await shot('5-codex-install');
        }
        app.quit();
      })().catch((e: unknown) => {
        // A scene that fails ends the check instead of leaving the window open.
        console.log(`smoke: failed: ${(e as Error).message}`);
        app.exit(1);
      });
    });
  }
}

const uiUrl = (): string => pathToFileURL(path.join(__dirname, '..', 'ui', 'index.html')).href;

// The vault: secrets by name, encrypted with the OS keychain (a check's run: a stand-in).
let vault: Vault;
// The board folder a check's press would have opened (shell.openBoardFolder).
let openedFolder = '';
// The folder a check picks (shell.pickFolder).
let smokePick = '';
// Slack's token shapes (src/core/slack.ts checks the same).
const APP_TOKEN = /^xapp-[A-Za-z0-9-]{10,}$/;
const BOT_TOKEN = /^xoxb-[A-Za-z0-9-]{10,}$/;

// The Slack tokens from the vault to the core, over the pipe and in memory
// only (J-112). A failure says what failed, never a value.
async function slackToCore(): Promise<void> {
  try {
    const v = await vault.get('slack');
    if (!v) return;
    const t = JSON.parse(v) as { app?: unknown; bot?: unknown };
    if (typeof t.app === 'string' && typeof t.bot === 'string') await core.call('slack.tokens', { app: t.app, bot: t.bot });
  } catch (e) {
    console.error(`[vault] slack: ${(e as Error).message.replace(/\bx(?:ox[abposr]|app)-[A-Za-z0-9-]+/g, 'x…').slice(0, 120)}`);
  }
}

ipcMain.handle('royal:call', async (event, method: unknown, params: unknown) => {
  // Only our own page may call in.
  const from = event.senderFrame?.url ?? '';
  if (from.split('?')[0] !== uiUrl()) throw new Error('caller not allowed');
  // The Slack tokens (J-112): the screen hands them to the shell, which keeps
  // them in the vault and gives them to the core. The screen never gets them
  // back, and the core has no method the screen can reach for them.
  if (method === 'vault.slack.save') {
    const p = (params ?? {}) as { app?: unknown; bot?: unknown };
    const t = { app: typeof p.app === 'string' ? p.app.trim() : '', bot: typeof p.bot === 'string' ? p.bot.trim() : '' };
    if (!APP_TOKEN.test(t.app) || !BOT_TOKEN.test(t.bot)) throw new Error('앱 수준 토큰은 xapp-로, 봇 토큰은 xoxb-로 시작합니다');
    await vault.put('slack', JSON.stringify(t));
    return core.call('slack.tokens', t);
  }
  if (method === 'vault.slack.clear') {
    vault.remove('slack');
    return core.call('slack.tokens', {});
  }
  // A Slack thread's address (a material's link) in the browser: the app opens
  // no other page (setWindowOpenHandler denies, will-navigate is stopped).
  if (method === 'shell.openSlack') {
    const url = String((params as { url?: unknown } | null)?.url ?? '');
    if (!/^https:\/\/[a-z0-9-]+\.slack\.com\/archives\/[A-Z0-9]+\/p\d+(\?thread_ts=\d+\.\d+&cid=[A-Z0-9]+)?$/.test(url)) throw new Error('not a Slack thread address');
    await shell.openExternal(url);
    return null;
  }
  // A board's own folder (J-119) in Finder: the page names the board, and the
  // core says the path, of a folder that holds Royal's mark for that board.
  if (method === 'shell.openBoardFolder') {
    const dir = await core.call('boards.folder', { id: (params as { id?: unknown } | null)?.id });
    if (typeof dir !== 'string' || !/^b\d+(-\d+)?$/.test(path.basename(dir))) throw new Error('not a board folder');
    // A check of the window opens nothing outside it: it says what would open.
    if (smokeShot) {
      openedFolder = dir;
      return null;
    }
    const failed = await shell.openPath(dir);
    if (failed) throw new Error(failed);
    return null;
  }
  // Not the folder the app started in: an app the Mac opens starts in /. The
  // terminal asks the core for the work folder (terminal.folder).
  if (method === 'app.info') return { home: os.homedir() };
  if (method === 'shell.pickFolder') {
    // A check of the window picks without the Mac's own dialog.
    if (smokeShot && smokePick) return smokePick;
    const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] });
    return r.canceled ? null : (r.filePaths[0] ?? null);
  }
  if (typeof method !== 'string' || !CORE_METHODS.has(method)) throw new Error(`unknown method: ${String(method)}`);
  return core.call(method, params ?? {});
});

app.setName('Royal');
if (smokeShot) {
  // Keep drawing while the window sits behind others, so the pictures are current.
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
}
// The smoke check runs on a throwaway profile so it never touches real settings.
if (smokeShot && process.env.ROYAL_SMOKE_DATA) app.setPath('userData', process.env.ROYAL_SMOKE_DATA);
// Another data folder by hand (ROYAL_USER_DATA, an absolute path): a trial of the
// packaged app, or a run that must not touch the folder in use. Unset, nothing changes.
else if (process.env.ROYAL_USER_DATA) app.setPath('userData', process.env.ROYAL_USER_DATA);
const ICON = path.join(__dirname, '..', 'ui', 'royal-icon.png');

// One app per data folder (12-23): a second start on the same folder ends at
// once and brings the first one's window forward, so two apps never work on one
// royal.db. Electron's lock is the data folder's ("The single instance lock is
// scoped to the application's user data directory", and a different folder is
// to be set "before calling app.requestSingleInstanceLock()",
// electronjs.org/docs/latest/api/app), so it is taken here, after the folder is
// set: a check on a throwaway folder still runs beside the person's app. macOS
// keeps one app itself when it is opened from the Finder; `open -n` or the
// executable started by hand go past that ("you have to use this method").
const firstApp = app.requestSingleInstanceLock();
if (!firstApp) {
  quitting = true; // nothing to ask about: no core and no terminal was started
  app.quit();
} else {
  app.on('second-instance', () => {
    secondStarts++;
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    // The person asked for the app: it comes to the front over the one in use.
    if (process.platform === 'darwin') app.focus({ steal: true });
  });
}

app.whenReady().then(() => {
  if (!firstApp) return;
  // Packaged builds take the icon from the app bundle; this covers `npm start`.
  if (process.platform === 'darwin') app.dock?.setIcon(ICON);
  core = new CoreClient(path.join(__dirname, '..', 'core', 'main.js'), (name, params) => {
    win?.webContents.send('royal:event', name, params);
  });
  vault = new Vault(path.join(app.getPath('userData'), 'vault'), smokeShot ? standIn : keychain);
  void slackToCore();
  // A connection to Slack may have died while the computer slept.
  powerMonitor.on('resume', () => void core.call('slack.wake', {}).catch(() => undefined));
  createWindow();
});
app.on('before-quit', (e) => {
  if (quitting) return;
  e.preventDefault();
  void askToQuit();
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => core?.stop());
