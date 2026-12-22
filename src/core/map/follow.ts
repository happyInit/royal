// Following shared packages (지도 ㉠, 12-22 사용자): a place that takes in a
// package another place publishes may call what that package's code calls.
// The program follows the code the way the module systems resolve it, with
// no AI: from a place's import lines to the files they name inside the
// package, then to the files those import (inside it, into other packages
// of the SSOT, through the package's own aliases), to the end. The lines the
// map drew in the files reached are what the place 'may call' through the
// package. They are never written as lines of the map: the facts are kept
// (who imports what, which files that reaches), and the 'may call' lines
// are made from them and the map's own lines when asked (map.ts item()).
//   A package is known by its package.json name, scoped only (@scope/name:
//   docs.npmjs.com/cli/using-npm/scope), when one place alone publishes it.
//   An import names a file as Node resolves it (exports, main, a subpath:
//   nodejs.org/api/packages.html); a built path (dist/...) goes back to its
//   source through the package's tsconfig (outDir, rootDir); an alias
//   through its baseUrl and paths (typescriptlang.org/tsconfig#paths).
// Whatever the code says in comments, tests and documents is left out, as
// the map leaves it out (prep.ts).
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { inTx } from '../db';
import type { Catalog } from '../ssot/catalog';
import { COMMENT_LINE, TEST_FILE } from './prep';

