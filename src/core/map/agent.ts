// What a board's agent reads when it asks the map (J-73: after the map is
// made, the boards' agents read it; K-37 · K-39: two read-only tools on
// Royal's own MCP server, answered by the core). map_find: items by name.
// map_item: one item and its lines. Every line says where the map got it, its
// evidence (repo, file, line, the line itself) and when it was checked, and
// what makes it weaker: a test or helper script line, a comment, a repo that
// changed since, a name in several places. This file only words what the
// map holds (map.ts); the tools' definitions are in tooldefs.ts, and the board
// side serves them (mapTools as the session's own tools).
import type { MapEnd, MapItem, MapLine, MapVia } from './map';
import { MAP_FIND_LIMIT, MAP_ITEM_LIMIT } from './tooldefs';

export interface MapBuilt {
  builtAt: string | null;
  complete: boolean;
  running: boolean;
  // Places waiting to be read or sorted at the version Royal holds now.
  waiting?: number;
}
export type MapFound = MapEnd & { id: number; out: number; in: number };
// What the tools read: the map's own functions (MapWork).
export interface MapReader {
  built(): MapBuilt;
  find(q: string, limit?: number): MapFound[];
  item(id: number): MapItem;
}

const QUOTE = 200;
const WHY = 300;
const PARTS = 20;
const ABOUT = 300;
const SUMMARY = 600;

const cut = (s: string | null | undefined, n: number): string => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const limitOf = (v: unknown, l: { default: number; max: number }): number => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, l.max) : l.default;
};
const day = (iso: string | null): string => (iso ? iso.slice(0, 10) : '');
const shown = (n: number, of: number): string => (n < of ? `${n} of ${of}` : `${of}`);

// When the map was last made, whether every repo is read at the version Royal
// holds now (or how many wait), and whether it runs now.
export function stateLine(b: MapBuilt): string {
  if (!b.builtAt) return `Map: ${b.running ? 'being made now, nothing finished yet' : 'not made yet'}. An empty answer does not mean the thing is not there.`;
  const when = `${b.builtAt.slice(0, 16).replace('T', ' ')} UTC`;
  const waiting = b.waiting ?? 0;
  const read = waiting
    ? `${waiting} repo${waiting > 1 ? 's' : ''} not read yet at the version Royal holds now (an empty answer may only be unread)`
    : b.complete
      ? 'every repo read at the version Royal holds now'
      : 'not every repo read yet (an empty answer may only be unread)';
  return `Map: last made ${when}, ${read}${b.running ? '; being made now' : ''}.`;
}

const place = (e: MapEnd): string => `${e.where}: ${e.part || '(the repo itself)'}`;
// The other end of a line: one item, or a name the map could not tie to one.
export function endText(e: MapEnd | null, name: string, count: number): string {
  if (e) return `${e.id !== null ? `#${e.id} ` : ''}${e.kind} ${e.name} [${place(e)}]`;
  return `'${name}' (${tiedTo(count)})`;
}
// Why a line has no end: the items its name was found among, and that it was tied to none.
const tiedTo = (count: number): string =>
  count > 1 ? `${count} items have that name; the map did not choose which` : count === 1 ? 'one item has that name; the map did not tie the line to it' : 'the map tied it to no item';

const marksOf = (m: { stale?: boolean; test?: boolean; note?: boolean }): string[] => [
  ...(m.test ? ['test or helper script'] : []),
  ...(m.note ? ['comment or text'] : []),
  ...(m.stale ? ['repo changed since'] : []),
];
const weak = (m: { test?: boolean; note?: boolean }): number => Number(!!(m.test || m.note));
const running = <T extends { test?: boolean; note?: boolean }>(ls: T[]): T[] => [...ls].sort((a, b) => weak(a) - weak(b));

