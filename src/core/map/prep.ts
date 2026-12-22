// The program's part of the map (J-69 ~ J-74): the folder the reading agent
// works in, what the program counts, the candidate lines a sorting worker
// decides on, and the checks on what an agent cites. Nothing here asks an AI,
// and nothing here is fitted to one team's repos: only file formats and
// general file conventions are used.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isMap, isScalar, isSeq, LineCounter, parseAllDocuments } from 'yaml';
import { net } from '../ai/net';
import { hclBlocks } from '../ssot/formats';

export interface ItemRow {
  id: number;
  part: string;
  locator: string;
  kind: string;
  name: string;
  generated: number;
  name_only: string | null;
}

export interface PartRow {
  part: string;
  state: string;
  reason: string | null;
  generated: number;
}

// Where an item sits in its file (1-based lines, both ends in).
export interface Range {
  id: number;
  kind: string;
  name: string;
  from: number;
  to: number;
}

// The line the program leaves where a document kept by name only was blanked.
// It is the program's own text: never a candidate.
const NAME_ONLY_MARK = '# (값이 든 곳이라 종류와 이름만 남김';
const isMark = (line: string): boolean => line.trimStart().startsWith(NAME_ONLY_MARK);

// The agent's folder never holds a file bigger than this, nor a binary one.
const MAX_BYTES = 2 * 1024 * 1024;

// The agent's own settings and servers a repo may carry: they would apply to
// an agent started in its folder (wider permissions, hooks), so the folder
// never holds them (the agent also runs restricted, reading no settings files).
const AGENT_FILES = /(^|\/)(\.claude\/settings(\.local)?\.json|\.mcp\.json)$/i;

// Lines where each item of one file sits, from the file's own text.
export function itemRanges(file: string, text: string, items: ItemRow[]): Range[] {
  if (!items.length) return [];
  const lower = file.toLowerCase();
  const count = text.split('\n').length;
  let docs: { from: number; to: number }[] | null = null;
  let blocks: Map<string, { from: number; to: number }> | null = null;
  try {
    if (/\.ya?ml$/.test(lower)) {
      const lc = new LineCounter();
      docs = [...parseAllDocuments(text, { lineCounter: lc })].map((d) => {
        const [start, , end] = d.range;
        return { from: lc.linePos(start).line, to: lc.linePos(Math.max(start, end - 1)).line };
      });
    } else if (lower.endsWith('.tf')) {
      const bs = hclBlocks(text);
      blocks = new Map(bs.map((b, k) => [`line ${b.line}`, { from: b.line, to: k + 1 < bs.length ? bs[k + 1]!.line - 1 : count }]));
    }
  } catch {
    // An outline that does not read: no ranges.
  }
  const out: Range[] = [];
  for (const it of items) {
    let r: { from: number; to: number } | null | undefined = null;
    if (docs && it.locator.startsWith('doc ')) r = docs[Number(it.locator.slice(4)) - 1];
    else if (blocks) r = blocks.get(it.locator);
    else if (it.locator === '') r = { from: 1, to: count };
    if (r) out.push({ id: it.id, kind: it.kind, name: it.name, from: r.from, to: r.to });
  }
  return out;
}

// The innermost item a line sits in.
export function containing(ranges: Range[] | undefined, line: number): Range | null {
  let best: Range | null = null;
  for (const r of ranges ?? []) if (r.from <= line && line <= r.to && (!best || r.to - r.from < best.to - best.from)) best = r;
  return best;
}

export interface FolderStats {
  files: number;
  written: number;
  unread: number;
  skipped: number;
  agentFiles: number;
  nameOnly: number;
  masked: number;
}

