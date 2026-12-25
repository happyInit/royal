// What a board's agent reads when it asks the map (J-73: after the map is
// made, the boards' agents read it; K-37 · K-39: two read-only tools on
// Royal's own MCP server, answered by the core). map_find: a word in four
// places on the map, item names, the names lines point to, file paths and
// evidence lines, and then in the text of the repos' files, by git: the map
// keeps what its readers took for a relation, not every place a word is written.
// map_item: one item and its lines. Every line says where the map got it, its
// evidence (repo, file, line, the line itself) and when it was checked, and
// what makes it weaker: a test or helper script line, a comment, a repo that
// changed since, a name in several places. This file only words what the
// map holds (map.ts); the tools' definitions are in tooldefs.ts, and the board
// side serves them (mapTools as the session's own tools).
import type { TextFound } from '../ssot/written';
import type { MapEnd, MapFile, MapHit, MapHits, MapItem, MapLine, MapVia, RepoCount } from './map';
import { MAP_FIND_LIMIT, MAP_FIND_REST, MAP_ITEM_LIMIT } from './tooldefs';

export interface MapBuilt {
  builtAt: string | null;
  complete: boolean;
  running: boolean;
  // Places waiting to be read or sorted at the version Royal holds now.
  waiting?: number;
}
// What the tools read: the map's own functions (MapWork).
export interface MapReader {
  built(): MapBuilt;
  // names, rest: rows shown of item names, and of each other place.
  search(q: string, names: number, rest: number): MapHits;
  // The repos whose files write the word, on the map or not.
  written(q: string): Promise<TextFound>;
  item(id: number): MapItem;
}

const QUOTE = 200;
// A quote in what map_find shows: the line is found again with map_item, or in the file.
const FOUND_QUOTE = 160;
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
const stamp = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
const day = (iso: string | null): string => (iso ? iso.slice(0, 10) : '');
const shown = (n: number, of: number): string => (n < of ? `${n} of ${of}` : `${of}`);

// When the map was last made, whether every repo is read at the version Royal
// holds now (or how many wait), and whether it runs now.
export function stateLine(b: MapBuilt): string {
  if (!b.builtAt) return `Map: ${b.running ? 'being made now, nothing finished yet' : 'not made yet'}. An empty answer does not mean the thing is not there.`;
  const when = stamp(b.builtAt);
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
export function endText(e: MapEnd | null, name: string, count: number, address = false): string {
  if (e) return `${e.id !== null ? `#${e.id} ` : ''}${e.kind} ${e.name} [${place(e)}]`;
  return address && count > 1 ? `'${name}' (${count} routes or gateways take that address; the map did not choose which)` : `'${name}' (${tiedTo(count)})`;
}
// A line drawn for an address that names the host itself, not a service it goes to.
const ofHost = (l: { origin: string; name: string }): boolean => l.origin === 'host' && l.name.includes('.');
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
  host: 'the line writes an address a route or a gateway receives; a worker decided the line leans on it and how (부름 a call · 허용 목록 a list of allowed or compared addresses · 자기 주소 its own address · 링크 a link for people · 설정 a setting of the address)',
  program: 'a deploy document names the repo or its image',
};