// What each origin means, said once under the lines that have it.
const FROM: Record<string, string> = {
  file: "the map's reading agent quoted that line",
  doc: 'a document says so (not checked against the code)',
  ai: 'a worker read the code around the name and decided',
  shape: 'decided once for config lines of the same shape (the weakest)',
  path: 'a route sends the path on the line to that service; a worker decided the line sends to it',
  program: 'a deploy document names the repo or its image',
};

function lineText(arrow: string, l: MapLine, named = false): string {
  // A line that only names it: the line's own item, and what it writes (a
  // path line writes a path a route sends to the service, not its name).
  const writes = l.origin === 'path' ? `writes a path a route sends to '${l.name}'` : `writes '${l.name}'`;
  const end = named && l.other ? `${endText(l.other, '', 0)} ${writes} (${tiedTo(l.count)})` : endText(l.other, l.name, l.count);
  const bits = [`${arrow} ${end}`];
  if (l.rel) bits.push(l.rel);
  bits.push(`from ${l.origin}`);
  if (l.at) bits.push(`at ${l.at}`);
  if (l.evidence) bits.push(`evidence ${l.evidence.where}:${l.evidence.part}:${l.evidence.line} "${cut(l.evidence.quote, QUOTE)}"`);
  else if (l.why) bits.push(cut(l.why, WHY));
  if (l.evidence && l.why && l.origin !== 'file' && l.origin !== 'doc') bits.push(`why: ${cut(l.why, WHY)}`);
  if (l.checkedAt) bits.push(`checked ${day(l.checkedAt)}`);
  const m = marksOf(l);
  if (m.length) bits.push(`marks: ${m.join(', ')}`);
  return `- ${bits.join(' · ')}`;
}

function viaText(arrow: string, v: MapVia): string {
  const bits = [`${arrow} ${endText(v.other, v.name, v.count)}`];
  if (v.line.rel) bits.push(v.line.rel);
  bits.push(`through ${v.line.where}:${v.line.part}:${v.line.line} "${cut(v.line.quote, QUOTE)}"`, `from ${v.line.origin}`);
  if (v.line.at) bits.push(`at ${v.line.at}`);
  bits.push(`imported at ${v.use.where}:${v.use.part}:${v.use.line} "${cut(v.use.quote, QUOTE)}"`);
  if (v.hops > 0) bits.push(`${v.hops} more package${v.hops > 1 ? 's' : ''} between`);
  if (v.ways > 1) bits.push(`${v.ways} such package lines, one shown`);
  if (v.line.checkedAt) bits.push(`checked ${day(v.line.checkedAt)}`);
  const m = marksOf(v.line);
  if (m.length) bits.push(`marks: ${m.join(', ')}`);
  return `- ${bits.join(' · ')}`;
}

// map_find's answer.
export function describeFound(q: string, rows: MapFound[], limit: number, b: MapBuilt): string {
  const out = [stateLine(b)];
  if (!rows.length) {
    out.push(`No item's name holds "${q}". Only names are searched, not descriptions or file text: try another part of the name.`);
    return out.join('\n');
  }
  out.push(`Items whose name holds "${q}" (names only, not descriptions or file text):`);
  for (const r of rows.slice(0, limit)) out.push(`- ${endText(r, r.name, 0)} · ${r.out} map line${r.out === 1 ? '' : 's'} leave it, ${r.in} reach it`);
  if (rows.length > limit) out.push(`More items hold it than the ${limit} shown: give a longer part of the name, or a higher limit (up to ${MAP_FIND_LIMIT.max}).`);
  out.push('Read one with map_item {"id": <its number>}: it also has the lines that only name it, those through shared packages and the deploy documents, which these counts leave out.');
  return out.join('\n');
}

