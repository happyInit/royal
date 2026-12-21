// The map in the SSOT window (J-74): one line with how far it is (places
// read, lines by where they came from), a box to find an item by name, and an
// item's card: what it leans on and what leans on it, each line with its
// evidence (file, line, the line as it was), where it came from and when it
// was checked. Pressing the other end of a line opens its card.
import type { MapItem, MapLine, MapState } from '../core/map/map';
import { call, onEvent } from './bridge';
import { $, el, errText } from './dom';
import { changed } from './state';
import { toast } from './toasts';
import { W } from './words';

interface FoundRow {
  id: number;
  kind: string;
  name: string;
  where: string;
  part: string;
  out: number;
  in: number;
}

let st: MapState | null = null;
let found: FoundRow[] = [];
let card: MapItem | null = null;
let busy = false;

const n = (v: number): string => v.toLocaleString('ko-KR');
const day = (iso: string | null): string => (iso ? new Date(iso).toLocaleDateString('ko-KR', { month: '2-digit', day: '2-digit' }) : '');
const at = (where: string, part: string): string => `${where}: ${part || '(레포 자체)'}`;

async function find(q: string): Promise<void> {
  try {
    found = q.trim().length >= 2 ? await call<FoundRow[]>('map.find', { q }) : [];
  } catch (e) {
    toast(W.map, errText(e), 'red');
  }
  changed();
}

async function openItem(id: number): Promise<void> {
  try {
    card = await call<MapItem>('map.item', { id });
  } catch (e) {
    toast(W.map, errText(e), 'red');
  }
  changed();
}

async function press(method: 'map.resume' | 'map.pause'): Promise<void> {
  busy = true;
  changed();
  try {
    st = await call<MapState>(method);
  } catch (e) {
    toast(W.map, errText(e), 'red');
  } finally {
    busy = false;
    changed();
  }
}

// How far the map is, in one line, with the button to go on or hold.
function progress(s: MapState): HTMLDivElement {
  const line = el('div', 'mapline');
  const p = s.places;
  const l = s.lines;
  const parts = [
    `${W.map} · 레포 ${n(p.browsed)}/${n(p.total)} 훑음 · 가려냄 ${n(p.sorted)}/${n(p.total)}`,
    `선 ${n(l.total)}(${W.origin.doc} ${n(l.doc)} · ${W.origin.file} ${n(l.file)} · ${W.origin.ai} ${n(l.ai)} · ${W.origin.shape} ${n(l.shape)})`,
    `짜임 ${n(s.parts)}`,
  ];
  if (s.running) parts.push(`도는 중: ${s.now.map((x) => `${x.name}(${x.step === 'browse' ? '훑기' : '가려내기'})`).join(', ') || '준비'}`);
  line.append(el('span', 'mapnum', parts.join(' · ')));
  const left = p.total * 2 - p.browsed - p.sorted;
  const b = el('button', 'x', s.running ? '멈춤' : '이어 하기');
  b.id = 'map-go';
  b.disabled = busy || (!s.running && left === 0);
  b.onclick = () => void press(s.running ? 'map.pause' : 'map.resume');
  line.append(b);
  if (s.blocked) line.append(el('div', 'mapwarn', s.blocked));
  return line;
}

function endLabel(l: MapLine): string {
  if (l.other) return `${l.other.kind} ${l.other.name} [${at(l.other.where, l.other.part)}]`;
  return l.count > 1 ? `${l.name} (같은 이름 ${n(l.count)}곳, 하나로 못 정함)` : `${l.name} (SSOT 밖)`;
}

// One line of a card: the other end (pressing it opens its card), the
// relation, where it came from, and the evidence.
function lineRow(l: MapLine, dir: 'out' | 'in'): HTMLDivElement {
  const row = el('div', `mapl ${l.origin} ${dir}`);
  const end = el(l.other?.id ? 'button' : 'span', 'mapend', endLabel(l));
  if (l.other?.id) {
    const id = l.other.id;
    (end as HTMLButtonElement).onclick = () => void openItem(id);
  }
  const rel = el('span', 'maprel', dir === 'out' ? `${l.rel} →` : `→ ${l.rel}`);
  const meta = [W.origin[l.origin], l.at, l.checkedAt ? `${day(l.checkedAt)} 확인` : ''].filter(Boolean).join(' · ');
  row.append(...(dir === 'out' ? [rel, end] : [end, rel]), el('span', 'mapmeta', meta));
  if (l.evidence) row.append(el('div', 'mapev', `${at(l.evidence.where, l.evidence.part)}:${l.evidence.line}  ${l.evidence.quote}`));
  else if (l.why) row.append(el('div', 'mapev', l.why));
  return row;
}

function cardBox(c: MapItem): HTMLDivElement {
  const box = el('div', 'mapcard');
  const head = el('div', 'maphead');
  head.append(el('b', undefined, `${c.item.kind} ${c.item.name}`), el('span', 'mapmeta', at(c.item.where, c.item.part)));
  const close = el('button', 'x', '닫기');
  close.onclick = () => {
    card = null;
    changed();
  };
  head.append(close);
  box.append(head);
  if (c.item.description) box.append(el('div', 'mapdesc', c.item.description));
  if (c.place) {
    if (c.place.summary) box.append(el('div', 'mapdesc', `${c.place.summary}${c.place.checkedAt ? ` (${day(c.place.checkedAt)} 읽음)` : ''}`));
    if (c.place.parts.length) {
      box.append(el('div', 'mapsec', `짜임 ${n(c.place.parts.length)}`));
      for (const p of c.place.parts) {
        const r = el('div', 'mapl file');
        r.append(el('span', 'mapend', p.path), el('span', 'maprel', p.what), el('span', 'mapmeta', p.place));
        r.append(el('div', 'mapev', `${p.part}:${p.line}  ${p.quote}`));
        box.append(r);
      }
    }
  }
  const section = (title: string, lines: MapLine[], total: number, dir: 'out' | 'in'): void => {
    const shown = lines.filter((l) => l.origin !== 'program').length;
    box.append(el('div', 'mapsec', `${title} ${n(lines.length - shown + total)}${total > shown ? ` (앞의 ${n(shown)}개만 보임)` : ''}`));
    if (!lines.length) box.append(el('div', 'mapmeta', '없음'));
    for (const l of lines) box.append(lineRow(l, dir));
  };
  section(W.leansOn, c.out, c.outTotal, 'out');
  section(W.leanedOn, c.in, c.inTotal, 'in');
  return box;
}

export function renderMap(): void {
  const box = $('map-box');
  box.hidden = !st || st.places.total === 0;
  if (!st || box.hidden) return;
  $('map-line').replaceChildren(progress(st));
  const list = $('map-list');
  list.replaceChildren();
  for (const f of found) {
    const r = el('button', 'mapfound', `${f.kind} ${f.name} · ${at(f.where, f.part)} · ${W.leansOn} ${n(f.out)} · ${W.leanedOn} ${n(f.in)}`);
    r.onclick = () => void openItem(f.id);
    list.append(r);
  }
  $('map-card').replaceChildren(...(card ? [cardBox(card)] : []));
}

export function initMap(): void {
  onEvent((name, params) => {
    if (name !== 'map.progress') return;
    st = params as MapState;
    changed();
  });
  void call<MapState>('map.state')
    .then((s) => {
      st = s;
      changed();
    })
    .catch(() => undefined);
  const input = $<HTMLInputElement>('map-find');
  input.placeholder = W.mapFind;
  let timer: ReturnType<typeof setTimeout> | undefined;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => void find(input.value), 250);
  });
}
