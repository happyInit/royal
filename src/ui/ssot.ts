// The SSOT step. On first run it follows agent registration, like a setup
// wizard. What this computer has is listed first: choosing there only marks
// things, and what was chosen is read later, all together. A source can also
// be added at once (a repo by its address or its folder) by typing or pasting
// where it is, dropping the folder on the step, or picking it, and the core
// counts what it holds. "나중에" skips it; the SSOT line in the side list opens it again.
import type { CatalogSummary, SourceSummary } from '../core/ssot/catalog';
import { coveredBy } from '../core/ssot/cover';
import type { Found, FoundGroup, FoundRepo } from '../core/ssot/finders';
import { call, onEvent, pathOf } from './bridge';
import { lookAtSignIn, signIn, signingIn } from './signin';
import { ask } from './ask';
import { $, el, errText, load, patch, save } from './dom';
import { changed, reopenedStep, reopenStep } from './state';
import { toast } from './toasts';
import { W } from './words';

import { scanRunning } from './scan';

type Setup = 'open' | 'done' | 'later';

let summary: CatalogSummary | null = null;
let adding = false;

// What was found on this computer, by group, as the core reports it.
const ORDER: [string, string][] = [['repo', '레포 폴더'], ['github', 'GitHub'], ['aws', 'AWS'], ['kube', 'Kubernetes'], ['mcp', '에이전트 도구(MCP)']];
let found = new Map<string, FoundGroup>();
let finding = false;
let foundOnce = false;
const toggling = new Set<string>();
// The repos under each chosen GitHub account or organization, listed (names
// only) once it is chosen; the person can turn each one on or off.
const repoLists = new Map<string, FoundRepo[] | 'loading' | { error: string }>();
const openOwners = new Set<string>();

const n = (v: number): string => v.toLocaleString('ko-KR');
const day = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString('ko-KR', { month: '2-digit', day: '2-digit' }) : '');

const setup = (): Setup => load<Setup>('royal.setup.ssot', 'open');

// The center shows this step on first run, or when the side list asked for it.
export const ssotShown = (): boolean => reopenedStep() === 'ssot' || (reopenedStep() === null && setup() === 'open');

function close(state: Setup): void {
  save('royal.setup.ssot', state);
  reopenStep(null);
}

function why(e: unknown): string {
  const m = errText(e);
  if (m.includes('credentials in address')) return '주소에 로그인 정보(토큰이나 비밀번호)가 들어 있습니다. 빼고 넣어 주세요. 로그인은 git이 따로 합니다.';
  const dup = /already registered: (.+)$/.exec(m);
  if (dup) return `이미 등록된 레포입니다(${dup[1]}). 같은 레포는 한 번만 셉니다.`;
  if (m.includes('an account page')) return '레포가 아니라 계정(조직) 주소입니다. 레포 주소를 넣어 주세요(예: https://github.com/조직/레포).';
  if (m.includes('cannot download')) {
    if (/repository not found|does not appear|does not exist/i.test(m)) return '레포를 찾지 못했습니다. 주소가 맞는지, 지금 로그인한 계정이 이 레포를 볼 수 있는지 확인하세요.';
    if (/not found/i.test(m)) return '레포 주소가 아닌 것 같습니다. 레포의 주소를 넣어 주세요.';
    if (/auth|username|password|terminal prompts|permission denied|publickey/i.test(m)) return '레포를 받으려면 로그인이 필요합니다. 터미널에서 git이 이 주소를 받을 수 있게 로그인해 주세요.';
    if (/resolve host|could not connect|timed out|network/i.test(m)) return '주소의 서버에 닿지 못했습니다. 주소와 네트워크를 확인하세요.';
    return '레포를 받지 못했습니다. 주소와 권한을 확인하세요.';
  }
  if (m.includes('not a repo address') || m.includes('no source kind')) return '레포 주소로 읽을 수 없습니다.';
  if (m.includes('not a folder')) return '그런 폴더가 없습니다.';
  if (m.includes('not a git repo')) return 'git 레포가 아닙니다.';
  if (m.includes('pick the top folder')) return '레포의 맨 위 폴더로 바꿔 넣었습니다. Enter를 누르면 추가합니다.';
  if (m.includes('no commits')) return '커밋이 없는 레포입니다.';
  return m;
}

