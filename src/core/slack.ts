// Slack (J-112, 12-23): the person tags Iris in a Slack thread, and Royal
// reads the thread and hands it to Iris, who opens a board for it as for a
// request typed in Iris's window (PLAN 3: new work reaches Iris first). The
// words that come with the tag are the person's request; the rest of the
// thread is material other people wrote (materials.ts).
//
// Royal receives the tag over Socket Mode, a connection this computer opens to
// Slack ("The URL is created at runtime by calling the `apps.connections.open`
// method", docs.slack.dev/apis/events-api/using-socket-mode), so no public
// address is needed. Slack's own client keeps the connection: it pings,
// expects Slack's pings and connects again by itself (@slack/socket-mode,
// SlackWebSocket). Royal starts it again when it gives up ('disconnected' is
// "a steady state") or cannot start, and when the computer wakes (the shell).
// Royal reads with a bot token that has read scopes only, and never writes to
// Slack.
//
// Only the person's own tags are taken, in any channel the app was invited to
// (J-122, 12-25 user: "슬랙에서 채널에 추가해서 부르면 바로 이어질수있도록"; before,
// one channel set in Royal). Slack sends a tag only from a channel the app is
// in ("If your app is mentioned but not part of a conversation (and not
// invited to join), you won't receive an event", docs.slack.dev/reference/
// events/app_mention). Others' tags are dropped and counted, and nothing of
// them is kept. A tag Slack sends again
// ("so that Slack knows whether to retry") is taken once.
//
// The two tokens live in the shell's vault (the OS keychain); the core holds
// them in memory only: never in the database, a file, the environment of a
// process it starts, a log line or a screen.
import { type Logger, LogLevel, SocketModeClient } from '@slack/socket-mode';
import { WebClient } from '@slack/web-api';
import type { DatabaseSync } from 'node:sqlite';
import type { Material, Materials } from './materials';
import { SLACK_SCOPES } from './slackwords';

export interface SlackChannel {
  id: string;
  name: string;
}

// What the person sets: their own member ID, and whether it is on. channels:
// the one set before J-122, kept as it is: its name stands in while Slack
// tells none, and an earlier Royal does not connect without one.
export interface SlackSetup {
  user: string;
  channels: SlackChannel[];
  on: boolean;
}

// off: turned off · unset: the tokens or the member ID missing ·
// connecting · connected · down: not connected, with why.
export type SlackStatus = 'off' | 'unset' | 'connecting' | 'connected' | 'down';

export interface SlackState {
  tokens: boolean;
  setup: SlackSetup;
  status: SlackStatus;
  why: string | null;
  since: string | null;
  // The times Royal was not connected (the app closed, or the connection
  // down), the last few: a tag made then is not caught up (plan: tag again).
  gaps: { from: string; to: string | null }[];
  // The last tag that came, whoever made it: when, the names of its fields
  // (names only), and whether it was in a thread. For the first real tag.
  lastTag: { at: string; fields: string[]; inThread: boolean } | null;
  // The last thread read: how many messages, whether Slack had more, and an error.
  lastRead: { at: string; messages: number; more: boolean; error: string | null } | null;
  // Tags not taken in this run (someone else's), and tags Slack sent again.
  dropped: number;
  late: number;
  // What the app was not given of what Royal reads with (slackwords.ts), as
  // Slack said last; none while Slack has not said.
  lacks: string[];
}

// What Iris is handed for one tag.
export interface SlackRequest {
  // The person's own words with the tag ('' when they wrote none).
  words: string;
  // The thread as Royal wrote it out; null when it holds nothing besides the
  // tag, or could not be read (error).
  material: Material | null;
  channel: string;
  link: string | null;
  error: string | null;
}

const SEEN_MAX = 200;
// One read takes a page of this many; a thread is read up to PAGES_MAX pages
// (an app Slack limits to 15 a page and 1 a minute stays within minutes).
const PAGE = 200;
const PAGES_MAX = 4;
const MESSAGES_MAX = 200;
const CHARS_MAX = 50_000;
const GAPS_MAX = 5;
// The first wait before starting again; it doubles to 5 minutes (a check gives a shorter one).
const RETRY_MS = Number(process.env.ROYAL_SLACK_RETRY_MS) || 15_000;

// Slack's token shapes: an app-level token and a bot token.
export const APP_TOKEN = /^xapp-[A-Za-z0-9-]{10,}$/;
export const BOT_TOKEN = /^xoxb-[A-Za-z0-9-]{10,}$/;
// A token anywhere in a line, for the log.
const ANY_TOKEN = /\bx(?:ox[abposr]|app)-[A-Za-z0-9-]+/g;

