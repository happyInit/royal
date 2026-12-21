// Royal's approval tool: a tiny MCP server (stdio, JSON-RPC lines) that an
// agent conversation is started with (--permission-prompt-tool). When the
// agent needs a person's yes or no, or asks a question, it calls this tool;
// the tool asks Royal's core over a local socket and hands back the answer
// the person gave on Royal's screen. It holds no keys and reads nothing else.
// Answer shape: code.claude.com/docs/en/errors ("Permission prompt tool
// returned an invalid result"): one text block with {"behavior": ...}.
// The front desk (Iris) also gets Royal's board tools here (ROYAL_TOOLS):
// open a board, and read how the boards stand. The core does the work.
import * as net from 'node:net';
import * as readline from 'node:readline';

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

// Royal's board tools, for the front desk only.
const BOARD_TOOLS = [
  {
    name: 'open_board',
    description:
      "Opens a new board (판) in Royal for a request: a session of its own that takes it from Preflop (understand the request and propose a plan) to Showdown, while the person answers each report with buttons. Use it for any request for work, a question to find out included. Returns the board's number and title.",
    inputSchema: {
      type: 'object',
      properties: {
        request: { type: 'string', description: "The person's request in their own words, with only what this conversation knows that the board needs to understand it." },
        title: { type: 'string', description: "A short title for the board's row, under 60 characters. Left out: the request's first line." },
      },
      required: ['request'],
    },
  },
  {
    name: 'boards',
    description: "The live board: each board that is open or ended today, with its stage, importance, what it waits for (the person's answer to a report, an approval, a question) and the first line of its last report.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'board',
    description: 'One board in full: its request, its last reports, the buttons the person pressed and what it waits for.',
    inputSchema: { type: 'object', properties: { id: { type: 'number', description: "The board's number." } }, required: ['id'] },
  },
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
      return reply({ tools: [TOOL, ...BOARD_TOOLS] });
    case 'tools/call': {
      const name = m.params?.name;
      if (name === 'ask') {
        const answer = await ask(m.params?.arguments ?? {});
        return reply({ content: [{ type: 'text', text: JSON.stringify(answer) }] });
      }
      if (!BOARD_TOOLS.some((t) => t.name === name)) return send({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'unknown tool' } });
      const r = (await talk({ call: { name, arguments: m.params?.arguments ?? {} } }, (why) => ({ error: why }))) as { text?: string; error?: string };
      return reply({ content: [{ type: 'text', text: r.error ?? r.text ?? '' }], ...(r.error ? { isError: true } : {}) });
    }
    default:
      return send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'method not found' } });
  }
});