// The texts of one place as the map may use them: the files the program may
// hand over (never one left unread on purpose), each through the net, with
// the documents kept by name only blanked. Line numbers stay as in the repo,
// so what an agent cites can be checked line by line. With a folder, they are
// also written there for the reading agent; the item ranges come from the
// texts as they were in the repo.
export function prepare(dir: string | null, files: Map<string, Buffer>, parts: PartRow[], items: ItemRow[]): { texts: Map<string, string>; ranges: Map<string, Range[]>; stats: FolderStats } {
  if (dir) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
  }
  const byFile = new Map<string, ItemRow[]>();
  for (const it of items) byFile.set(it.part, [...(byFile.get(it.part) ?? []), it]);
  const stats: FolderStats = { files: parts.length, written: 0, unread: parts.filter((p) => p.state === 'unread').length, skipped: 0, agentFiles: 0, nameOnly: 0, masked: 0 };
  const texts = new Map<string, string>();
  const ranges = new Map<string, Range[]>();
  for (const [part, buf] of files) {
    const rel = path.normalize(part);
    if (path.isAbsolute(rel) || rel.startsWith('..')) {
      stats.skipped++;
      continue;
    }
    if (AGENT_FILES.test(part)) {
      stats.agentFiles++;
      continue;
    }
    if (buf.length > MAX_BYTES || buf.subarray(0, 8000).includes(0)) {
      stats.skipped++;
      continue;
    }
    const raw = buf.toString('utf8');
    const its = byFile.get(part) ?? [];
    const rs = itemRanges(part, raw, its);
    if (rs.length) ranges.set(part, rs);
    const lines = raw.split('\n');
    const tf = part.toLowerCase().endsWith('.tf');
    for (const r of rs) {
      const it = its.find((x) => x.id === r.id);
      if (!it?.name_only) continue;
      // Kept by name only: the document goes, its lines stay (a Terraform block keeps its first line).
      for (let l = r.from + (tf ? 1 : 0); l <= r.to; l++) lines[l - 1] = '';
      if (!tf) lines[r.from - 1] = `${NAME_ONLY_MARK}: ${it.kind} ${it.name})`;
      stats.nameOnly++;
    }
    let text = lines.join('\n');
    let n = net(text);
    if (n.text.split('\n').length !== lines.length) {
      // The net never joins or splits lines when it goes line by line.
      let masked = 0;
      n = {
        text: lines
          .map((l) => {
            const r = net(l);
            masked += r.masked;
            return r.text;
          })
          .join('\n'),
        masked: 0,
      };
      n.masked = masked;
    }
    text = n.text;
    stats.masked += n.masked;
    if (dir) {
      const at = path.join(dir, rel);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, text);
    }
    texts.set(part, text);
    stats.written++;
  }
  return { texts, ranges, stats };
}

// ---- Step 2: what the program counts, for the agent to compare with what the documents say.

const DOC_NAMES = /^(readme|claude|agents|contributing|architecture)(\.[a-z]+)?$/i;

export function countsText(name: string, parts: PartRow[], items: ItemRow[]): string {
  const top = (p: string): string => (p.includes('/') ? `${p.split('/')[0]}/` : '(맨 위 파일)');
  const second = (p: string): string => {
    const s = p.split('/');
    return s.length > 2 ? `${s[0]}/${s[1]}/` : s.length === 2 ? `${s[0]}/(파일)` : '(맨 위 파일)';
  };
  const table = (key: (p: string) => string, keep: (p: string) => boolean, limit: number): string[] => {
    type Row = { files: number; unread: number; gen: number; items: number; genItems: number; kinds: Map<string, number> };
    const rows = new Map<string, Row>();
    for (const p of parts) {
      if (!keep(p.part)) continue;
      const k = key(p.part);
      const r = rows.get(k) ?? { files: 0, unread: 0, gen: 0, items: 0, genItems: 0, kinds: new Map<string, number>() };
      r.files++;
      if (p.state === 'unread') r.unread++;
      if (p.generated) r.gen++;
      rows.set(k, r);
    }
    for (const it of items) {
      if (!keep(it.part)) continue;
      const r = rows.get(key(it.part));
      if (!r) continue;
      if (it.generated) r.genItems++;
      else r.items++;
      r.kinds.set(it.kind, (r.kinds.get(it.kind) ?? 0) + 1);
    }
    return [...rows.entries()]
      .sort((a, b) => b[1].files - a[1].files)
      .slice(0, limit)
      .map(([k, r]) => {
        const kinds = [...r.kinds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([kk, nn]) => `${kk} ${nn}`).join(', ');
        const note = [r.unread ? `읽지 않음 ${r.unread}` : '', r.gen ? `기계가 만든 파일 ${r.gen}` : ''].filter(Boolean).join(', ');
        return `| ${k} | ${r.files} | ${r.items}${r.genItems ? ` (+기계가 만든 것 ${r.genItems})` : ''} | ${kinds || '-'} | ${note} |`;
      });
  };
  const head = ['| 폴더 | 파일 | 항목 | 많은 종류 | 비고 |', '|---|---|---|---|---|'];
  const sizes = new Map<string, number>();
  for (const p of parts) sizes.set(top(p.part), (sizes.get(top(p.part)) ?? 0) + 1);
  const big = [...sizes.entries()].filter(([t]) => t !== '(맨 위 파일)').sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t]) => t);
  const kinds = new Map<string, number>();
  for (const it of items) kinds.set(it.kind, (kinds.get(it.kind) ?? 0) + 1);
  const docs = parts.filter((p) => p.state !== 'unread' && (DOC_NAMES.test(p.part.split('/').pop() ?? '') || /^docs?\//i.test(p.part))).map((p) => p.part);
  const unread = parts.filter((p) => p.state === 'unread').length;
  return [
    `# 프로그램이 센 것: ${name}`,
    `파일 ${parts.length}개(값이 든 파일이라 읽지 않은 것 ${unread}개는 이 폴더에 없음). 항목 ${items.length}개(기계가 만든 것 ${items.filter((i) => i.generated).length}, 이름만 남긴 것 ${items.filter((i) => i.name_only).length}).`,
    '',
    '## 맨 위 폴더',
    ...head,
    ...table(top, () => true, 30),
    '',
    ...big.flatMap((t) => [`## ${t} 아래`, ...head, ...table(second, (p) => top(p) === t, 15), '']),
    '## 항목 종류(많은 순)',
    [...kinds.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, n]) => `${k} ${n}`).join(', ') || '없음',
    '',
    '## 설명 글로 보이는 파일',
    docs.length ? docs.slice(0, 60).join(', ') + (docs.length > 60 ? ` 외 ${docs.length - 60}개` : '') : '없음',
  ].join('\n');
}

