// Royal's approval tool: a tiny MCP server (stdio, JSON-RPC lines) that an
// agent conversation is started with (--permission-prompt-tool). When the
// agent needs a person's yes or no, or asks a question, it calls this tool;
// the tool asks Royal's core over a local socket and hands back the answer
// the person gave on Royal's screen. It holds no keys and reads nothing else.
// Answer shape: code.claude.com/docs/en/errors ("Permission prompt tool
// returned an invalid result"): one text block with {"behavior": ...}.
// A conversation also gets the Royal tools named in ROYAL_TOOLS: the front
// desk (Iris) its board tools (open a board, read how the boards stand), and
// the boards and Iris the map's two read-only tools (J-108). The core answers
// each call.
import * as net from 'node:net';
import * as readline from 'node:readline';
import { MAP_TOOLS } from '../map/tooldefs';

const SOCKET = process.env.ROYAL_ASK_SOCKET ?? '';
const TOKEN = process.env.ROYAL_ASK_TOKEN ?? '';
const EXTRA = (process.env.ROYAL_TOOLS ?? '').split(',').filter(Boolean);

const send = (msg: unknown): void => {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
};

// Sends one line to the core and waits for its one-line answer (an approval
// waits as long as the person takes). `failed` is the answer when there is none.
function talk(msg: Record<string, unknown>, failed: (why: string) => unknown): Promise<unknown> {
  return new Promise((resolve) => {
    const fail = (why: string): void => resolve(failed(why));
    if (!SOCKET) return fail('Royal is not reachable');
    const s = net.createConnection(SOCKET);
    let buf = '';
    s.on('connect', () => s.write(`${JSON.stringify({ token: TOKEN, ...msg })}\n`));
    s.on('data', (c) => {
      buf += c.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl === -1) return;
      try {
        resolve(JSON.parse(buf.slice(0, nl)));
      } catch {
        fail('Royal gave no answer');
      }
      s.end();
    });
    s.on('error', () => fail('Royal is not reachable'));
    s.on('close', () => fail('Royal closed the question'));
  });
}

const ask = (args: unknown): Promise<unknown> => talk({ request: args }, (why) => ({ behavior: 'deny', message: why }));

const TOOL = {
  name: 'ask',
  description: "Royal's approval prompt: asks the person on Royal's screen whether a tool call may run, and answers questions.",
  inputSchema: {
    type: 'object',
    properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } },
    required: ['tool_name', 'input'],
  },
};

