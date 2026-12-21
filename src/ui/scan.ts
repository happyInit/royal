// The scan step: after the model window, everything chosen is read in one go.
// It shows what will be read, then the progress, then what came of it. The
// program reads here, so no AI and no weekly usage. On first run it comes
// last before the board; the SSOT step's "다음" opens it again later.
import type { ScanPlan, ScanProgress } from '../core/ssot/scan';
import { call, onEvent } from './bridge';
import { describeState } from './describe';
import { $, el, errText, load, patch, save } from './dom';
import { changed, reopenedStep, reopenStep } from './state';
import { toast } from './toasts';
import { W } from './words';

type Setup = 'open' | 'done';

let plan: ScanPlan | null = null;
let progress: ScanProgress | null = null;
let planning = false;
let shownBefore = false;
let drawn = '';

const setup = (): Setup => load<Setup>('royal.setup.scan', 'open');

export const scanShown = (): boolean => reopenedStep() === 'scan' || (reopenedStep() === null && setup() === 'open');

const n = (v: number): string => v.toLocaleString('ko-KR');
const size = (kb: number): string => (kb >= 1024 ? `약 ${n(Math.round(kb / 1024))}MB` : `약 ${n(kb)}KB`);
const LATER: Record<string, string> = { aws: 'AWS', mcp: '에이전트 도구(MCP)', kube: 'Kubernetes' };

async function loadPlan(): Promise<void> {
  if (planning) return;
  planning = true;
  changed();
  try {
    const [p, g] = await Promise.all([call<ScanPlan>('scan.plan'), call<ScanProgress>('scan.state')]);
    plan = p;
    // A read that ended before this step was opened again is not shown; one still running is.
    progress = g.running ? g : null;
  } catch (e) {
    toast(W.build, errText(e), 'red');
  } finally {
    planning = false;
    changed();
  }
}

async function start(): Promise<void> {
  try {
    progress = await call<ScanProgress>('scan.start');
  } catch (e) {
    toast(W.build, errText(e), 'red');
  }
  changed();
}

// Closes the step. A reading that goes on is kept: the side list shows it and
// its end is told.
function finish(): void {
  save('royal.setup.scan', 'done');
  plan = null;
  if (!progress?.running) progress = null;
  shownBefore = false;
  reopenStep(null);
}

// The reading going on now, for the side list.
export const scanRunning = (): ScanProgress | null => (progress?.running ? progress : null);

function button(id: string, label: string, cls: string, run: () => void, disabled = false): HTMLButtonElement {
  const b = el('button', cls, label);
  b.id = id;
  b.disabled = disabled;
  b.onclick = run;
  return b;
}

function row(label: string, text: string): HTMLDivElement {
  const r = el('div', 'frow');
  r.append(el('div', 'fl', label), el('div', 'fchips', text));
  return r;
}

// The plan before reading: what comes from where, and what waits for a later step.
function planBox(p: ScanPlan): HTMLDivElement {
  const box = el('div', 'found');
  const folders = p.targets.filter((t) => t.kind === 'repo');
  if (folders.length) box.append(row('레포 폴더', `${n(folders.length)}개: ${folders.map((t) => t.name).join(', ')}`));
  const aws = p.targets.filter((t) => t.kind === 'aws');
  if (aws.length) box.append(row('AWS 계정', `${n(aws.length)}개: ${aws.map((t) => t.name).join(', ')} (고른 역할로 목록만 읽음)`));
  for (const o of p.owners) box.append(row(`GitHub ${o.login}`, o.error ? `목록을 받지 못했습니다. ${o.error}` : `레포 ${n(o.read)}개${o.read ? ` (${size(o.size)}, 기록 전체 기준이라 받는 양은 더 적음)` : ''}${o.added ? ` · 이미 든 것 ${n(o.added)}` : ''}${o.off ? ` · 빼 둔 것 ${n(o.off)}` : ''}`));
  for (const l of p.later) box.append(row(LATER[l.kind] ?? l.kind, `${n(l.n)}개 고름. ${l.why}`));
  if (!box.childElementCount) box.append(row('고른 것', '읽을 것이 없습니다.'));
  return box;
}

