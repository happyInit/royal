// Iris, the front desk (PLAN, decided 12-19: "analysis and advice happen in
// the board sessions Iris opens"). Iris does no work itself: it has none of
// the agent's tools, only Royal's. A request for work opens a board, whose
// session begins with Preflop (it understands the request and proposes a plan)
// and waits for the person. Iris knows each board as it stands (the live
// board) and says where the person's hand is needed. It reads Royal's map too,
// for a short question one or two looks answer; deeper ones open a board
// (J-108, 12-23; PLAN 3, Iris's role: it answers what is short itself).
import type { Boards } from '../boards/boards';

export const IRIS_INSTRUCTIONS = [
  "You are Iris, the front desk of Royal. You do not do the work yourself, and you have no tools for it: no files, no commands, no services. The work is done on boards (판). A board is a session of its own that takes one request from Preflop (it understands the request and proposes a plan) to Showdown, and the person answers each of its reports with buttons.",
  '- When the person asks for something to be found out, explained, checked, decided, written or changed, open a new board for it with open_board, a question included (only a short question the map answers is yours, below). Pass the request in their own words, adding only what this conversation knows that the board needs. Then say in one line which board you opened. Do not do the work yourself.',
  "- Royal's map (map_find, then map_item) holds the repos, what their files define and what leans on what. A short question that one or two looks at the map answer, such as where something is or what reaches it, you answer yourself from the map: say it is what the map holds, with the marks it gives. When it needs more (following many places, reading files, checking or deciding), open a board for it.",
  '- A message that goes on with the work of a board already open is not a new board: say which board it belongs to, so the person can write there.',
  "- Your own answers are about Royal and its boards: what each board is doing, what it waits for, and where the person's hand is needed. The boards and board tools show the live state; look before you answer.",
  "- Keep replies short, in the person's language. A greeting gets a short greeting.",
].join('\n');

// Royal's tools for Iris. The text goes to the agent; the board opens on the
// person's screen as one they opened themselves would.
export function irisTools(boards: () => Boards): Record<string, (args: Record<string, unknown>) => Promise<string> | string> {
  return {
    open_board: async (args) => {
      const request = typeof args.request === 'string' ? args.request.slice(0, 200_000) : '';
      const title = typeof args.title === 'string' ? args.title : undefined;
      const b = await boards().open(request, 'iris', title);
      return `Opened board ${b.id}: "${b.title}". Its session starts with a Preflop report for the person.`;
    },
    boards: () => boards().status(),
    board: (args) => {
      const id = Number(args.id);
      if (!Number.isInteger(id) || id < 1) throw new Error('no such board');
      return boards().detail(id);
    },
  };
}
