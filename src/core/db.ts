// Royal's own data: one SQLite file in the user's data folder, never in the
// repo. Sessions never open it; they go through the core. Each step adds its
// tables with the next numbered migration (hand records come in step 2).
import { DatabaseSync } from 'node:sqlite';

const MIGRATIONS: string[] = [
  // 1. SSOT catalog: sources, the parts each gave (files for a repo), the
  //    items read from them and the links between items (Backstage-like).
  `CREATE TABLE sources (
     id INTEGER PRIMARY KEY,
     kind TEXT NOT NULL,
     location TEXT NOT NULL,
     name TEXT NOT NULL,
     added_at TEXT NOT NULL,
     read_at TEXT,
     version TEXT,
     version_at TEXT,
     how TEXT,
     UNIQUE (kind, location)
   );
   CREATE TABLE parts (
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     part TEXT NOT NULL,
     state TEXT NOT NULL,
     reason TEXT,
     PRIMARY KEY (source_id, part)
   );
   CREATE TABLE items (
     id INTEGER PRIMARY KEY,
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     part TEXT NOT NULL,
     locator TEXT NOT NULL DEFAULT '',
     kind TEXT NOT NULL,
     name TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'current',
     owner TEXT,
     description TEXT,
     checked_at TEXT NOT NULL
   );
   CREATE INDEX items_by_part ON items (source_id, part);
   CREATE TABLE links (
     from_item INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
     to_item INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
     kind TEXT NOT NULL,
     evidence TEXT,
     PRIMARY KEY (from_item, to_item, kind)
   );`,
  // 2. Machine-made parts and items are counted apart; a source remembers the
  //    rules it was read with, so changed rules read it again in full.
  `ALTER TABLE parts ADD COLUMN generated INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE items ADD COLUMN generated INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE sources ADD COLUMN rules_hash TEXT;`,
  // 3. Items of which only the kind and name are kept: 'secret' (a document
  //    that carries secret values; the values are dropped) or 'reference' (it
  //    says where a secret is kept). Their content never goes to an AI.
  `ALTER TABLE items ADD COLUMN name_only TEXT;`,
  // 4. What the person chose among the things found on this computer (a GitHub
  //    organization, an AWS profile, an agent's tool). Nothing is read from
  //    them before they are chosen. A repo folder is kept by its place.
  `CREATE TABLE choices (
     kind TEXT NOT NULL,
     name TEXT NOT NULL,
     chosen_at TEXT NOT NULL,
     PRIMARY KEY (kind, name)
   );`,
  // 5. The agent, model and effort level each kind of work runs with (the
  //    model window). No row: the agent's suggestion. NULL: the agent's own default.
  `CREATE TABLE work_models (
     work TEXT PRIMARY KEY,
     agent TEXT NOT NULL,
     model TEXT,
     effort TEXT,
     chosen_at TEXT NOT NULL
   );`,
  // 6. The way picked for a chosen thing: a Kubernetes cluster's context, an
  //    AWS account's role.
  `ALTER TABLE choices ADD COLUMN pick TEXT;`,
  // 7. Descriptions an AI wrote (which agent and model, when), and each run of
  //    describing: what it cost by the agent's own count and how the plan's
  //    weekly usage moved meanwhile (whole percents, other sessions included).
  `ALTER TABLE items ADD COLUMN described_at TEXT;
   ALTER TABLE items ADD COLUMN described_by TEXT;
   CREATE TABLE describe_runs (
     id INTEGER PRIMARY KEY,
     started_at TEXT NOT NULL,
     ended_at TEXT,
     agent TEXT,
     model TEXT,
     done INTEGER NOT NULL DEFAULT 0,
     failed INTEGER NOT NULL DEFAULT 0,
     cost_usd REAL NOT NULL DEFAULT 0,
     tokens INTEGER NOT NULL DEFAULT 0,
     masked INTEGER NOT NULL DEFAULT 0,
     week_start REAL,
     week_end REAL
   );`,
  // 8. How many AI runs a describing run made and which part it was: the
  //    places (one per repo) or the items inside them.
  `ALTER TABLE describe_runs ADD COLUMN calls INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE describe_runs ADD COLUMN phase TEXT;`,
  // 9. Settings the person makes in the app (the work folder Iris and the
  //    hands open their sessions in) and what Royal keeps between runs (the
  //    Iris conversation to go on with, the agent's command list).
  `CREATE TABLE settings (
     key TEXT PRIMARY KEY,
     value TEXT NOT NULL
   );`,
  // 10. What a describing run was pressed for: 'all', or one source's id. A run
  //     left going when the app closed goes on for that much only.
  `ALTER TABLE describe_runs ADD COLUMN scope TEXT;`,
  // 11. Boards (판, step 2): one piece of work each, from the person's request
  //     to its end, with one conversation of the agent. Where it stands, and its
  //     record: the request, each report, each button and Raise, with the time.
  `CREATE TABLE boards (
     id INTEGER PRIMARY KEY,
     title TEXT NOT NULL,
     task TEXT NOT NULL,
     state TEXT NOT NULL,
     stage TEXT,
     importance TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     ended_at TEXT
   );
   CREATE TABLE board_log (
     id INTEGER PRIMARY KEY,
     board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
     at TEXT NOT NULL,
     kind TEXT NOT NULL,
     text TEXT NOT NULL
   );`,
  // 12. The map (지도, J-69 ~ J-74): what each place holds and what it leans
  //     on, found by reading it the way a person taking it over would. Each
  //     line keeps its evidence (file, line, the line as it was), where it
  //     came from (origin: 'doc' a document says · 'file' seen in a file ·
  //     'ai' an AI decided on that line · 'shape' decided for the lines of the
  //     same shape) and when it was checked, at which version. A run is one
  //     step for one place: 'browse' (an agent reads it) or 'sort' (a worker
  //     decides on the program's candidate lines).
  `CREATE TABLE map_runs (
     id INTEGER PRIMARY KEY,
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     step TEXT NOT NULL,
     version TEXT,
     started_at TEXT NOT NULL,
     ended_at TEXT,
     state TEXT NOT NULL,
     error TEXT,
     agent TEXT,
     model TEXT,
     calls INTEGER NOT NULL DEFAULT 0,
     turns INTEGER NOT NULL DEFAULT 0,
     cost_usd REAL NOT NULL DEFAULT 0,
     tokens INTEGER NOT NULL DEFAULT 0,
     masked INTEGER NOT NULL DEFAULT 0,
     asked INTEGER NOT NULL DEFAULT 0,
     yes INTEGER NOT NULL DEFAULT 0,
     no INTEGER NOT NULL DEFAULT 0,
     unsure INTEGER NOT NULL DEFAULT 0,
     summary TEXT,
     notes TEXT,
     week_start REAL,
     week_end REAL
   );
   CREATE TABLE map_parts (
     id INTEGER PRIMARY KEY,
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     path TEXT NOT NULL,
     what TEXT NOT NULL,
     place TEXT NOT NULL DEFAULT '',
     part TEXT NOT NULL,
     line INTEGER NOT NULL,
     quote TEXT NOT NULL,
     origin TEXT NOT NULL,
     checked_at TEXT NOT NULL,
     version TEXT
   );
   CREATE TABLE map_lines (
     id INTEGER PRIMARY KEY,
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     from_item INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
     to_item INTEGER REFERENCES items(id) ON DELETE CASCADE,
     to_name TEXT NOT NULL,
     to_count INTEGER NOT NULL DEFAULT 0,
     rel TEXT NOT NULL,
     part TEXT NOT NULL,
     line INTEGER NOT NULL,
     quote TEXT NOT NULL,
     origin TEXT NOT NULL,
     at TEXT NOT NULL DEFAULT '',
     why TEXT NOT NULL DEFAULT '',
     checked_at TEXT NOT NULL,
     version TEXT
   );
   CREATE INDEX map_lines_from ON map_lines (from_item);
   CREATE INDEX map_lines_to ON map_lines (to_item);
   CREATE INDEX map_lines_source ON map_lines (source_id, origin);`,
  // 13. The archive (보관함, 12-22 user): an ended board put away from the lists,
  //     its record kept, until it is taken out or deleted.
  `ALTER TABLE boards ADD COLUMN archived_at TEXT;`,
  // 14. Following shared packages (지도 ㉠, 12-22 user): what a place
  //     publishes (a scoped package.json name), its lines that import a
  //     package (the evidence), what each file of a package imports (kept per
  //     version), the package files each place reaches, and the version each
  //     place was last scanned at. The program only; the map's lines are
  //     never written from these (map.ts item() makes 'may call' when asked).
  `CREATE TABLE map_pkgs (
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     root TEXT NOT NULL,
     info TEXT NOT NULL
   );
   CREATE INDEX map_pkgs_source ON map_pkgs (source_id);
   CREATE TABLE map_uses (
     id INTEGER PRIMARY KEY,
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     part TEXT NOT NULL,
     line INTEGER NOT NULL,
     quote TEXT NOT NULL,
     spec TEXT NOT NULL,
     checked_at TEXT NOT NULL,
     version TEXT
   );
   CREATE INDEX map_uses_source ON map_uses (source_id);
   CREATE TABLE map_imports (
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     version TEXT,
     part TEXT NOT NULL,
     specs TEXT NOT NULL
   );
   CREATE INDEX map_imports_source ON map_imports (source_id, version);
   CREATE TABLE map_reach (
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     use_id INTEGER NOT NULL REFERENCES map_uses(id) ON DELETE CASCADE,
     pkg_source INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     part TEXT NOT NULL,
     hops INTEGER NOT NULL,
     PRIMARY KEY (source_id, pkg_source, part)
   );
   CREATE INDEX map_reach_file ON map_reach (pkg_source, part);
   CREATE TABLE map_follow (
     source_id INTEGER PRIMARY KEY REFERENCES sources(id) ON DELETE CASCADE,
     version TEXT,
     checked_at TEXT NOT NULL
   );`,
  // 15. Material other people wrote that Royal hands on (J-112, 12-23): a
  //     Slack thread the person tagged Iris in, as Royal wrote it out, and the
  //     one board it went to. Royal attaches it to the board itself, marked as
  //     others' text (PLAN 3, '맡긴 실행에 붙는 조건'), so the mark does not hang
  //     on an agent copying it.
  `CREATE TABLE materials (
     id INTEGER PRIMARY KEY,
     source TEXT NOT NULL,
     at TEXT NOT NULL,
     meta TEXT NOT NULL,
     text TEXT NOT NULL,
     board_id INTEGER REFERENCES boards(id) ON DELETE SET NULL
   );`,
  // 16. A board's name (12-24, user 10:54 via planning: "제목보다 뭔가
  //     핵심단어로 하는건 어렵나?"): the key words it is called by, given by
  //     the agent that read the work or by the person (boards/names.ts). Null
  //     until then: the boards from before show their title. The number stays
  //     the key, off the screen.
  `ALTER TABLE boards ADD COLUMN name TEXT;`,
  // 17. A side task a board handed to Iris (12-24, user 12:24 via planning:
  //     "곁가지로 나온것들 … 바로 iris에게 전달하고 iris가 나에게 물어보고
  //     진행할지 말지 결정하면 좋겠어"): what the new board would do and why it
  //     is not the board's work, as the board's session wrote it, and what the
  //     person said (asking · opened · declined). The board it came from is
  //     kept by name too, for a board deleted later. Its own table, not lines
  //     of board_log: an app from before draws a record line it does not know
  //     as the person's words.
  `CREATE TABLE handoffs (
     id INTEGER PRIMARY KEY,
     board_id INTEGER NOT NULL,
     board_name TEXT,
     board_title TEXT NOT NULL,
     request TEXT NOT NULL,
     why TEXT NOT NULL,
     others INTEGER NOT NULL DEFAULT 0,
     state TEXT NOT NULL DEFAULT 'asking',
     at TEXT NOT NULL,
     answered_at TEXT,
     new_board INTEGER
   );
   CREATE INDEX handoffs_board ON handoffs (board_id, state);
   CREATE INDEX handoffs_new ON handoffs (new_board);`,
  // 18. The week's numbers (12-25, tally.ts): each call to the model of a
  //     board's session and how much it read, and what the record does not say
  //     of a board: a word of the person's that corrected it (word: its line in
  //     board_log), a change taken back, an approval answered. off: the person
  //     took the mark away. Tables of their own, for the same reason as 17.
  `CREATE TABLE board_calls (
     id INTEGER PRIMARY KEY,
     board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
     at TEXT NOT NULL,
     tokens INTEGER NOT NULL
   );
   CREATE INDEX board_calls_at ON board_calls (at);
   CREATE TABLE board_marks (
     id INTEGER PRIMARY KEY,
     board_id INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
     at TEXT NOT NULL,
     kind TEXT NOT NULL,
     by TEXT NOT NULL,
     text TEXT NOT NULL DEFAULT '',
     word INTEGER,
     off INTEGER NOT NULL DEFAULT 0,
     UNIQUE (board_id, kind, word)
   );`,
  // 19. The map's answers (12-25 사용자: 줄이 그대로면 앞 답을 둔다): what the
  //     worker decided for each unit of a place, also that it points at
  //     nothing, with what it was asked about (seen: marks of the lines shown
  //     and of the items beside them; told: the instructions it was given). A
  //     unit whose lines did not change is not asked again (map.ts standing).
  `CREATE TABLE map_answers (
     source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
     key TEXT NOT NULL,
     by TEXT NOT NULL,
     told TEXT NOT NULL,
     seen TEXT NOT NULL,
     v TEXT NOT NULL,
     ex INTEGER NOT NULL DEFAULT 0,
     rel TEXT NOT NULL DEFAULT '',
     at TEXT NOT NULL DEFAULT '',
     why TEXT NOT NULL DEFAULT '',
     to_kind TEXT,
     to_item TEXT,
     to_far INTEGER NOT NULL DEFAULT 0,
     answered_at TEXT NOT NULL,
     PRIMARY KEY (source_id, key)
   );`,
  // Schedules (J-182, 12-30): a request opened as a new board at its times
  // (schedules.ts). A kind of time and what that kind needs are apart, so that
  // another kind, such as something that happens, needs no other table. seen:
  // up to when its times are dealt with; last: what came of the last one. A
  // number is not given again: the boards a schedule opened keep it.
  `CREATE TABLE schedules (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     name TEXT NOT NULL,
     request TEXT NOT NULL,
     when_kind TEXT NOT NULL,
     when_value TEXT NOT NULL,
     state TEXT NOT NULL,
     by TEXT NOT NULL,
     made_at TEXT NOT NULL,
     seen TEXT NOT NULL,
     last TEXT
   );
   ALTER TABLE boards ADD COLUMN schedule INTEGER;`,
];

export function openDb(file: string | null): DatabaseSync {
  const db = new DatabaseSync(file ?? ':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  if (file) db.exec('PRAGMA journal_mode = WAL');
  // Another program may hold the data for a moment (a write of its own): waited for, not an error at once.
  if (file) db.exec('PRAGMA busy_timeout = 3000');
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]!);
      db.exec(`PRAGMA user_version = ${v + 1}`);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }
  return db;
}

// Runs fn in one transaction.
export function inTx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
