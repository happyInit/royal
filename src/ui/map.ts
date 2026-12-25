// The map in the SSOT window (J-74): one line with how far it is (places
// read, lines by where they came from), a box to find an item by name, and an
// item's card: what it leans on and what leans on it, each line with its
// evidence (file, line, the line as it was), where it came from and when it
// was checked. Pressing the other end of a line opens its card.
import type { MapItem, MapLine, MapState, MapVia } from '../core/map/map';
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

// How far the map is, in one line. Running and holding it is the refresh
// button's (J-75: one button for everything), so the line only shows.
function progress(s: MapState): HTMLDivElement {
  const line = el('div', 'mapline');
  const p = s.places;
  const l = s.lines;
  const parts = [
    `${W.map} · 레포 ${n(p.browsed)}/${n(p.total)} 훑음 · 가려냄 ${n(p.sorted)}/${n(p.total)}`,
    `선 ${n(l.total)}(${W.origin.doc} ${n(l.doc)} · ${W.origin.file} ${n(l.file)} · ${W.origin.ai} ${n(l.ai)} · ${W.origin.shape} ${n(l.shape)}${l.path ? ` · ${W.origin.path} ${n(l.path)}` : ''}${l.host ? ` · ${W.origin.host} ${n(l.host)}` : ''})`,
    `짜임 ${n(s.parts)}`,
  ];
  if (l.via) parts.splice(2, 0, `${W.via} ${n(l.via)}`);
  if (s.running) parts.push(`도는 중 ${n(s.run.done)}/${n(s.run.total)}: ${s.now.map((x) => `${x.name}(${x.step === 'browse' ? '훑기' : x.step === 'paths' ? W.pathStep : '가려내기'})`).join(', ') || '준비'}`);
  line.append(el('span', 'mapnum', parts.join(' · ')));
  if (s.blocked) line.append(el('div', 'mapwarn', s.blocked));
  return line;
}

function endLabel(l: MapLine): string {
  if (l.other) return `${l.other.kind} ${l.other.name} [${at(l.other.where, l.other.part)}]`;
  // A host alone (주소 읽기): the routes or gateways that take it, not items of its name.
  if (l.origin === 'host' && l.name.includes('.') && l.count > 1) return `${l.name} (받는 곳 ${n(l.count)}곳, 하나로 못 정함)`;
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

// One 'may call' row: the other end, how many package lines reach it, and
// the chain as evidence: where this place imports the package, then the
// package's line that names the other end.
function viaRow(v: MapVia, dir: 'out' | 'in'): HTMLDivElement {
  const row = el('div', `mapl via ${dir}`);
  const label = v.other ? `${v.other.kind} ${v.other.name} [${at(v.other.where, v.other.part)}]` : v.count > 1 ? `${v.name} (같은 이름 ${n(v.count)}곳, 하나로 못 정함)` : `${v.name} (SSOT 밖)`;
  const end = el(v.other?.id ? 'button' : 'span', 'mapend', label);
  if (v.other?.id) {
    const id = v.other.id;
    (end as HTMLButtonElement).onclick = () => void openItem(id);
  }
  const rel = el('span', 'maprel', dir === 'out' ? '부를 수 있음 →' : '→ 부를 수 있음');
  const meta = [v.ways > 1 ? `길 ${n(v.ways)}` : '', v.hops ? `꾸러미 ${n(v.hops + 1)}개 건넘` : '', W.viaNote].filter(Boolean).join(' · ');
  row.append(...(dir === 'out' ? [rel, end] : [end, rel]), el('span', 'mapmeta', meta));
  row.append(el('div', 'mapev', `가져다 씀 ${at(v.use.where, v.use.part)}:${v.use.line}  ${v.use.quote}`));
  row.append(el('div', 'mapev', `→ ${at(v.line.where, v.line.part)}:${v.line.line} [${v.line.rel}]  ${v.line.quote}`));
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
  // Kept apart from the lines above, and shown only when there is any.
  const viaSection = (title: string, rows: MapVia[], total: number, dir: 'out' | 'in'): void => {
    if (!total) return;
    box.append(el('div', 'mapsec', `${title} ${n(total)}${total > rows.length ? ` (앞의 ${n(rows.length)}개만 보임)` : ''}`));
    for (const v of rows) box.append(viaRow(v, dir));
  };
  viaSection(W.via, c.via.out, c.via.outTotal, 'out');
  viaSection(W.viaIn, c.via.in, c.via.inTotal, 'in');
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