// ---- What an agent cites: is the quoted text on that line?

export type Check = 'exact' | 'near' | 'file' | 'miss';

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

// The line the quote is on: the line given, a line within three of it, or
// elsewhere in the file (the nearest). Nothing found: a miss.
export function checkQuote(text: string | undefined, line: number, quote: string): { check: Check; line: number } {
  const q = squash(quote);
  if (text === undefined || !q) return { check: 'miss', line };
  const ls = text.split('\n').map(squash);
  if (line >= 1 && line <= ls.length && ls[line - 1]!.includes(q)) return { check: 'exact', line };
  for (let d = 1; d <= 3; d++) for (const l of [line - d, line + d]) if (l >= 1 && l <= ls.length && ls[l - 1]!.includes(q)) return { check: 'near', line: l };
  let best = -1;
  ls.forEach((l, i) => {
    if (l.includes(q) && (best === -1 || Math.abs(i + 1 - line) < Math.abs(best - line))) best = i + 1;
  });
  return best === -1 ? { check: 'miss', line } : { check: 'file', line: best };
}

// ---- Step 4: candidate lines.

export interface Target {
  id: number;
  source: number;
  where: string;
  part: string;
  kind: string;
  name: string;
  generated: boolean;
}

export type NameIndex = Map<string, Target[]>;

export interface IndexRow {
  id: number;
  source_id: number;
  part: string;
  kind: string;
  name: string;
  generated: number;
  skind: string;
  sname: string;
}

// How a Terraform block is written where something refers to it
// (developer.hashicorp.com/terraform/language/expressions/references).
function tfAddress(kind: string, name: string): string | null {
  if (kind.startsWith('resource/')) return `${kind.slice('resource/'.length)}.${name}`;
  if (kind.startsWith('data/')) return `data.${kind.slice('data/'.length)}.${name}`;
  if (kind === 'variable') return `var.${name}`;
  if (kind === 'module') return `module.${name}`;
  return null;
}

// Every item of the SSOT by the name it is written as where something points
// at it: a place by its own name, a Kubernetes-shaped item by its name
// (namespace aside), a Terraform block by its address, a cloud item by its
// name and its name's last part. Short names and numbers are left out.
const BUILT_IN_NAMESPACES = new Set(['default', 'kube-system', 'kube-public', 'kube-node-lease']);

export function buildIndex(rows: IndexRow[]): NameIndex {
  const index: NameIndex = new Map();
  const add = (key: string, t: Target): void => {
    if (key.length < 4 || /^\d+$/.test(key)) return;
    const l = index.get(key);
    if (l) l.push(t);
    else index.set(key, [t]);
  };
  for (const r of rows) {
    // Every cluster starts with these namespaces (kubernetes.io/docs/concepts/overview/working-with-objects/namespaces,
    // "Initial namespaces"), so a manifest naming one says nothing of which file made it.
    if (r.kind === 'Namespace' && BUILT_IN_NAMESPACES.has(r.name.split('/').pop()!)) continue;
    const t: Target = { id: r.id, source: r.source_id, where: r.sname, part: r.part, kind: r.kind, name: r.name, generated: r.generated === 1 };
    if (r.part === '') add(r.name, t);
    else if (r.part.toLowerCase().endsWith('.tf')) {
      const a = tfAddress(r.kind, r.name);
      if (a) add(a, t);
    } else if (r.skind === 'aws') {
      add(r.name, t);
      if (r.name.includes('/')) add(r.name.slice(r.name.indexOf('/') + 1), t);
    } else add(r.name.includes('/') ? r.name.split('/').pop()! : r.name, t);
  }
  return index;
}

