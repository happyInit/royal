// Source parts (plugins) for the SSOT. A part gives Royal the full list of one
// place: a repo folder first; cloud accounts, clusters and other tools later,
// on the same contract. The core keeps storing, showing and reading again.
//
// A part keeps five promises:
// 1. It gives the full list of the place it covers (list).
// 2. It tells what changed since a version (changes).
// 3. It says by what means and with which access, and when, the list was
//    taken (SourceList.how, version, versionAt).
// 4. It hides nothing: what it left unread on purpose and what it could not
//    read are listed with a reason (SourcePart.state).
// 5. It never lets 'not seen' pass for 'gone': what it could not reach this
//    time (signed out, no access, a Region that failed) it names, and the core
//    keeps what it had of it (SourceList.missed).

// On how many lines of a file a word is written, and the first of them.
export interface Written {
  lines: number;
  first: number;
}

export type PartState = 'parsed' | 'listed' | 'unread' | 'failed';

export interface SourcePart {
  // The smallest unit the source reports changes in (a file for a repo).
  part: string;
  // parsed: items were read from it · listed: only listed · unread: never
  // opened on purpose (it holds secret values: by its format, or a place the
  // rules name) · failed: could not be read.
  state: PartState;
  reason?: string;
  // Made by a machine (for example CI-rendered output), counted apart.
  generated?: boolean;
}

export interface SourceItem {
  part: string;
  // Where inside the part (a document number, a line).
  locator: string;
  kind: string;
  name: string;
  generated?: boolean;
  // Only the kind and name were kept (ItemRules.secretKinds, secretRefKinds).
  nameOnly?: NameOnly;
}

// secret: it carries secret values, which were dropped · reference: it says
// where a secret is kept.
export type NameOnly = 'secret' | 'reference';

export interface SourceList {
  // What was read (a commit for a repo) and when that version was made.
  version: string;
  versionAt: string;
  // By what means and with which access, e.g. "git origin/main".
  how: string;
  parts: SourcePart[];
  items: SourceItem[];
  // What could not be reached this time: the whole place, or these parts of
  // it. Why is in their reason.
  missed?: 'all' | string[];
}

export interface Changes {
  version: string;
  changed: string[];
  removed: string[];
}

// What counts as an item. These come from a bundle, not from the core.
export interface ItemRules {
  yaml: { kubernetesObjects: boolean };
  json: { kubernetesObjects: boolean };
  terraform: { blocks: string[] };
  // Names to leave unread, on top of the files a part never opens for their
  // format (matched on each path segment).
  unreadNames: string[];
  // Places that hold secret values, as globs on the path from the top ("dir/"
  // for a whole folder). Never opened: only listed, with the reason.
  valuePaths: string[];
  // Kinds of item that carry secret values (a Kubernetes Secret always does).
  // Only their kind and name are kept; the values are dropped.
  secretKinds: string[];
  // Folders whose files a machine made (for example CI-rendered output). Their
  // items are kept but counted apart from the source items.
  generatedPaths: string[];
  // Kinds of item that only say where a secret is kept, never its value. Only
  // their kind and name are kept: where the secret is kept, key names and the
  // other fields are dropped.
  secretRefKinds: string[];
}

export interface SourcePlugin {
  readonly kind: string;
  // Shown when adding a source, e.g. "레포 폴더".
  readonly label: string;
  // What one part is called, e.g. "파일".
  readonly partLabel: string;
  // Whether an address (typed, pasted or dropped) is for this kind of source.
  claims(address: string): boolean;
  // Checks a new place (for example that it is the top of a git repo) and names it.
  open(address: string): Promise<{ location: string; name: string }>;
  // The same place under another address is the same source (for example a
  // repo's folder and the repo's address); null when it cannot tell.
  identity(location: string): Promise<string | null>;
  // Brings a local copy up to date before a read, for a place kept as a copy.
  refresh?(location: string): Promise<void>;
  // Cleans up after the source is taken out (for example its local copy).
  forget?(location: string): Promise<void>;
  // 1. The full list, or only the given parts, at a version (default: the latest).
  list(location: string, rules: ItemRules, only?: string[], at?: string): Promise<SourceList>;
  // 2. What changed since a version; null when it cannot tell (the core lists all again).
  changes(location: string, since: string): Promise<Changes | null>;
  // The kind of the item the place itself is (a repo is one item of its own,
  // whatever it holds), or none.
  readonly selfKind?: string;
  // A few parts' content at a version, for an AI to describe the place from.
  // The core asks only for parts the list did not leave unread.
  readFiles?(location: string, files: string[], at: string): Promise<Map<string, Buffer>>;
  // The files at a version that write a word just so (case aside): on how many
  // lines, and the first one's number. Never what the lines say: a line may
  // hold a value. The core leaves out the parts the list left unread. Aborted, it fails.
  findText?(location: string, word: string, at: string, stop: AbortSignal): Promise<Map<string, Written>>;
}
