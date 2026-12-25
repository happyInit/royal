// A stand-in Slack for the Slack check (J-112): on 127.0.0.1 only. It answers
// the Web API methods Royal calls (auth.test, apps.connections.open,
// conversations.replies, conversations.info) and speaks Socket Mode on a WebSocket of its own:
// hello, events_api envelopes, the app's acks, pings both ways, disconnect.
// Nothing goes over the network, and the tokens it takes are made up.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

// A frame from this server: never masked.
function frame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

// The client's frames, masked; whole ones only (the client's lines are short).
function* frames(conn) {
  while (conn.buf.length >= 2) {
    const opcode = conn.buf[0] & 0x0f;
    const masked = conn.buf[1] & 0x80;
    let len = conn.buf[1] & 0x7f;
    let off = 2;
    if (len === 126) {
      if (conn.buf.length < 4) return;
      len = conn.buf.readUInt16BE(2);
      off = 4;
    } else if (len === 127) {
      if (conn.buf.length < 10) return;
      len = Number(conn.buf.readBigUInt64BE(2));
      off = 10;
    }
    const keyAt = off;
    if (masked) off += 4;
    if (conn.buf.length < off + len) return;
    let payload = conn.buf.subarray(off, off + len);
    if (masked) {
      const key = conn.buf.subarray(keyAt, keyAt + 4);
      payload = Buffer.from(payload.map((b, i) => b ^ key[i % 4]));
    }
    conn.buf = conn.buf.subarray(off + len);
    yield { opcode, payload };
  }
}

