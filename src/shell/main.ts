// Royal shell: the Electron window. It starts the core as a child process and
// passes messages between the page and the core. Swapping the shell (for
// example to Tauri) should only touch this folder.
import { app, BrowserWindow, dialog, ipcMain, nativeTheme } from 'electron';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as readline from 'node:readline';
import { pathToFileURL } from 'node:url';

const CORE_METHODS = new Set([
  'plugins.list', 'plugins.attach', 'plugins.detach', 'agent.detect', 'agent.authStatus', 'agent.listMcp',
  'ssot.kinds', 'ssot.summary', 'ssot.add', 'ssot.read', 'ssot.detail', 'ssot.remove', 'ssot.find', 'ssot.choose',
  'models.window', 'models.set', 'models.launch',
  'ssot.repos', 'ssot.chooseRepo', 'ssot.links', 'ssot.cutLink', 'scan.plan', 'scan.start', 'scan.state',
  'describe.state', 'describe.start', 'describe.pause',
  'boards.list', 'boards.view', 'boards.open', 'boards.raise', 'boards.press', 'boards.answer', 'boards.stop',
  'iris.state', 'iris.folder', 'iris.send', 'iris.stop', 'iris.reset', 'iris.answer', 'logins.state',
  'terminal.open', 'terminal.write', 'terminal.resize', 'terminal.close',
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
    readline.createInterface({ input: this.proc.stdout }).on('line', (line) => {
      let msg: { id?: number; result?: unknown; error?: { message: string }; event?: string; params?: unknown };
      try {
        msg = JSON.parse(line);
      } catch {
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
      this.proc.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  stop(): void {
    this.proc.stdin.end();
  }
}

let win: BrowserWindow | null = null;
let core: CoreClient;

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
          const shown = await until(`!document.getElementById('iris-main').hidden`, 10_000);
          await core.call('iris.folder', { folder: irisWork });
          await until(`/폴더/.test(document.getElementById('im-folder').textContent)`, 5_000);
          console.log(`smoke: Iris window=${shown}`);
          await shot('iris-1-empty');
          const say = async (text: string): Promise<void> => {
            await run(`(() => { const i = document.getElementById('im-in'); i.value = ${JSON.stringify(text)}; document.getElementById('im-send').click(); })()`);
          };
          await say('MD 보여 줘');
          const replied = await until(`!!document.querySelector('#im-msgs .imai pre')`, 15_000);
          console.log(`smoke: a reply drawn from Markdown=${replied}`);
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
          // A request for work told to Iris: Iris opens a board (판) for it, and
          // from the home screen its card comes up with the board's Preflop plan.
          await say('OPEN BOARD 디스크 경보 보기');
          const opened = await until(`!document.getElementById('board-main').hidden && document.getElementById('iris-main').hidden && /Preflop/.test(document.querySelector('#bd-stages .bdst.now')?.textContent ?? '')`, 15_000);
          console.log(`smoke: Iris opens a board for a request=${opened}: ${String(await run(`[document.getElementById('bd-title').textContent, document.getElementById('bd-state').textContent, document.getElementById('bd-imp').textContent, [...document.querySelectorAll('#boards-side .bdrow')].length].join(' | ')`))}`);
          await shot('board-1-preflop');
          await click('#bd-call');
          const next = await until(`/Showdown/.test(document.querySelector('#bd-stages .bdst.now')?.textContent ?? '') && document.getElementById('bd-call').textContent.includes('끝내기')`, 15_000);
          console.log(`smoke: Call goes on to the next report=${next}`);
          await shot('board-2-call');
          // Iris over the board: the board's news on its screen (the live board).
          await click('#fab');
          const floating = await until(`!document.getElementById('iris-main').hidden && document.getElementById('iris-main').classList.contains('float') && !document.getElementById('board-main').hidden && [...document.querySelectorAll('#im-msgs .imboard')].some((r) => r.textContent.includes('Showdown 보고'))`, 5_000);
          console.log(`smoke: the floating circle opens Iris over the board, with its news=${floating}: ${String(await run(`[...document.querySelectorAll('#im-msgs .imboard')].map((r) => r.textContent).join(' | ')`))}`);
          await shot('board-3-iris-over');
          await click('#fab');
          await click('#bd-close');
          // A new task typed in '새 작업' opens a board too; an approval and a question come on its card.
          await run(`(() => { const i = document.getElementById('hn-in'); i.value = 'TOUCH'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })()`);
          const asked = await until(`!document.getElementById('board-main').hidden && !!document.querySelector('#bd-asks .imask button[id^="bd-allow-"]')`, 15_000);
          console.log(`smoke: an approval card on the board=${asked}`);
          await shot('board-4-approval');
          await run(`document.querySelector('#bd-asks button[id^="bd-allow-"]').click()`);
          const ran = await until(`[...document.querySelectorAll('#bd-msgs .imai')].some((x) => x.textContent === 'done') && !document.querySelector('#bd-asks .imask')`, 15_000);
          console.log(`smoke: allowed and answered=${ran}`);
          const raise = async (text: string): Promise<void> => {
            await until(`!document.getElementById('bd-raise').disabled`, 10_000);
            await run(`(() => { const i = document.getElementById('bd-in'); i.value = ${JSON.stringify(text)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' })); })()`);
          };
          await raise('ASK');
          const question = await until(`!!document.querySelector('#bd-asks .imopt')`, 15_000);
          console.log(`smoke: a question card on the board=${question}`);
          await shot('board-5-question');
          await run(`(() => { [...document.querySelectorAll('#bd-asks .imopt')].find((b) => b.textContent.startsWith('Blue')).click(); [...document.querySelectorAll('#bd-asks button')].find((b) => b.textContent === '답하기').click(); })()`);
          const answered = await until(`[...document.querySelectorAll('#bd-msgs .imai')].some((x) => x.textContent === 'Blue')`, 15_000);
          console.log(`smoke: the answer came back=${answered}`);
          // A long think shows itself: '생각 중' and the seconds.
          await raise('SLOW');
          const thinking = await until(`/생각 중 · \\d+초/.test(document.querySelector('#bd-msgs .imwork')?.textContent ?? '')`, 10_000);
          console.log(`smoke: a quiet think shows its seconds=${thinking}: ${String(await run(`document.querySelector('#bd-msgs .imwork')?.textContent ?? ''`))}`);
          await shot('board-6-thinking');
          await click('#bd-call');
          await until(`document.getElementById('bd-call').textContent === 'Call'`, 10_000);
          await click('#bd-close');
          const home = await until(`document.getElementById('board-main').hidden && !document.getElementById('iris-main').hidden && !document.getElementById('iris-main').classList.contains('float') && !document.getElementById('fab').hidden && [...document.querySelectorAll('#im-msgs .imboard')].map((r) => r.dataset.board).join() === '1,2'`, 5_000);
          await shot('iris-5-news');
          console.log(`smoke: closing the card goes back to Iris, the circle stays=${home}`);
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
          await core.call('describe.start', {});
          let st = { running: true, starting: false, links: { confirmed: -1 } };
          for (let i = 0; i < 150 && (st.running || st.starting); i++) {
            await wait(200);
            st = (await core.call('describe.state', {})) as typeof st;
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

ipcMain.handle('royal:call', async (event, method: unknown, params: unknown) => {
  // Only our own page may call in.
  const from = event.senderFrame?.url ?? '';
  if (from.split('?')[0] !== uiUrl()) throw new Error('caller not allowed');
  if (method === 'app.info') return { cwd: process.cwd(), home: os.homedir() };
  if (method === 'shell.pickFolder') {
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
const ICON = path.join(__dirname, '..', 'ui', 'royal-icon.png');

app.whenReady().then(() => {
  // Packaged builds take the icon from the app bundle; this covers `npm start`.
  if (process.platform === 'darwin') app.dock?.setIcon(ICON);
  core = new CoreClient(path.join(__dirname, '..', 'core', 'main.js'), (name, params) => {
    win?.webContents.send('royal:event', name, params);
  });
  createWindow();
});
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => core?.stop());