// The languages the module systems above resolve.
export const JS_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/i;
// Import forms: ES modules (import ... from, export ... from, import 'x'),
// CommonJS (require), a dynamic import (import('x')).
const IMPORT = /(?:\bfrom\s*|\brequire\s*\(\s*|\bimport\s*\(\s*|^\s*import\s+|\bexport\s+\*\s+from\s*)['"]([^'"\n]+)['"]/gm;
const SCOPED = /^(@[^/\s'"]+\/[^/\s'"]+)(?:\/(.*))?$/;
const MANIFEST = /(^|\/)(package\.json|tsconfig\.json|tsconfig\.build\.json)$/;
// Extensions tried after a path as written, then index files (Node's and TypeScript's order, near enough).
const EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '.cjs', '.mjs', '.json', '.d.ts'];

export interface Pkg {
  source: number;
  name: string;
  // The folder of its package.json inside the place ('' at the top).
  root: string;
  main: string | null;
  exports: unknown;
  outDir: string;
  rootDir: string;
  baseUrl: string | null;
  paths: Record<string, string[]>;
}

interface Place {
  id: number;
  name: string;
  version: string;
}

export const specsIn = (text: string): string[] => [...text.matchAll(IMPORT)].map((m) => m[1]!);

// A place's lines that import a scoped package: each with the line as it is.
// Comment lines are prose, not code.
export function useLines(text: string): { line: number; quote: string; spec: string }[] {
  const out: { line: number; quote: string; spec: string }[] = [];
  text.split('\n').forEach((l, i) => {
    if (l.length > 2000 || COMMENT_LINE.test(l)) return;
    for (const m of l.matchAll(new RegExp(IMPORT.source, 'g'))) if (SCOPED.test(m[1]!)) out.push({ line: i + 1, quote: l.trim().slice(0, 300), spec: m[1]! });
  });
  return out;
}

// JSON with comments and trailing commas, as tsconfig files are written.
export function jsonc(text: string | undefined): Record<string, unknown> | null {
  if (!text) return null;
  for (const t of [text, text.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').replace(/,(\s*[}\]])/g, '$1')]) {
    try {
      const v = JSON.parse(t) as unknown;
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
    } catch {
      // the next way
    }
  }
  return null;
}

const strOf = (v: unknown): string => (typeof v === 'string' ? v : '');
const trimDots = (p: string): string => p.replace(/^[./]+/, '').replace(/\/+$/, '');

// What a package.json publishes, with the compiler settings beside it.
export function pkgOf(file: string, text: string, tsBuild: string | undefined, ts: string | undefined): Omit<Pkg, 'source'> | null {
  const d = jsonc(text);
  const name = strOf(d?.name);
  if (!d || !SCOPED.test(name) || name.split('/').length !== 2) return null;
  const opts = (c: Record<string, unknown> | null): Record<string, unknown> => (c?.compilerOptions && typeof c.compilerOptions === 'object' ? (c.compilerOptions as Record<string, unknown>) : {});
  const build = opts(jsonc(tsBuild) ?? jsonc(ts));
  const own = opts(jsonc(ts) ?? jsonc(tsBuild));
  const paths: Record<string, string[]> = {};
  if (own.paths && typeof own.paths === 'object') for (const [k, v] of Object.entries(own.paths as Record<string, unknown>)) if (Array.isArray(v)) paths[k] = v.filter((x): x is string => typeof x === 'string');
  return {
    name,
    root: path.posix.dirname(file) === '.' ? '' : path.posix.dirname(file),
    main: strOf(d.main) || null,
    exports: d.exports ?? null,
    outDir: trimDots(strOf(build.outDir)),
    rootDir: trimDots(strOf(build.rootDir)),
    baseUrl: typeof own.baseUrl === 'string' ? own.baseUrl : null,
    paths,
  };
}

const norm = (p: string): string => {
  if (p === '' || p === '.') return '';
  const n = path.posix.normalize(p).replace(/^(\.\/)+/, '');
  return n === '.' ? '' : n.replace(/^\/+/, '');
};

// The file a path names, as written, with an extension, or as a folder's index.
export function findFile(has: Set<string>, cand: string): string | null {
  const c = norm(cand);
  if (c.startsWith('../')) return null;
  for (const e of EXTS) if (c + e && has.has(c + e) && !(c + e).endsWith('/')) return c + e;
  for (const e of EXTS.slice(1)) {
    const f = c ? `${c}/index${e}` : `index${e}`;
    if (has.has(f)) return f;
  }
  return null;
}

// A package's file for an import of it (sub: the path after its name).
export function entryFiles(pkg: Pkg, sub: string, has: Set<string>): string[] {
  const tries: string[] = [];
  if (pkg.exports && typeof pkg.exports === 'object' && !Array.isArray(pkg.exports)) {
    let v = (pkg.exports as Record<string, unknown>)[sub ? `./${sub}` : '.'];
    if (v && typeof v === 'object') {
      const c = v as Record<string, unknown>;
      v = c.require ?? c.import ?? c.default ?? Object.values(c).find((x) => typeof x === 'string');
    }
    if (typeof v === 'string') tries.push(v);
  } else if (typeof pkg.exports === 'string' && !sub) tries.push(pkg.exports);
  if (!sub) {
    if (pkg.main) tries.push(pkg.main);
    tries.push('index');
  } else tries.push(sub);
  const od = pkg.outDir || 'dist';
  const rd = pkg.rootDir || 'src';
  for (const raw of tries) {
    const t = raw.replace(/^[./]+/, '');
    const variants = [t];
    if (t === od || t.startsWith(`${od}/`)) {
      const rest = t.slice(od.length).replace(/^\/+/, '');
      variants.push(path.posix.join(rd, rest), rest);
    }
    variants.push(path.posix.join(rd, t));
    for (const v of variants) {
      const at = (x: string): string => path.posix.join(pkg.root, x);
      const f = findFile(has, at(v)) ?? findFile(has, at(v.replace(/\.(c|m)?js$/, '')));
      if (f) return [f];
    }
  }
  return [];
}

// A relative import from a file.
export function relFile(has: Set<string>, from: string, spec: string): string | null {
  const dir = path.posix.dirname(from);
  const at = path.posix.join(dir === '.' ? '' : dir, spec);
  return findFile(has, at) ?? findFile(has, at.replace(/\.(c|m)?js$/, ''));
}

// An import through the package's own aliases (paths, then baseUrl), or from
// the package's folder itself (a project that imports 'src/...').
export function aliasFile(pkgs: Pkg[], has: Set<string>, from: string, spec: string): string | null {
  for (const p of pkgs) {
    if (p.root && !from.startsWith(`${p.root}/`)) continue;
    const base = path.posix.join(p.root, p.baseUrl ?? '.');
    const cands: string[] = [];
    for (const [pat, targets] of Object.entries(p.paths)) {
      if (pat.endsWith('/*') && spec.startsWith(pat.slice(0, -1))) cands.push(...targets.map((t) => path.posix.join(base, t.endsWith('/*') ? t.slice(0, -1) + spec.slice(pat.length - 1) : t)));
      else if (pat === spec) cands.push(...targets.map((t) => path.posix.join(base, t)));
    }
    if (p.baseUrl !== null) cands.push(path.posix.join(base, spec));
    cands.push(path.posix.join(p.root, spec));
    for (const c of cands) {
      const f = findFile(has, c) ?? findFile(has, c.replace(/\.(c|m)?js$/, ''));
      if (f) return f;
    }
  }
  return null;
}

export class Follow {
  constructor(
    private readonly db: DatabaseSync,
    private readonly catalog: Catalog,
  ) {}

  // Places read at a new version since their last scan are scanned again
  // (what they publish, what they import); then what every place reaches is
  // made again. Program only.
  async run(places: Place[]): Promise<{ scanned: number; uses: number; reach: number; ms: number }> {
    const t = Date.now();
    const seen = new Map((this.db.prepare('SELECT source_id, version FROM map_follow').all() as unknown as { source_id: number; version: string }[]).map((r) => [r.source_id, r.version]));
    let scanned = 0;
    for (const p of places) {
      if (seen.get(p.id) === p.version) continue;
      await this.scan(p);
      scanned++;
    }
    const reach = await this.reach(new Set(places.map((p) => p.id)));
    const uses = (this.db.prepare('SELECT count(*) AS n FROM map_uses').get() as unknown as { n: number }).n;
    return { scanned, uses, reach, ms: Date.now() - t };
  }

  // Some files of a place, read as the map reads them (catalog.mapFiles).
  private read(source: number, files: string[]): Promise<Map<string, Buffer>> {
    const want = new Set(files);
    return this.catalog.mapFiles(source, (f) => want.has(f));
  }

  // The parts of a place the map may read (catalog.mapFiles: never one left
  // unread on purpose, it holds values; a file whose format did not read,
  // like a tsconfig with comments, is still text), outside installed packages.
  private parts(source: number): string[] {
    return (
      this.db
        .prepare(
          `SELECT part FROM parts WHERE source_id = ? AND (
             (state IN ('parsed', 'listed') AND coalesce(reason, '') NOT IN ('link', 'submodule'))
             OR (state = 'failed' AND reason IN ('template', 'YAML error', 'JSON error', 'HCL error')))`,
        )
        .all(source) as unknown as { part: string }[]
    )
      .map((r) => r.part)
      .filter((f) => !f.split('/').includes('node_modules'));
  }

  private async scan(p: Place): Promise<void> {
    const all = this.parts(p.id);
    const pkgs: Omit<Pkg, 'source'>[] = [];
    const uses: { part: string; line: number; quote: string; spec: string }[] = [];
    if (all.some((f) => path.posix.basename(f) === 'package.json')) {
      const want = all.filter((f) => MANIFEST.test(f) || (JS_FILE.test(f) && !TEST_FILE.test(f)));
      const files = await this.read(p.id, want);
      const text = (f: string): string | undefined => files.get(f)?.toString('utf8');
      for (const f of want) {
        if (path.posix.basename(f) !== 'package.json') continue;
        const dir = path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f);
        const pk = pkgOf(f, text(f) ?? '', text(path.posix.join(dir, 'tsconfig.build.json')), text(path.posix.join(dir, 'tsconfig.json')));
        if (pk) pkgs.push(pk);
      }
      for (const f of want) if (JS_FILE.test(f)) for (const u of useLines(text(f) ?? '')) uses.push({ part: f, ...u });
    }
    const now = new Date().toISOString();
    inTx(this.db, () => {
      for (const t of ['map_pkgs', 'map_uses', 'map_imports']) this.db.prepare(`DELETE FROM ${t} WHERE source_id = ?`).run(p.id);
      const addPkg = this.db.prepare('INSERT INTO map_pkgs (source_id, name, root, info) VALUES (?, ?, ?, ?)');
      for (const k of pkgs) addPkg.run(p.id, k.name, k.root, JSON.stringify({ main: k.main, exports: k.exports, outDir: k.outDir, rootDir: k.rootDir, baseUrl: k.baseUrl, paths: k.paths }));
      const addUse = this.db.prepare('INSERT INTO map_uses (source_id, part, line, quote, spec, checked_at, version) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const u of uses) addUse.run(p.id, u.part, u.line, u.quote, u.spec, now, p.version);
      this.db.prepare('INSERT INTO map_follow (source_id, version, checked_at) VALUES (?, ?, ?) ON CONFLICT (source_id) DO UPDATE SET version = excluded.version, checked_at = excluded.checked_at').run(p.id, p.version, now);
    });
  }

  // What each place reaches through the packages it imports.
  private async reach(mapped: Set<number>): Promise<number> {
    const rows = this.db.prepare('SELECT source_id, name, root, info FROM map_pkgs').all() as unknown as { source_id: number; name: string; root: string; info: string }[];
    const owners = new Map<string, Set<number>>();
    for (const r of rows) owners.set(r.name, (owners.get(r.name) ?? new Set()).add(r.source_id));
    const pkgs = new Map<string, Pkg>();
    const byPlace = new Map<number, Pkg[]>();
    for (const r of rows) {
      if (owners.get(r.name)!.size !== 1 || !mapped.has(r.source_id)) continue; // a name two places publish is no one's
      const pk: Pkg = { source: r.source_id, name: r.name, root: r.root, ...(JSON.parse(r.info) as Omit<Pkg, 'source' | 'name' | 'root'>) };
      pkgs.set(r.name, pk);
      byPlace.set(r.source_id, [...(byPlace.get(r.source_id) ?? []), pk]);
    }
    const split = (spec: string): { pkg: Pkg; sub: string } | null => {
      const m = SCOPED.exec(spec);
      const pkg = m ? pkgs.get(m[1]!) : undefined;
      return pkg ? { pkg, sub: m![2] ?? '' } : null;
    };
    const hasOf = new Map<number, Set<string>>();
    const has = (s: number): Set<string> => {
      let h = hasOf.get(s);
      if (!h) hasOf.set(s, (h = new Set(this.parts(s))));
      return h;
    };
    // What a file of a package imports: kept per version, read once.
    const specs = new Map<string, string[]>();
    const loaded = new Set<number>();
    const load = async (s: number): Promise<void> => {
      if (loaded.has(s)) return;
      loaded.add(s);
      const v = (this.db.prepare('SELECT version FROM sources WHERE id = ?').get(s) as unknown as { version: string | null } | undefined)?.version ?? null;
      const kept = this.db.prepare('SELECT part, specs FROM map_imports WHERE source_id = ? AND version IS ?').all(s, v) as unknown as { part: string; specs: string }[];
      if (kept.length) {
        for (const k of kept) specs.set(`${s}\t${k.part}`, JSON.parse(k.specs) as string[]);
        return;
      }
      const want = [...has(s)].filter((f) => JS_FILE.test(f) && !TEST_FILE.test(f));
      const files = await this.read(s, want);
      inTx(this.db, () => {
        this.db.prepare('DELETE FROM map_imports WHERE source_id = ?').run(s);
        const add = this.db.prepare('INSERT INTO map_imports (source_id, version, part, specs) VALUES (?, ?, ?, ?)');
        for (const [f, b] of files) {
          const list = [...new Set(specsIn(b.toString('utf8')))];
          specs.set(`${s}\t${f}`, list);
          add.run(s, v, f, JSON.stringify(list));
        }
      });
    };
    const uses = this.db.prepare('SELECT id, source_id, spec FROM map_uses ORDER BY source_id, id').all() as unknown as { id: number; source_id: number; spec: string }[];
    const out: [number, number, number, string, number][] = [];
    const byUser = new Map<number, typeof uses>();
    for (const u of uses) byUser.set(u.source_id, [...(byUser.get(u.source_id) ?? []), u]);
    for (const [x, list] of byUser) {
      if (!mapped.has(x)) continue;
      // Breadth first: each file once, by the fewest packages crossed.
      const best = new Map<string, { use: number; hops: number }>();
      let level: { s: number; f: string; use: number; hops: number }[] = [];
      for (const u of list) {
        const hit = split(u.spec);
        if (!hit || hit.pkg.source === x) continue;
        for (const f of entryFiles(hit.pkg, hit.sub, has(hit.pkg.source))) level.push({ s: hit.pkg.source, f, use: u.id, hops: 0 });
      }
      while (level.length) {
        const next: typeof level = [];
        for (const n of level) {
          const key = `${n.s}\t${n.f}`;
          const was = best.get(key);
          if (was && was.hops <= n.hops) continue;
          best.set(key, { use: n.use, hops: n.hops });
          if (!JS_FILE.test(n.f)) continue;
          await load(n.s);
          for (const spec of specs.get(key) ?? []) {
            if (spec.startsWith('.')) {
              const g = relFile(has(n.s), n.f, spec);
              if (g) next.push({ ...n, f: g });
              continue;
            }
            const hit = split(spec);
            if (hit) {
              if (hit.pkg.source === x) continue;
              for (const g of entryFiles(hit.pkg, hit.sub, has(hit.pkg.source))) next.push({ s: hit.pkg.source, f: g, use: n.use, hops: n.hops + (hit.pkg.source === n.s ? 0 : 1) });
              continue;
            }
            const g = aliasFile(byPlace.get(n.s) ?? [], has(n.s), n.f, spec);
            if (g) next.push({ ...n, f: g });
          }
        }
        level = next;
      }
      for (const [key, b] of best) {
        const [s, f] = key.split('\t') as [string, string];
        out.push([x, b.use, Number(s), f, b.hops]);
      }
    }
    inTx(this.db, () => {
      this.db.prepare('DELETE FROM map_reach').run();
      const add = this.db.prepare('INSERT INTO map_reach (source_id, use_id, pkg_source, part, hops) VALUES (?, ?, ?, ?, ?)');
      for (const r of out) add.run(...r);
    });
    return out.length;
  }
}