// The items a name an agent wrote may be. Besides the name as written: the
// host of an address (scheme, port and path left aside), a cluster's service
// address <service>.<namespace>.svc (that namespace's service first; the
// naming every Kubernetes cluster uses), the value of NAME=value, a package
// by its name (@scope/name/... as npm writes it) and owner/name/... by its
// second part (a repo on a code host, an item in a namespace).
export function lookup(index: NameIndex, name: string): Target[] {
  const tries: { key: string; ns?: string }[] = [{ key: name.trim() }];
  const path = name.trim().replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+\//i, '').replace(/\.git$/, '');
  const pkg = /^@[^/\s]+\/([^/\s@]+)/.exec(path) ?? /^[A-Za-z0-9_.-]+\/([A-Za-z0-9_.-]+)(?:[/@]|$)/.exec(path);
  if (pkg) tries.push({ key: pkg[1]! });
  const value = name.includes('=') ? name.slice(name.indexOf('=') + 1).trim() : name.trim();
  const host = value.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^[^@/]*@/, '').split(/[/?#]/)[0]!.replace(/:\d+$/, '');
  const svc = /^([a-z0-9-]+)\.([a-z0-9-]+)\.svc(\.cluster\.local)?$/i.exec(host);
  if (svc) tries.push({ key: svc[1]!, ns: svc[2]! });
  tries.push({ key: host });
  for (const t of tries) {
    const ts = index.get(t.key);
    if (!ts?.length) continue;
    const inNs = t.ns ? ts.filter((x) => x.name === `${t.ns}/${t.key}`) : [];
    return inNs.length ? inNs : ts;
  }
  return [];
}

// Explanation text is step 1's; lock files only pin versions; tests are not
// what runs. General file conventions, not one team's layout.
const DOC_FILE = /\.(md|mdx|rst|txt|adoc)$/i;
const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|Cargo\.lock|poetry\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|[^/]+\.lock)$/i;
export const TEST_FILE = /(^|\/)(tests?|__tests__|__mocks__|spec|e2e|testdata|fixtures?)\/|\.(test|spec)\.[a-z]+$|_test\.go$|(^|\/)test_[^/]+\.py$/i;
// Program code, asked once per name (the rest is asked once per shape).
export const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|go|py|java|kt|kts|scala|rb|rs|cs|php|swift|m|mm|c|cc|cpp|h|hpp|dart|ex|exs|erl|clj|lua|pl|sh|bash|zsh|ps1|groovy|vue|svelte)$/i;

export interface Cand {
  file: string;
  line: number;
  names: { name: string; targets: Target[] }[];
}

export interface ScanStats {
  lines: number;
  pairs: number;
  keyPositions: number;
  definitions: number;
  skipped: { doc: number; lock: number; test: number };
  // Comment lines passed over: prose, where a name is only mentioned.
  comments: number;
}

