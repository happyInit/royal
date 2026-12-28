// The ```royal block a report closes with, found in its words. It ends at the
// first fence up to which it reads as JSON, not at the first fence there is: a
// piece to copy in it (a file's text, words to send someone) may hold fences of
// its own (12-28: such a report lost its card, and its board stayed quiet).
// Plain words in, plain words out: the screen uses it too.
export interface Block {
  from: number;
  to: number;
  data: unknown;
}

const OPEN = /```royal[^\n]*\n/g;

// The last block of the words. null: there is none, or the last does not read.
export function cardBlock(text: string): Block | null {
  let found: Block | null = null;
  for (const m of text.matchAll(OPEN)) {
    if (found && m.index < found.to) continue; // words of the block before
    found = null;
    const start = m.index + m[0].length;
    for (let at = text.indexOf('```', start); at !== -1 && !found; at = text.indexOf('```', at + 1)) {
      try {
        found = { from: m.index, to: at + 3, data: JSON.parse(text.slice(start, at)) as unknown };
      } catch {
        // A fence inside the block, or a block that does not read: on to the next.
      }
    }
  }
  return found;
}

// What a reply says without its block, as it comes too: one not closed yet goes to the end.
export function withoutBlock(text: string): string {
  let t = text;
  for (let b = cardBlock(t); b; b = cardBlock(t)) t = t.slice(0, b.from) + t.slice(b.to);
  const open = t.indexOf('```royal');
  return (open < 0 ? t : t.slice(0, open)).trim();
}
