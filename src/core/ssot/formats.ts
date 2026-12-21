// General readers for the formats the catalog counts: YAML, JSON and the
// outline of HCL (Terraform). What counts as an item is decided by the rules
// from the bundle, not here.
import { type Document, isCollection, parseAllDocuments, visit } from 'yaml';
import type { ItemRules, NameOnly, PartState } from './types';

// Raised whenever what the readers take from a file changes: the next read of
// every source is then a full one, as when the rules change.
export const READER_VERSION = 3;

export interface ReadResult {
  state: PartState;
  reason?: string;
  items: { locator: string; kind: string; name: string; nameOnly?: NameOnly }[];
}

// Files these readers open. Everything else is only listed.
export const READABLE = /\.(ya?ml|json|tf)$/i;

// A Kubernetes Secret carries values, whatever the bundle says.
const SECRET_KINDS = ['Secret'];

// An object with kind and metadata.name (the Kubernetes object shape).
function objectItem(v: unknown): { kind: string; name: string } | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const meta = o.metadata;
  if (typeof o.kind !== 'string' || !meta || typeof meta !== 'object') return null;
  const m = meta as Record<string, unknown>;
  if (typeof m.name !== 'string') return null;
  return { kind: o.kind, name: typeof m.namespace === 'string' ? `${m.namespace}/${m.name}` : m.name };
}

// A template line such as "name: {{ .Values.name }}" parses as a map used as a
// key instead of failing. Counting such a document would drop its item without
// a word, so the file counts as not read.
function templated(doc: Document): boolean {
  let found = false;
  visit(doc, {
    Pair(_, pair) {
      if (!isCollection(pair.key)) return undefined;
      found = true;
      return visit.BREAK;
    },
  });
  return found;
}

// Each document on its own: a file may mix secrets, references and the rest.
function readYaml(text: string, rules: ItemRules): ReadResult {
  const items: ReadResult['items'] = [];
  let failed = false;
  parseAllDocuments(text).forEach((doc, i) => {
    if (doc.errors.length > 0 || templated(doc)) {
      failed = true;
      return;
    }
    if (!rules.yaml.kubernetesObjects) return;
    let value: unknown;
    try {
      value = doc.toJS();
    } catch {
      failed = true;
      return;
    }
    const it = objectItem(value);
    if (it) items.push({ locator: `doc ${i + 1}`, ...it });
  });
  if (failed) return { state: 'failed', reason: text.includes('{{') ? 'template' : 'YAML error', items };
  return { state: 'parsed', items };
}

function readJson(text: string, rules: ItemRules): ReadResult {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { state: 'failed', reason: 'JSON error', items: [] };
  }
  const it = rules.json.kubernetesObjects ? objectItem(v) : null;
  return { state: 'parsed', items: it ? [{ locator: '', ...it }] : [] };
}

export interface HclBlock {
  type: string;
  labels: string[];
  line: number;
}

// The top-level blocks of an HCL file: type, labels and line. Bodies, strings,
// comments and heredocs are skipped, so only the outline is read.
export function hclBlocks(src: string): HclBlock[] {
  const out: HclBlock[] = [];
  const n = src.length;
  let i = 0;
  let line = 1;
  let depth = 0;
  let head: HclBlock | null = null;
  const fail = (what: string): never => {
    throw new Error(`${what} at line ${line}`);
  };

  // A quoted string at src[i]. Returns its text; templates inside are skipped.
  const str = (): string => {
    const start = ++i;
    while (i < n) {
      const c = src[i];
      if (c === '\\') {
        i += 2;
        continue;
      }
      if (c === '"') return src.slice(start, i++);
      if ((c === '$' || c === '%') && src[i + 1] === '{') {
        i += 2;
        template();
        continue;
      }
      if (c === '\n') fail('string runs past the line');
      i++;
    }
    return fail('unclosed string');
  };
  // Inside ${ ... } or %{ ... }, up to the matching brace.
  const template = (): void => {
    let d = 1;
    while (i < n) {
      const c = src[i];
      if (c === '"') {
        str();
        continue;
      }
      if (c === '{') d++;
      else if (c === '}' && --d === 0) {
        i++;
        return;
      } else if (c === '\n') line++;
      i++;
    }
    fail('unclosed template');
  };
  // <<TAG or <<-TAG, up to the line that is only TAG.
  const heredoc = (): boolean => {
    const m = /^<<-?([A-Za-z_][\w-]*)[ \t]*\r?\n/.exec(src.slice(i, i + 256));
    if (!m) return false;
    i += m[0].length;
    line++;
    while (i < n) {
      let end = src.indexOf('\n', i);
      if (end === -1) end = n;
      const text = src.slice(i, end).trim();
      i = Math.min(end + 1, n);
      line++;
      if (text === m[1]) return true;
    }
    return fail('unclosed heredoc');
  };

  while (i < n) {
    const c = src[i]!;
    if (c === '\n') {
      line++;
      i++;
      if (depth === 0) head = null;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      i++;
    } else if (c === '#' || (c === '/' && src[i + 1] === '/')) {
      while (i < n && src[i] !== '\n') i++;
    } else if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) fail('unclosed comment');
      for (let k = i; k < end; k++) if (src[k] === '\n') line++;
      i = end + 2;
    } else if (c === '"') {
      const s = str();
      if (depth === 0 && head) head.labels.push(s);
    } else if (c === '<' && src[i + 1] === '<' && heredoc()) {
      if (depth === 0) head = null;
    } else if (c === '{') {
      if (depth === 0 && head) out.push(head);
      head = null;
      depth++;
      i++;
    } else if (c === '}') {
      if (--depth < 0) fail('unbalanced brace');
      i++;
    } else if (depth === 0 && /[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[\w-]/.test(src[j]!)) j++;
      const word = src.slice(i, j);
      if (head) head.labels.push(word);
      else head = { type: word, labels: [], line };
      i = j;
    } else {
      // "=" or anything else at the top: not a block header.
      if (depth === 0) head = null;
      i++;
    }
  }
  if (depth !== 0) fail('unbalanced brace');
  return out;
}