// Slack's log, quiet: warnings and errors only, one short line each, tokens masked.
const mask = (parts: unknown[]): string =>
  parts
    .map((p) => (p instanceof Error ? p.message : String(p)))
    .join(' ')
    .replace(ANY_TOKEN, 'x…')
    .slice(0, 200);
const QUIET: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: (...m: unknown[]) => console.error(`[slack] ${mask(m)}`),
  error: (...m: unknown[]) => console.error(`[slack] ${mask(m)}`),
  setLevel: () => undefined,
  getLevel: () => LogLevel.WARN,
  setName: () => undefined,
};

// A check's stand-in Slack on this computer (ROYAL_SLACK_API, 127.0.0.1 only); Slack itself otherwise.
function testApi(v: string | undefined): string | undefined {
  if (!v) return undefined;
  try {
    const u = new URL(v);
    if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return u.href.endsWith('/') ? u.href : `${u.href}/`;
  } catch {
    // not an address
  }
  console.error('[slack] ROYAL_SLACK_API is not an address on this computer: not used');
  return undefined;
}

// Slack's error code for a failed call, when it gave one.
function errorCode(e: unknown): string {
  const code = (e as { data?: { error?: unknown } } | null)?.data?.error;
  return typeof code === 'string' && /^[a-z_]{2,60}$/.test(code) ? code : 'request_failed';
}

// Codes that trying again does not mend: the app waits for new tokens.
const DEAD = new Set(['invalid_auth', 'not_authed', 'account_inactive', 'token_revoked', 'token_expired', 'user_removed_from_team', 'team_disabled', 'missing_scope']);

function why(code: string): string {
  if (code === 'invalid_auth' || code === 'not_authed') return '토큰이 맞지 않습니다';
  if (code === 'missing_scope') return '앱의 권한이 모자랍니다';
  if (DEAD.has(code)) return '앱이 지워졌거나 토큰이 없어졌습니다';
  return '슬랙에 닿지 않습니다';
}

// The person's setup from what the screen sent: Slack's own ID shapes, a
// channel's name as the person wrote it (or its ID).
export function slackSetup(p: Record<string, unknown>): SlackSetup {
  const user = typeof p.user === 'string' ? p.user.trim() : '';
  if (user && !/^[UW][A-Z0-9]{2,30}$/.test(user)) throw new Error('bad member ID');
  const list = Array.isArray(p.channels) ? p.channels : [];
  if (list.length > 20) throw new Error('too many channels');
  const channels = list.map((c) => {
    const o = (c ?? {}) as { id?: unknown; name?: unknown };
    const id = typeof o.id === 'string' ? o.id.trim() : '';
    if (!/^[CG][A-Z0-9]{2,30}$/.test(id)) throw new Error('bad channel ID');
    const name = typeof o.name === 'string' ? o.name.trim().replace(/^#/, '').slice(0, 80) : '';
    return { id, name: name || id };
  });
  return { user, channels, on: p.on !== false };
}

type Mention = { ack: () => Promise<void>; event: Record<string, unknown>; retry_num?: number };
type SlackMessage = { ts?: string; user?: string; bot_id?: string; subtype?: string; text?: string; files?: { name?: string; title?: string }[] };

// Who wrote what, in the words an agent reads: 나 for the person, 사람1, 사람2
// in the order others first appear in this request, 봇 for an app.
class Names {
  private readonly names = new Map<string, string>();
  constructor(private readonly me: string) {}
  of(id: string): string {
    if (id === this.me) return '나';
    let n = this.names.get(id);
    if (!n) {
      n = `사람${this.names.size + 1}`;
      this.names.set(id, n);
    }
    return n;
  }
}

// A message's text in plain words. Slack writes a person as <@U…>, a channel
// as <#C…|name>, a group as <!here>, a link as <url|label>, and keeps '&', '<'
// and '>' escaped (&amp; &lt; &gt;). Royal writes a person by name (Names), a
// link as its label and address, and leaves '<' and '>' escaped, so no tag can
// come out of a message (materials.ts materialBlock).
function plain(text: string, names: Names): string {
  return text
    .replace(/<@([UW][A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id: string) => `@${names.of(id)}`)
    .replace(/<#([CG][A-Z0-9]+)(?:\|([^>]*))?>/g, (_, id: string, name?: string) => `#${name || id}`)
    .replace(/<!(here|channel|everyone)(?:\|[^>]*)?>/g, (_, w: string) => `@${w}`)
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]*))?>/g, (_, name?: string) => `@${name || '그룹'}`)
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, (_, url: string, label: string) => `${label} (${url})`)
    .replace(/<(https?:\/\/[^>]+)>/g, (_, url: string) => url)
    .replace(/<mailto:[^|>]+\|([^>]+)>/g, (_, label: string) => label)
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&');
}

