// Material other people wrote, handed on by Royal (J-112, 12-23): a Slack
// thread the person tagged Iris in. Messenger text is others' text, marked as
// such when a session gets it, and the program does the marking (PLAN 3, '맡긴
// 실행에 붙는 조건', decided 12-20). Royal keeps the material here and writes
// the block an agent reads (materialBlock): Iris reads it in the message Royal
// composes, and a board gets the same block from Royal when it opens, not a
// copy an agent made. One material goes to one board.
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface MaterialMeta {
  // Where it came from, for the person: the channel's name as they set it, and a link.
  channel: string;
  link: string | null;
  // How many messages it holds, and whether Royal cut it short.
  messages: number;
  cut: boolean;
}

export interface Material {
  id: number;
  source: 'slack';
  at: string;
  meta: MaterialMeta;
  text: string;
  // The board it went to, once it went to one.
  board: number | null;
}

type Row = { id: number; source: string; at: string; meta: string; text: string; board_id: number | null };

// The name an agent knows a material by.
export const materialName = (id: number): string => `m-${id}`;

// A material's number from its name ('m-12', or 12 as it is).
export function materialId(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(/^m-(\d+)$/.exec(v.trim())?.[1]) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
}

export class Materials {
  constructor(private readonly db: DatabaseSync) {}

  add(source: 'slack', meta: MaterialMeta, text: string): Material {
    const at = new Date().toISOString();
    const r = this.db.prepare('INSERT INTO materials (source, at, meta, text) VALUES (?, ?, ?, ?)').run(source, at, JSON.stringify(meta), text);
    return { id: Number(r.lastInsertRowid), source, at, meta, text, board: null };
  }

  get(id: number): Material | null {
    const r = this.db.prepare('SELECT id, source, at, meta, text, board_id FROM materials WHERE id = ?').get(id) as unknown as Row | undefined;
    return r ? fromRow(r) : null;
  }

  // The material a board got, if it got one.
  ofBoard(board: number): Material | null {
    const r = this.db.prepare('SELECT id, source, at, meta, text, board_id FROM materials WHERE board_id = ? ORDER BY id LIMIT 1').get(board) as unknown as Row | undefined;
    return r ? fromRow(r) : null;
  }

  // Ties a material to the board it went to: one board only.
  attach(id: number, board: number): void {
    const r = this.db.prepare('UPDATE materials SET board_id = ? WHERE id = ? AND board_id IS NULL').run(board, id);
    if (!Number(r.changes)) throw new Error(`material ${materialName(id)} has gone to a board already`);
  }
}

function fromRow(r: Row): Material {
  let meta: MaterialMeta = { channel: '', link: null, messages: 0, cut: false };
  try {
    meta = { ...meta, ...(JSON.parse(r.meta) as Partial<MaterialMeta>) };
  } catch {
    // kept as it is; the text is what matters
  }
  return { id: r.id, source: 'slack', at: r.at, meta, text: r.text, board: r.board_id ?? null };
}

// The block an agent reads: the material, marked as others' text, between a
// start and an end line carrying a boundary drawn at random, so no text inside
// can end it. (Slack keeps '<' and '>' escaped in a message, and Royal writes
// none of its own inside: slack.ts plain.)
export function materialBlock(m: Material): string {
  return markedBlock(`id="${materialName(m.id)}" source="${m.source}" written-by="others"`, m.text);
}

// The same block for any text Royal hands on that the person did not write: a
// side task one board's agent handed on (12-24, boards.ts), as well as others'.
export function markedBlock(attrs: string, text: string): string {
  const b = randomBytes(6).toString('hex');
  return [`<royal-material ${attrs} boundary="${b}">`, text, `</royal-material boundary="${b}">`].join('\n');
}
