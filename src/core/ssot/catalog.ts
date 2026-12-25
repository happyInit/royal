// The SSOT catalog: what the registered sources gave, kept in SQLite. The core
// holds storing, showing and reading again; each source part knows how to
// list its own place (types.ts).
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { inTx } from '../db';
import type { Found, FoundGroup, FoundRepo } from './finders';
import { repoIdentity } from './address';
import { coveredBy } from './cover';
import { deployRefs, type DeployRefs, READER_VERSION } from './formats';
import type { ItemRules, SourceList, SourcePlugin } from './types';
import { TextSearch, type TextFound } from './written';

export interface SourceSummary {
  id: number;
  kind: string;
  label: string;
  partLabel: string;
  name: string;
  location: string;
  readAt: string | null;
  version: string | null;
  versionAt: string | null;
  how: string | null;
  reading: boolean;
  parts: number;
  // Source items; machine-made ones (generated) are counted apart.
  items: number;
  generated: number;
  described: number;
  // Items an AI may describe that have no description yet (the place's own included).
  toDescribe: number;
  // Links to the deploy items that run this repo, each confirmed by a deploy
  // document (its repo address or image). Nothing is linked by name (J-60).
  linksConfirmed: number;
  // Items of which only the kind and name were kept (secret values or
  // references to them), machine-made ones included.
  nameOnly: number;
  unread: number;
  failed: number;
}

export interface CatalogSummary {
  sources: SourceSummary[];
  totals: { sources: number; parts: number; items: number; generated: number; described: number; undescribed: number; nameOnly: number; unread: number; failed: number };
}

interface SourceRow {
  id: number;
  kind: string;
  location: string;
  name: string;
  read_at: string | null;
  version: string | null;
  version_at: string | null;
  how: string | null;
  rules_hash: string | null;
}

// The general example bundle first, then the user's bundles in order. A later
// bundle turns item kinds on or off and adds names and folders.
export function loadRules(files: string[]): ItemRules {
  const rules: ItemRules = { yaml: { kubernetesObjects: false }, json: { kubernetesObjects: false }, terraform: { blocks: [] }, unreadNames: [], valuePaths: [], secretKinds: [], generatedPaths: [], secretRefKinds: [] };
  files.forEach((file, i) => {
    let r: Partial<ItemRules>;
    try {
      r = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<ItemRules>;
    } catch (e) {
      if (i > 0 && (e as NodeJS.ErrnoException).code === 'ENOENT') return; // a user bundle without SSOT rules
      throw new Error(`cannot read rules ${file}: ${(e as Error).message}`);
    }
    if (r.yaml) rules.yaml = { ...rules.yaml, ...r.yaml };
    if (r.json) rules.json = { ...rules.json, ...r.json };
    if (Array.isArray(r.terraform?.blocks)) rules.terraform.blocks = [...new Set([...rules.terraform.blocks, ...r.terraform.blocks])];
    if (Array.isArray(r.unreadNames)) rules.unreadNames.push(...r.unreadNames);
    if (Array.isArray(r.valuePaths)) rules.valuePaths.push(...r.valuePaths);
    if (Array.isArray(r.generatedPaths)) rules.generatedPaths.push(...r.generatedPaths);
    if (Array.isArray(r.secretKinds)) rules.secretKinds = [...new Set([...rules.secretKinds, ...r.secretKinds])];
    if (Array.isArray(r.secretRefKinds)) rules.secretRefKinds = [...new Set([...rules.secretRefKinds, ...r.secretRefKinds])];
  });
  return rules;
}

export class Catalog {
  private readonly plugins: Map<string, SourcePlugin>;
  private readonly reading = new Map<number, Promise<void>>();
  private rules: { rules: ItemRules; hash: string } | null = null;
  private readonly texts = new TextSearch();
  // Sources whose last read could not reach them, or a part of them, and why (this start of the app).
  private readonly unseen = new Map<number, string>();

  constructor(
    private readonly db: DatabaseSync,
    plugins: SourcePlugin[],
    private readonly rulesFiles: string[],
    private readonly changed: () => void,
  ) {
    this.plugins = new Map(plugins.map((p) => [p.kind, p]));
    // Sources added before the place became an item of its own get theirs now.
    const rows = this.db.prepare('SELECT id FROM sources').all() as unknown as { id: number }[];
    if (rows.length) inTx(this.db, () => rows.forEach((r) => this.ensureSelf(r.id)));
  }

  // The item the place itself is (one per repo, J-55): part '' and no locator.
  // It stays through every read, so its description does too.
  private ensureSelf(id: number): void {
    const src = this.db.prepare('SELECT kind, name FROM sources WHERE id = ?').get(id) as unknown as { kind: string; name: string } | undefined;
    const kind = src && this.plugins.get(src.kind)?.selfKind;
    if (!src || !kind) return;
    const has = this.db.prepare("SELECT 1 FROM items WHERE source_id = ? AND part = '' AND kind = ?").get(id, kind);
    if (!has) this.db.prepare("INSERT INTO items (source_id, part, locator, kind, name, checked_at) VALUES (?, '', '', ?, ?, ?)").run(id, kind, src.name, new Date().toISOString());
  }

  kinds(): { kind: string; label: string }[] {
    return [...this.plugins.values()].map((p) => ({ kind: p.kind, label: p.label }));
  }

  private plugin(kind: string): SourcePlugin {
    const p = this.plugins.get(kind);
    if (!p) throw new Error(`unknown source kind: ${kind}`);
    return p;
  }

  private row(id: number): SourceRow {
    const r = this.db.prepare('SELECT id, kind, location, name, read_at, version, version_at, how, rules_hash FROM sources WHERE id = ?').get(id) as unknown as SourceRow | undefined;
    if (!r) throw new Error(`no source ${id}`);
    return r;
  }