// Reads the summary again. Changes come in bursts (a description per item, a
// card of links): a read asked while one is going makes one more read after
// it, and every caller waits for the read that saw its change.
let loading: Promise<void> | null = null;
let again = false;
export function loadSsot(): Promise<void> {
  if (loading) {
    again = true;
    return loading;
  }
  loading = (async () => {
    try {
      do {
        again = false;
        summary = await call<CatalogSummary>('ssot.summary');
        changed();
      } while (again);
    } finally {
      loading = null;
    }
  })();
  return loading;
}

// Adds the place at an address: typed, pasted, dropped or picked. The core
// tells the kinds apart (a repo's address or a folder on this computer).
async function add(address: string): Promise<void> {
  const location = address.trim();
  if (!location || adding) return;
  const input = $<HTMLInputElement>('ssot-path');
  adding = true;
  changed();
  try {
    const id = await call<number>('ssot.add', { location });
    input.value = '';
    await loadSsot();
    const s = summary?.sources.find((x) => x.id === id);
    if (s) toast(W.ssot, `${s.name}: ${counts(s)}`, 'green');
  } catch (e) {
    // A folder inside a repo: the repo's top folder goes in the box instead.
    input.value = /pick the top folder of the repo: (.+)$/.exec(errText(e))?.[1] ?? location;
    toast(W.ssot, why(e), 'red');
  } finally {
    adding = false;
    changed();
    input.focus();
  }
}

// Machine-made items (for example CI-rendered output) are shown apart, never
// mixed in. Items of which only the kind and name were kept are counted too.
const counts = (s: SourceSummary): string =>
  `${s.partLabel} ${n(s.parts)} · 항목 ${n(s.items)}${s.generated ? ` · 기계가 만든 것 ${n(s.generated)}` : ''}${s.nameOnly ? ` · 이름만 남김 ${n(s.nameOnly)}` : ''} · 읽지 않음 ${n(s.unread)} · 못 읽음 ${n(s.failed)}`;

// Looks once when the step first shows, and again on "다시 찾기". Nothing is
// read from what is found here: what was chosen is read later, all together.
// Asked for while it looks: something changed that the look under way may not have seen.
let findAgain = false;
async function find(): Promise<void> {
  if (finding) {
    findAgain = true;
    return;
  }
  finding = true;
  foundOnce = true;
  found = new Map();
  changed();
  try {
    for (const g of await call<FoundGroup[]>('ssot.find')) found.set(g.kind, g);
  } catch (e) {
    toast(W.ssot, `찾지 못했습니다. ${why(e)}`, 'red');
  } finally {
    finding = false;
    changed();
    if (findAgain) {
      findAgain = false;
      void find();
    }
  }
}

const foundKey = (g: FoundGroup, it: Found): string => `${g.kind}\u0000${it.address ?? it.name}`;

async function toggle(g: FoundGroup, it: Found): Promise<void> {
  const key = foundKey(g, it);
  if (toggling.has(key)) return;
  toggling.add(key);
  changed();
  // Taking back a repo folder that is in the SSOT already takes it out.
  const on = !(it.chosen || it.added);
  try {
    const r = await call<{ chosen: boolean; added: boolean }>('ssot.choose', { kind: g.kind, name: it.name, address: it.address, on });
    it.chosen = r.chosen;
    it.added = r.added;
    if (g.kind === 'repo' && !on) await loadSsot();
  } catch (e) {
    toast(W.ssot, why(e), 'red');
  } finally {
    toggling.delete(key);
    changed();
  }
}

const STATE_TEXT: Record<Found['state'], string> = { ready: '로그인됨', 'signed-out': '로그인 풀림', unknown: '' };

async function listRepos(login: string): Promise<void> {
  repoLists.set(login, 'loading');
  changed();
  try {
    repoLists.set(login, await call<FoundRepo[]>('ssot.repos', { login }));
  } catch (e) {
    repoLists.set(login, { error: why(e) });
  }
  changed();
}

async function toggleRepo(r: FoundRepo): Promise<void> {
  const on = !r.on;
  try {
    await call('ssot.chooseRepo', { identity: r.identity, on });
    r.on = on;
  } catch (e) {
    toast(W.ssot, why(e), 'red');
  }
  changed();
}