function readTerraform(text: string, rules: ItemRules): ReadResult {
  let blocks: HclBlock[];
  try {
    blocks = hclBlocks(text);
  } catch {
    return { state: 'failed', reason: 'HCL error', items: [] };
  }
  const items: ReadResult['items'] = [];
  for (const b of blocks) {
    if (!rules.terraform.blocks.includes(b.type)) continue;
    const typed = b.type === 'resource' || b.type === 'data';
    if (typed && b.labels.length >= 2) items.push({ locator: `line ${b.line}`, kind: `${b.type}/${b.labels[0]}`, name: b.labels[1]! });
    else if (!typed && b.labels.length >= 1) items.push({ locator: `line ${b.line}`, kind: b.type, name: b.labels[0]! });
  }
  return { state: 'parsed', items };
}

function readFormat(file: string, buf: Buffer, rules: ItemRules): ReadResult {
  if (buf.subarray(0, 8000).includes(0)) return { state: 'failed', reason: 'binary', items: [] };
  const text = buf.toString('utf8');
  const f = file.toLowerCase();
  if (f.endsWith('.yaml') || f.endsWith('.yml')) return readYaml(text, rules);
  if (f.endsWith('.json')) return readJson(text, rules);
  if (f.endsWith('.tf')) return readTerraform(text, rules);
  return { state: 'listed', items: [] };
}

// Items are only ever kind and name. Those that carry secret values or say
// where a secret is kept are marked, so their content never goes further (for
// example to an AI writing descriptions).
export function readItems(file: string, buf: Buffer, rules: ItemRules): ReadResult {
  const r = readFormat(file, buf, rules);
  const secret = new Set([...SECRET_KINDS, ...rules.secretKinds]);
  const ref = new Set(rules.secretRefKinds);
  for (const it of r.items) {
    if (secret.has(it.kind)) it.nameOnly = 'secret';
    else if (ref.has(it.kind)) it.nameOnly = 'reference';
  }
  return r;
}

// The text of the items asked for, by locator, for an AI to describe them.
// Only the items asked for are taken out: a YAML document by its number, the
// JSON object, a Terraform block from its line to the next block. The core
// never asks for an item kept by name only (a Secret, a reference), so their
// documents never leave the file.
export function itemTexts(file: string, buf: Buffer, locators: Set<string>): Map<string, string> {
  const out = new Map<string, string>();
  if (buf.subarray(0, 8000).includes(0)) return out;
  const text = buf.toString('utf8');
  const f = file.toLowerCase();
  if (f.endsWith('.yaml') || f.endsWith('.yml')) {
    parseAllDocuments(text).forEach((doc, i) => {
      const loc = `doc ${i + 1}`;
      if (locators.has(loc)) out.set(loc, doc.toString());
    });
  } else if (f.endsWith('.json')) {
    if (locators.has('')) out.set('', text);
  } else if (f.endsWith('.tf')) {
    let blocks: HclBlock[];
    try {
      blocks = hclBlocks(text);
    } catch {
      return out;
    }
    const lines = text.split('\n');
    blocks.forEach((b, k) => {
      const loc = `line ${b.line}`;
      if (!locators.has(loc)) return;
      const end = k + 1 < blocks.length ? blocks[k + 1]!.line - 1 : lines.length;
      out.set(loc, lines.slice(b.line - 1, end).join('\n'));
    });
  }
  return out;
}

// What a deploy document says it runs, for linking it to a code repo: the
// repo addresses it is built from (a GitOps app's source) and the images it
// runs. Only these strings are taken from the document; nothing else is kept.
export interface DeployRefs {
  repos: string[];
  images: string[];
}

export function deployRefs(file: string, buf: Buffer, locators: Set<string>): Map<string, DeployRefs> {
  const out = new Map<string, DeployRefs>();
  if (buf.subarray(0, 8000).includes(0)) return out;
  const f = file.toLowerCase();
  if (!f.endsWith('.yaml') && !f.endsWith('.yml') && !f.endsWith('.json')) return out;
  const take = (loc: string, value: unknown): void => {
    if (!locators.has(loc)) return;
    const refs: DeployRefs = { repos: [], images: [] };
    const walk = (v: unknown, depth: number): void => {
      if (depth > 40 || !v || typeof v !== 'object') return;
      if (Array.isArray(v)) return v.forEach((x) => walk(x, depth + 1));
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (k === 'repoURL' && typeof x === 'string') refs.repos.push(x);
        else if (k === 'image' && typeof x === 'string') refs.images.push(x);
        else walk(x, depth + 1);
      }
    };
    walk(value, 0);
    if (refs.repos.length || refs.images.length) out.set(loc, refs);
  };
  const text = buf.toString('utf8');
  if (f.endsWith('.json')) {
    try {
      take('', JSON.parse(text));
    } catch {
      // not JSON: nothing to take
    }
    return out;
  }
  parseAllDocuments(text).forEach((doc, i) => {
    if (doc.errors.length) return;
    try {
      take(`doc ${i + 1}`, doc.toJS());
    } catch {
      // a document that does not read: nothing to take
    }
  });
  return out;
}
