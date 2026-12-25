// The program's part of the map (J-69 ~ J-74): the folder the reading agent
// works in, what the program counts, the candidate lines a sorting worker
// decides on, and the checks on what an agent cites. Nothing here asks an AI,
// and nothing here is fitted to one team's repos: only file formats and
// general file conventions are used.
import { createHash } from 'node:crypto';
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

// The names one item is filed under (none for a namespace every cluster has).
export function indexKeys(r: IndexRow): string[] {
  // Every cluster starts with these namespaces (kubernetes.io/docs/concepts/overview/working-with-objects/namespaces,
  // "Initial namespaces"), so a manifest naming one says nothing of which file made it.
  if (r.kind === 'Namespace' && BUILT_IN_NAMESPACES.has(r.name.split('/').pop()!)) return [];
  const keys: string[] = [];
  if (r.part === '') keys.push(r.name);
  else if (r.part.toLowerCase().endsWith('.tf')) {
    const a = tfAddress(r.kind, r.name);
    if (a) keys.push(a);
  } else if (r.skind === 'aws') {
    keys.push(r.name);
    if (r.name.includes('/')) keys.push(r.name.slice(r.name.indexOf('/') + 1));
  } else keys.push(r.name.includes('/') ? r.name.split('/').pop()! : r.name);
  return keys.filter((k) => k.length >= 4 && !/^\d+$/.test(k));
}

export function buildIndex(rows: IndexRow[]): NameIndex {
  const index: NameIndex = new Map();
  for (const r of rows) {
    const keys = indexKeys(r);
    if (!keys.length) continue;
    const t: Target = { id: r.id, source: r.source_id, where: r.sname, part: r.part, kind: r.kind, name: r.name, generated: r.generated === 1 };
    for (const key of keys) {
      const l = index.get(key);
      if (l) l.push(t);
      else index.set(key, [t]);
    }
  }
  return index;
}