// A chosen thing that is reached one of several ways (a Kubernetes cluster's
// contexts, an AWS account's roles): one line, the ways as chips, one picked.
// Shown even with a single way, so the person sees what it reaches with.
function waysLine(label: string, it: Found, wayName: string, pick: (way: string) => void): HTMLDivElement {
  const line = el('div', 'fways');
  line.append(el('span', 'fwl', `${label} · ${wayName}`));
  for (const w of it.ways ?? []) {
    const b = el('button', `chip way${it.way === w ? ' on' : ''}`, w);
    b.onclick = () => {
      if (it.way !== w) pick(w);
    };
    line.append(b);
  }
  if (!it.way) line.append(el('span', 'fnote', (it.ways ?? []).length ? '하나를 고르세요' : '고를 것이 없습니다'));
  return line;
}

// The role last picked for an AWS account: a new account that has a role of
// that name starts with it (it follows the person's own pick, not a guess).
let lastRole: string | undefined;

async function chooseWithWay(kind: string, key: string, it: Found, on: boolean, way: string | undefined): Promise<void> {
  try {
    await call('ssot.choose', { kind, name: key, on, way });
    it.chosen = on;
    it.way = on ? way : undefined;
    if (on && way && kind === 'aws-account') lastRole = way;
  } catch (e) {
    toast(W.ssot, why(e), 'red');
  }
  changed();
}

function firstWay(it: Found, follow?: string): string | undefined {
  const ways = it.ways ?? [];
  if (follow && ways.includes(follow)) return follow;
  return ways.length === 1 ? ways[0] : undefined;
}

// An AWS sign-in: its state, a login button when it is signed out, its
// accounts as chips, and a role line under each chosen account.
function awsLogin(it: Found): HTMLDivElement {
  const box = el('div', 'frepos');
  const head = el('div', 'frhead');
  const accounts = it.parts ?? [];
  head.append(el('span', undefined, it.state === 'ready' ? `${it.name} · 로그인됨 · 계정 ${n(accounts.length)}개` : it.state === 'signed-out' ? `${it.name} · 로그인이 필요합니다` : `${it.name} · ${it.note ?? ''}`));
  if (it.state !== 'ready' && it.login) {
    const key = `aws:${it.login}`;
    const now = signingIn(key);
    if (now) head.append(el('span', 'wait', '진행 중'), button(`aws-look-${it.login}`, '보기', 'x', () => lookAtSignIn(key)));
    head.append(
      button(`aws-login-${it.login}`, now ? '다시' : '로그인', 'x', () => {
        void signIn(key, { kind: 'aws-login', title: 'AWS 로그인', login: it.login, worked: (code) => Promise.resolve(code === 0) }).then((r) => (r === null ? undefined : find()));
      }),
    );
  }
  box.append(head);
  if (!accounts.length) return box;
  const chips = el('div', 'fchips');
  for (const a of accounts) {
    const b = el('button', `chip unknown${a.chosen ? ' on' : ''}`, a.name);
    b.title = `역할 ${n((a.ways ?? []).length)}개${a.chosen ? ' · 고름 · 누르면 뺌' : ' · 누르면 고름'}`;
    b.onclick = () => void chooseWithWay('aws-account', `${it.key}/${a.key}`, a, !a.chosen, a.chosen ? undefined : firstWay(a, lastRole));
    chips.append(b);
  }
  box.append(chips);
  for (const a of accounts.filter((x) => x.chosen)) box.append(waysLine(a.name, a, '역할', (w) => void chooseWithWay('aws-account', `${it.key}/${a.key}`, a, true, w)));
  return box;
}