function lineText(arrow: string, l: MapLine, named = false): string {
  // A line that only names it: the line's own item, and what it writes (a
  // path line writes a path a route sends to the service, not its name).
  const writes = l.origin === 'path' ? `writes a path a route sends to '${l.name}'` : l.origin === 'host' ? `writes an address a route sends to '${l.name}'` : `writes '${l.name}'`;
  const end = named && l.other ? `${endText(l.other, '', 0)} ${writes} (${tiedTo(l.count)})` : endText(l.other, l.name, l.count, ofHost(l));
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

// Every repo of a list that is cut, with how many of it are there: what is
// asked of the map is often which repos, and none of them may be left out.
const repoLine = (title: string, rs: RepoCount[]): string => `${title} (${rs.length} repo${rs.length === 1 ? '' : 's'}): ${rs.map((r) => `${r.where} ${r.n}`).join(' · ')}`;

const originsSaid = (origins: Set<string>): string[] => {
  const said = [...origins].filter((o) => FROM[o]).map((o) => `${o} = ${FROM[o]}`);
  return said.length ? [`Where the lines came from: ${said.join('; ')}.`] : [];
};

// A line found by a word: the item it leaves, its other end, and the evidence.
// The name the line writes is said when its end is an item of another name.
// A repo as a whole is said by its name alone.
const itemShort = (e: MapEnd): string => (e.part === '' && e.name === e.where ? `#${e.id} ${e.kind} ${e.name}` : endText(e, '', 0));
function hitText(h: MapHit): string {
  const end = h.other ? `${itemShort(h.other)}${h.other.name === h.name ? '' : ` (written '${cut(h.name, FOUND_QUOTE)}')`}` : endText(null, cut(h.name, FOUND_QUOTE), h.count, ofHost(h));
  const bits = [`- ${itemShort(h.from)} → ${end}`];
  if (h.rel) bits.push(h.rel);
  bits.push(`from ${h.origin}`);
  if (h.at) bits.push(`at ${h.at}`);
  if (h.evidence) bits.push(`evidence ${h.evidence.part}:${h.evidence.line} "${cut(h.evidence.quote, FOUND_QUOTE)}"`);
  if (h.checkedAt) bits.push(`checked ${day(h.checkedAt)}`);
  const m = marksOf(h);
  if (m.length) bits.push(`marks: ${m.join(', ')}`);
  return bits.join(' · ');
}

// A file found by its path. It is no item: the map ties lines to the items a
// file defines, not to the file (NO_ITEM, said once under the list).
const NO_ITEM = 'What leans on a file that is not an item is not known, except where a line here writes its name.';
function fileText(f: MapFile): string {
  const its = f.items.map((i) => `#${i.id} ${i.kind} ${i.name}`).join(', ');
  const more = f.itemCount - f.items.length;
  const bits = [`- ${f.where}: ${f.part}`];
  if (f.generated) bits.push('a file a tool made from another');
  if (f.state === 'unread') bits.push('Royal does not read this file');
  if (f.state === 'failed') bits.push('Royal could not read this file');
  bits.push(f.itemCount ? `defines ${its}${more > 0 ? ` and ${more} more` : ''}` : 'not an item of the map');
  return bits.join(' · ');
}

// The repos whose files write the word and that no list above has: files and
// line numbers only, no line's text (it may hold a value) and no relation.
const missedBy = (h: MapHits, t: TextFound): TextFound['repos'] => {
  const seen = new Set([...h.names.repos, ...h.files.repos, ...h.lineRepos].map((r) => r.where));
  return t.repos.filter((r) => !seen.has(r.where));
};
function textLines(h: MapHits, t: TextFound, rest: number): string[] {
  const out: string[] = [];
  const many = (n: number, what: string): string => `${n} ${what}${n === 1 ? '' : 's'}`;
  const files = t.repos.reduce((a, r) => a + r.files.length, 0);
  const missed = missedBy(h, t);
  const left = t.late.length + t.failed.length;
  if (!files) out.push(!left ? `No file's text has it either (${many(t.of, 'repo')} searched).` : `No file's text has it in the ${many(t.of - left, 'repo')} searched.`);
  else if (!missed.length) out.push(`Written in the files of ${many(t.repos.length, 'repo')} (${many(files, 'file')}): every one of them is in a list above.`);
  else {
    // One file of each repo, a hand-written one first, for as many repos as rows are shown.
    const first = missed.slice(0, rest).map((r) => {
      const f = r.files.find((x) => !x.generated) ?? r.files[0]!;
      return `- ${r.where}: ${f.part}:${f.first}${f.generated ? ' · a file a tool made from another' : ''}`;
    });
    out.push(
      `Written in the files of ${many(t.repos.length, 'repo')} (${many(files, 'file')}). ${missed.length === t.repos.length ? 'None of them is' : `${missed.length} of them ${missed.length === 1 ? 'is' : 'are'} not`} in a list above: found in the files' text, so what the word does there is not known until you read it (${shown(first.length, missed.length)}):`,
      ...first,
    );
    if (missed.length > first.length) out.push(`All of these repos, with how many files (${missed.length}): ${missed.map((r) => `${r.where} ${r.files.length}`).join(' · ')}`);
  }
  // The map's lines have a day of their own each: the two may be of different times.
  if (t.oldest) out.push(`These files are as Royal last took them (the oldest ${stamp(t.oldest)}); a line of the map is from the day it was checked.`);
  if (t.late.length) out.push(`The search of the files ran out of time, so this is not all of them. Ask with a longer word, or search these yourself: ${t.late.join(' · ')} (${t.late.length} of ${many(t.of, 'repo')} not searched).`);
  if (t.failed.length) out.push(`This may not be all of them: the files of ${t.failed.join(' · ')} could not be searched (${t.failed.length} of ${many(t.of, 'repo')}).`);
  return out;
}

// map_find's answer.
export function describeFound(q: string, h: MapHits, t: TextFound, b: MapBuilt, rest: number = MAP_FIND_REST.default): string {
  const out = [stateLine(b)];
  const lines = h.ends.total + h.quotes.total;
  const unread = 'Files Royal leaves unread (they may hold values) are not searched, nor repos it does not hold.';
  if (!h.names.total && !h.files.total && !lines) {
    out.push(`Nothing on the map has "${q}": no item's name, no name a line points to, no file's path, no evidence line.`, ...textLines(h, t, rest), unread);
    return out.join('\n');
  }
  const origins = new Set<string>();
  const empty: string[] = [];
  const part = <T>(title: string, none: string, p: { rows: T[]; total: number }, text: (r: T) => string): void => {
    if (!p.total) {
      empty.push(none);
      return;
    }
    out.push(`${title} (${shown(p.rows.length, p.total)}):`, ...p.rows.map(text));
  };
  part(`Items whose name holds "${q}"`, 'item names', h.names, (r) => `- ${endText(r, r.name, 0)} · ${r.out} map line${r.out === 1 ? '' : 's'} leave it, ${r.in} reach it`);
  if (h.names.total > h.names.rows.length) out.push(repoLine('All of these items by repo', h.names.repos));
  part('Lines that point to a name that holds it', 'the names lines point to', h.ends, (r) => {
    origins.add(r.origin);
    return hitText(r);
  });
  part('Files whose path holds it', 'file paths', h.files, fileText);
  if (h.files.rows.some((f) => !f.itemCount)) out.push(NO_ITEM);
  if (h.files.total > h.files.rows.length) out.push(repoLine('All of these files by repo', h.files.repos));
  part('Lines found by their evidence only (the file\'s line holds it, the map wrote another name for the end)', 'evidence lines of other ends', h.quotes, (r) => {
    origins.add(r.origin);
    return hitText(r);
  });
  if (lines > h.ends.rows.length + h.quotes.rows.length) out.push(repoLine(`Every repo with a line of either kind, ${lines} lines in all`, h.lineRepos));
  if (empty.length) out.push(`Nothing in: ${empty.join('; ')}.`);
  out.push(...textLines(h, t, rest));
  out.push(...originsSaid(origins));
  if (h.names.total || lines || h.files.rows.some((f) => f.itemCount)) out.push('Read an item with map_item {"id": <its number>}: it has more than these counts, such as the lines through shared packages and the deploy documents.');
  out.push(unread);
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
  const section = (title: string, lines: MapLine[], total: number, arrow: string, named = false, repos: RepoCount[] = []): void => {
    const ls = running(lines).slice(0, limit);
    const all = Math.max(total, lines.length);
    out.push(`${title} (${ls.length ? shown(ls.length, all) : 'none on the map'})${ls.length ? ':' : '.'}`);
    for (const l of ls) {
      origins.add(l.origin);
      out.push(lineText(arrow, l, named));
    }
    if (repos.length && all > ls.length) out.push(repoLine(`All ${all} of these lines by repo`, repos));
  };
  const progs = (ls: MapLine[]): number => ls.filter((l) => l.origin === 'program').length;
  section('What it leans on', c.out, c.outTotal + progs(c.out), '→');
  section('What leans on it', c.in, c.inTotal + progs(c.in), '←', false, c.inRepos);
  section(
    'Lines that only name it (tied to no item: other items have the same name, one per environment say, and the map did not choose; check where the line runs)',
    c.named.lines,
    c.named.total,
    '←',
    true,
    c.named.repos,
  );
  const vias = (title: string, vs: MapVia[], total: number, arrow: string, repos: RepoCount[] = []): void => {
    const ls = running(vs.map((v) => ({ ...v, test: v.line.test, note: v.line.note }))).slice(0, limit);
    if (!ls.length) return;
    out.push(`${title} (${shown(ls.length, total)}):`);
    for (const v of ls) {
      origins.add(v.line.origin);
      out.push(viaText(arrow, v));
    }
    if (repos.length && total > ls.length) out.push(repoLine('All of them, with how many package lines each', repos));
  };
  vias('What it may call through shared packages (lines in package files it imports, not its own lines)', c.via.out, c.via.outTotal, '⇢');
  vias('Who may call it through shared packages', c.via.in, c.via.inTotal, '⇠', c.via.inRepos);
  out.push(...originsSaid(origins));
  return out.join('\n');
}

export async function findText(map: MapReader, args: Record<string, unknown>): Promise<string> {
  // One line of text: a line break would be two words to look for, and git takes no NUL.
  const q = typeof args.query === 'string' ? args.query.replace(/[\0\r\n]+/g, ' ').trim().slice(0, 200) : '';
  if (q.length < 2) return 'Give at least two characters of a name, as {"query": "ledger"}.';
  const rest = limitOf(args.limit, MAP_FIND_REST);
  const h = map.search(q, limitOf(args.limit, MAP_FIND_LIMIT), rest);
  return describeFound(q, h, await map.written(q), map.built(), rest);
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
export function mapTools(map: () => MapReader): Record<string, (args: Record<string, unknown>) => Promise<string> | string> {
  return { map_find: (a) => findText(map(), a), map_item: (a) => itemText(map(), a) };
}