// Which items a line with no end was drawn among, told again from what its
// name finds now (c: as relink finds them) and how many the line counted
// when it was drawn. A sorting that chose a kind, or a route's namespace,
// left fewer than the name finds: those of one kind, one namespace or both.
// Only one way to have counted that many is an answer; none, or ways that
// differ, cannot be told (null), and the line is not said to be any one's.
const nsOf = (name: string): string => (name.includes('/') ? name.slice(0, name.indexOf('/')) : '');
export function lineCandidates(c: Target[], count: number): Target[] | null {
  if (count < 1) return null;
  if (c.length === count) return c;
  const groups = new Map<string, Target[]>();
  for (const t of c) for (const k of [`kind ${t.kind}`, `ns ${nsOf(t.name)}`, `both ${t.kind} ${nsOf(t.name)}`]) groups.set(k, [...(groups.get(k) ?? []), t]);
  const fit = [...groups.values()].filter((g) => g.length === count);
  return new Set(fit.map((g) => g.map((t) => t.id).sort((a, b) => a - b).join(','))).size === 1 ? fit[0]! : null;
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

// ---- Paths (길 읽기, 12-22 사용자): a route's path is a name of where it
// goes. Three standard resources write which path goes to which service:
// Istio VirtualService (istio.io/latest/docs/reference/config/networking/virtual-service/#HTTPMatchRequest),
// Gateway API HTTPRoute (gateway-api.sigs.k8s.io/reference/spec/#httppathmatch)
// and Kubernetes Ingress (kubernetes.io/docs/concepts/services-networking/ingress/#path-types).
// A path written in code is a candidate for the service its longest route
// prefix goes to, and the sorting decides, as for any name.
export const ROUTE_KINDS = new Set(['VirtualService', 'HTTPRoute', 'Ingress']);

// The kinds that write the hosts (주소 읽기): the routes, and the gateways that
// receive them (Istio Gateway, istio.io/latest/docs/reference/config/networking/gateway/#Server;
// Gateway API Gateway, gateway-api.sigs.k8s.io/reference/spec/#listener).
export const HOST_KINDS = new Set([...ROUTE_KINDS, 'Gateway']);

export interface Route {
  kind: string;
  name: string;
  ns: string;
  path: string;
  exact: boolean;
  // The hosts the rule is for; none: any host.
  hosts: string[];
  // The destination as written: a host, or a service's name.
  dest: string;
  line: number;
}

export interface RouteAt extends Route {
  source: number;
  where: string;
  part: string;
}

// A rule as it is written, also one that names no one path. how: 'path' a
// plain prefix or an exact path · 'pattern' a regular expression · 'some' only
// requests with something else of theirs (a header, a method). dest '': it
// sends to no service (a redirect, a fixed answer).
export interface Send extends Route {
  how: 'path' | 'pattern' | 'some';
}

// A host written in a route or a gateway, lower case ('*.…' as it is).
export interface HostAt {
  kind: string;
  name: string;
  ns: string;
  host: string;
  line: number;
  // A route's: the gateways it is attached to, as written ('<namespace>/<name>'
  // or a name of its own namespace).
  gates: string[];
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

// Every route rule and every host a YAML file writes.
export function readRoutes(text: string): { sends: Send[]; hosts: HostAt[] } {
  const sends: Send[] = [];
  const hostsAt: HostAt[] = [];
  const out = { sends, hosts: hostsAt };
  const lc = new LineCounter();
  let docs: ReturnType<typeof parseAllDocuments>;
  try {
    docs = parseAllDocuments(text, { lineCounter: lc });
  } catch {
    return out;
  }
  if (!Array.isArray(docs)) return out;
  for (const doc of docs) {
    let js: Record<string, unknown>;
    try {
      js = obj(doc.toJS());
    } catch {
      continue;
    }
    const kind = typeof js.kind === 'string' ? js.kind : '';
    if (!HOST_KINDS.has(kind)) continue;
    const meta = obj(js.metadata);
    const name = typeof meta.name === 'string' ? meta.name : '';
    const ns = typeof meta.namespace === 'string' ? meta.namespace : '';
    const spec = obj(js.spec);
    const lineOf = (at: (string | number)[]): number => {
      const n = doc.getIn(at, true) as { range?: [number, number, number] } | undefined;
      return n?.range ? lc.linePos(n.range[0]).line : 0;
    };
    // Istio's spec.gateways, Gateway API's spec.parentRefs.
    const gates = [...strs(spec.gateways), ...list(spec.parentRefs).map(obj).filter((p) => typeof p.name === 'string').map((p) => (typeof p.namespace === 'string' ? `${p.namespace}/${String(p.name)}` : String(p.name)))];
    const host = (h: unknown, at: (string | number)[]): void => {
      if (typeof h === 'string') hostsAt.push({ kind, name, ns, host: h.slice(h.indexOf('/') + 1).trim().toLowerCase(), line: lineOf(at), gates });
    };
    if (kind === 'VirtualService') {
      const hosts = strs(spec.hosts);
      list(spec.hosts).forEach((h, i) => host(h, ['spec', 'hosts', i]));
      list(spec.http).forEach((h, i) => {
        const dests = list(obj(h).route).map((r) => obj(obj(r).destination).host).filter((x): x is string => typeof x === 'string');
        const send = (how: Send['how'], path: string, exact: boolean, at: (string | number)[]): void => {
          const line = lineOf(['spec', 'http', i, ...at]);
          for (const dest of dests.length ? dests : ['']) sends.push({ kind, name, ns, path, exact, hosts, dest, line, how });
        };
        const matches = list(obj(h).match);
        // No match at all: every request (istio.io …/virtual-service/#HTTPRoute).
        if (!matches.length) send('path', '/', false, []);
        matches.forEach((m, j) => {
          const u = obj(obj(m).uri);
          const key = typeof u.prefix === 'string' ? 'prefix' : typeof u.exact === 'string' ? 'exact' : typeof u.regex === 'string' ? 'regex' : null;
          if (key) send(key === 'regex' ? 'pattern' : 'path', u[key] as string, key === 'exact', ['match', j, 'uri', key]);
          else send('some', '', false, ['match', j]);
        });
      });
    } else if (kind === 'HTTPRoute') {
      const hosts = strs(spec.hostnames);
      list(spec.hostnames).forEach((h, i) => host(h, ['spec', 'hostnames', i]));
      list(spec.rules).forEach((r, i) => {
        const backs = list(obj(r).backendRefs).map(obj).filter((b) => typeof b.name === 'string');
        const send = (how: Send['how'], path: string, exact: boolean, at: (string | number)[]): void => {
          const line = lineOf(['spec', 'rules', i, ...at]);
          for (const b of backs.length ? backs : [{ name: '' } as Record<string, unknown>]) sends.push({ kind, name, ns: typeof b.namespace === 'string' ? b.namespace : ns, path, exact, hosts, dest: b.name as string, line, how });
        };
        const matches = list(obj(r).matches);
        // No match at all: the prefix '/' (gateway-api.sigs.k8s.io/reference/spec/#httprouterule).
        if (!matches.length) send('path', '/', false, []);
        matches.forEach((m, j) => {
          const p = obj(obj(m).path);
          const type = typeof p.type === 'string' ? p.type : 'PathPrefix';
          if (typeof p.value !== 'string') send('some', '', false, ['matches', j]);
          else send(type === 'RegularExpression' ? 'pattern' : 'path', p.value, type === 'Exact', ['matches', j, 'path', 'value']);
        });
      });
    } else if (kind === 'Ingress') {
      list(spec.rules).forEach((r, i) => {
        const h = obj(r).host;
        host(h, ['spec', 'rules', i, 'host']);
        list(obj(obj(r).http).paths).forEach((p, j) => {
          const pp = obj(p);
          const back = obj(pp.backend);
          const dest = obj(back.service).name ?? back.serviceName;
          const hosts = typeof h === 'string' ? [h] : [];
          const line = lineOf(['spec', 'rules', i, 'http', 'paths', j, ...(typeof pp.path === 'string' ? ['path'] : [])]);
          sends.push({ kind, name, ns, path: typeof pp.path === 'string' ? pp.path : '/', exact: pp.pathType === 'Exact', hosts, dest: typeof dest === 'string' ? dest : '', line, how: 'path' });
        });
      });
    } else {
      // Istio's servers (a host may be written '<namespace>/<host>'), Gateway API's listeners.
      list(spec.servers).forEach((sv, i) => list(obj(sv).hosts).forEach((h, j) => host(h, ['spec', 'servers', i, 'hosts', j])));
      list(spec.listeners).forEach((l, i) => host(obj(l).hostname, ['spec', 'listeners', i, 'hostname']));
    }
  }
  return out;
}

// The path rules among them: a plain prefix or an exact path, to a service.
// Regular expressions are left out (they name no one path).
export const plainRoute = (r: Send): boolean => r.how === 'path' && !!r.dest;

export interface PathRule {
  path: string;
  // The hosts it is for, lower case; none: any host.
  hosts: string[];
  targets: Target[];
  // One rule that writes it: the evidence on a card.
  from: { kind: string; name: string; where: string; part: string; line: number; dest: string };
}

export interface PathIndex {
  prefix: Map<string, PathRule>;
  exact: Map<string, PathRule>;
  // Paths a route writes that name no one service (more than one
  // destination, or none the SSOT holds): a path under one stops there and
  // never falls to a shorter prefix, which may go elsewhere.
  blocked: Set<string>;
}

// A destination the way a cluster resolves it: a short name is a service of
// the rule's own namespace (<service>.<namespace>.svc); a port is no part of it.
function destKey(dest: string, ns: string): string {
  const h = dest.trim().toLowerCase().replace(/:\d+$/, '');
  if (!h.includes('.')) return ns ? `${h}.${ns.toLowerCase()}.svc` : h;
  const svc = /^([a-z0-9-]+)\.([a-z0-9-]+)\.svc(\.cluster\.local)?$/.exec(h);
  return svc ? `${svc[1]}.${svc[2]}.svc` : h;
}

// The kinds a route sends to: a Service (Istio destination.host, Gateway API
// backendRef, Ingress backend.service) or an Istio ServiceEntry.
export const DEST_KINDS = new Set(['Service', 'ServiceEntry']);

// The paths of the routes as names. Left out: a path that goes to more than
// one destination (a shared path names no one), paths written with a
// template or a pattern, and paths shorter than four characters, the root
// among them (short names are left out of the index too). A path names the
// services its one destination is, found the way a name an agent wrote is
// (lookup).
export function buildPaths(routes: RouteAt[], index: NameIndex): PathIndex {
  const by = new Map<string, { rs: RouteAt[]; dests: Set<string> }>();
  for (const r of routes) {
    if (!r.path.startsWith('/') || /[\s{}*$^()[\]|\\?#]/.test(r.path)) continue;
    const p = r.path.length > 1 ? r.path.replace(/\/+$/, '') : r.path;
    if (p.length < 4) continue;
    const g = by.get(p) ?? { rs: [], dests: new Set<string>() };
    g.rs.push(r);
    g.dests.add(destKey(r.dest, r.ns));
    by.set(p, g);
  }
  const out: PathIndex = { prefix: new Map(), exact: new Map(), blocked: new Set() };
  for (const [p, g] of by) {
    const targets = g.dests.size === 1 ? lookup(index, [...g.dests][0]!).filter((t) => DEST_KINDS.has(t.kind)) : [];
    if (!targets.length) {
      out.blocked.add(p);
      continue;
    }
    const anyHost = g.rs.some((r) => !r.hosts.length || r.hosts.includes('*'));
    const hosts = anyHost ? [] : [...new Set(g.rs.flatMap((r) => r.hosts.map((h) => h.toLowerCase())))];
    const r0 = g.rs[0]!;
    const rule: PathRule = { path: p, hosts, targets, from: { kind: r0.kind, name: r0.name, where: r0.where, part: r0.part, line: r0.line, dest: r0.dest } };
    if (g.rs.some((r) => !r.exact)) out.prefix.set(p, rule);
    if (g.rs.some((r) => r.exact)) out.exact.set(p, rule);
  }
  return out;
}

// The rule a path written in code falls under: the exact path, else the
// longest prefix that ends where a segment ends ('/ledger' is no prefix of
// '/ledger-internal'). A path written with its host ('//host/…' of an
// address) falls only under a rule written for that host.
export function matchPath(paths: PathIndex, tok: string): PathRule | null {
  const addr = tok.startsWith('//') ? /^\/\/([^/]+)(\/.*)$/.exec(tok) : null;
  if (tok.startsWith('//') ? !addr : !tok.startsWith('/')) return null;
  const host = addr ? addr[1]!.toLowerCase().replace(/:\d+$/, '') : null;
  const segs = (addr ? addr[2]! : tok).split('/').filter(Boolean);
  if (!segs.length) return null;
  const ok = (r: PathRule | undefined): r is PathRule =>
    !!r && (host === null || r.hosts.some((h) => h === host || (h.startsWith('*.') && host.endsWith(h.slice(1))) || host.startsWith(`${h}.`) || h.startsWith(`${host}.`)));
  const exact = paths.exact.get(`/${segs.join('/')}`);
  if (ok(exact)) return exact;
  for (let k = segs.length; k >= 1; k--) {
    const p = `/${segs.slice(0, k).join('/')}`;
    if (paths.blocked.has(p)) return null;
    const r = paths.prefix.get(p);
    if (ok(r)) return r;
  }
  return null;
}

// Whether a word that starts with '/' starts a path: not when it is the tail
// of a path made around a value ('/groups/${id}/rates': the '/rates'
// after ${id} is no path of its own). A value at the start of an address
// (`${base}/rates`, 'https://${host}/rates') leaves the path after it whole.
export function pathStarts(line: string, at: number): boolean {
  const before = line[at - 1];
  if (before !== '}' && before !== ')' && before !== ']') return true;
  if (before !== '}') return false;
  let depth = 0;
  let k = at - 1;
  for (; k >= 0; k--) {
    if (line[k] === '}') depth++;
    else if (line[k] === '{' && --depth === 0) break;
  }
  if (k < 0) return false;
  const head = line.slice(0, line[k - 1] === '$' ? k - 1 : k);
  return head.endsWith('//') || !/[A-Za-z0-9_.\/-]$/.test(head);
}

// ---- Hosts (주소 읽기, 12-25 사용자): a host a route or a gateway writes is a
// name too. A line that writes it leans on it: when the host changes, the line
// changes. The sorting decides whether it does and how (a call, a list of
// allowed origins, ...); which item is its other end the program finds:
// - a host alone: who receives it. The one Gateway that does, else the one
//   route that writes it, else no item (the line keeps the host).
// - a host with a path: the service the host's own rules send that path to,
//   when they send it to one.

export interface HostEnd {
  // The service's name; null: the end is who receives the host.
  service: string | null;
  // The items it may be, and the one it is when there is one.
  targets: Target[];
  to: Target | null;
  // The path of the rule that sends to the service.
  path: string;
  // What says so: the evidence on a card.
  from: { kind: string; name: string; where: string; part: string; line: number };
}

interface HostSend {
  how: Send['how'];
  path: string;
  exact: boolean;
  re: RegExp | null;
  dest: string;
  // The service in the catalog. near: the one item nearest to the rule itself.
  targets: Target[];
  near: boolean;
  from: HostEnd['from'];
}

export interface HostRule {
  host: string;
  receiver: HostEnd;
  sends: HostSend[];
}

export type HostIndex = Map<string, HostRule>;

// A name of the outside world: not a cluster's own name for a service, not a
// pattern, not a template.
const HOST_NAME = /^(?=.{4,253}$)[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?(\.[a-z0-9_]([a-z0-9_-]*[a-z0-9_])?)+$/;
const isHost = (h: string): boolean => HOST_NAME.test(h) && !/\.(svc|local)$/.test(h);

// The items without the copies a machine made of what a person wrote: the
// same kind and name (rendered manifests kept in a repo of their own).
function noCopies(ts: Target[]): Target[] {
  const bare = (t: Target): string => `${t.kind} ${t.name.split('/').pop()}`;
  const u = [...new Map(ts.map((t) => [t.id, t])).values()];
  const hand = new Set(u.filter((t) => !t.generated).map(bare));
  return u.filter((t) => !t.generated || !hand.has(bare(t)));
}

// Whether a route is attached to a gateway: by its name, in the same namespace
// where both say theirs.
const attached = (route: HostAt, gate: HostAt): boolean =>
  route.gates.some((g) => {
    const [name, ns] = [g.split('/').pop()!, g.includes('/') ? g.slice(0, g.indexOf('/')) : route.ns];
    return name === gate.name && (!ns || !gate.ns || ns === gate.ns);
  });

export function buildHosts(hosts: (HostAt & { item: Target })[], sends: (Send & { source: number; where: string; part: string })[], index: NameIndex): HostIndex {
  const out: HostIndex = new Map();
  const evidence = (h: HostAt & { item: Target }): HostEnd['from'] => ({ kind: h.kind, name: h.name, where: h.item.where, part: h.item.part, line: h.line });
  const exact = new Map<string, (HostAt & { item: Target })[]>();
  for (const h of hosts) exact.set(h.host, [...(exact.get(h.host) ?? []), h]);
  const wild = [...exact].filter(([h]) => h.startsWith('*.')).map(([h, at]) => ({ tail: h.slice(1), at: at.filter((x) => x.kind === 'Gateway') })).filter((w) => w.at.length);
  const byHost = new Map<string, (typeof sends)[number][]>();
  for (const r of sends) for (const h of new Set(r.hosts.map((x) => x.toLowerCase()))) byHost.set(h, [...(byHost.get(h) ?? []), r]);
  for (const [host, at] of exact) {
    if (!isHost(host)) continue;
    // The gateways that receive it: those that write it, else those whose
    // pattern reaches it and that a route of this host is attached to (another
    // cluster's gateway may have the same pattern), the closest pattern (as a
    // gateway picks its listener).
    const routes = at.filter((h) => h.kind !== 'Gateway');
    let gates = at.filter((h) => h.kind === 'Gateway');
    if (!gates.length) {
      const reach = wild.map((w) => ({ ...w, at: w.at.filter((g) => routes.some((r) => attached(r, g))) })).filter((w) => w.at.length && host.endsWith(w.tail));
      const longest = Math.max(0, ...reach.map((w) => w.tail.length));
      gates = reach.filter((w) => w.tail.length === longest).flatMap((w) => w.at);
    }
    const receivers = noCopies(gates.map((h) => h.item));
    const writers = noCopies(routes.map((h) => h.item));
    const targets = receivers.length === 1 || (receivers.length && writers.length !== 1) ? receivers : writers;
    const to = targets.length === 1 ? targets[0]! : null;
    const said = [...gates, ...routes].find((h) => h.item.id === (to ?? targets[0])?.id) ?? at[0]!;
    out.set(host, {
      host,
      receiver: { service: null, targets, to, path: '', from: evidence(said) },
      sends: (byHost.get(host) ?? []).map((r) => {
        const from = { kind: r.kind, name: r.name, where: r.where, part: r.part, line: r.line };
        const dest = r.dest ? destKey(r.dest, r.ns) : '';
        const found = dest ? lookup(index, dest).filter((t) => DEST_KINDS.has(t.kind)) : [];
        // The service nearest to the route that sends to it: each environment's
        // routes send to that environment's service.
        const near = nearest(r.source, r.part, found);
        // An Ingress may end a path with '*' (AWS and others): the prefix before it.
        const path = r.how === 'path' ? r.path.replace(/\/\*$/, '/') : r.path;
        const pattern = r.how === 'pattern' || (r.how === 'path' && /[\s{}*$^()[\]|\\?#]/.test(path));
        let re: RegExp | null = null;
        if (pattern) {
          try {
            re = new RegExp(`^(?:${path})$`);
          } catch {
            // a pattern this engine cannot read: it may be of any path
          }
        }
        return { how: pattern && !re ? 'some' : pattern ? 'pattern' : r.how, path: path.length > 1 ? path.replace(/\/+$/, '') : path, exact: r.exact, re, dest, targets: near ? [near] : found, near: !!near, from };
      }),
    });
  }
  return out;
}

// Where an address written in code or in a setting goes: with a path, the
// service the host's rules send it to: the exact path, else the longest
// prefix (as matchPath), the root among them. Rules that may take the request
// besides (a regular expression of that path, a rule for a header) must send
// to the same service. Where that is no one service: who receives the host.
export function hostEnd(rule: HostRule, path: string): HostEnd {
  const p = `/${path.split('/').filter(Boolean).join('/')}`;
  if (p === '/') return rule.receiver;
  const depth = (r: HostSend): number => {
    if (r.how !== 'path') return -1;
    if (r.exact) return r.path === p ? Infinity : -1;
    return r.path === '/' ? 0 : p === r.path || p.startsWith(`${r.path}/`) ? r.path.length : -1;
  };
  const deepest = Math.max(-1, ...rule.sends.map(depth));
  if (deepest === -1) return rule.receiver;
  const main = rule.sends.filter((r) => depth(r) === deepest);
  const takers = [...main, ...rule.sends.filter((r) => r.how === 'some' || (r.how === 'pattern' && r.re!.test(p)))];
  // One service by its name: its namespaces are its environments.
  const service = (dest: string): string => (dest.endsWith('.svc') ? dest.slice(0, dest.indexOf('.')) : dest);
  if (new Set(takers.map((r) => service(r.dest))).size !== 1 || !main[0]!.dest) return rule.receiver;
  // A rule that stands near none of the service's items says nothing of which it is.
  const near = main.filter((r) => r.near);
  const targets = noCopies((near.length ? near : main).flatMap((r) => r.targets));
  if (!targets.length) return rule.receiver;
  const to = targets.length === 1 ? targets[0]! : null;
  return { service: targets[0]!.name.split('/').pop()!, targets, to, path: main[0]!.path, from: main[0]!.from };
}

// The address a word is the start of: its host, and the path after it (a port
// between them is no part of either). Not the domain of a mail address.
function addressAt(line: string, at: number, tok: string, hosts: HostIndex): { rule: HostRule; path: string } | null {
  const bare = tok.replace(/^\/\//, '');
  const cut = bare.indexOf('/');
  const rule = hosts.get((cut === -1 ? bare : bare.slice(0, cut)).toLowerCase().replace(/\.+$/, ''));
  if (!rule) return null;
  if (line[at - 1] === '@' && !/\/\/[^\s/]*$/.test(line.slice(0, at))) return null;
  const path = cut !== -1 ? bare.slice(cut) : (/^:\d+(\/[A-Za-z0-9_./-]*)/.exec(line.slice(at + tok.length))?.[1] ?? '');
  return { rule, path };
}

// ---- Self (길 읽기): the Services that send to a place's own pods. A
// Service picks pods by its selector (kubernetes.io/docs/concepts/services-networking/service/#defining-a-service):
// when every key of a Service's selector is a label of the pods a place's
// own workload makes, in the same namespace, the Service is the place itself.
const WORKLOADS = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job', 'Rollout', 'Pod']);

export interface K8sObject {
  kind: string;
  name: string;
  ns: string;
  // A workload's pods' labels; a Service's selector.
  labels?: Record<string, string>;
  selector?: Record<string, string>;
}

const labelsOf = (v: unknown): Record<string, string> | undefined => {
  const o = obj(v);
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(o)) if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') out[k] = String(x);
  return Object.keys(out).length ? out : undefined;
};

// The Services' selectors and the workloads' pod labels a YAML file writes.
export function k8sObjects(text: string): K8sObject[] {
  const out: K8sObject[] = [];
  let docs: ReturnType<typeof parseAllDocuments>;
  try {
    docs = parseAllDocuments(text);
  } catch {
    return out;
  }
  if (!Array.isArray(docs)) return out;
  for (const doc of docs) {
    let js: Record<string, unknown>;
    try {
      js = obj(doc.toJS());
    } catch {
      continue;
    }
    const kind = typeof js.kind === 'string' ? js.kind : '';
    const meta = obj(js.metadata);
    if (!kind || typeof meta.name !== 'string') continue;
    const ns = typeof meta.namespace === 'string' ? meta.namespace : '';
    const spec = obj(js.spec);
    if (kind === 'Service') out.push({ kind, name: meta.name, ns, selector: labelsOf(spec.selector) });
    else if (kind === 'CronJob') out.push({ kind, name: meta.name, ns, labels: labelsOf(obj(obj(obj(obj(spec.jobTemplate).spec).template).metadata).labels) });
    else if (kind === 'Pod') out.push({ kind, name: meta.name, ns, labels: labelsOf(meta.labels) });
    else if (WORKLOADS.has(kind)) out.push({ kind, name: meta.name, ns, labels: labelsOf(obj(obj(spec.template).metadata).labels) });
  }
  return out;
}

// Whether a Service picks a workload's pods (a namespace left out on either side is the same one).
export function picks(svc: K8sObject, w: K8sObject): boolean {
  if (!svc.selector || !w.labels) return false;
  if (svc.ns && w.ns && svc.ns !== w.ns) return false;
  return Object.entries(svc.selector).every(([k, v]) => w.labels![k] === v);
}

// The item an object of a file is: same kind, and its name as the catalog keeps it ('name' or 'namespace/name').
export function sameObject(item: { kind: string; name: string }, o: Pick<K8sObject, 'kind' | 'name' | 'ns'>): boolean {
  return item.kind === o.kind && (item.name === o.name || item.name === `${o.ns}/${o.name}`);
}

// Explanation text is step 1's; lock files only pin versions; tests are not
// what runs. General file conventions, not one team's layout.
const DOC_FILE = /\.(md|mdx|rst|txt|adoc)$/i;
const LOCK_FILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|Cargo\.lock|poetry\.lock|Pipfile\.lock|Gemfile\.lock|composer\.lock|[^/]+\.lock)$/i;
export const TEST_FILE = /(^|\/)(tests?|__tests__|__mocks__|spec|e2e|testdata|fixtures?)\/|\.(test|spec)\.[a-z]+$|_test\.go$|(^|\/)test_[^/]+\.py$/i;
// Program code, asked once per name (the rest is asked once per shape).
export const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|go|py|java|kt|kts|scala|rb|rs|cs|php|swift|m|mm|c|cc|cpp|h|hpp|dart|ex|exs|erl|clj|lua|pl|sh|bash|zsh|ps1|groovy|vue|svelte)$/i;

export interface HostName extends HostEnd {
  host: string;
}

export interface Cand {
  file: string;
  line: number;
  // route: when the name is a path, the rule it fell under · host: when it is
  // an address, its host and its other end.
  names: { name: string; targets: Target[]; route?: PathRule['from']; host?: HostName }[];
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
// A path written in code (paths: the routes' paths) is a name too, for the
// services its route sends to, but not: on a line of a route rule itself, as
// the tail of a path made around a value, when a name on the line found the
// same service (the same question), nor for the place's own Services
// (selfIds). A path line next to a name line of the same code line is left
// out later, once the lines are decided (map.ts).
// An address (hosts: the hosts the routes and gateways write) is one more
// name, but not: on a line of a route or a gateway itself, nor where a path
// found its service already (the same question). An address that goes to the
// place's own Service, or to one a name on the line found, is asked about by
// its host alone.
export function scan(texts: Map<string, string>, ranges: Map<string, Range[]>, index: NameIndex, self: Set<string>, paths?: PathIndex, selfIds?: Set<number>, hosts?: HostIndex): { cands: Cand[]; stats: ScanStats } {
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
      const routeOf = new Map<string, PathRule['from']>();
      const pathsHere = paths && !inside.some((r) => ROUTE_KINDS.has(r.kind)) ? paths : null;
      const pathHits: PathRule[] = [];
      const hostsHere = hosts && !inside.some((r) => HOST_KINDS.has(r.kind)) ? hosts : null;
      const addresses: { rule: HostRule; path: string }[] = [];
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
        const rule = pathsHere && tok.startsWith('/') && pathStarts(line, m.index ?? 0) ? matchPath(pathsHere, tok) : null;
        if (rule) pathHits.push(rule);
        const address = hostsHere && !rule ? addressAt(line, m.index ?? 0, tok, hostsHere) : null;
        if (address) addresses.push(address);
      }
      // Paths after the names of the whole line: a line a name already
      // brings to the same service is asked about once.
      const named = new Set([...found.values()].flat().map((t) => t.id));
      for (const rule of pathHits) {
        if (found.has(rule.path)) continue;
        const ts = rule.targets.filter((t) => !selfIds?.has(t.id) && !own.has((t.name.split('/').pop() ?? t.name).toLowerCase()) && !inside.some((x) => x.id === t.id));
        if (!ts.length || ts.some((t) => named.has(t.id))) continue;
        found.set(rule.path, ts);
        routeOf.set(rule.path, rule.from);
      }
      const byHost = new Map<string, HostName>();
      for (const { rule, path } of addresses) {
        let end = hostEnd(rule, path);
        if (end.service && end.targets.some((t) => selfIds?.has(t.id) || named.has(t.id) || own.has(end.service!.toLowerCase()))) end = rule.receiver;
        byHost.set(end.service ? `${rule.host}${end.path}` : rule.host, { ...end, host: rule.host });
      }
      if (!found.size && !byHost.size) return;
      stats.lines++;
      stats.pairs += found.size + byHost.size;
      cands.push({
        file, line: ln,
        names: [
          ...[...found.entries()].map(([name, targets]) => ({ name, targets, ...(routeOf.has(name) ? { route: routeOf.get(name)! } : {}) })),
          ...[...byHost.entries()].map(([name, host]) => ({ name, targets: host.targets, host })),
        ],
      });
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
  route?: PathRule['from'];
  host?: HostName;
}

export interface Unit {
  // 'name': one name in the place's code · 'shape': values in the same place of the same kind of file.
  type: 'name' | 'shape';
  // What its members are: names, paths (길 읽기) or addresses (주소 읽기),
  // never in one unit together, each asked on cards of their own.
  by: 'name' | 'path' | 'host';
  key: string;
  members: Member[];
  examples: Member[];
}

// What a place's path units are (the paths, and the services each may be):
// when it changes, only those units are asked again.
const markOf = (rows: string[]): string => (rows.length ? createHash('sha1').update(rows.sort().join('\n')).digest('hex').slice(0, 16) : '');
const itemsOf = (ts: Target[]): string[] => ts.map(itemMark);
export const pathsSig = (us: Unit[]): string =>
  markOf(us.filter((u) => u.by === 'path').map((u) => `${u.key} → ${[...new Set(u.members.flatMap((m) => itemsOf(m.targets)))].sort().join(' ')}`));

// The same of its address units: the addresses, and the services they go to.
// Who receives a host alone is no part of it: the program ties that end again
// by itself (map.ts tieHosts).
export const hostsSig = (us: Unit[]): string =>
  markOf(us.filter((u) => u.by === 'host').map((u) => `${u.key} → ${[...new Set(u.members.flatMap((m) => [m.name, ...(m.host?.service ? itemsOf(m.targets) : [])]))].sort().join(' ')}`));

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
  // A value set beside its name (a container's env, a Helm parameter: '- name:
  // X' and 'value: …') is a setting of that name, not one of all such values.
  const beside = (file: string, line: number): string => {
    const ls = (texts.get(file) ?? '').split('\n');
    if (!/^\s*(-\s+)?value:\s/.test(ls[line - 1] ?? '')) return '';
    for (const k of [line - 2, line]) {
      const m = /^\s*(-\s+)?name:\s*["']?([^\s"'#]+)/.exec(ls[k] ?? '');
      if (m && (k < line - 1 ? !/^\s*-/.test(ls[line - 1]!) : !m[1])) return ` ${m[2]}`;
    }
    return '';
  };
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
      const by = n.host ? 'host' : n.route ? 'path' : 'name';
      const key = by === 'host' ? `host ${code ? n.name : `${sk}${beside(c.file, c.line)} → ${n.host!.service ? 'service' : 'host'}`}` : code ? `name ${n.name}` : `${by === 'path' ? 'path' : 'shape'} ${sk} → ${kinds}`;
      const u: Unit = out.get(key) ?? { type: code ? 'name' : 'shape', by, key, members: [], examples: [] };
      u.members.push({ file: c.file, line: c.line, name: n.name, targets: n.targets, ...(n.route ? { route: n.route } : {}), ...(n.host ? { host: n.host } : {}) });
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

// ---- Whether a unit was asked about before (12-25 사용자: 줄이 그대로면 앞
// 답을 둔다). A model asked again about the same line gives another answer now
// and then, so lines of the map came and went with every commit of their repo.
// An answer is kept with what it was given for (map.ts standing), and given
// again as long as that is still there.

// How many of the items a name may be a card shows, the nearest first.
export const SHOWN = 6;

// What a line says, its versions aside: an image's tag or a digest changes with
// every release and tells nothing of what the line points at. Of a long line (a
// list of services in one expression), its start and the text around the name:
// a word added elsewhere in the list leaves the rest as it was.
const plain = (s: string): string => squash(s).replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,64}\b/gi, '#').replace(/\d+/g, '#');
const LONG_LINE = 160;
const LINE_START = 40;
const AROUND_NAME = 60;
export function saying(line: string, name: string): string {
  const s = plain(line);
  const at = s.toLowerCase().indexOf(plain(name).toLowerCase());
  if (s.length <= LONG_LINE || at < 0) return s;
  return `${s.slice(0, LINE_START)} … ${s.slice(Math.max(0, at - AROUND_NAME), at + name.length + AROUND_NAME)}`;
}

const short = (s: string): string => createHash('sha1').update(s).digest('hex').slice(0, 16);

// A member's line as an answer keeps it: its file, its name and what it says
// (not its number: lines above it come and go).
export function lineMarks(texts: Map<string, string>): (m: Member) => string {
  const lines = new Map<string, string[]>();
  const made = new Map<Member, string>();
  return (m) => {
    let mark = made.get(m);
    if (mark === undefined) {
      let ls = lines.get(m.file);
      if (!ls) lines.set(m.file, (ls = (texts.get(m.file) ?? '').split('\n')));
      made.set(m, (mark = short(`${m.file}\n${m.name}\n${saying(ls[m.line - 1] ?? '', m.name)}`)));
    }
    return mark;
  };
}

// What a card shows beside a member's name: the items it may be, and where its
// route or its address goes. Who receives an address alone is the program's to
// find (map.ts tieHosts), so it is no part of the question.
export const itemMark = (t: Target): string => `${t.where}:${t.part}:${t.kind}:${t.name}`;
export function endsMark(source: number, m: Member): string {
  if (m.host) return short(`host ${m.host.service ?? ''}`);
  return short([...byNearness(source, m.file, m.targets).slice(0, SHOWN).map(itemMark), m.route?.dest ?? ''].join('\n'));
}

// The lines around one line of a file, the line itself marked.
export function around(text: string | undefined, line: number, width = 2): string[] {
  const ls = (text ?? '').split('\n');
  const out: string[] = [];
  for (let i = Math.max(1, line - width); i <= Math.min(ls.length, line + width); i++) out.push(`${i === line ? '>' : ' '} ${i}| ${ls[i - 1]!.slice(0, 220)}`);
  return out;
}