  summary(): CatalogSummary {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.kind, s.location, s.name, s.read_at, s.version, s.version_at, s.how,
           (SELECT count(*) FROM parts p WHERE p.source_id = s.id) AS parts,
           (SELECT count(*) FROM items i WHERE i.source_id = s.id AND i.name_only IS NOT NULL) AS nameOnly,
           (SELECT count(*) FROM parts p WHERE p.source_id = s.id AND p.state = 'unread') AS unread,
           (SELECT count(*) FROM parts p WHERE p.source_id = s.id AND p.state = 'failed') AS failed,
           (SELECT count(*) FROM items i WHERE i.source_id = s.id AND i.generated = 0) AS items,
           (SELECT count(*) FROM items i WHERE i.source_id = s.id AND i.generated = 1) AS generated,
           (SELECT count(*) FROM items i WHERE i.source_id = s.id AND i.generated = 0 AND i.description IS NOT NULL) AS described,
           (SELECT count(*) FROM items i WHERE i.source_id = s.id AND s.kind IN (${sqlList(this.textKinds())}) AND i.part <> '' AND i.generated = 0 AND i.name_only IS NULL AND i.description IS NULL) AS toDescribe,
           (SELECT count(*) FROM links l JOIN items f ON f.id = l.from_item WHERE f.source_id = s.id AND f.part = '' AND l.kind = 'deployed-as' AND l.evidence IN (${sqlList(SURE)})) AS linksConfirmed
         FROM sources s ORDER BY s.id`,
      )
      .all() as unknown as (SourceRow & { parts: number; nameOnly: number; unread: number; failed: number; items: number; generated: number; described: number; toDescribe: number; linksConfirmed: number })[];
    const sources = rows.map((r) => {
      const p = this.plugins.get(r.kind);
      return {
        id: r.id,
        kind: r.kind,
        label: p?.label ?? r.kind,
        partLabel: p?.partLabel ?? '',
        name: r.name,
        location: r.location,
        readAt: r.read_at,
        version: r.version,
        versionAt: r.version_at,
        how: r.how,
        reading: this.reading.has(r.id),
        parts: r.parts,
        items: r.items,
        generated: r.generated,
        described: r.described,
        toDescribe: r.toDescribe,
        linksConfirmed: r.linksConfirmed,
        nameOnly: r.nameOnly,
        unread: r.unread,
        failed: r.failed,
      };
    });
    const sum = (k: 'parts' | 'items' | 'generated' | 'described' | 'nameOnly' | 'unread' | 'failed'): number => sources.reduce((a, s) => a + s[k], 0);
    return {
      sources,
      totals: { sources: sources.length, parts: sum('parts'), items: sum('items'), generated: sum('generated'), described: sum('described'), undescribed: sum('items') - sum('described'), nameOnly: sum('nameOnly'), unread: sum('unread'), failed: sum('failed') },
    };
  }

  // The kind of source an address is for (the first part that claims it).
  private route(address: string): SourcePlugin {
    const p = [...this.plugins.values()].find((x) => x.claims(address));
    if (!p) throw new Error('no source kind takes this address');
    return p;
  }

  // Registers a place and reads it in full. A place already registered is read
  // again. The same place under another address (a repo's folder and its
  // address) is refused, so nothing is counted twice.
  async add(kind: string | undefined, address: string): Promise<number> {
    const plugin = kind ? this.plugin(kind) : this.route(address);
    const opened = await plugin.open(address);
    const old = this.db.prepare('SELECT id FROM sources WHERE kind = ? AND location = ?').get(plugin.kind, opened.location) as unknown as { id: number } | undefined;
    if (old) {
      await this.read(old.id);
      return old.id;
    }
    const me = await plugin.identity(opened.location);
    if (me) {
      const all = this.db.prepare('SELECT kind, location, name FROM sources').all() as unknown as { kind: string; location: string; name: string }[];
      for (const s of all) if ((await this.plugins.get(s.kind)?.identity(s.location)) === me) throw new Error(`already registered: ${s.name}`);
    }
    const id = Number(this.db.prepare('INSERT INTO sources (kind, location, name, added_at) VALUES (?, ?, ?, ?)').run(plugin.kind, opened.location, opened.name, new Date().toISOString()).lastInsertRowid);
    this.changed();
    try {
      await this.read(id);
    } catch (e) {
      // The first read failed (for example the repo could not be fetched): nothing stays.
      this.db.prepare('DELETE FROM sources WHERE id = ?').run(id);
      await plugin.forget?.(opened.location).catch(() => undefined);
      this.changed();
      throw e;
    }
    return id;
  }

  // Counts by item kind and by reason, for one source (no names, no paths).
  detail(id: number): { kinds: { kind: string; n: number }[]; nameOnly: { reason: string; n: number }[]; unread: { reason: string; n: number }[]; failed: { reason: string; n: number }[] } {
    this.row(id);
    const q = (sql: string): unknown[] => this.db.prepare(sql).all(id);
    return {
      kinds: q('SELECT kind, count(*) AS n FROM items WHERE source_id = ? AND generated = 0 GROUP BY kind ORDER BY n DESC, kind') as { kind: string; n: number }[],
      nameOnly: q('SELECT name_only AS reason, count(*) AS n FROM items WHERE source_id = ? AND name_only IS NOT NULL GROUP BY name_only ORDER BY n DESC') as { reason: string; n: number }[],
      unread: q("SELECT coalesce(reason, '') AS reason, count(*) AS n FROM parts WHERE source_id = ? AND state = 'unread' GROUP BY reason ORDER BY n DESC") as { reason: string; n: number }[],
      failed: q("SELECT coalesce(reason, '') AS reason, count(*) AS n FROM parts WHERE source_id = ? AND state = 'failed' GROUP BY reason ORDER BY n DESC") as { reason: string; n: number }[],
    };
  }

  // What a found thing is remembered by: a repo folder by its place, anything else by its name.
  private static choiceKey(kind: string, name: string, address: string | undefined): string {
    if (kind !== 'repo') return name;
    if (!address) throw new Error('no folder for the repo');
    return address;
  }

  // Marks what the person already chose among found things, and which repo
  // folders are in the SSOT already (as that folder, or as the same repo by address).
  async markFound(g: FoundGroup): Promise<void> {
    const picks = (kind: string): Map<string, string | null> => new Map((this.db.prepare('SELECT name, pick FROM choices WHERE kind = ?').all(kind) as unknown as { name: string; pick: string | null }[]).map((r) => [r.name, r.pick]));
    const chosen = picks(g.kind);
    // An AWS sign-in: its accounts are chosen one by one, each with a role.
    // Profiles are not shown then, so profiles chosen before are dropped.
    if (g.kind === 'aws' && g.items.some((it) => it.login)) {
      this.db.prepare("DELETE FROM choices WHERE kind = 'aws'").run();
      const accounts = picks('aws-account');
      for (const it of g.items) for (const a of it.parts ?? []) Catalog.mark(a, accounts.get(`${it.key}/${a.key}`));
      return;
    }
    if (g.kind !== 'repo') {
      for (const it of g.items) Catalog.mark(it, chosen.get(it.key ?? it.name));
      return;
    }
    const folder = this.plugins.get('repo');
    if (!folder) return;
    const taken = await this.taken();
    for (const it of g.items) {
      if (!it.address) continue;
      it.identity = (await folder.identity(it.address).catch(() => null)) ?? undefined;
      it.chosen = chosen.has(it.address);
      it.added = this.sourceFor(it.address, it.identity, taken) !== undefined;
    }
  }

  // Chosen or not, and the way picked (left out when it is no longer offered).
  private static mark(it: Found, pick: string | null | undefined): void {
    it.chosen = pick !== undefined;
    it.way = pick && (!it.ways || it.ways.includes(pick)) ? pick : undefined;
  }

  // Every source's place and repo identity, to match found things against.
  private async taken(): Promise<{ id: number; location: string; identity: string | null }[]> {
    const rows = this.db.prepare('SELECT id, kind, location FROM sources').all() as unknown as { id: number; kind: string; location: string }[];
    return Promise.all(rows.map(async (r) => ({ id: r.id, location: r.location, identity: (await this.plugins.get(r.kind)?.identity(r.location).catch(() => null)) ?? null })));
  }

  // The source a repo folder already is: that folder, or the same repo by address.
  private sourceFor(address: string, identity: string | undefined, taken: { id: number; location: string; identity: string | null }[]): number | undefined {
    let real: string | undefined;
    try {
      real = fs.realpathSync(address);
    } catch {
      real = undefined;
    }
    const byPlace = real ? taken.find((t) => t.location === real) : undefined;
    if (byPlace) return byPlace.id;
    return identity ? taken.find((t) => t.identity === identity)?.id : undefined;
  }

  // Chooses a found thing or takes it back. Choosing only remembers it: what
  // was chosen is read later, all together. Taking back a repo folder that is
  // in the SSOT already takes it out as well.
  // A way can come with it: a Kubernetes cluster's context, an AWS account's role.
  async choose(kind: string, name: string, address: string | undefined, on: boolean, way?: string): Promise<{ chosen: boolean; added: boolean }> {
    const key = Catalog.choiceKey(kind, name, address);
    if (on) this.db.prepare('INSERT INTO choices (kind, name, chosen_at, pick) VALUES (?, ?, ?, ?) ON CONFLICT (kind, name) DO UPDATE SET pick = excluded.pick').run(kind, key, new Date().toISOString(), way ?? null);
    else this.db.prepare('DELETE FROM choices WHERE kind = ? AND name = ?').run(kind, key);
    this.changed();
    if (kind !== 'repo') return { chosen: on, added: false };
    const identity = (await this.plugin('repo').identity(key).catch(() => null)) ?? undefined;
    const id = this.sourceFor(key, identity, await this.taken());
    if (on || id === undefined) return { chosen: on, added: id !== undefined };
    await this.remove(id);
    return { chosen: false, added: false };
  }

  // The things chosen of one kind with the way picked for each.
  picks(kind: string): { name: string; pick: string | null }[] {
    return this.db.prepare('SELECT name, pick FROM choices WHERE kind = ? ORDER BY chosen_at').all(kind) as unknown as { name: string; pick: string | null }[];
  }

  // Whether a source with this identity is in the SSOT (for example "aws/<account>").
  async isSource(identity: string): Promise<boolean> {
    return (await this.taken()).some((t) => t.identity === identity);
  }

  // The names chosen of one kind (a repo folder by its place).
  chosen(kind: string): string[] {
    return (this.db.prepare('SELECT name FROM choices WHERE kind = ? ORDER BY chosen_at').all(kind) as unknown as { name: string }[]).map((r) => r.name);
  }

  // Whether a repo folder is in the SSOT already, as that folder or as the same repo by address.
  async isAdded(address: string): Promise<boolean> {
    const identity = (await this.plugins.get('repo')?.identity(address).catch(() => null)) ?? undefined;
    return this.sourceFor(address, identity, await this.taken()) !== undefined;
  }

  // Marks the repos under a chosen GitHub account or organization: which are
  // read with it (the person's own on and off first) and which are in already.
  async markRepos(repos: FoundRepo[]): Promise<void> {
    const on = new Set(this.chosen('repo-on'));
    const off = new Set(this.chosen('repo-off'));
    const taken = new Set((await this.taken()).map((t) => t.identity).filter(Boolean));
    for (const r of repos) {
      r.added = taken.has(r.identity);
      r.on = on.has(r.identity) || (!off.has(r.identity) && !r.archived && !r.empty);
    }
  }

  // Turns one repo under a chosen account or organization on or off.
  chooseRepo(identity: string, on: boolean): void {
    inTx(this.db, () => this.setRepo(identity, on));
    this.changed();
  }

  private setRepo(identity: string, on: boolean): void {
    this.db.prepare("DELETE FROM choices WHERE kind IN ('repo-on', 'repo-off') AND name = ?").run(identity);
    this.db.prepare('INSERT INTO choices (kind, name, chosen_at) VALUES (?, ?, ?)').run(on ? 'repo-on' : 'repo-off', identity, new Date().toISOString());
  }

  // Takes a source out, and with it what would read it again: the repo folder
  // chosen for it, the AWS account chosen for it, and, for a repo under a chosen
  // GitHub account or organization, that repo turned off there. So the setup
  // list shows what the SSOT holds, and reading the chosen things again does
  // not bring it back. Its copy, items and descriptions go with it.
  async remove(id: number): Promise<void> {
    const src = this.row(id);
    const identity = (await this.plugins.get(src.kind)?.identity(src.location).catch(() => null)) ?? null;
    const folders = await this.folderChoices(src.location, identity);
    const owners = this.chosen('github').map((login) => ({ owner: `github.com/${login}`.toLowerCase() }));
    const account = identity?.startsWith('aws/') ? identity.slice('aws/'.length) : null;
    const accounts = account ? this.chosen('aws-account').filter((key) => key.endsWith(`/${account}`)) : [];
    inTx(this.db, () => {
      this.untie('IN (SELECT id FROM items WHERE source_id = ?)', id);
      this.db.prepare('DELETE FROM sources WHERE id = ?').run(id);
      for (const name of folders) this.db.prepare("DELETE FROM choices WHERE kind = 'repo' AND name = ?").run(name);
      for (const key of accounts) this.db.prepare("DELETE FROM choices WHERE kind = 'aws-account' AND name = ?").run(key);
      if (identity && coveredBy(identity, owners)) this.setRepo(identity, false);
    });
    this.unseen.delete(id);
    this.changed();
    await this.plugins.get(src.kind)?.forget?.(src.location);
  }

  // The repo folders chosen that are this source: the same place, or the same repo by address.
  private async folderChoices(location: string, identity: string | null): Promise<string[]> {
    const folder = this.plugins.get('repo');
    const out: string[] = [];
    for (const name of this.chosen('repo')) {
      let real: string | undefined;
      try {
        real = fs.realpathSync(name);
      } catch {
        real = undefined;
      }
      if (real === location || (identity && (await folder?.identity(name).catch(() => null)) === identity)) out.push(name);
    }
    return out;
  }

  // The rules from the bundles, read once, and their hash.
  private loadedRules(): { rules: ItemRules; hash: string } {
    if (!this.rules) {
      const rules = loadRules(this.rulesFiles);
      // How files are read counts too: a new reader reads everything again.
      this.rules = { rules, hash: createHash('sha256').update(JSON.stringify({ reader: READER_VERSION, rules })).digest('hex').slice(0, 16) };
    }
    return this.rules;
  }

  // Sources last read with other rules or an older reader are read again, so
  // the numbers shown are never from the old ones. Returns how many.
  readStale(): number {
    const { hash } = this.loadedRules();
    const rows = this.db.prepare('SELECT id FROM sources WHERE rules_hash IS NOT ?').all(hash) as unknown as { id: number }[];
    for (const r of rows) void this.read(r.id).catch((e: unknown) => console.error(`[ssot] reading source ${r.id} again failed: ${(e as Error).message}`));
    return rows.length;
  }

  // Every read going now, ended (failed ones too).
  async settled(): Promise<void> {
    await Promise.allSettled([...this.reading.values()]);
  }

  // Reads a source again: only what changed since the last read when the part
  // can tell, everything otherwise. A read already running is waited for.
  read(id: number): Promise<void> {
    const running = this.reading.get(id);
    if (running) return running;
    const p = this.readNow(id).finally(() => {
      this.reading.delete(id);
      this.changed();
    });
    this.reading.set(id, p);
    this.changed();
    return p;
  }

  private async readNow(id: number): Promise<void> {
    const src = this.row(id);
    const plugin = this.plugin(src.kind);
    const { rules, hash } = this.loadedRules();
    await plugin.refresh?.(src.location);
    // Rules changed since the last read: everything is read again with the new ones.
    const ch = src.version && src.rules_hash === hash ? await plugin.changes(src.location, src.version) : null;
    if (ch && ch.version === src.version) {
      this.store(id, null, [], true, hash);
    } else if (ch) {
      this.store(id, await plugin.list(src.location, rules, ch.changed, ch.version), ch.removed, true, hash);
    } else {
      this.store(id, await plugin.list(src.location, rules), [], false, hash);
    }
  }

  // An item gone (or its source taken out) takes no line of another place with
  // it: what that place's file says is still there. The line keeps the name it
  // points to, tied to no item, and is tied again if one comes back (MapWork.relink).
  private untie(where: string, ...args: number[]): void {
    this.db.prepare(`UPDATE map_lines SET to_item = NULL, to_count = 0 WHERE to_item ${where}`).run(...args);
  }

  private store(id: number, list: SourceList | null, removed: string[], partial: boolean, hash: string): void {
    const db = this.db;
    const now = new Date().toISOString();
    const missed = new Set(Array.isArray(list?.missed) ? list.missed : []);
    const failed = list?.missed ? list.parts.find((p) => p.state === 'failed') : undefined;
    // Not seen is told when it failed, or when what Royal keeps of it can no longer be checked.
    const had = list?.missed ? db.prepare("SELECT 1 FROM items WHERE source_id = ? AND part <> ''").get(id) !== undefined : false;
    if (list?.missed && (failed || had)) this.unseen.set(id, (failed ?? list.parts.find((p) => p.reason))?.reason ?? '');
    else this.unseen.delete(id);
    // Nothing of a place read before was seen: all that was known stays as it
    // was read then, with that read's time; only why it was not seen is noted.
    if (list?.missed === 'all' && this.row(id).version) {
      inTx(db, () => {
        // Why an earlier read did not see it is no longer the reason.
        db.prepare("DELETE FROM parts WHERE source_id = ? AND state IN ('failed', 'unread') AND part NOT IN (SELECT part FROM items WHERE source_id = ?)").run(id, id);
        db.prepare("UPDATE parts SET state = 'parsed', reason = NULL WHERE source_id = ? AND state IN ('failed', 'unread')").run(id);
        const note = db.prepare('INSERT INTO parts (source_id, part, state, reason, generated) VALUES (?, ?, ?, ?, 0) ON CONFLICT (source_id, part) DO UPDATE SET state = excluded.state, reason = excluded.reason');
        for (const p of list.parts) note.run(id, p.part, p.state, p.reason ?? null);
      });
      return;
    }
    inTx(db, () => {
      if (list) {
        const touched = partial ? [...new Set([...removed, ...list.parts.map((p) => p.part)])] : null;
        if (touched) {
          const del = db.prepare('DELETE FROM parts WHERE source_id = ? AND part = ?');
          for (const p of touched) del.run(id, p);
        } else db.prepare('DELETE FROM parts WHERE source_id = ?').run(id);
        const addPart = db.prepare('INSERT INTO parts (source_id, part, state, reason, generated) VALUES (?, ?, ?, ?, ?)');
        for (const p of list.parts) addPart.run(id, p.part, p.state, p.reason ?? null, p.generated ? 1 : 0);

        // Items that are still there keep their row (and any description).
        type Old = { id: number; part: string; kind: string; name: string };
        const pick = db.prepare('SELECT id, part, kind, name FROM items WHERE source_id = ? AND part = ?');
        // The place's own item (part '') is not one of the listed ones and stays.
        const old = touched ? touched.flatMap((p) => pick.all(id, p) as unknown as Old[]) : (db.prepare("SELECT id, part, kind, name FROM items WHERE source_id = ? AND part <> ''").all(id) as unknown as Old[]);
        const key = (part: string, kind: string, name: string): string => `${part}\u0000${kind}\u0000${name}`;
        const left = new Map(old.map((r) => [key(r.part, r.kind, r.name), r]));
        const keep = db.prepare('UPDATE items SET locator = ?, generated = ?, name_only = ? WHERE id = ?');
        const add = db.prepare('INSERT INTO items (source_id, part, locator, kind, name, generated, name_only, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
        for (const it of list.items) {
          const k = key(it.part, it.kind, it.name);
          const was = left.get(k);
          const gen = it.generated ? 1 : 0;
          const only = it.nameOnly ?? null;
          if (was !== undefined) {
            keep.run(it.locator, gen, only, was.id);
            left.delete(k);
          } else add.run(id, it.part, it.locator, it.kind, it.name, gen, only, now);
        }
        const drop = db.prepare('DELETE FROM items WHERE id = ?');
        for (const gone of left.values()) {
          if (missed.has(gone.part)) continue;
          this.untie('= ?', gone.id);
          drop.run(gone.id);
        }
        db.prepare('UPDATE sources SET version = ?, version_at = ?, how = ?, rules_hash = ? WHERE id = ?').run(list.version, list.versionAt, list.how, hash, id);
      }
      this.ensureSelf(id);
      // Everything the source still gives was confirmed by this read (not what it could not reach).
      const away = [...missed];
      db.prepare(`UPDATE items SET checked_at = ? WHERE source_id = ? AND part NOT IN (${away.map(() => '?').join(', ')})`).run(now, id, ...away);
      db.prepare('UPDATE sources SET read_at = ? WHERE id = ?').run(now, id);
    });
  }

  // ---- Describing (step 3-나). The program reads; an AI only writes the words.

  // Place items (one per repo) that have no description yet, oldest source first.
  undescribedPlaces(source?: number): { item: number; source: number; name: string }[] {
    return this.db
      .prepare(`SELECT i.id AS item, i.source_id AS source, s.name FROM items i JOIN sources s ON s.id = i.source_id WHERE i.part = '' AND i.description IS NULL AND s.version IS NOT NULL${source === undefined ? '' : ' AND s.id = ?'} ORDER BY s.id`)
      .all(...(source === undefined ? [] : [source])) as unknown as { item: number; source: number; name: string }[];
  }

  // How many places there are, how many have a description, and how many hold
  // no item besides their own (a code repo with no objects in it, J-55).
  placeCounts(): { places: number; described: number; empty: number } {
    const r = this.db
      .prepare(
        `SELECT count(*) AS places,
           sum(CASE WHEN i.description IS NOT NULL THEN 1 ELSE 0 END) AS described,
           sum(CASE WHEN NOT EXISTS (SELECT 1 FROM items j WHERE j.source_id = i.source_id AND j.part <> '' AND j.generated = 0) THEN 1 ELSE 0 END) AS empty
         FROM items i WHERE i.part = ''`,
      )
      .get() as unknown as { places: number; described: number | null; empty: number | null };
    return { places: r.places, described: r.described ?? 0, empty: r.empty ?? 0 };
  }

  // What a place's description is written from, all from the SSOT: its parts
  // (path, state, machine-made or not), the kinds of item it holds, and the
  // items it is linked to as deployed. Nothing left unread is named for reading.
  placeFacts(source: number): {
    name: string;
    how: string | null;
    parts: { part: string; state: string; generated: boolean }[];
    kinds: { kind: string; n: number }[];
    deployed: { kind: string; name: string; where: string; part: string; evidence: string }[];
  } {
    const src = this.row(source);
    const parts = (this.db.prepare('SELECT part, state, generated FROM parts WHERE source_id = ? ORDER BY part').all(source) as unknown as { part: string; state: string; generated: number }[]).map((p) => ({ part: p.part, state: p.state, generated: p.generated === 1 }));
    const kinds = this.db.prepare("SELECT kind, count(*) AS n FROM items WHERE source_id = ? AND part <> '' AND generated = 0 GROUP BY kind ORDER BY n DESC, kind LIMIT 20").all(source) as unknown as { kind: string; n: number }[];
    const deployed = this.db
      .prepare(
        `SELECT t.kind, t.name, s.name AS "where", t.part, coalesce(l.evidence, '') AS evidence FROM links l
           JOIN items f ON f.id = l.from_item JOIN items t ON t.id = l.to_item JOIN sources s ON s.id = t.source_id
         WHERE f.source_id = ? AND f.part = '' AND l.kind = 'deployed-as' AND l.evidence IN (${sqlList(SURE)})
         ORDER BY s.name, t.part LIMIT 20`,
      )
      .all(source) as unknown as { kind: string; name: string; where: string; part: string; evidence: string }[];
    return { name: src.name, how: src.how, parts, kinds, deployed };
  }

  // The content of a few parts of a source, at the version last read. Only
  // parts the list read or listed are given: never one left unread on purpose
  // (it holds values) or one that failed, and never a machine-made one.
  // machineMade: machine-made parts too (only the program reads them, as evidence for links).
  async readParts(source: number, files: string[], machineMade = false): Promise<Map<string, Buffer>> {
    const src = this.row(source);
    const plugin = this.plugin(src.kind);
    if (!plugin.readFiles || !src.version || files.length === 0) return new Map();
    const ok = new Set(
      (this.db.prepare(`SELECT part FROM parts WHERE source_id = ? AND state IN ('parsed', 'listed')${machineMade ? '' : ' AND generated = 0'}`).all(source) as unknown as { part: string }[]).map((p) => p.part),
    );
    const asked = files.filter((f) => ok.has(f));
    return asked.length ? plugin.readFiles(src.location, asked, src.version) : new Map();
  }

  // Every source fetched and read again, a few at a time, for the refresh
  // button (J-75): a read reads only what changed when the part can tell.
  // Says how far it is, and returns the sources whose version changed. A
  // source that fails is left as it was (its error goes to the log only).
  // Once stop() says so (the person held the refresh), no source is begun.
  async readAll(progress: (p: { done: number; total: number; name: string | null }) => void = () => undefined, atOnce = 4, stop: () => boolean = () => false): Promise<number[]> {
    const rows = this.db.prepare('SELECT id, name, version FROM sources ORDER BY id').all() as unknown as { id: number; name: string; version: string | null }[];
    const changed: number[] = [];
    let done = 0;
    let next = 0;
    progress({ done, total: rows.length, name: null });
    const worker = async (): Promise<void> => {
      while (next < rows.length && !stop()) {
        const r = rows[next++]!;
        try {
          await this.read(r.id);
          const now = this.db.prepare('SELECT version FROM sources WHERE id = ?').get(r.id) as unknown as { version: string | null } | undefined;
          if (now && now.version !== r.version) changed.push(r.id);
        } catch (e) {
          console.error(`[ssot] reading source ${r.id} again failed: ${(e as Error).message.slice(0, 80)}`);
          this.unseen.set(r.id, '받아 오지 못함');
        }
        progress({ done: ++done, total: rows.length, name: r.name });
      }
    };
    await Promise.all(Array.from({ length: Math.min(atOnce, rows.length) }, worker));
    return changed;
  }

  // The sources whose last read could not reach them (or a part of them), and
  // why. What Royal had of them stays as it was.
  unreached(): { name: string; reason: string }[] {
    const rows = this.db.prepare('SELECT id, name FROM sources ORDER BY name').all() as unknown as { id: number; name: string }[];
    return rows.flatMap((r) => (this.unseen.has(r.id) ? [{ name: r.name, reason: this.unseen.get(r.id)!.replace(/^못 봄: /, '') }] : []));
  }

  // ---- The map (J-69 ~ J-74).

  // The places the map reads: sources that hand over their text and have been
  // read, those holding items (config) first. Each with its own item.
  mapPlaces(): { id: number; name: string; version: string; item: number; config: boolean }[] {
    return (
      this.db
        .prepare(
          `SELECT s.id, s.name, s.version, i.id AS item,
             EXISTS (SELECT 1 FROM items j WHERE j.source_id = s.id AND j.part <> '') AS config
           FROM sources s JOIN items i ON i.source_id = s.id AND i.part = ''
           WHERE s.version IS NOT NULL AND s.kind IN (${sqlList(this.textKinds())})
           ORDER BY config DESC, s.id`,
        )
        .all() as unknown as { id: number; name: string; version: string; item: number; config: number }[]
    ).map((r) => ({ ...r, config: r.config === 1 }));
  }

  // The parts of a place an agent may open for the map, and their content at
  // the version last read. Never one left unread on purpose (it holds
  // values), a link or a submodule; a file that failed only because its
  // format did not read (a template, a syntax error) is still text and is given.
  // only: just the parts it keeps (the program reads some files only).
  async mapFiles(source: number, only?: (part: string) => boolean): Promise<Map<string, Buffer>> {
    const src = this.row(source);
    const plugin = this.plugin(src.kind);
    if (!plugin.readFiles || !src.version) return new Map();
    const ok = this.textParts(source)
      .map((p) => p.part)
      .filter((p) => !only || only(p));
    const out = new Map<string, Buffer>();
    for (let k = 0; k < ok.length; k += 400) for (const [f, b] of await plugin.readFiles(src.location, ok.slice(k, k + 400), src.version)) out.set(f, b);
    return out;
  }

  // The parts of a source whose text may be read (what mapFiles gives).
  private textParts(source: number): { part: string; generated: number }[] {
    return this.db
      .prepare(
        `SELECT part, generated FROM parts WHERE source_id = ? AND (
           (state IN ('parsed', 'listed') AND coalesce(reason, '') NOT IN ('link', 'submodule'))
           OR (state = 'failed' AND reason IN ('template', 'YAML error', 'JSON error', 'HCL error')))`,
      )
      .all(source) as unknown as { part: string; generated: number }[];
  }

  // Which repos write a word in their files, at the version Royal holds now
  // (written.ts). The files mapFiles would not give are left out.
  findText(word: string, ms: number): Promise<TextFound> {
    const srcs = (this.db.prepare('SELECT id, kind, location, name, version, read_at FROM sources ORDER BY name').all() as unknown as Pick<SourceRow, 'id' | 'kind' | 'location' | 'name' | 'version' | 'read_at'>[]).filter((s) => s.version && this.plugins.get(s.kind)?.findText);
    const read = srcs.flatMap((s) => (s.read_at ? [s.read_at] : [])).sort();
    return this.texts.run(
      srcs.map((s) => ({
        name: s.name,
        find: (stop) => this.plugin(s.kind).findText!(s.location, word, s.version!, stop),
        parts: () => this.textParts(s.id).map((p) => ({ part: p.part, generated: p.generated === 1 })),
      })),
      ms,
      read[0] ?? null,
    );
  }

  // Source items inside the places (not machine-made, not kept by name only,
  // in sources that can hand over their text): all of them and how many have
  // a description, for every source or one.
  itemCounts(source?: number): { items: number; described: number; files: number; filesLeft: number } {
    const where = `part <> '' AND generated = 0 AND name_only IS NULL AND source_id IN (SELECT id FROM sources WHERE kind IN (${sqlList(this.textKinds())}))${source === undefined ? '' : ' AND source_id = ?'}`;
    const args = source === undefined ? [] : [source];
    const r = this.db.prepare(`SELECT count(*) AS items, sum(CASE WHEN description IS NOT NULL THEN 1 ELSE 0 END) AS described, count(DISTINCT source_id || char(0) || part) AS files FROM items WHERE ${where}`).get(...args) as unknown as { items: number; described: number | null; files: number };
    const left = this.db.prepare(`SELECT count(DISTINCT source_id || char(0) || part) AS n FROM items WHERE ${where} AND description IS NULL`).get(...args) as unknown as { n: number };
    return { items: r.items, described: r.described ?? 0, files: r.files, filesLeft: left.n };
  }

  // The kinds of source whose items an AI can be handed text for (repo files).
  // An AWS account's items are names and kinds only: there is nothing to hand
  // over, so they are not counted as waiting for a description.
  private textKinds(): string[] {
    return [...this.plugins.values()].filter((p) => p.readFiles).map((p) => p.kind);
  }

  // The files whose items still need a description, with those items, oldest source first.
  undescribedFiles(source?: number): { source: number; part: string; items: { id: number; locator: string; kind: string; name: string }[] }[] {
    const rows = this.db
      .prepare(
        `SELECT id, source_id, part, locator, kind, name FROM items
         WHERE part <> '' AND generated = 0 AND name_only IS NULL AND description IS NULL
           AND source_id IN (SELECT id FROM sources WHERE kind IN (${sqlList(this.textKinds())}))${source === undefined ? '' : ' AND source_id = ?'}
         ORDER BY source_id, part, id`,
      )
      .all(...(source === undefined ? [] : [source])) as unknown as { id: number; source_id: number; part: string; locator: string; kind: string; name: string }[];
    const files: { source: number; part: string; items: { id: number; locator: string; kind: string; name: string }[] }[] = [];
    for (const r of rows) {
      const last = files[files.length - 1];
      const it = { id: r.id, locator: r.locator, kind: r.kind, name: r.name };
      if (last && last.source === r.source_id && last.part === r.part) last.items.push(it);
      else files.push({ source: r.source_id, part: r.part, items: [it] });
    }
    return files;
  }

  // What the place an item lives in was described as (the context for its items).
  placeDescription(source: number): string | null {
    const r = this.db.prepare("SELECT description FROM items WHERE source_id = ? AND part = '' LIMIT 1").get(source) as unknown as { description: string | null } | undefined;
    return r?.description ?? null;
  }

  sourceName(source: number): string {
    return this.row(source).name;
  }

  describe(item: number, text: string, by: string): void {
    this.db.prepare('UPDATE items SET description = ?, described_at = ?, described_by = ? WHERE id = ?').run(text, new Date().toISOString(), by, item);
    this.changed();
  }

  // Links each place (one per repo) to the deploy items that run it (J-55),
  // keeping the reason on each link (links.evidence):
  //   'repo' or 'image': the deploy document names the repo's address (a
  //     GitOps app's source) or an image named like the repo;
  //   'cut': the person cut it, and it is never made again.
  // Nothing is linked because names look alike (J-60): links made that way
  // before are dropped here, at the next start.
  // The program reads only the repo addresses and image names of deploy
  // documents (machine-made ones included, as evidence); nothing else is kept.
  async linkDeploys(): Promise<LinkCounts> {
    const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    // The image's own name: registry, path, tag and digest left aside.
    const imageName = (img: string): string => norm((img.split('@')[0] ?? '').split('/').pop()?.split(':')[0] ?? '');

    const places = this.db
      .prepare("SELECT i.id, i.source_id, i.name, s.kind, s.location FROM items i JOIN sources s ON s.id = i.source_id WHERE i.part = ''")
      .all() as unknown as { id: number; source_id: number; name: string; kind: string; location: string }[];
    const ident = new Map<number, string | null>();
    for (const p of places) ident.set(p.id, (await this.plugins.get(p.kind)?.identity(p.location).catch(() => null)) ?? null);
    const deploys = this.db
      .prepare(`SELECT id, source_id, part, locator, name, generated FROM items WHERE part <> '' AND name_only IS NULL AND kind IN (${DEPLOY_KINDS.map(() => '?').join(', ')})`)
      .all(...DEPLOY_KINDS) as unknown as { id: number; source_id: number; part: string; locator: string; name: string; generated: number }[];

    // What each deploy document names, read one source at a time.
    const refs = new Map<number, DeployRefs>();
    const bySource = new Map<number, typeof deploys>();
    for (const d of deploys) bySource.set(d.source_id, [...(bySource.get(d.source_id) ?? []), d]);
    for (const [source, list] of bySource) {
      const files = [...new Set(list.map((d) => d.part))];
      let blobs: Map<string, Buffer>;
      try {
        blobs = await this.readParts(source, files, true);
      } catch {
        continue; // the evidence of this source stays unread; names still link
      }
      const byFile = new Map<string, typeof deploys>();
      for (const d of list) byFile.set(d.part, [...(byFile.get(d.part) ?? []), d]);
      for (const [file, items] of byFile) {
        const buf = blobs.get(file);
        if (!buf) continue;
        const got = deployRefs(file, buf, new Set(items.map((d) => d.locator)));
        for (const d of items) {
          const r = got.get(d.locator);
          if (r) refs.set(d.id, r);
        }
      }
    }

    const old = this.db.prepare("SELECT from_item, to_item, evidence FROM links WHERE kind = 'deployed-as'").all() as unknown as { from_item: number; to_item: number; evidence: string | null }[];
    const kept = new Map(old.map((l) => [`${l.from_item}:${l.to_item}`, l.evidence ?? '']));
    const made: [number, number, string][] = [];
    for (const p of places) {
      const pid = ident.get(p.id);
      const pn = norm(p.name);
      for (const d of deploys) {
        if (d.source_id === p.source_id) continue;
        const r = refs.get(d.id);
        let ev: string | null = null;
        if (pid && r?.repos.some((u) => repoIdentity(u) === pid)) ev = 'repo';
        else if (pn && r?.images.some((im) => imageName(im) === pn)) ev = 'image';
        if (!ev || kept.get(`${p.id}:${d.id}`) === 'cut') continue;
        made.push([p.id, d.id, ev]);
      }
    }
    inTx(this.db, () => {
      this.db.prepare("DELETE FROM links WHERE kind = 'deployed-as' AND coalesce(evidence, '') <> 'cut'").run();
      const add = this.db.prepare("INSERT OR IGNORE INTO links (from_item, to_item, kind, evidence) VALUES (?, ?, 'deployed-as', ?)");
      for (const [a, b, ev] of made) add.run(a, b, ev);
    });
    this.changed();
    return this.linkCounts();
  }

  linkCounts(): LinkCounts {
    const r = this.db
      .prepare(
        `SELECT count(DISTINCT from_item) AS places,
           count(DISTINCT CASE WHEN evidence IN (${sqlList(SURE)}) THEN from_item END) AS confirmedPlaces,
           sum(CASE WHEN evidence IN (${sqlList(SURE)}) THEN 1 ELSE 0 END) AS confirmed
         FROM links WHERE kind = 'deployed-as' AND coalesce(evidence, '') <> 'cut'`,
      )
      .get() as unknown as Record<string, number | null>;
    const n = (k: string): number => r[k] ?? 0;
    return { places: n('places'), confirmedPlaces: n('confirmedPlaces'), confirmed: n('confirmed') };
  }

  // A place's links, for the person to see and cut.
  linksOf(source: number): { from: number; to: number; kind: string; name: string; where: string; part: string; evidence: string; images: string[] }[] {
    return this.db
      .prepare(
        `SELECT l.from_item AS "from", l.to_item AS "to", t.kind, t.name, s.name AS "where", t.part, coalesce(l.evidence, '') AS evidence FROM links l
           JOIN items f ON f.id = l.from_item JOIN items t ON t.id = l.to_item JOIN sources s ON s.id = t.source_id
         WHERE f.source_id = ? AND f.part = '' AND l.kind = 'deployed-as' AND coalesce(l.evidence, '') <> 'cut'
         ORDER BY s.name, t.part`,
      )
      .all(source)
      .map((r) => ({ ...(r as unknown as { from: number; to: number; kind: string; name: string; where: string; part: string; evidence: string }), images: [] }));
  }

  // Where an item is, to read its document again.
  itemAt(id: number): { source: number; part: string; locator: string } | null {
    const r = this.db.prepare('SELECT source_id AS source, part, locator FROM items WHERE id = ?').get(id) as unknown as { source: number; part: string; locator: string } | undefined;
    return r ?? null;
  }

  // The person cuts a link; it is not made again.
  cutLink(from: number, to: number): void {
    this.db.prepare("UPDATE links SET evidence = 'cut' WHERE from_item = ? AND to_item = ? AND kind = 'deployed-as'").run(from, to);
    this.changed();
  }

}

export interface LinkCounts {
  // Places with any link, and with a confirmed one.
  places: number;
  confirmedPlaces: number;
  // Links confirmed by a deploy document (its repo address or image).
  confirmed: number;
}

// The reasons a link is there: a deploy document names the repo's address or
// runs an image named like the repo. A link the person cut is gone. Links made
// before because names looked alike are no longer used (J-60).
const SURE = ['repo', 'image'];
const sqlList = (xs: readonly string[]): string => xs.map((x) => `'${x}'`).join(', ');

export function linkUse(evidence: string): 'fact' | 'none' {
  return SURE.includes(evidence) ? 'fact' : 'none';
}

// What a card for an AI says about why a link is there.
export function linkBasis(evidence: string): string {
  return SURE.includes(evidence) ? '배포 문서가 이 레포를 가리킴' : '';
}

// The kinds of item that run a service somewhere: a GitOps app and the
// workloads a cluster runs. Linked to a code repo only when the document names
// the repo's address or an image named like it (J-55 · J-60).
const DEPLOY_KINDS =['Application', 'ApplicationSet', 'Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Rollout', 'Job'];