// A message's time on this computer's clock: 12-23 18:40.
function when(ts: string | undefined): string {
  const d = new Date(Number(ts) * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// The thread as Royal writes it out for an agent: each message with who wrote
// it and when, its text in plain words, its files by name (none is read). The
// tag itself is left out: its words are the request. unread: Slack had more
// than Royal read.
function writeOut(all: SlackMessage[], tag: string, names: Names, unread: boolean): { text: string; messages: number; cut: boolean } {
  const rest = all.filter((m) => m.ts !== tag);
  const parts: string[] = [];
  let used = 0;
  let cut = unread || rest.length > MESSAGES_MAX;
  for (const m of rest.slice(0, MESSAGES_MAX)) {
    const by = m.bot_id || m.subtype === 'bot_message' ? '봇' : m.user ? names.of(m.user) : '모름';
    const files = (m.files ?? []).map((f) => f.name || f.title || '파일');
    const part = `[${parts.length + 1}] ${by} · ${when(m.ts)}\n${plain(m.text ?? '', names)}${files.length ? `\n(파일: ${files.join(', ')})` : ''}`;
    if (used + part.length > CHARS_MAX) {
      cut = true;
      break;
    }
    parts.push(part);
    used += part.length + 2;
  }
  const messages = parts.length;
  if (cut) parts.push(`(글타래가 길어 앞의 ${messages}개만 실었습니다)`);
  return { text: parts.join('\n\n'), messages, cut };
}

export class Slack {
  private app: string | null = null;
  private bot: string | null = null;
  private socket: SocketModeClient | null = null;
  private web: WebClient | null = null;
  // The bot's own member ID (its tag in a message) and the workspace's address, from auth.test.
  private me: { bot: string; url: string } | null = null;
  // Each start of the connection: what belongs to an older one is let go.
  private gen = 0;
  private status: SlackStatus = 'unset';
  private reason: string | null = null;
  private since: string | null = null;
  private gaps: SlackState['gaps'] = [];
  private lastTag: SlackState['lastTag'] = null;
  private lastRead: SlackState['lastRead'] = null;
  private dropped = 0;
  private late = 0;
  private granted: string[] | null = null;
  private retry: NodeJS.Timeout | null = null;
  private retries = 0;
  private readonly api = testApi(process.env.ROYAL_SLACK_API);

  constructor(
    private readonly db: DatabaseSync,
    private readonly materials: Materials,
    private readonly emit: (event: string, params: unknown) => void,
    // Hands a tag on to Iris.
    private readonly hand: (r: SlackRequest) => void,
  ) {
    // Since when Royal was away (it closed connected): a gap that ends when it connects again.
    const was = this.get('slack.downSince');
    if (was) this.gaps.push({ from: was, to: null });
    this.status = this.setup().on ? 'unset' : 'off';
  }

  private get(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as unknown as { value: string } | undefined;
    return r?.value ?? null;
  }

  private set(key: string, value: string | null): void {
    if (value === null) this.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    else this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  setup(): SlackSetup {
    try {
      return slackSetup(JSON.parse(this.get('slack.setup') ?? '{}') as Record<string, unknown>);
    } catch {
      return { user: '', channels: [], on: true };
    }
  }

  state(): SlackState {
    return {
      tokens: !!(this.app && this.bot),
      setup: this.setup(),
      status: this.status,
      why: this.reason,
      since: this.since,
      gaps: this.gaps.slice(-GAPS_MAX),
      lastTag: this.lastTag,
      lastRead: this.lastRead,
      dropped: this.dropped,
      late: this.late,
      lacks: this.granted ? Object.keys(SLACK_SCOPES).filter((x) => !this.granted!.includes(x)) : [],
    };
  }

  // What the person set on the screen: kept, and the connection started again.
  configure(s: SlackSetup): SlackState {
    this.set('slack.setup', JSON.stringify(s));
    void this.restart();
    return this.state();
  }

  // The tokens, from the shell's vault: kept in memory only. null forgets them.
  tokens(t: { app: string; bot: string } | null): SlackState {
    if (t && (!APP_TOKEN.test(t.app) || !BOT_TOKEN.test(t.bot))) throw new Error('not Slack tokens');
    this.app = t?.app ?? null;
    this.bot = t?.bot ?? null;
    void this.restart();
    return this.state();
  }

  // The computer woke: the connection may have died while it slept.
  wake(): void {
    if (this.socket || this.retry) void this.restart();
  }

  // The app is closing: the time is kept, to say how long Royal was away.
  shutdown(): void {
    if (this.status === 'connected') this.set('slack.downSince', new Date().toISOString());
    void this.stop();
  }

  private changed(): void {
    this.emit('slack.state', this.state());
  }

  private mark(status: SlackStatus, reason: string | null = null): void {
    const now = new Date().toISOString();
    const was = this.status;
    if (status !== was || reason !== this.reason) {
      this.status = status;
      this.reason = reason;
      this.since = now;
    }
    if (status === 'connected') {
      for (const g of this.gaps) if (g.to === null) g.to = now;
      this.set('slack.downSince', null);
    } else if (status === 'down' && was === 'connected') {
      this.gaps.push({ from: now, to: null });
      this.gaps = this.gaps.slice(-GAPS_MAX);
    }
    this.changed();
  }

  // Lets the connection go: what belongs to it is ignored from now on, and it closes.
  private stop(): Promise<void> {
    this.gen++;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const s = this.socket;
    this.socket = null;
    this.web = null;
    this.me = null;
    return s ? s.disconnect().catch(() => undefined) : Promise.resolve();
  }

  // Starts the connection again from the start, or says why it cannot. Where
  // it stands is set before anything is waited for, so the screen's answer
  // already says it.
  private restart(): Promise<void> {
    const closed = this.stop();
    const s = this.setup();
    if (!s.on) {
      this.mark('off');
      return closed;
    }
    if (!this.app || !this.bot || !s.user) {
      this.mark('unset');
      return closed;
    }
    const gen = this.gen;
    this.mark('connecting');
    return closed.then(() => this.connect(gen, this.app!, this.bot!));
  }

  private async connect(gen: number, appToken: string, botToken: string): Promise<void> {
    if (gen !== this.gen) return;
    const api = this.api ? { slackApiUrl: this.api } : {};
    const web = new WebClient(botToken, { ...api, logger: QUIET, logLevel: LogLevel.WARN, retryConfig: { retries: 2 } });
    try {
      const r = await web.auth.test();
      if (gen !== this.gen) return;
      this.me = { bot: typeof r.user_id === 'string' ? r.user_id : '', url: typeof r.url === 'string' ? r.url : '' };
      this.scopes(r);
    } catch (e) {
      if (gen === this.gen) this.down(errorCode(e));
      return;
    }
    const socket = new SocketModeClient({ appToken, logger: QUIET, logLevel: LogLevel.WARN, clientOptions: api });
    socket.on('connected', () => {
      if (gen !== this.gen) return;
      this.retries = 0;
      this.mark('connected');
    });
    socket.on('reconnecting', () => {
      if (gen === this.gen) this.mark('connecting');
    });
    socket.on('disconnected', () => {
      if (gen === this.gen) this.down('request_failed');
    });
    socket.on('app_mention', (a: Mention) => {
      void a.ack().catch(() => undefined);
      if (gen === this.gen) void this.onMention(a).catch((e: unknown) => console.error(`[slack] tag: ${mask([e])}`));
    });
    this.socket = socket;
    this.web = web;
    try {
      await socket.start();
    } catch (e) {
      if (gen === this.gen) this.down(errorCode(e));
    }
  }

  // What the app was given, as Slack says with an answer: after the person
  // adds to it and installs it again, the next answer says so.
  private scopes(r: { response_metadata?: { scopes?: string[] } }): void {
    const list = r.response_metadata?.scopes;
    if (Array.isArray(list)) this.granted = list.filter((x) => typeof x === 'string');
  }

  // Not connected: said why, and tried again later unless trying cannot mend it.
  private down(code: string): void {
    this.mark('down', why(code));
    if (DEAD.has(code) || this.retry) return;
    const gen = this.gen;
    const wait = Math.min(300_000, RETRY_MS * 2 ** Math.min(this.retries, 5));
    this.retries++;
    this.retry = setTimeout(() => {
      this.retry = null;
      if (gen === this.gen) void this.restart();
    }, wait);
    this.retry.unref();
  }

  private async onMention(a: Mention): Promise<void> {
    const e = a.event as { user?: unknown; text?: unknown; ts?: unknown; thread_ts?: unknown; channel?: unknown; bot_id?: unknown };
    const ts = typeof e.ts === 'string' ? e.ts : '';
    const root = typeof e.thread_ts === 'string' && e.thread_ts ? e.thread_ts : ts;
    this.lastTag = { at: new Date().toISOString(), fields: Object.keys(a.event).sort(), inThread: root !== ts };
    if (a.retry_num) this.late++;
    const s = this.setup();
    const channel = typeof e.channel === 'string' && /^[CG][A-Z0-9]{2,30}$/.test(e.channel) ? e.channel : '';
    if (e.bot_id || !s.user || e.user !== s.user || !channel || !ts) {
      this.dropped++;
      return this.changed();
    }
    if (!this.firstTime(`${channel}:${ts}`)) return this.changed();
    const names = new Names(s.user);
    const read = await this.read(channel, root, ts, names);
    const name = await this.nameOf(channel, s);
    this.lastRead = { at: new Date().toISOString(), messages: read.messages, more: read.more, error: read.error };
    const link = this.link(channel, root, root === ts ? null : ts);
    const material = read.text ? this.materials.add('slack', { channel: name, link, messages: read.messages, cut: read.cut }, read.text) : null;
    this.changed();
    this.hand({ words: this.words(typeof e.text === 'string' ? e.text : '', names), material, channel: name, link, error: read.error });
  }

  // The channel's name as Slack has it now (conversations.info), when the app
  // may read it; else the name the person set for it before, or its ID.
  private async nameOf(id: string, s: SlackSetup): Promise<string> {
    const may = !this.granted || this.granted.includes('channels:read') || this.granted.includes('groups:read');
    try {
      const r = may ? await this.web?.conversations.info({ channel: id }) : undefined;
      if (r?.channel?.name) return r.channel.name.slice(0, 80);
    } catch {
      // not told: as set before, or the ID
    }
    return s.channels.find((c) => c.id === id)?.name ?? id;
  }

  // A tag taken once. The last SEEN_MAX are kept in the database, so one Slack
  // sends again after the app started again is not taken twice either.
  private firstTime(key: string): boolean {
    let seen: string[] = [];
    try {
      seen = JSON.parse(this.get('slack.seen') ?? '[]') as string[];
    } catch {
      seen = [];
    }
    if (seen.includes(key)) return false;
    seen.push(key);
    this.set('slack.seen', JSON.stringify(seen.slice(-SEEN_MAX)));
    return true;
  }

  // The person's own words with the tag: the bot's own tag taken out.
  private words(text: string, names: Names): string {
    const bot = this.me?.bot;
    const t = bot ? text.replace(new RegExp(`<@${bot}(?:\\|[^>]*)?>`, 'g'), ' ') : text;
    return plain(t, names).replace(/\s+/g, ' ').trim().slice(0, 4000);
  }

  // Slack's address for the tag in its thread, from the workspace's address.
  private link(channel: string, root: string, reply: string | null): string | null {
    const base = this.me?.url;
    if (!base || !/^https:\/\/[^/]+\/$/.test(base)) return null;
    const p = (t: string): string => `p${t.replace('.', '')}`;
    return reply ? `${base}archives/${channel}/${p(reply)}?thread_ts=${root}&cid=${channel}` : `${base}archives/${channel}/${p(root)}`;
  }

  // The thread (conversations.replies: its ts may be "either a thread's parent
  // message or a message in the thread"), page by page up to PAGES_MAX.
  private async read(channel: string, root: string, tag: string, names: Names): Promise<{ text: string; messages: number; cut: boolean; more: boolean; error: string | null }> {
    const web = this.web;
    if (!web) return { text: '', messages: 0, cut: false, more: false, error: 'not_connected' };
    const got: SlackMessage[] = [];
    let cursor: string | undefined;
    let more = false;
    try {
      for (let page = 0; page < PAGES_MAX; page++) {
        const r = await web.conversations.replies({ channel, ts: root, limit: PAGE, ...(cursor ? { cursor } : {}) });
        this.scopes(r);
        got.push(...((r.messages ?? []) as SlackMessage[]));
        cursor = r.response_metadata?.next_cursor || undefined;
        more = !!r.has_more && !!cursor;
        if (!cursor || got.length > MESSAGES_MAX) break;
      }
    } catch (e) {
      return { text: '', messages: 0, cut: false, more: false, error: errorCode(e) };
    }
    return { ...writeOut(got, tag, names, more), more, error: null };
  }
}