// One line per chosen account or organization: how many of its repos are read,
// and "고르기" to turn single repos on or off.
function ownerRepos(o: Found): HTMLDivElement {
  const box = el('div', 'frepos');
  box.dataset.owner = o.name;
  const list = repoLists.get(o.name);
  if (list === undefined) void listRepos(o.name);
  if (list === undefined || list === 'loading') {
    box.append(el('span', 'fnote', `${o.name}: 레포 목록을 받는 중`));
    return box;
  }
  if (!Array.isArray(list)) {
    box.append(el('span', 'fnote', `${o.name}: 레포 목록을 받지 못했습니다. ${list.error}`));
    return box;
  }
  const read = list.filter((r) => r.on && !r.added).length;
  const off = list.filter((r) => !r.on && !r.added).length;
  const added = list.filter((r) => r.added).length;
  const head = el('div', 'frhead');
  const line = el('span', undefined, `${o.name}: 읽을 레포 ${n(read)}${off ? ` · 빼 둔 것 ${n(off)}` : ''}${added ? ` · 이미 든 것 ${n(added)}` : ''}`);
  line.title = '보관된 레포와 빈 레포는 처음부터 빼 둡니다. 읽은 것에서 뺀 레포도 여기서 꺼집니다. 고르기에서 넣고 뺄 수 있습니다.';
  const open = openOwners.has(o.name);
  const t = button(`repos-${o.name}`, open ? '접기' : '고르기', 'x', () => {
    if (open) openOwners.delete(o.name);
    else openOwners.add(o.name);
    changed();
  });
  head.append(line, t);
  box.append(head);
  if (open) {
    const chips = el('div', 'fchips');
    for (const r of list) {
      const b = el('button', `chip${r.added || r.on ? ' on' : ''}${r.archived || r.empty ? ' dim' : ''}`, r.name);
      b.title = [r.archived ? '보관됨' : '', r.empty ? '빈 레포' : '', r.added ? W.inIt : r.on ? '읽음 · 누르면 뺌' : '누르면 읽음'].filter(Boolean).join(' · ');
      b.disabled = !!r.added;
      b.onclick = () => void toggleRepo(r);
      chips.append(b);
    }
    box.append(chips);
  }
  return box;
}

function tip(it: Found, via: Found | undefined): string {
  if (via) return `GitHub로 함께 읽음(${via.name})`;
  if (it.added) return `${W.inIt} · 누르면 뺌`;
  return it.chosen ? `고름 · ${W.whenBuilding} 읽음` : '누르면 고름';
}

function renderFound(): void {
  // Drawn aside and laid over what is there (patch): a chip under the mouse stays the same chip.
  const box = el('div');
  const head = el('div', 'fhead');
  head.append(el('b', undefined, '이 컴퓨터에서 찾은 것'), button('ssot-refind', finding ? '찾는 중' : '다시 찾기', 'x', () => void find(), finding));
  box.append(head);
  // A repo under a chosen GitHub account or organization is read from GitHub with it.
  const owners = (found.get('github')?.items ?? []).filter((o) => o.chosen);
  for (const [kind, label] of ORDER) {
    const g = found.get(kind);
    const row = el('div', 'frow');
    row.dataset.found = kind;
    const chips = el('div', 'fchips');
    let covered = 0;
    if (!g) chips.append(el('span', 'fnote', finding ? '찾는 중' : ''));
    else if (g.items.length === 0) chips.append(el('span', 'fnote', g.empty ?? ''));
    else if (kind === 'aws' && g.items.some((it) => it.login)) for (const it of g.items) chips.append(awsLogin(it));
    else if (kind === 'kube') {
      for (const it of g.items) {
        const b = el('button', `chip unknown${it.chosen ? ' on' : ''}`, it.name);
        b.title = [it.note, `연결 ${n((it.ways ?? []).length)}개`, it.chosen ? '고름 · 누르면 뺌' : '누르면 고름'].filter(Boolean).join(' · ');
        b.onclick = () => void chooseWithWay('kube', it.key ?? it.name, it, !it.chosen, it.chosen ? undefined : firstWay(it));
        chips.append(b);
      }
      for (const it of g.items.filter((x) => x.chosen)) chips.append(waysLine(it.name, it, '연결', (w) => void chooseWithWay('kube', it.key ?? it.name, it, true, w)));
    } else
      for (const it of g.items) {
        const via = kind === 'repo' && !it.added ? coveredBy(it.identity, owners) : undefined;
        if (via) covered++;
        const b = el('button', `chip ${it.state}${it.chosen || it.added || via ? ' on' : ''}${via ? ' via' : ''}`, it.name);
        b.title = [it.note, kind === 'repo' ? '' : STATE_TEXT[it.state], tip(it, via)].filter(Boolean).join(' · ');
        b.disabled = !!via || toggling.has(foundKey(g, it));
        b.onclick = () => void toggle(g, it);
        chips.append(b);
      }
    if (covered) chips.append(el('span', 'fnote legend', '점선은 고른 GitHub에서 함께 읽는 레포입니다. 따로 고르지 않아도 됩니다.'));
    if (kind === 'github') for (const o of owners) chips.append(ownerRepos(o));
    row.append(el('div', 'fl', g?.label ?? label), chips);
    box.append(row);
  }
  patch($('ssot-found'), [...box.childNodes]);
}