function progressBox(g: ScanProgress): HTMLDivElement {
  const box = el('div', 'scanbox');
  const bar = el('div', 'sbar');
  const fill = el('span');
  fill.style.width = `${g.total ? Math.round((g.done / g.total) * 100) : 100}%`;
  bar.append(fill);
  box.append(bar, el('div', 'snum', `${n(g.done)} / ${n(g.total)} · 새로 읽음 ${n(g.added)}${g.already ? ` · 이미 있음 ${n(g.already)}` : ''}${g.failed.length ? ` · 못 읽음 ${n(g.failed.length)}` : ''}`));
  if (g.running && g.reading.length) box.append(el('div', 'mnote', `읽는 중: ${g.reading.join(', ')}`));
  if (!g.running && g.failed.length) {
    const list = el('div', 'found');
    for (const f of g.failed) list.append(row(f.name, f.reason));
    box.append(list);
  }
  return box;
}

export function renderScan(): void {
  const visible = !$('setup-scan').hidden;
  if (visible && !shownBefore) {
    shownBefore = true;
    void loadPlan();
  }
  if (!visible) shownBefore = false;
  const key = JSON.stringify([plan, progress, planning, setup(), describeState()]);
  if (key === drawn) return;
  drawn = key;
  const first = setup() === 'open';
  // Drawn aside and laid over what is there (patch): the buttons stay in place while the reading counts.
  const body = el('div');
  const running = !!progress?.running;
  const ended = !!progress && !progress.running && !!progress.endedAt;
  $('scan-title').textContent = running ? W.building : ended ? W.built : W.buildAsk;
  if (running || ended) body.append(progressBox(progress!));
  if (running) body.append(el('div', 'mnote', '닫아도 읽기는 뒤에서 이어집니다. 옆 칸 SSOT 줄에 진행이 보입니다.'));
  // After the program's reading, an AI writes the places' descriptions in the background (J-56).
  const d = describeState();
  if (ended && d && d.places) {
    const who = d.model ? `${d.model} 모델` : '단순한 일 모델';
    body.append(
      el('div', 'mnote', d.blocked ? `설명 달기: ${d.blocked}` : `이어서 뒤에서 저절로 합니다(${who}): 레포 설명 → ${W.map} → 안쪽 항목 설명. 진행은 위쪽 줄 '${W.refresh}' 단추에 보입니다. 레포 ${n(d.places)}개 가운데 ${n(d.described)}개 설명이 달림. 다 끝나기 전에도 시작할 수 있고, 이번 주 사용량이 ${d.weekStop}%가 되면 저절로 멈춥니다.`),
    );
  }
  else if (plan) {
    body.append(planBox(plan));
    body.append(el('div', 'mnote', `읽기는 프로그램이 해서 AI를 쓰지 않습니다. 읽은 뒤 레포 설명 · ${W.map} · 안쪽 항목 설명은 AI가 뒤에서 이어서 합니다(이번 주 사용량을 씀, ${d?.weekStop ?? 70}%에서 멈춤).`));
  } else body.append(el('div', 'mnote', planning ? '읽을 것을 세는 중' : ''));
  // The steps go SSOT → 모델 → SSOT 구성. Going back and leaving are always
  // there, also while the plan is counted or the reading goes on.
  const btns: HTMLButtonElement[] = [];
  if (ended) btns.push(button('scan-done', first ? '시작하기' : '닫기', 'sb pri', finish));
  else {
    btns.push(button('scan-back', '이전', 'sb', () => reopenStep('models')));
    // "나중에" ends the step without reading; the SSOT step's "다음" brings it back.
    btns.push(button('scan-later', first && !running ? '나중에' : '닫기', 'sb', finish));
    if (running) btns.push(button('scan-wait', '읽는 중', 'sb pri', () => undefined, true));
    else if (plan && plan.targets.length) btns.push(button('scan-start', W.buildStart, 'sb pri', () => void start(), planning));
  }
  patch($('scan-body'), [...body.childNodes]);
  patch($('scan-btns'), btns);
}

export function initScan(): void {
  onEvent((name, params) => {
    if (name !== 'scan.progress') return;
    const was = !!progress?.running;
    progress = params as ScanProgress;
    // Ended while the step was closed: told once, with what came of it (the
    // refresh button's own reading says so on its button instead).
    if (was && !progress.running && $('setup-scan').hidden && !progress.byRefresh) {
      toast(W.build, `${W.built}. 새로 읽음 ${n(progress.added)}${progress.failed.length ? ` · 못 읽음 ${n(progress.failed.length)}` : ''}`);
    }
    changed();
  });
}