// map_item's answer.
export function describeItem(c: MapItem, b: MapBuilt, limit = MAP_ITEM_LIMIT.default): string {
  const it = c.item;
  const out = [`${endText(it, it.name, 0)}${it.generated ? ' (a file a tool made from another)' : ''}`, stateLine(b)];
  if (it.description) out.push(`About it: ${cut(it.description, ABOUT)}`);
  if (c.place) {
    if (c.place.summary) out.push(`The repo, as the map's reading agent saw it${c.place.checkedAt ? ` (${day(c.place.checkedAt)})` : ''}: ${cut(c.place.summary, SUMMARY)}`);
    if (c.place.parts.length) {
      out.push(`Its layout (${shown(Math.min(PARTS, c.place.parts.length), c.place.parts.length)}):`);
      for (const p of c.place.parts.slice(0, PARTS)) out.push(`- ${p.path}: ${cut(p.what, WHY)}${p.place ? ` [${p.place}]` : ''} · evidence ${p.part}:${p.line}`);
    }
  }
  const origins = new Set<string>();
  const section = (title: string, lines: MapLine[], total: number, arrow: string, named = false): void => {
    const ls = running(lines).slice(0, limit);
    out.push(`${title} (${ls.length ? shown(ls.length, Math.max(total, lines.length)) : 'none on the map'})${ls.length ? ':' : '.'}`);
    for (const l of ls) {
      origins.add(l.origin);
      out.push(lineText(arrow, l, named));
    }
  };
  const progs = (ls: MapLine[]): number => ls.filter((l) => l.origin === 'program').length;
  section('What it leans on', c.out, c.outTotal + progs(c.out), '→');
  section('What leans on it', c.in, c.inTotal + progs(c.in), '←');
  section(
    'Lines that only name it (tied to no item: other items have the same name, one per environment say, and the map did not choose; check where the line runs)',
    c.named.lines,
    c.named.total,
    '←',
    true,
  );
  const vias = (title: string, vs: MapVia[], total: number, arrow: string): void => {
    const ls = running(vs.map((v) => ({ ...v, test: v.line.test, note: v.line.note }))).slice(0, limit);
    if (!ls.length) return;
    out.push(`${title} (${shown(ls.length, total)}):`);
    for (const v of ls) {
      origins.add(v.line.origin);
      out.push(viaText(arrow, v));
    }
  };
  vias('What it may call through shared packages (lines in package files it imports, not its own lines)', c.via.out, c.via.outTotal, '⇢');
  vias('Who may call it through shared packages', c.via.in, c.via.inTotal, '⇠');
  const said = [...origins].filter((o) => FROM[o]).map((o) => `${o} = ${FROM[o]}`);
  if (said.length) out.push(`Where the lines came from: ${said.join('; ')}.`);
  return out.join('\n');
}

export function findText(map: MapReader, args: Record<string, unknown>): string {
  const q = typeof args.query === 'string' ? args.query.trim().slice(0, 200) : '';
  if (q.length < 2) return 'Give at least two characters of a name, as {"query": "ledger"}.';
  const limit = limitOf(args.limit, MAP_FIND_LIMIT);
  return describeFound(q, map.find(q, limit + 1), limit, map.built());
}

export function itemText(map: MapReader, args: Record<string, unknown>): string {
  const id = Math.trunc(Number(args.id));
  if (!Number.isFinite(id) || id < 1) return 'Give the number of an item as map_find shows it, as {"id": 12}.';
  const b = map.built();
  let c: MapItem;
  try {
    c = map.item(id);
  } catch (e) {
    // An item Royal read again and no longer holds: its number is gone (a new one may take it later).
    if (/^no item /.test((e as Error).message)) return `No item #${id}: Royal has read its records again since, and that number is gone. Find it again with map_find.\n${stateLine(b)}`;
    throw e;
  }
  return describeItem(c, b, limitOf(args.limit, MAP_ITEM_LIMIT));
}

// The tools as a session's own (the core answers each call with text).
export function mapTools(map: () => MapReader): Record<string, (args: Record<string, unknown>) => string> {
  return { map_find: (a) => findText(map(), a), map_item: (a) => itemText(map(), a) };
}