function button(id: string, label: string, cls: string, run: () => void, disabled = false): HTMLButtonElement {
  const b = el('button', cls, label);
  b.id = id;
  b.disabled = disabled;
  b.onclick = run;
  return b;
}

// Taking a source out cannot be undone (its copy, items and descriptions go),
// so it is asked first. The core also takes back the choice that would read it again.
async function drop(s: SourceSummary): Promise<void> {
  const what = s.kind === 'remote' ? '받아 둔 사본, ' : '';
  const keep = s.kind === 'repo' ? ' 폴더는 그대로 둡니다.' : '';
  const yes = await ask(`${s.name} 빼기`, [`${what}읽은 항목 ${n(s.items)}개와 그 설명을 지웁니다.${keep}`, 'SSOT 구성을 다시 해도 읽지 않습니다. 다시 넣으려면 SSOT 구성에서 다시 고르거나 주소로 넣으세요.'], '빼기');
  if (!yes) return;
  try {
    await call('ssot.remove', { id: s.id });
  } catch (e) {
    toast(W.ssot, why(e), 'red');
  }
}

function sourceRow(s: SourceSummary): HTMLDivElement {
  const row = el('div', 'srow');
  row.dataset.source = String(s.id);
  const left = el('div');
  left.append(el('b', undefined, s.name), el('div', 'sc', s.reading ? '읽는 중' : `${s.label} · ${s.how ?? ''} · ${day(s.versionAt)}`));
  const acts = el('span', 'sact');
  acts.append(
    button(`ssot-read-${s.id}`, '다시 읽기', 'x', () => void call('ssot.read', { id: s.id }).catch((e) => toast(W.ssot, why(e), 'red')), s.reading),
    button(`ssot-drop-${s.id}`, '빼기', 'x', () => void drop(s), s.reading),
  );
  row.append(left, acts, el('div', 'snum', counts(s)));
  // The deploy items this repo is linked to by a deploy document (J-55 · J-60).
  if (s.linksConfirmed > 0) row.append(linksLine(s));
  return row;
}

// Links opened under a source row, with the reason and a button to cut one.
const openLinks = new Map<number, LinkRow[]>();
interface LinkRow {
  from: number;
  to: number;
  kind: string;
  name: string;
  where: string;
  part: string;
  evidence: string;
}
// What in the deploy document points at the repo.
const REASON: Record<string, string> = { repo: '레포 주소', image: '이미지 이름' };

function linksLine(s: SourceSummary): HTMLDivElement {
  const box = el('div', 'slinks');
  const load = (): Promise<LinkRow[]> => call<LinkRow[]>('ssot.links', { source: s.id }).catch(() => []);
  const head = el('button', 'x', `${W.link} ${n(s.linksConfirmed)} ${openLinks.has(s.id) ? '▾' : '▸'}`);
  head.id = `ssot-links-${s.id}`;
  head.onclick = async () => {
    if (openLinks.has(s.id)) openLinks.delete(s.id);
    else openLinks.set(s.id, await load());
    changed();
  };
  const top = el('div');
  top.append(head);
  box.append(top);
  for (const l of openLinks.get(s.id) ?? []) {
    const r = el('div', 'slink sure');
    r.append(el('span', 'sln', `${l.kind} ${l.name}`), el('span', 'slw', `${l.where}: ${l.part}`), el('span', 'slr', REASON[l.evidence] ?? l.evidence));
    const b = el('button', 'x', '끊기');
    b.onclick = async () => {
      await call('ssot.cutLink', { from: l.from, to: l.to }).catch((e) => toast(W.ssot, why(e), 'red'));
      if (openLinks.has(s.id)) openLinks.set(s.id, await load());
      changed();
    };
    r.append(b);
    box.append(r);
  }
  return box;
}

// What was read stays folded in one line with its numbers; pressing it opens
// the list (12-21, the person: a long list running down the window was hard to use).
let readOpen = false;