// Royal's own tools, those the conversation was given: the board tools (the
// front desk's), a board's own naming (12-24) and the map's.
const NAME = "One to three key words that say what the work is (such as the service or thing and what is done to it), at most 20 characters, in the person's language, keeping service and tool names as they are. Not a sentence. Royal checks its shape and that no other board on the lists has it, and says why when it refuses one.";
const ROYAL_TOOLS = [
  {
    name: 'open_board',
    description:
      "Opens a new board (판) in Royal for a request: a session of its own that takes it from Preflop (understand the request and propose a plan) to Showdown, while the person answers each report with buttons. Use it for any request for work, a question to find out included. Returns the board's name, its number (for the board tool only) and its title.",
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'string', description: "The person's request in their own words, with only what this conversation knows that the board needs to understand it." },
        name: { type: 'string', description: `The board's name, what the person calls it by. ${NAME}` },
        title: { type: 'string', description: "One line on what the work is, under 60 characters, shown under the name. Left out: the request's first line." },
        material: { type: 'string', description: 'A material Royal holds (m-<number>) that the request goes with: Royal attaches it to the board, marked as written by others. A request from a Slack tag gets its thread without naming it.' },
        handoff: { type: 'number', description: "The number of a side task a board handed on (a [Board] message's hand-off), when the person answered yes to opening a board for it: Royal ties the new board to it and gives it what that board wrote, marked. Only in a turn the person typed." },
      },
      required: ['request', 'name'],
    },
  },
  {
    name: 'decline_handoff',
    description: "Closes a side task a board handed on (a [Board] message's hand-off) when the person says not to open a board for it. Only in a turn the person typed.",
    inputSchema: { type: 'object', properties: { handoff: { type: 'number', description: "The hand-off's number, as the [Board] message gives it." } }, required: ['handoff'] },
  },
  {
    name: 'boards',
    description: "The live board: each board that is open or ended today, by its name, with its stage, importance, what it waits for (the person's answer to a report, an approval, a question) and the first line of its last report.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'board',
    description: 'One board in full: its request, its last reports, the buttons the person pressed and what it waits for.',
    inputSchema: { type: 'object', properties: { id: { type: 'number', description: "The board's number, as the boards tool gives it (never said to the person)." } }, required: ['id'] },
  },
  {
    name: 'rename_board',
    description: 'Gives a board a new name: only when the person asks for it, or to name a board that has no name yet.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'number', description: "The board's number, as the boards tool gives it." }, name: { type: 'string', description: NAME } },
      required: ['id', 'name'],
    },
  },
  {
    name: 'name_board',
    description: "Names this board, once, while it has no name: what Royal and the person call it from then on. Once it has a name only the person renames it, and this refuses.",
    inputSchema: { type: 'object', properties: { name: { type: 'string', description: NAME } }, required: ['name'] },
  },
  {
    name: 'hand_to_iris',
    description:
      "Hands Iris a side task this board found that has grown into work of its own, not this board's: Iris asks the person whether to open a new board for it, and only their answer opens one. This board's card shows it. Three at most may wait for the person's answer. Use it instead of asking the person to open a board.",
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'string', description: "What the new board would do, in the person's language: one paragraph, at most 2000 characters, enough for a board that knows nothing of this one." },
        why: { type: 'string', description: "Why it is not this board's work: one line, at most 200 characters." },
      },
      required: ['request', 'why'],
    },
  },
  {
    name: 'take_over_note',
    description: "The note for the new session that takes this board over, when Royal asks for it in a [Royal] message (the conversation has grown long). Only then. Royal gives the new session the request, the person's words, the last report and the files changed by itself: write only what you know beyond those. In the language of the work.",
    inputSchema: {
      type: 'object',
      properties: {
        decided: { type: 'string', description: 'What was settled and why, and the choices turned down.' },
        checked: { type: 'string', description: 'What was found to be so, each with where it was seen; apart from it, what is only taken to be so.' },
        done: { type: 'string', description: 'What is done and where it stands now, with exact names, paths and numbers.' },
        next: { type: 'string', description: 'What comes next, in order, and what the board waits for.' },
        tried: { type: 'string', description: 'What did not work. Left out: nothing.' },
        careful: { type: 'string', description: 'What the person asked for that holds from here on, what must not be touched, what pictures showed, and what was written down elsewhere under this session.' },
      },
      required: ['decided', 'checked', 'done', 'next'],
    },
  },
  {
    name: 'board_record',
    description: "This board's own record: the request, every word of the person (Raise, Call, Check) and every report, numbered, those of its earlier sessions too. With nothing given, a list of the latest lines; find: those with these words; before: those ahead of a number; n: one line, whole.",
    inputSchema: {
      type: 'object',
      properties: {
        n: { type: 'number', description: 'The number of the line to read whole.' },
        find: { type: 'string', description: 'Words to look for in the lines.' },
        before: { type: 'number', description: 'List the lines ahead of this number.' },
      },
    },
  },
  ...MAP_TOOLS,
].filter((t) => EXTRA.includes(t.name));

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  let m: { id?: number | string; method?: string; params?: Record<string, unknown> };
  try {
    m = JSON.parse(line);
  } catch {
    return;
  }
  if (m.id === undefined) return; // notifications need no answer
  const reply = (result: unknown): void => send({ jsonrpc: '2.0', id: m.id, result });
  switch (m.method) {
    case 'initialize':
      return reply({ protocolVersion: typeof m.params?.protocolVersion === 'string' ? m.params.protocolVersion : '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'royal', version: '0.1.0' } });
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: [TOOL, ...ROYAL_TOOLS] });
    case 'tools/call': {
      const name = m.params?.name;
      if (name === 'ask') {
        const answer = await ask(m.params?.arguments ?? {});
        return reply({ content: [{ type: 'text', text: JSON.stringify(answer) }] });
      }
      if (!ROYAL_TOOLS.some((t) => t.name === name)) return send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'unknown tool' } });
      const r = (await talk({ call: { name, arguments: m.params?.arguments ?? {} } }, (why) => ({ error: why }))) as { text?: string; error?: string };
      return reply({ content: [{ type: 'text', text: r.error ?? r.text ?? '' }], ...(r.error ? { isError: true } : {}) });
    }
    default:
      return send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'method not found' } });
  }
});
