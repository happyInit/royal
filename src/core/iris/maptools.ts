// Royal's map tools as a conversation's own (J-108, 12-23: the boards and
// Iris read the map): the map's answers as the map words them (map/agent.ts),
// each call noted for the conversation's owner, so it can be counted whether
// and how the agent uses the map (a board keeps one line in its record per
// call, with how much each place it looks in held; Iris a count). An answer is
// empty when the map held nothing for it: the word in none of those places, no
// item of that number, or a question too short to look for. While a repo still waits to be read the map says so in its
// answer; the count does not tell that apart.
import { findText, itemText, type MapReader } from '../map/agent';

export interface MapAsked {
  tool: 'find' | 'item';
  query?: string;
  id?: number;
  empty: boolean;
  // What a find found: item names, line ends, file paths, evidence lines of other ends.
  by?: { names: number; ends: number; files: number; quotes: number };
}

export type MapNote = (asked: MapAsked) => void;

export function mapToolsNoting(map: () => MapReader, note: MapNote): Record<string, (args: Record<string, unknown>) => string> {
  return {
    map_find: (args) => {
      const m = map();
      let by = { names: 0, ends: 0, files: 0, quotes: 0 };
      try {
        return findText(
          {
            built: () => m.built(),
            search: (q, names, rest) => {
              const h = m.search(q, names, rest);
              by = { names: h.names.total, ends: h.ends.total, files: h.files.total, quotes: h.quotes.total };
              return h;
            },
            item: (id) => m.item(id),
          },
          args,
        );
      } finally {
        note({ tool: 'find', query: typeof args.query === 'string' ? args.query.trim().slice(0, 200) : '', empty: by.names + by.ends + by.files + by.quotes === 0, by });
      }
    },
    map_item: (args) => {
      const m = map();
      let held = false;
      try {
        return itemText(
          {
            built: () => m.built(),
            search: (q, names, rest) => m.search(q, names, rest),
            item: (id) => {
              const c = m.item(id);
              held = true;
              return c;
            },
          },
          args,
        );
      } finally {
        const id = Math.trunc(Number(args.id));
        note({ tool: 'item', ...(Number.isFinite(id) ? { id } : {}), empty: !held });
      }
    },
  };
}