export function renderSsot(): void {
  if (!$('setup-ssot').hidden && !foundOnce) void find();
  renderFound();
  const t = summary?.totals;
  const sources = summary?.sources ?? [];
  $('ssot-title').textContent = sources.length ? W.ssot : W.makeAsk;

  const body = el('div');
  if (t && sources.length) {
    const total = el('button', 'ssot-total', `${W.readList} ${readOpen ? '▾' : '▸'}  출처 ${n(t.sources)} · 항목 ${n(t.items)} · 기계가 만든 것 ${n(t.generated)} · 설명됨 ${n(t.described)} · 설명 없음 ${n(t.undescribed)}${t.nameOnly ? ` · 이름만 남김 ${n(t.nameOnly)}` : ''} · 읽지 않음 ${n(t.unread)} · 못 읽음 ${n(t.failed)}`);
    total.id = 'ssot-total';
    total.onclick = () => {
      readOpen = !readOpen;
      changed();
    };
    body.append(total);
    if (readOpen) {
      const rows = el('div', 'ssot-rows');
      for (const s of sources) rows.append(sourceRow(s));
      body.append(rows);
    }
  }
  patch($('ssot-body'), [...body.childNodes]);
  // The address box stays in the page (not redrawn), so typing survives a redraw.
  $<HTMLInputElement>('ssot-path').disabled = adding;
  const addBtn = $<HTMLButtonElement>('ssot-add');
  addBtn.disabled = adding;
  addBtn.textContent = adding ? '읽는 중' : '추가';
  $<HTMLButtonElement>('ssot-pick').disabled = adding;
  const picked = [...found.values()].some((g) => g.items.some((i) => i.chosen || i.added));
  // The steps go SSOT → 모델 → SSOT 구성, on first run and opened again alike.
  // On first run "다음" (or "나중에" with nothing chosen) ends this step; opened
  // again from the side list, "닫기" closes it and "다음" goes on to the model window.
  const first = setup() === 'open';
  patch(
    $('ssot-btns'),
    first
      ? [sources.length || picked ? button('ssot-next', '다음', 'sb pri', () => close('done')) : button('ssot-later', '나중에', 'sb', () => close('later'))]
      : [button('ssot-close', '닫기', 'sb', () => reopenStep(null)), button('ssot-next', '다음', 'sb pri', () => reopenStep('models'))],
  );

  // The side line: what the SSOT holds, or the reading going on (it opens the reading).
  const line = el('div', 'gl tog');
  line.id = 'ssot-open';
  const reading = scanRunning();
  line.append(el('span', undefined, `${W.ssot} ▸`), el('span', 'cnt', reading ? `${W.building} ${n(reading.done)}/${n(reading.total)}` : t && sources.length ? `출처 ${n(t.sources)} · 항목 ${n(t.items)}` : '없음'));
  line.onclick = () => reopenStep(reading ? 'scan' : 'ssot');
  patch($('ssot-side'), [line]);
}

export function initSsot(): void {
  onEvent((name, params) => {
    if (name === 'ssot.changed') void loadSsot();
    if (name === 'ssot.found' && finding) {
      const g = params as FoundGroup;
      found.set(g.kind, g);
      changed();
    }
  });
  const input = $<HTMLInputElement>('ssot-path');
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) void add(input.value);
  });
  $('ssot-add').onclick = () => void add(input.value);
  $('ssot-pick').onclick = () => void call<string | null>('shell.pickFolder').then((dir) => (dir ? add(dir) : undefined));

  // A folder dropped anywhere on the step is added. Elsewhere a dropped file does nothing.
  const pane = $('setup-ssot');
  let over = 0;
  const leave = (): void => {
    over = 0;
    pane.classList.remove('drop');
  };
  pane.addEventListener('dragenter', (e) => {
    e.preventDefault();
    over++;
    pane.classList.add('drop');
  });
  pane.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  pane.addEventListener('dragleave', () => {
    if (--over <= 0) leave();
  });
  pane.addEventListener('drop', (e) => {
    e.preventDefault();
    leave();
    const file = e.dataTransfer?.files[0];
    const dropped = (file ? pathOf(file) : '') || (e.dataTransfer?.getData('text/plain') ?? '');
    if (dropped.trim()) void add(dropped);
  });
  document.addEventListener('drop', (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
}