export function fakeSlack({ appToken, botToken, botUser = 'UBOT', url = 'https://example.slack.invalid/', onConnection = () => undefined }) {
  const s = {
    // Each Web API call: its method, which token came (app, bot, other) and its arguments.
    calls: [],
    // The envelope ids the app acknowledged.
    acks: [],
    // Each WebSocket the app opened, and the pongs it gave to this server's pings.
    conns: [],
    pongs: 0,
    pingsFromApp: 0,
    threads: [],
    // conversations.replies: messages a page (null: as the app asks), or an error to answer.
    pageMax: null,
    repliesError: null,
    // What the app was given, told with each answer as Slack does
    // (x-oauth-scopes); and the channels by ID ({ name, is_private }), one not
    // listed being public with no name told.
    scopes: ['app_mentions:read', 'channels:history', 'groups:history', 'channels:read', 'groups:read'],
    channels: {},
    port: 0,
  };
  let envelopes = 0;
  const live = () => s.conns.filter((c) => c.open);

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const method = (/^\/api\/([a-z.]+)/i.exec(req.url ?? '') ?? [])[1] ?? '';
      let params = {};
      try {
        params = (req.headers['content-type'] ?? '').includes('json') ? JSON.parse(body || '{}') : Object.fromEntries(new URLSearchParams(body));
      } catch {
        params = {};
      }
      const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? params.token ?? '';
      const who = auth === appToken ? 'app' : auth === botToken ? 'bot' : auth ? 'other' : 'none';
      const { token: _t, ...args } = params;
      s.calls.push({ method, who, args });
      const answer = (o) => {
        res.writeHead(200, { 'content-type': 'application/json', ...(who === 'bot' ? { 'x-oauth-scopes': s.scopes.join(',') } : {}) });
        res.end(JSON.stringify(o));
      };
      if (method === 'auth.test') return answer(who === 'bot' ? { ok: true, url, team: 'Example', user: 'iris', team_id: 'T0', user_id: botUser, bot_id: 'B0' } : { ok: false, error: 'invalid_auth' });
      if (method === 'apps.connections.open') return answer(who === 'app' ? { ok: true, url: `ws://127.0.0.1:${s.port}/link/?ticket=${s.conns.length + 1}` } : { ok: false, error: 'invalid_auth' });
      if (method === 'conversations.replies') {
        if (who !== 'bot') return answer({ ok: false, error: 'invalid_auth' });
        if (s.repliesError) return answer({ ok: false, error: s.repliesError });
        const need = s.channels[args.channel]?.is_private ? 'groups:history' : 'channels:history';
        if (!s.scopes.includes(need)) return answer({ ok: false, error: 'missing_scope', needed: need, provided: s.scopes.join(',') });
        // ts: "either a thread's parent message or a message in the thread".
        const t = s.threads.find((x) => x.channel === args.channel && x.messages.some((m) => m.ts === args.ts));
        if (!t) return answer({ ok: false, error: 'thread_not_found' });
        const per = Math.min(Number(args.limit) || 1000, s.pageMax ?? 1000);
        const from = Number(args.cursor || 0);
        const page = t.messages.slice(from, from + per);
        const next = from + per < t.messages.length ? String(from + per) : '';
        return answer({ ok: true, messages: page, has_more: !!next, response_metadata: { next_cursor: next } });
      }
      if (method === 'conversations.info') {
        if (who !== 'bot') return answer({ ok: false, error: 'invalid_auth' });
        const c = s.channels[args.channel];
        if (!c) return answer({ ok: false, error: 'channel_not_found' });
        const need = c.is_private ? 'groups:read' : 'channels:read';
        if (!s.scopes.includes(need)) return answer({ ok: false, error: 'missing_scope', needed: need, provided: s.scopes.join(',') });
        return answer({ ok: true, channel: { id: args.channel, name: c.name, is_private: !!c.is_private } });
      }
      return answer({ ok: false, error: 'unknown_method' });
    });
  });

  server.on('upgrade', (req, socket) => {
    if (!(req.url ?? '').startsWith('/link')) return socket.destroy();
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}${GUID}`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const conn = {
      socket,
      buf: Buffer.alloc(0),
      open: true,
      send: (o) => conn.open && socket.write(frame(1, Buffer.from(JSON.stringify(o)))),
    };
    s.conns.push(conn);
    // Slack pings; the app's client counts on it (serverPingTimeout).
    const pinger = setInterval(() => conn.open && socket.write(frame(9, Buffer.from('ping'))), 2000);
    const end = () => {
      conn.open = false;
      clearInterval(pinger);
    };
    socket.on('data', (d) => {
      conn.buf = Buffer.concat([conn.buf, d]);
      for (const f of frames(conn)) {
        if (f.opcode === 1) {
          try {
            const m = JSON.parse(f.payload.toString('utf8'));
            if (m.envelope_id) s.acks.push(m.envelope_id);
          } catch {
            // not a line of the protocol
          }
        } else if (f.opcode === 9) {
          s.pingsFromApp++;
          socket.write(frame(10, f.payload));
        } else if (f.opcode === 10) s.pongs++;
        else if (f.opcode === 8) {
          if (conn.open) socket.write(frame(8, Buffer.alloc(0)));
          end();
          socket.end();
        }
      }
    });
    socket.on('close', end);
    socket.on('error', end);
    conn.send({ type: 'hello', num_connections: live().length, debug_info: { host: 'fake', build_number: 1, approximate_connection_time: 3600 }, connection_info: { app_id: 'A0' } });
    onConnection(s.conns.length);
  });

  return {
    s,
    start: () =>
      new Promise((resolve) =>
        server.listen(0, '127.0.0.1', () => {
          s.port = server.address().port;
          resolve(`http://127.0.0.1:${s.port}/api/`);
        }),
      ),
    // A thread the app can read.
    thread: (channel, messages) => s.threads.push({ channel, messages }),
    // An app_mention on the newest open connection (retry: sent again); its envelope id.
    mention: (event, { retry = 0 } = {}) => {
      const c = live().at(-1);
      if (!c) throw new Error('the app has no connection');
      const id = `env-${++envelopes}`;
      c.send({
        envelope_id: id,
        type: 'events_api',
        accepts_response_payload: false,
        retry_attempt: retry,
        retry_reason: retry ? 'timeout' : '',
        payload: { token: 'x', team_id: 'T0', api_app_id: 'A0', type: 'event_callback', event_id: `Ev${envelopes}`, event_time: Math.floor(Date.now() / 1000), event: { type: 'app_mention', event_ts: event.ts, ...event } },
      });
      return id;
    },
    // Slack's own disconnect (refresh_requested: the app opens a new one first); the old one closes after a second.
    disconnect: (reason) => {
      for (const c of live()) {
        c.send({ type: 'disconnect', reason, debug_info: { host: 'fake' } });
        setTimeout(() => c.socket.destroy(), 1000).unref();
      }
    },
    // The connection gone without a word (the network dropped).
    cut: () => {
      for (const c of live()) c.socket.destroy();
    },
    live,
    close: () => {
      for (const c of s.conns) c.socket.destroy();
      server.close();
    },
  };
}
