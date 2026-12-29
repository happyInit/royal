// Registering an agent: one button per agent on the first screen (and in the
// login list). Pressing it registers the agent and does what is missing, each
// step in a terminal the user can watch: the maker's official installer when
// the agent is not on this computer, then the agent's own sign-in (behind, as
// its page opens in the browser: signin.ts). If a step
// does not finish, a new registration is undone and the button stays.
import { $, el, errText, patch } from './dom';
import { changed, isUsable, plugins, refreshPlugin, setRegistered, type PluginView } from './state';
import { signIn } from './signin';
import { openTab } from './terminals';
import { toast } from './toasts';

type Tone = 'wait' | 'bad';

const running = new Set<string>();
const notes = new Map<string, { text: string; tone: Tone }>();
let home = '';

export const isRunning = (id: string): boolean => running.has(id);

function note(id: string, text: string, tone: Tone): void {
  notes.set(id, { text, tone });
  changed();
}

export async function connect(id: string): Promise<void> {
  const start = plugins.get(id);
  if (!start || running.has(id)) return;
  const name = start.name;
  const wasRegistered = start.attached;
  running.add(id);
  notes.delete(id);
  const stop = async (text: string): Promise<void> => {
    if (!wasRegistered) await setRegistered(id, false).catch(() => undefined);
    note(id, text, 'bad');
    toast(name, text, 'red');
  };
  try {
    // Pressing the button is the consent. Registering first lets the core read
    // the sign-in state and open the install and sign-in terminals.
    if (!wasRegistered) await setRegistered(id, true);
    let v = await refreshPlugin(id, true);
    if (!v?.detection?.selected) {
      note(id, '설치 중입니다. 아래 터미널에서 진행을 볼 수 있습니다.', 'wait');
      const code = await openTab('install', id, `${name} 설치`, home);
      v = await refreshPlugin(id, true);
      if (!v?.detection?.selected) {
        await stop(
          code === null
            ? '설치를 멈췄습니다. 다시 누르면 처음부터 합니다.'
            : code === 0
              ? '설치는 끝났는데 깔린 곳을 찾지 못했습니다. 터미널 내용을 확인하세요.'
              : `설치가 끝나지 않았습니다(코드 ${code}). 터미널 내용을 보고 다시 누르세요.`,
        );
        return;
      }
    }
    if (v.auth?.state !== 'loggedIn') {
      note(id, '로그인 중입니다. 열린 브라우저에서 로그인을 마치세요.', 'wait');
      const signedIn = async (): Promise<boolean> => (v = await refreshPlugin(id, false))?.auth?.state === 'loggedIn';
      const worked = await signIn(`agent:${id}`, { kind: 'login', plugin: id, title: `${name} 로그인`, cwd: home, worked: signedIn });
      // (Closed before it ended, it may have signed in all the same.)
      if (!worked && !(await signedIn())) {
        await stop('로그인이 끝나지 않았습니다. 다시 누르세요.');
        return;
      }
    }
    notes.delete(id);
    toast('Iris', `${name}를 등록했습니다. ${v.detection?.selected?.version ?? ''} · 로그인됨.`, 'green');
  } catch (e) {
    await stop(`멈췄습니다: ${errText(e)}`);
  } finally {
    running.delete(id);
    changed();
  }
}

// The maker and what is on this computer, in one line.
export function foundLine(v: PluginView): string {
  if (!v.detection) return v.busy ? `${v.publisher} · 찾는 중` : v.publisher;
  const s = v.detection.selected;
  return `${v.publisher} · ${s ? s.version : '없음, 누르면 설치'}`;
}

export function renderRegister(): void {
  // Drawn aside and laid over what is there (patch): a button under the mouse stays the same button.
  const box = el('div');
  for (const v of plugins.values()) {
    const col = el('div', 'reg');
    const b = el('button', 'sb pri big');
    b.id = `reg-${v.id}`;
    const now = running.has(v.id);
    b.disabled = now || isUsable(v);
    b.textContent = now ? `${v.name} 등록 중` : isUsable(v) ? `${v.name} 연결됨` : v.attached ? `${v.name} 다시 연결` : `${v.name} 등록하기`;
    b.onclick = () => void connect(v.id);
    const n = notes.get(v.id);
    const line = el('div', `rn ${n ? n.tone : 'muted'}`, n ? n.text : foundLine(v));
    line.dataset.note = v.id;
    col.append(b, line);
    box.append(col);
  }
  patch($('regs'), [...box.childNodes]);
}

export function initRegister(o: { home: string }): void {
  home = o.home;
}