// A line that is a comment: prose in a file, not a field or a statement.
// Where a name is only mentioned in words it is no pointer (the sorting's
// own rule); what a file says in words is the reading agent's to cite.
export const COMMENT_LINE = /^\s*(#|\/\/|\/\*|\*(\s|\/|$)|<!--)/;
const SQL_COMMENT = /^\s*--/;

const esc = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Lines where another item's name is written as is, between characters that
// are not part of a name. A key is no pointer ("name:" in YAML or JSON,
// "name =" in HCL or a shell); the line that names the item it belongs to
// defines it; the item a line belongs to is no pointer to itself; nor is the
// place's own name or the names it is deployed as (self).
export function scan(texts: Map<string, string>, ranges: Map<string, Range[]>, index: NameIndex, self: Set<string>): { cands: Cand[]; stats: ScanStats } {
  const stats: ScanStats = { lines: 0, pairs: 0, keyPositions: 0, definitions: 0, skipped: { doc: 0, lock: 0, test: 0 }, comments: 0 };
  const cands: Cand[] = [];
  const own = new Set([...self].map((s) => s.toLowerCase()));
  for (const [file, text] of texts) {
    if (DOC_FILE.test(file)) {
      stats.skipped.doc++;
      continue;
    }
    if (LOCK_FILE.test(file)) {
      stats.skipped.lock++;
      continue;
    }
    if (TEST_FILE.test(file)) {
      stats.skipped.test++;
      continue;
    }
    const rs = ranges.get(file) ?? [];
    const sql = /\.sql$/i.test(file);
    text.split('\n').forEach((line, i) => {
      const ln = i + 1;
      if (line.length > 2000 || isMark(line)) return; // minified code or data, or the program's own mark
      if (COMMENT_LINE.test(line) || (sql && SQL_COMMENT.test(line))) {
        stats.comments++;
        return;
      }
      const inside = rs.filter((r) => r.from <= ln && ln <= r.to);
      const found = new Map<string, Target[]>();
      for (const m of line.matchAll(/[A-Za-z0-9_./-]+/g)) {
        const tok = m[0];
        const after = line.slice((m.index ?? 0) + tok.length);
        if (/^["']?\s*:(\s|$)/.test(after) || /^["']?\s*=(?!=)/.test(after)) {
          stats.keyPositions++;
          continue;
        }
        const segs = tok.split(/[./]/).filter(Boolean);
        const keys = new Set([tok, tok.replace(/[./:-]+$/, ''), ...segs]);
        for (let k = 2; k <= Math.min(3, segs.length); k++) keys.add(segs.slice(0, k).join('.'));
        for (const k of keys) {
          let ts = index.get(k);
          if (!ts || own.has(k.toLowerCase())) continue;
          ts = ts.filter((t) => !inside.some((r) => r.id === t.id));
          if (!ts.length) continue;
          if (inside.some((r) => (r.name === k || r.name.endsWith(`/${k}`)) && new RegExp(`^\\s*-?\\s*name:\\s*["']?${esc(k)}["']?\\s*$`).test(line))) {
            stats.definitions++;
            continue;
          }
          found.set(k, ts);
        }
      }
      if (!found.size) return;
      stats.lines++;
      stats.pairs += found.size;
      cands.push({ file, line: ln, names: [...found.entries()].map(([name, targets]) => ({ name, targets })) });
    });
  }
  return { cands, stats };
}

// ---- The units a sorting worker is asked about.

// What a value's place in its file looks like: for YAML, the document's kind
// and the key path (list positions folded); otherwise the format and the key
// the line sets (for Terraform, with the kind of block it is in).
// The shape of a line that sets no field (text, a script line): such lines
// are not alike by where they sit, so they are asked about by name, as code is.
export const FREE = '(글 줄)';

export function shapesOf(file: string, text: string, ranges: Range[] | undefined): (line: number) => string {
  const lower = file.toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : (lower.split('/').pop() ?? '');
  const lines = text.split('\n');
  const keyOf = (line: number): string => /^\s*-?\s*["']?([A-Za-z0-9_.-]+)["']?\s*[:=]/.exec(lines[line - 1] ?? '')?.[1] ?? FREE;
  if (/^ya?ml$/.test(ext)) {
    const at = new Map<number, string>();
    try {
      const lc = new LineCounter();
      for (const doc of parseAllDocuments(text, { lineCounter: lc })) {
        let kind = '';
        try {
          const js = doc.toJS() as unknown;
          if (js && typeof js === 'object' && typeof (js as { kind?: unknown }).kind === 'string') kind = (js as { kind: string }).kind;
        } catch {
          // a document that does not read: no kind
        }
        const walk = (node: unknown, p: string, depth: number): void => {
          if (depth > 60) return;
          if (isMap(node)) for (const pair of node.items) walk(pair.value, `${p}.${isScalar(pair.key) ? String(pair.key.value) : '?'}`, depth + 1);
          else if (isSeq(node)) for (const it of node.items) walk(it, `${p}[]`, depth + 1);
          else if (isScalar(node) && node.range) {
            const l = lc.linePos(node.range[0]).line;
            if (!at.has(l)) at.set(l, `${kind || '-'} ${p.replace(/^\./, '')}`);
            // The lines of a block of text or script held in one value are no fields.
            const end = lc.linePos(Math.max(node.range[0], node.range[1] - 1)).line;
            for (let k = l + 1; k <= end; k++) if (!at.has(k)) at.set(k, FREE);
          }
        };
        walk(doc.contents, '', 0);
      }
    } catch {
      // not YAML after all: keys only
    }
    return (line) => `yaml ${at.get(line) ?? keyOf(line)}`;
  }
  if (ext === 'tf') return (line) => `tf ${containing(ranges, line)?.kind ?? '-'} ${keyOf(line)}`;
  return (line) => `${ext} ${keyOf(line)}`;
}

export interface Member {
  file: string;
  line: number;
  name: string;
  targets: Target[];
}

export interface Unit {
  // 'name': one name in the place's code · 'shape': values in the same place of the same kind of file.
  type: 'name' | 'shape';
  key: string;
  members: Member[];
  examples: Member[];
}

// Nearer first: the same file, then the same place by the folders shared,
// then other places. A place's own item (part '') shares no folder.
export function nearness(source: number, file: string, t: Target): [number, number] {
  if (t.source !== source) return [2, 0];
  if (t.part === file) return [0, 0];
  const a = file.split('/');
  const b = t.part.split('/');
  let k = 0;
  while (k < a.length - 1 && k < b.length - 1 && a[k] === b[k]) k++;
  // The same folder is nearer than any other folder sharing as much (a file at the top included).
  return [1, -(k + (k === a.length - 1 && k === b.length - 1 ? 0.5 : 0))];
}

export function byNearness(source: number, file: string, ts: Target[]): Target[] {
  return [...ts].sort((x, y) => {
    const a = nearness(source, file, x);
    const b = nearness(source, file, y);
    return a[0] - b[0] || a[1] - b[1] || Number(x.generated) - Number(y.generated) || x.where.localeCompare(y.where) || x.part.localeCompare(y.part);
  });
}

// The one nearest target, or none when two are as near.
export function nearest(source: number, file: string, ts: Target[]): Target | null {
  const s = byNearness(source, file, ts);
  if (!s.length) return null;
  if (s.length === 1) return s[0]!;
  const a = nearness(source, file, s[0]!);
  const b = nearness(source, file, s[1]!);
  return a[0] === b[0] && a[1] === b[1] ? null : s[0]!;
}

// Code is asked once per name (examples from different files first); the rest
// once per shape (examples with different names first). The same text on many
// lines counts once among the examples.
export function units(cands: Cand[], texts: Map<string, string>, ranges: Map<string, Range[]>): Unit[] {
  const out = new Map<string, Unit>();
  const shapeFns = new Map<string, (line: number) => string>();
  const shape = (file: string, line: number): string => {
    let f = shapeFns.get(file);
    if (!f) {
      f = shapesOf(file, texts.get(file) ?? '', ranges.get(file));
      shapeFns.set(file, f);
    }
    return f(line);
  };
  for (const c of cands) {
    const sk = CODE_FILE.test(c.file) ? null : shape(c.file, c.line);
    // Code, and a line of a config file that sets no field, is asked about once per name.
    const code = sk === null || sk.endsWith(FREE);
    for (const n of c.names) {
      const kinds = [...new Set(n.targets.map((t) => t.kind))].sort().join('/');
      const key = code ? `name ${n.name}` : `shape ${sk} → ${kinds}`;
      const u = out.get(key) ?? { type: code ? 'name' : 'shape', key, members: [], examples: [] };
      u.members.push({ file: c.file, line: c.line, name: n.name, targets: n.targets });
      out.set(key, u);
    }
  }
  for (const u of out.values()) {
    const seen = new Set<string>();
    const text = (m: Member): string => squash(texts.get(m.file)?.split('\n')[m.line - 1] ?? '');
    const differ = (m: Member): string => (u.type === 'name' ? m.file : m.name);
    for (const pass of [0, 1]) {
      for (const m of u.members) {
        if (u.examples.length >= 3) break;
        if (u.examples.includes(m) || seen.has(text(m))) continue;
        if (pass === 0 && u.examples.some((e) => differ(e) === differ(m))) continue;
        u.examples.push(m);
        seen.add(text(m));
      }
    }
  }
  return [...out.values()];
}

// The lines around one line of a file, the line itself marked.
export function around(text: string | undefined, line: number, width = 2): string[] {
  const ls = (text ?? '').split('\n');
  const out: string[] = [];
  for (let i = Math.max(1, line - width); i <= Math.min(ls.length, line + width); i++) out.push(`${i === line ? '>' : ' '} ${i}| ${ls[i - 1]!.slice(0, 220)}`);
  return out;
}
