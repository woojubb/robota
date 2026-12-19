/**
 * Everything the service remembers, and every rule that has to hold at the moment it is written: caps,
 * daily counters, sign-in code attempts and the state of a turn. It is written against a small SQL port
 * and is synchronous, so inside a Durable Object each method is one uninterrupted step and under test it
 * runs on `node:sqlite`. Secrets never reach it: the callers hand over digests, never codes or tokens.
 */
import {
  LIMITS,
  type TAccent,
  type TErrorCode,
  type TLocale,
  type TTurnStep,
} from '../shared/contract';
import { estimateTokens } from './tokens';
import { codePoints } from './text';

export type TSqlValue = string | number | null;
export type TRow = Record<string, TSqlValue>;

export interface ISql {
  all(sql: string, ...params: TSqlValue[]): TRow[];
  run(sql: string, ...params: TSqlValue[]): void;
  /** Everything inside commits together; a throw undoes it all. */
  transaction<T>(fn: () => T): T;
}

/**
 * 5: a deleted agent is remembered for reports, takedowns of owners outlive accounts, reports and
 * refunds are counted per network; 4: counts per network and per address digest, reports, incidents, time zones and cut marks; 3: a code
 * belongs to its request; 2: turns say whether their run was submitted, and owners can be suspended.
 */
export const SCHEMA_VERSION = 6;
const DAY_MS = 86_400_000;
export const CODE_LIFETIME_MS = 10 * 60_000;
export const CODE_RESEND_MS = 60_000;
/** Per address and requesting network. */
export const CODES_PER_DAY = 5;
export const CODES_PER_ADDRESS_DAY = 20;
/** The row of a counter that holds an address's total over all networks. */
const EVERY_NETWORK = '*';
export const CODE_TRIES = 5;
export const SESSION_LIFETIME_MS = 30 * DAY_MS;
export const OWNER_NOTICES_PER_DAY = 20;
/** What one network may ask the whole service in a day, whichever agents. */
export const NETWORK_MESSAGES_PER_DAY = 120;
/** Searches an answer may make before the model is told to answer with what it has. */
export const SEARCHES_PER_TURN = 6;
export const REPORT_RETENTION_MS = 365 * 86_400_000;
/** A report is taken for an agent that was published this recently. */
export const REPORT_WINDOW_MS = 30 * 86_400_000;
export const FAILURES_IN_ROW = 10;
export const REPORTS_PAGE = 50;
/** What one network may report: of one agent, and of all agents, in a day. */
export const REPORTS_PER_NETWORK_AGENT_DAY = 3;
export const REPORTS_PER_NETWORK_DAY = 20;
/** What a network may be given back for one agent in a day. */
export const REFUNDS_PER_NETWORK_AGENT_DAY = 5;
/** Codes one network may ask for over all addresses, and tries at an agent (the owner's own, in a day). */
export const CODES_PER_NETWORK_DAY = 40;
/** How many agents an owner may make in a day, counted under the digest of the address. */
export const AGENTS_PER_OWNER_DAY = 20;
/** What the platform's day is worth, and the shares of it one network and one owner may use. */
export const DEFAULT_DAILY_UNITS = 1_200_000;
export const NETWORK_UNIT_SHARE = 0.15;
export const OWNER_UNIT_SHARE = 0.4;
/**
 * How far turns that were let in together may take a share past its end, as a part of the day. Wide enough
 * for a class that asks at once, and what bounds them when none of them means to stop.
 */
export const OVERRUN_UNIT_SHARE = 0.15;
/** What a turn reserves when it begins: the most, and what a reply and a search are taken to cost. */
export const RESERVE_CAP_UNITS = 8_000;
const RESERVE_SEARCH_UNITS = 3_000;
const RESERVE_REPLY_UNITS = 1_000;
export const TRYOUTS_PER_NETWORK_DAY = 200;
/** How long a deleted agent's address, name, greeting and owner are kept for reports. */
export const GONE_AGENT_MS = 30 * 86_400_000;
const WHOLE_NETWORK = '*net';
export const REPORTS_PER_DAY = 10;
export const HISTORY_TURNS = 20;
export const RETENTION_MS = LIMITS.conversationDays * DAY_MS;
/** A turn nobody has touched this long is given up on, so a vanished visitor cannot wedge a conversation. */
export const STALE_TURN_MS = 15 * 60_000;
const COUNTER_RETENTION_DAYS = 7;
/** Counts kept per network or per address digest: only as long as the day they count. */
const CODE_COUNTER_RETENTION_DAYS = 2;
export const PAGE_SIZE = 20;
const OPENING_CHARS = 80;

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, suspended INTEGER NOT NULL DEFAULT 0, key TEXT)',
  'CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)',
  'CREATE TABLE IF NOT EXISTS codes (request TEXT PRIMARY KEY, email TEXT NOT NULL, net TEXT NOT NULL, hash TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL, spent INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS codes_address ON codes (email, net)',
  'CREATE TABLE IF NOT EXISTS code_days (address TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (address, net, day))',
  "CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, purpose TEXT NOT NULL, greeting TEXT NOT NULL, starters TEXT NOT NULL, locale TEXT NOT NULL, accent TEXT NOT NULL, takes_messages INTEGER NOT NULL, published INTEGER NOT NULL, suspended INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, time_zone TEXT NOT NULL DEFAULT 'UTC', published_at INTEGER, zone_chosen INTEGER NOT NULL DEFAULT 0)",
  'CREATE INDEX IF NOT EXISTS agents_owner ON agents (owner_id)',
  'CREATE TABLE IF NOT EXISTS knowledge (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, chars INTEGER NOT NULL, source_url TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, cut INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS knowledge_agent ON knowledge (agent_id, created_at)',
  'CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, tryout INTEGER NOT NULL, opening TEXT NOT NULL, messages INTEGER NOT NULL, created_at INTEGER NOT NULL, last_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS conversations_agent ON conversations (agent_id, last_at)',
  'CREATE INDEX IF NOT EXISTS conversations_last ON conversations (last_at)',
  'CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, agent_id TEXT NOT NULL, status TEXT NOT NULL, text TEXT NOT NULL, reply TEXT, error TEXT, steps TEXT NOT NULL, draft TEXT, decision TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, submitted INTEGER NOT NULL DEFAULT 1, net TEXT, cut INTEGER NOT NULL DEFAULT 0, units INTEGER, settled INTEGER NOT NULL DEFAULT 0, held INTEGER NOT NULL DEFAULT 0, handed TEXT, tried_at INTEGER NOT NULL DEFAULT 0, outcome_action TEXT, outcome_enough INTEGER NOT NULL DEFAULT 0)',
  'CREATE INDEX IF NOT EXISTS turns_conversation ON turns (conversation_id, created_at)',
  'CREATE TABLE IF NOT EXISTS left_messages (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL, note TEXT NOT NULL, read INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE (turn_id, tool_call_id))',
  'CREATE INDEX IF NOT EXISTS left_messages_agent ON left_messages (agent_id, created_at)',
  'CREATE TABLE IF NOT EXISTS owner_daily (owner_id TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL, PRIMARY KEY (owner_id, day))',
  'CREATE TABLE IF NOT EXISTS visitor_daily (agent_id TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL, PRIMARY KEY (agent_id, net, day))',
  'CREATE TABLE IF NOT EXISTS net_daily (net TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL, PRIMARY KEY (net, day))',
  'CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, slug TEXT NOT NULL, agent_name TEXT NOT NULL, greeting TEXT NOT NULL, owner_id TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT NOT NULL, created_at INTEGER NOT NULL, net TEXT)',
  'CREATE INDEX IF NOT EXISTS reports_created ON reports (created_at)',
  'CREATE TABLE IF NOT EXISTS gone_agents (slug TEXT PRIMARY KEY, agent_id TEXT NOT NULL, name TEXT NOT NULL, greeting TEXT NOT NULL, owner_id TEXT NOT NULL, owner_key TEXT NOT NULL, last_public_at INTEGER, deleted_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS owner_holds (key TEXT PRIMARY KEY, owner_id TEXT NOT NULL, since INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS report_days (net TEXT NOT NULL, agent_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (net, agent_id, day))',
  'CREATE TABLE IF NOT EXISTS refund_days (agent_id TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (agent_id, net, day))',
  'CREATE TABLE IF NOT EXISTS agent_days (owner TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (owner, day))',
  'CREATE TABLE IF NOT EXISTS unit_days (key TEXT NOT NULL, day TEXT NOT NULL, units INTEGER NOT NULL, PRIMARY KEY (key, day))',
  'CREATE TABLE IF NOT EXISTS tryout_net_daily (net TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL, PRIMARY KEY (net, day))',
  'CREATE TABLE IF NOT EXISTS incidents (cause TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (cause, day))',
  'CREATE TABLE IF NOT EXISTS daily (agent_id TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL DEFAULT 0, notices INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (agent_id, day))',
];

export const TABLES = [
  'users',
  'sessions',
  'codes',
  'code_days',
  'agents',
  'knowledge',
  'conversations',
  'turns',
  'left_messages',
  'daily',
  'owner_daily',
  'visitor_daily',
  'net_daily',
  'reports',
  'incidents',
  'gone_agents',
  'owner_holds',
  'report_days',
  'refund_days',
  'tryout_net_daily',
  'agent_days',
  'unit_days',
] as const;

export function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

// What the store hands out.

export interface IAgentFields {
  name: string;
  purpose: string;
  greeting: string;
  starters: string[];
  locale: TLocale;
  accent: TAccent;
  takesMessages: boolean;
  timeZone: string;
}
export interface IAgentRecord extends IAgentFields {
  id: string;
  ownerId: string;
  ownerEmail: string;
  slug: string;
  published: boolean;
  /** Taken down, itself or through its owner. */
  suspended: boolean;
  /** Whether it is the owner who is taken down. */
  ownerSuspended: boolean;
  /** The owner named the zone; otherwise it is a guess from the language. */
  zoneChosen: boolean;
  publishedAt?: number;
  createdAt: number;
  updatedAt: number;
  messagesToday: number;
  unreadMessages: number;
  knowledgeEntries: number;
}
export interface IKnowledgeRecord {
  id: string;
  title: string;
  text: string;
  chars: number;
  sourceUrl?: string;
  cut: boolean;
  updatedAt: number;
}
export interface ILeftMessageRecord {
  id: string;
  name: string;
  contact: string;
  note: string;
  read: boolean;
  conversationId: string;
  createdAt: number;
}
export interface IConversationRecord {
  id: string;
  opening: string;
  messages: number;
  startedAt: number;
  lastAt: number;
}
export interface IConversationTurnRecord {
  text: string;
  reply?: string;
  cut: boolean;
  steps: TTurnStep[];
  error?: TErrorCode;
  at: number;
}
export interface IReportRecord {
  net?: string;
  id: string;
  agentId: string;
  slug: string;
  agentName: string;
  greeting: string;
  ownerId: string;
  reason: string;
  detail: string;
  createdAt: number;
}
export interface IDraft {
  callId: string;
  name: string;
  contact: string;
  note: string;
}
/** A field of the card with a message for the owner. */
export type TCardField = 'name' | 'contact' | 'note';
export interface IDecision {
  callId: string;
  approve: boolean;
  /** What the visitor corrected on the card before sending it; what it said before is not kept. */
  corrected?: TCardField[];
  name: string;
  contact: string;
  note: string;
}
/** The share of the day that is used up, as admission names it. */
export type TUsedShare = 'visitor_daily_limit' | 'owner_daily_limit';
/** What a turn may still read, or the limit that ends it. The order is what the store keeps. */
export type TReading = 'all' | 'less' | 'nothing' | TUsedShare;
const READINGS: readonly TReading[] = [
  'all',
  'less',
  'nothing',
  'visitor_daily_limit',
  'owner_daily_limit',
];
export type TStoredStep = { key: string; step: TTurnStep; chars?: number };
export type TTurnState = 'working' | 'confirm' | 'done' | 'failed';
export interface ITurnRecord {
  id: string;
  conversationId: string;
  agentId: string;
  status: TTurnState;
  text: string;
  reply?: string;
  error?: TErrorCode;
  steps: TStoredStep[];
  draft?: IDraft;
  decision?: IDecision;
  createdAt: number;
  updatedAt: number;
  tryout: boolean;
  /** Whether the run was ever handed to the platform. */
  submitted: boolean;
  cut: boolean;
  /** The digest of the network that asked, when a visitor did. */
  net?: string;
  agent: {
    timeZone: string;
    published: boolean;
    /** Taken down, itself or through its owner. */
    suspended: boolean;
    name: string;
    purpose: string;
    locale: TLocale;
    takesMessages: boolean;
    ownerEmail: string;
    slug: string;
  };
}

export type TIssueCode = 'ok' | 'too_soon' | 'daily_limit' | 'network_limit' | 'closed';
export type TRedeem = { kind: 'ok'; userId: string } | { kind: 'wrong' } | { kind: 'expired' };
export type THistoryEvent =
  | { kind: 'sent'; name: string; contact: string; note: string; corrected: TCardField[] }
  | { kind: 'declined' };
/** One visitor message of a conversation, what the service recorded of it, and the agent's reply. */
export interface IHistoryEntry {
  text: string;
  reply?: string;
  /** The reply stopped at its length limit. */
  cut?: boolean;
  events: THistoryEvent[];
}
export type TBegin =
  | {
      kind: 'ok';
      conversationId: string;
      history: IHistoryEntry[];
      /** Present when the turn existed already: nothing was counted. */
      existing?: { status: TTurnState; submitted: boolean };
    }
  | {
      kind:
        | 'not_found'
        | 'busy'
        | 'conversation_full'
        | 'agent_daily_limit'
        | 'owner_daily_limit'
        | 'visitor_daily_limit'
        | 'rate_limited'
        | 'invalid';
    };
export type TClaim =
  | { kind: 'claimed'; decision: IDecision; notify: boolean; messageId?: string }
  | { kind: 'taken'; decision: IDecision }
  | { kind: 'not_waiting' };

const text = (row: TRow, key: string): string => String(row[key] ?? '');
const num = (row: TRow, key: string): number => Number(row[key] ?? 0);

/** Brings a database written by an older version up to this one, in place. */
function migrate(sql: ISql, from: number): void {
  if (from < 2) {
    sql.run('ALTER TABLE turns ADD COLUMN submitted INTEGER NOT NULL DEFAULT 1');
    sql.run('ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0');
  }
  if (from < 4) {
    sql.run('ALTER TABLE users ADD COLUMN key TEXT');
    sql.run("ALTER TABLE agents ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC'");
    sql.run("UPDATE agents SET time_zone = 'Asia/Seoul' WHERE locale = 'ko'");
    sql.run('ALTER TABLE agents ADD COLUMN published_at INTEGER');
    sql.run('UPDATE agents SET published_at = updated_at WHERE published = 1');
    sql.run('ALTER TABLE knowledge ADD COLUMN cut INTEGER NOT NULL DEFAULT 0');
    sql.run('ALTER TABLE turns ADD COLUMN net TEXT');
    sql.run('ALTER TABLE turns ADD COLUMN cut INTEGER NOT NULL DEFAULT 0');
    // The allowance counts are short-lived and now kept under a digest of the address.
    sql.run('DROP TABLE IF EXISTS code_days');
  }
  if (from < 3) {
    // Codes were kept per address (1), then per address and network (2); they are short-lived and the
    // allowances only a day long, so both are dropped and made anew, one code to a request.
    for (const table of ['codes', 'code_days', 'guess_days'])
      sql.run(`DROP TABLE IF EXISTS ${table}`);
  }
  if (from < 5) {
    // Agents made before the zone was kept have no zone the owner named.
    sql.run('ALTER TABLE agents ADD COLUMN zone_chosen INTEGER NOT NULL DEFAULT 0');
    // Reports exist since the fourth version; before it the table is made whole below.
    if (from >= 4) sql.run('ALTER TABLE reports ADD COLUMN net TEXT');
  }
  if (from < 6) {
    // What the platform reported for each turn, counted per network and owner for the day.
    sql.run('ALTER TABLE turns ADD COLUMN units INTEGER');
    sql.run('ALTER TABLE turns ADD COLUMN settled INTEGER NOT NULL DEFAULT 0');
    sql.run('ALTER TABLE turns ADD COLUMN held INTEGER NOT NULL DEFAULT 0');
    sql.run('ALTER TABLE turns ADD COLUMN handed TEXT');
    sql.run('ALTER TABLE turns ADD COLUMN tried_at INTEGER NOT NULL DEFAULT 0');
    sql.run('ALTER TABLE turns ADD COLUMN outcome_action TEXT');
    sql.run('ALTER TABLE turns ADD COLUMN outcome_enough INTEGER NOT NULL DEFAULT 0');
  }
}

export function createStore(sql: ISql) {
  sql.run('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const stored = sql.all("SELECT value FROM meta WHERE key = 'schema_version'")[0]?.value;
  if (stored !== undefined && Number(stored) > SCHEMA_VERSION)
    throw new Error(`This store was written by a newer version (schema ${stored})`);
  sql.transaction(() => {
    const hasTables = sql.all("SELECT 1 FROM sqlite_master WHERE name = 'users'").length > 0;
    if (hasTables && Number(stored ?? 1) < SCHEMA_VERSION) migrate(sql, Number(stored ?? 1));
    for (const statement of SCHEMA) sql.run(statement);
    sql.run(
      "INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      String(SCHEMA_VERSION),
    );
  });

  const agentSelect =
    'SELECT a.*, u.email AS owner_email, u.suspended AS owner_suspended, ' +
    'COALESCE((SELECT messages FROM daily d WHERE d.agent_id = a.id AND d.day = ?), 0) AS messages_today, ' +
    '(SELECT COUNT(*) FROM left_messages m WHERE m.agent_id = a.id AND m.read = 0) AS unread, ' +
    '(SELECT COUNT(*) FROM knowledge k WHERE k.agent_id = a.id) AS entries ' +
    'FROM agents a JOIN users u ON u.id = a.owner_id ';

  function agentOf(row: TRow): IAgentRecord {
    return {
      id: text(row, 'id'),
      ownerId: text(row, 'owner_id'),
      ownerEmail: text(row, 'owner_email'),
      slug: text(row, 'slug'),
      name: text(row, 'name'),
      purpose: text(row, 'purpose'),
      greeting: text(row, 'greeting'),
      starters: JSON.parse(text(row, 'starters')) as string[],
      locale: text(row, 'locale') as TLocale,
      accent: text(row, 'accent') as TAccent,
      takesMessages: num(row, 'takes_messages') === 1,
      published: num(row, 'published') === 1,
      suspended: num(row, 'suspended') === 1 || num(row, 'owner_suspended') === 1,
      ownerSuspended: num(row, 'owner_suspended') === 1,
      zoneChosen: num(row, 'zone_chosen') === 1,
      timeZone: text(row, 'time_zone'),
      ...(row.published_at === null || row.published_at === undefined
        ? {}
        : { publishedAt: num(row, 'published_at') }),
      createdAt: num(row, 'created_at'),
      updatedAt: num(row, 'updated_at'),
      messagesToday: num(row, 'messages_today'),
      unreadMessages: num(row, 'unread'),
      knowledgeEntries: num(row, 'entries'),
    };
  }

  function ownedAgent(ownerId: string, agentId: string, now: number): IAgentRecord | undefined {
    const row = sql.all(
      `${agentSelect} WHERE a.id = ? AND a.owner_id = ?`,
      dayOf(now),
      agentId,
      ownerId,
    )[0];
    return row ? agentOf(row) : undefined;
  }

  function knowledgeOf(row: TRow): IKnowledgeRecord {
    return {
      id: text(row, 'id'),
      title: text(row, 'title'),
      text: text(row, 'text'),
      chars: num(row, 'chars'),
      ...(row.source_url ? { sourceUrl: text(row, 'source_url') } : {}),
      cut: num(row, 'cut') === 1,
      updatedAt: num(row, 'updated_at'),
    };
  }

  function bumpDaily(
    agentId: string,
    day: string,
    column: 'messages' | 'notices' | 'reports',
    by = 1,
  ) {
    sql.run(
      `INSERT INTO daily (agent_id, day, ${column}) VALUES (?, ?, ?) ` +
        `ON CONFLICT(agent_id, day) DO UPDATE SET ${column} = MAX(0, ${column} + ?)`,
      agentId,
      day,
      Math.max(0, by),
      by,
    );
  }
  function dailyCount(agentId: string, day: string, column: 'messages' | 'notices' | 'reports') {
    return num(
      sql.all(`SELECT ${column} AS n FROM daily WHERE agent_id = ? AND day = ?`, agentId, day)[0] ??
        {},
      'n',
    );
  }

  function counter(address: string, net: string, day: string) {
    return num(
      sql.all(
        'SELECT count FROM code_days WHERE address = ? AND net = ? AND day = ?',
        address,
        net,
        day,
      )[0] ?? {},
      'count',
    );
  }
  function bump(address: string, net: string, day: string) {
    sql.run(
      'INSERT INTO code_days (address, net, day, count) VALUES (?, ?, ?, 1) ON CONFLICT(address, net, day) DO UPDATE SET count = count + 1',
      address,
      net,
      day,
    );
  }

  function turnsOf(conversationId: string): IConversationTurnRecord[] {
    return sql
      .all(
        'SELECT text, reply, cut, steps, error, created_at FROM turns WHERE conversation_id = ? ORDER BY created_at, id',
        conversationId,
      )
      .map((turn) => ({
        text: text(turn, 'text'),
        ...(turn.reply === null ? {} : { reply: text(turn, 'reply') }),
        cut: num(turn, 'cut') === 1,
        steps: (JSON.parse(text(turn, 'steps')) as TStoredStep[]).map((entry) => entry.step),
        ...(turn.error === null ? {} : { error: text(turn, 'error') as TErrorCode }),
        at: num(turn, 'created_at'),
      }));
  }

  /** What an owner's day is counted under: a digest of the address, which outlives the account. */
  function ownerKeyOf(ownerId: string): string {
    const row = sql.all('SELECT COALESCE(key, id) AS k FROM users WHERE id = ?', ownerId)[0];
    return row ? text(row, 'k') : ownerId;
  }

  /**
   * Gives back the message of a turn the service or its model failed at. For a visitor's network at most a
   * few a day for each agent are given back, so a failing turn is never a way to ask for free.
   */
  function refundTurn(row: TRow, always = false): void {
    // A run that never started used nothing: what was held back for it is let go.
    if (num(row, 'submitted') === 0 && num(row, 'settled') === 0) {
      addUnits(row, -num(row, 'units'), dayOf(num(row, 'created_at')));
      sql.run('UPDATE turns SET units = 0, settled = 1 WHERE id = ?', text(row, 'id'));
    }
    const day = dayOf(num(row, 'created_at'));
    const agentId = text(row, 'agent_id');
    const net = row.net === null || row.net === undefined ? undefined : text(row, 'net');
    const tryout =
      num(
        sql.all('SELECT tryout FROM conversations WHERE id = ?', text(row, 'conversation_id'))[0] ??
          {},
        'tryout',
      ) === 1;
    if (net !== undefined) {
      const given = num(
        sql.all(
          'SELECT count FROM refund_days WHERE agent_id = ? AND net = ? AND day = ?',
          agentId,
          net,
          day,
        )[0] ?? {},
        'count',
      );
      // What cost nothing (a run that never started, a pause, a platform that did not answer) is always
      // given back; only a failure after a model call is bounded.
      if (!always && given >= REFUNDS_PER_NETWORK_AGENT_DAY) return;
      if (!always)
        sql.run(
          'INSERT INTO refund_days (agent_id, net, day, count) VALUES (?, ?, ?, 1) ON CONFLICT(agent_id, net, day) DO UPDATE SET count = count + 1',
          agentId,
          net,
          day,
        );
    }
    bumpDaily(agentId, day, 'messages', -1);
    const owner = sql.all('SELECT owner_id FROM agents WHERE id = ?', agentId)[0];
    if (owner)
      sql.run(
        'UPDATE owner_daily SET messages = MAX(0, messages - 1) WHERE day = ? AND owner_id = ?',
        day,
        ownerKeyOf(text(owner, 'owner_id')),
      );
    if (net !== undefined && !tryout) {
      sql.run(
        'UPDATE visitor_daily SET messages = MAX(0, messages - 1) WHERE agent_id = ? AND net = ? AND day = ?',
        agentId,
        net,
        day,
      );
      sql.run(
        'UPDATE net_daily SET messages = MAX(0, messages - 1) WHERE net = ? AND day = ?',
        net,
        day,
      );
    }
    if (net !== undefined && tryout)
      sql.run(
        'UPDATE tryout_net_daily SET messages = MAX(0, messages - 1) WHERE net = ? AND day = ?',
        net,
        day,
      );
    sql.run(
      'UPDATE conversations SET messages = MAX(0, messages - 1) WHERE id = ?',
      text(row, 'conversation_id'),
    );
  }

  function removeConversation(agentId: string, conversationId: string): boolean {
    const found =
      sql.all('SELECT 1 FROM conversations WHERE id = ? AND agent_id = ?', conversationId, agentId)
        .length > 0;
    if (!found) return false;
    sql.run('DELETE FROM turns WHERE conversation_id = ?', conversationId);
    sql.run('DELETE FROM left_messages WHERE conversation_id = ?', conversationId);
    sql.run('DELETE FROM conversations WHERE id = ?', conversationId);
    return true;
  }

  function removeAgentRows(agentId: string, now: number): void {
    // Its address, name, greeting and owner are kept for a while: a report about it is still taken.
    const gone = sql.all(
      'SELECT a.slug, a.name, a.greeting, a.owner_id, a.published, a.suspended, a.published_at, u.suspended AS owner_suspended FROM agents a JOIN users u ON u.id = a.owner_id WHERE a.id = ?',
      agentId,
    )[0];
    // Only an agent that was ever public can be reported, so only it is remembered.
    if (gone && (gone.published_at !== null || num(gone, 'published') === 1)) {
      const public_ =
        num(gone, 'published') === 1 &&
        num(gone, 'suspended') === 0 &&
        num(gone, 'owner_suspended') === 0;
      sql.run(
        'INSERT OR REPLACE INTO gone_agents (slug, agent_id, name, greeting, owner_id, owner_key, last_public_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        text(gone, 'slug'),
        agentId,
        text(gone, 'name'),
        text(gone, 'greeting'),
        text(gone, 'owner_id'),
        ownerKeyOf(text(gone, 'owner_id')),
        public_ ? now : gone.published_at === null ? null : num(gone, 'published_at'),
        now,
      );
    }
    sql.run('DELETE FROM knowledge WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM turns WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM conversations WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM left_messages WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM daily WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM visitor_daily WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM refund_days WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM agents WHERE id = ?', agentId);
  }

  function turnOf(row: TRow): ITurnRecord {
    return {
      id: text(row, 'id'),
      conversationId: text(row, 'conversation_id'),
      agentId: text(row, 'agent_id'),
      status: text(row, 'status') as TTurnState,
      text: text(row, 'text'),
      ...(row.reply === null ? {} : { reply: text(row, 'reply') }),
      ...(row.error === null ? {} : { error: text(row, 'error') as TErrorCode }),
      steps: JSON.parse(text(row, 'steps')) as TStoredStep[],
      ...(row.draft === null ? {} : { draft: JSON.parse(text(row, 'draft')) as IDraft }),
      ...(row.decision === null
        ? {}
        : { decision: JSON.parse(text(row, 'decision')) as IDecision }),
      createdAt: num(row, 'created_at'),
      updatedAt: num(row, 'updated_at'),
      tryout: num(row, 'tryout') === 1,
      submitted: num(row, 'submitted') === 1,
      cut: num(row, 'cut') === 1,
      ...(row.net === null || row.net === undefined ? {} : { net: text(row, 'net') }),
      agent: {
        timeZone: text(row, 'a_zone'),
        published: num(row, 'a_published') === 1,
        suspended: num(row, 'a_suspended') === 1 || num(row, 'u_suspended') === 1,
        name: text(row, 'a_name'),
        purpose: text(row, 'a_purpose'),
        locale: text(row, 'a_locale') as TLocale,
        takesMessages: num(row, 'a_takes') === 1,
        ownerEmail: text(row, 'a_owner_email'),
        slug: text(row, 'a_slug'),
      },
    };
  }

  /**
   * The latest finished exchanges of a conversation before a turn, oldest first, with what the service
   * recorded of a message for the owner (sent as it was sent, or declined): the agent must know, also
   * when its own answer failed after it.
   */
  function historyOf(conversationId: string, before: number, exceptTurn: string): IHistoryEntry[] {
    const exchanges: IHistoryEntry[] = [];
    for (const turn of sql.all(
      "SELECT text, reply, status, decision, cut FROM turns WHERE conversation_id = ? AND status IN ('done', 'failed') AND created_at <= ? AND id <> ? ORDER BY created_at DESC, id DESC LIMIT ?",
      conversationId,
      before,
      exceptTurn,
      HISTORY_TURNS,
    )) {
      const decided =
        turn.decision === null ? undefined : (JSON.parse(text(turn, 'decision')) as IDecision);
      const events: THistoryEvent[] = decided
        ? [
            decided.approve
              ? {
                  kind: 'sent',
                  name: decided.name,
                  contact: decided.contact,
                  note: decided.note,
                  corrected: decided.corrected ?? [],
                }
              : { kind: 'declined' },
          ]
        : [];
      const reply = turn.status === 'done' && turn.reply !== null ? text(turn, 'reply') : undefined;
      if (reply === undefined && events.length === 0) continue;
      exchanges.push({
        text: text(turn, 'text'),
        ...(reply === undefined ? {} : { reply }),
        ...(reply !== undefined && num(turn, 'cut') === 1 ? { cut: true } : {}),
        events,
      });
    }
    return exchanges.reverse();
  }

  /**
   * Moves what is counted under one name of an owner to another (the id to the digest of the address):
   * the day's messages, the agents made and the units used, adding to what the other already holds.
   */
  function moveOwnerCounts(from: string, to: string): void {
    if (from === to) return;
    sql.run(
      'INSERT INTO owner_daily (owner_id, day, messages) SELECT ?, day, messages FROM owner_daily WHERE owner_id = ? ON CONFLICT(owner_id, day) DO UPDATE SET messages = owner_daily.messages + excluded.messages',
      to,
      from,
    );
    sql.run('DELETE FROM owner_daily WHERE owner_id = ?', from);
    sql.run(
      'INSERT INTO agent_days (owner, day, count) SELECT ?, day, count FROM agent_days WHERE owner = ? ON CONFLICT(owner, day) DO UPDATE SET count = agent_days.count + excluded.count',
      to,
      from,
    );
    sql.run('DELETE FROM agent_days WHERE owner = ?', from);
    sql.run(
      'INSERT INTO unit_days (key, day, units) SELECT ?, day, units FROM unit_days WHERE key = ? ON CONFLICT(key, day) DO UPDATE SET units = unit_days.units + excluded.units',
      `o:${to}`,
      `o:${from}`,
    );
    sql.run('DELETE FROM unit_days WHERE key = ?', `o:${from}`);
    // What is kept for reports names the owner by the same key, so a takedown by id still finds them.
    sql.run('UPDATE gone_agents SET owner_key = ? WHERE owner_key = ?', to, from);
  }

  /**
   * Takes an owner down, or lifts it. The hold is kept under the digest of the address, so it outlives
   * the account: whoever signs up with the address again is taken down at once.
   */
  function holdOwner(ownerId: string, suspended: boolean, now: number, digest?: string): boolean {
    const user = sql.all('SELECT key FROM users WHERE id = ?', ownerId)[0];
    // An owner who has not signed in since digests were kept gets theirs now, so the hold outlives the account.
    if (user && user.key === null && digest !== undefined) {
      sql.run('UPDATE users SET key = ? WHERE id = ?', digest, ownerId);
      moveOwnerCounts(ownerId, digest);
    }
    const gone = sql.all(
      'SELECT owner_key FROM gone_agents WHERE owner_id = ? LIMIT 1',
      ownerId,
    )[0];
    const held = sql.all('SELECT key FROM owner_holds WHERE owner_id = ?', ownerId)[0];
    const key = user
      ? ownerKeyOf(ownerId)
      : held
        ? text(held, 'key')
        : gone
          ? text(gone, 'owner_key')
          : undefined;
    if (key === undefined) return false;
    if (suspended) {
      sql.run(
        'INSERT OR REPLACE INTO owner_holds (key, owner_id, since) VALUES (?, ?, ?)',
        key,
        ownerId,
        now,
      );
      sql.run('UPDATE users SET suspended = 1 WHERE id = ? OR key = ?', ownerId, key);
      // Their public agents stopped being public now: reports about them are taken from here.
      sql.run(
        'UPDATE agents SET published_at = ? WHERE owner_id = ? AND published = 1 AND suspended = 0',
        now,
        ownerId,
      );
    } else {
      sql.run('DELETE FROM owner_holds WHERE key = ? OR owner_id = ?', key, ownerId);
      sql.run('UPDATE users SET suspended = 0 WHERE id = ? OR key = ?', ownerId, key);
    }
    void user;
    return true;
  }

  /** Adds units to a day of a turn's network and owner; a negative amount takes back, never below none. */
  function addUnits(row: TRow, units: number, day: string): void {
    if (units === 0) return;
    const add = (key: string) =>
      sql.run(
        'INSERT INTO unit_days (key, day, units) VALUES (?, ?, MAX(0, ?)) ON CONFLICT(key, day) DO UPDATE SET units = MAX(0, units + ?)',
        key,
        day,
        units,
        units,
      );
    if (row.net !== null && row.net !== undefined) add(`n:${text(row, 'net')}`);
    const owner = sql.all('SELECT owner_id FROM agents WHERE id = ?', text(row, 'agent_id'))[0];
    if (owner) add(`o:${ownerKeyOf(text(owner, 'owner_id'))}`);
  }

  /** Whose share of the day is used up (and `beyond` it), the network's or the owner's of a turn, if one is. */
  function shareUsedUp(
    row: TRow,
    dailyUnits: number | undefined,
    now: number,
    beyond = 0,
  ): TUsedShare | undefined {
    if (dailyUnits === undefined) return undefined;
    const day = dayOf(now);
    const spent = (key: string) =>
      num(
        sql.all('SELECT units FROM unit_days WHERE key = ? AND day = ?', key, day)[0] ?? {},
        'units',
      );
    const owner = sql.all('SELECT owner_id FROM agents WHERE id = ?', text(row, 'agent_id'))[0];
    const net = row.net === null || row.net === undefined ? undefined : text(row, 'net');
    if (
      owner !== undefined &&
      spent(`o:${ownerKeyOf(text(owner, 'owner_id'))}`) >= dailyUnits * (OWNER_UNIT_SHARE + beyond)
    )
      return 'owner_daily_limit';
    return net !== undefined && spent(`n:${net}`) >= dailyUnits * (NETWORK_UNIT_SHARE + beyond)
      ? 'visitor_daily_limit'
      : undefined;
  }

  const readTurn = (turnId: string): ITurnRecord | undefined => {
    const row = sql.all(
      'SELECT t.*, c.tryout AS tryout, a.name AS a_name, a.purpose AS a_purpose, a.locale AS a_locale, ' +
        'a.takes_messages AS a_takes, a.slug AS a_slug, a.time_zone AS a_zone, a.published AS a_published, a.suspended AS a_suspended, ' +
        'u.suspended AS u_suspended, u.email AS a_owner_email ' +
        'FROM turns t JOIN conversations c ON c.id = t.conversation_id ' +
        'JOIN agents a ON a.id = t.agent_id JOIN users u ON u.id = a.owner_id WHERE t.id = ?',
      turnId,
    )[0];
    return row ? turnOf(row) : undefined;
  };

  return {
    /** Touches the store and says which schema it holds, so a delivery can refuse to take it back. */
    ping(): number {
      const row = sql.all("SELECT value FROM meta WHERE key = 'schema_version'")[0];
      return Number(row?.value ?? SCHEMA_VERSION);
    },

    // Sign-in

    /**
     * A code belongs to its request: the page names the request when it asks and has to name it again to
     * sign in, so a guess can only be made at the code one was given. A new request of a network replaces
     * that network's earlier one for the address. One per minute and a few a day for each address and
     * network, and a larger number over all networks. The caller answers the same when this refuses.
     */
    issueCode(
      email: string,
      net: string,
      request: string,
      hash: string,
      now: number,
      address: string = email,
      allowNew = true,
    ): TIssueCode {
      return sql.transaction(() => {
        const day = dayOf(now);
        // A network that asked for too many codes is told so, whichever address it names.
        if (counter(WHOLE_NETWORK, net, day) >= CODES_PER_NETWORK_DAY) return 'network_limit';
        // With sign-up closed an address without an account gets no code, and nothing is kept for it.
        if (!allowNew && sql.all('SELECT 1 FROM users WHERE email = ?', email).length === 0)
          return 'closed';
        const previous = sql.all(
          'SELECT issued_at FROM codes WHERE email = ? AND net = ? ORDER BY issued_at DESC LIMIT 1',
          email,
          net,
        )[0];
        if (previous && now - num(previous, 'issued_at') < CODE_RESEND_MS) return 'too_soon';
        if (
          counter(address, net, day) >= CODES_PER_DAY ||
          counter(address, EVERY_NETWORK, day) >= CODES_PER_ADDRESS_DAY
        )
          return 'daily_limit';
        bump(address, net, day);
        bump(address, EVERY_NETWORK, day);
        bump(WHOLE_NETWORK, net, day);
        sql.run(
          'INSERT INTO codes (request, email, net, hash, issued_at, expires_at, tries, spent) VALUES (?, ?, ?, ?, ?, ?, 0, 0)',
          request,
          email,
          net,
          hash,
          now,
          now + CODE_LIFETIME_MS,
        );
        return 'ok';
      });
    },

    /** The mail went out: this code replaces the network's earlier ones for the address. */
    confirmCode(request: string): void {
      sql.transaction(() => {
        const row = sql.all('SELECT email, net FROM codes WHERE request = ?', request)[0];
        if (row)
          sql.run(
            'DELETE FROM codes WHERE email = ? AND net = ? AND request <> ?',
            text(row, 'email'),
            text(row, 'net'),
            request,
          );
      });
    },

    /**
     * Takes a code back because its mail did not go out. The count of the day is given back only when
     * the service could not send; when the recipient was refused it stays, so naming addresses that
     * refuse mail is not free. The network's earlier code stays valid.
     */
    withdrawCode(request: string, address: string, net: string, refund: boolean): void {
      sql.transaction(() => {
        const row = sql.all('SELECT issued_at FROM codes WHERE request = ?', request)[0];
        if (!row) return;
        sql.run('DELETE FROM codes WHERE request = ?', request);
        if (!refund) return;
        const day = dayOf(num(row, 'issued_at'));
        for (const [who, where] of [
          [address, net],
          [address, EVERY_NETWORK],
          [WHOLE_NETWORK, net],
        ] as const)
          sql.run(
            'UPDATE code_days SET count = MAX(0, count - 1) WHERE address = ? AND net = ? AND day = ?',
            who,
            where,
            day,
          );
      });
    },

    /**
     * Checks a code against the code of its own request, and only that one: five wrong tries end it. A
     * right one spends every live code of the address and opens a session, creating the user on first
     * use. A request that is unknown, another address's, spent, expired or ended is `expired`, as one
     * that never got a mail is.
     */
    redeemCode(
      email: string,
      request: string,
      hash: string,
      sessionHash: string,
      userId: string,
      now: number,
      address?: string,
    ): TRedeem {
      return sql.transaction(() => {
        const row = sql.all('SELECT * FROM codes WHERE request = ?', request)[0];
        if (
          !row ||
          text(row, 'email') !== email ||
          num(row, 'spent') === 1 ||
          num(row, 'expires_at') <= now ||
          num(row, 'tries') >= CODE_TRIES
        )
          return { kind: 'expired' } as const;
        if (text(row, 'hash') !== hash) {
          sql.run('UPDATE codes SET tries = tries + 1 WHERE request = ?', request);
          return { kind: 'wrong' } as const;
        }
        sql.run('UPDATE codes SET spent = 1 WHERE email = ?', email);
        sql.run(
          'INSERT OR IGNORE INTO users (id, email, created_at) VALUES (?, ?, ?)',
          userId,
          email,
          now,
        );
        const user = sql.all('SELECT id, key FROM users WHERE email = ?', email)[0];
        const id = text(user ?? {}, 'id');
        if (address && sql.all('SELECT 1 FROM owner_holds WHERE key = ?', address).length > 0)
          sql.run('UPDATE users SET suspended = 1 WHERE id = ?', id);
        if (address && user?.key !== address) {
          // The day's count of the owner moves to the digest, where it outlives the account.
          sql.run('UPDATE users SET key = ? WHERE id = ?', address, id);
          moveOwnerCounts(id, address);
        }
        sql.run(
          'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
          sessionHash,
          id,
          now,
          now + SESSION_LIFETIME_MS,
        );
        return { kind: 'ok', userId: id } as const;
      });
    },

    getSession(hash: string, now: number): { userId: string; email: string } | undefined {
      const row = sql.all(
        'SELECT u.id AS id, u.email AS email FROM sessions s JOIN users u ON u.id = s.user_id ' +
          'WHERE s.token_hash = ? AND s.expires_at > ?',
        hash,
        now,
      )[0];
      return row ? { userId: text(row, 'id'), email: text(row, 'email') } : undefined;
    },

    endSession(hash: string): void {
      sql.run('DELETE FROM sessions WHERE token_hash = ?', hash);
    },

    /** Removes the user and everything that came from them, in one step. */
    deleteAccount(userId: string, now: number = Date.now(), digest?: string): void {
      sql.transaction(() => {
        // An owner without a digest yet gets it: their counts move to it, and a takedown is written
        // under it, so both outlive the account.
        const found = sql.all('SELECT email, key, suspended FROM users WHERE id = ?', userId)[0];
        if (found && digest !== undefined && found.key === null) {
          sql.run('UPDATE users SET key = ? WHERE id = ?', digest, userId);
          moveOwnerCounts(userId, digest);
        }
        if (found && digest !== undefined && num(found, 'suspended') === 1)
          sql.run(
            'INSERT OR IGNORE INTO owner_holds (key, owner_id, since) VALUES (?, ?, ?)',
            digest,
            userId,
            now,
          );
        const user = found;
        for (const agent of sql.all('SELECT id FROM agents WHERE owner_id = ?', userId))
          removeAgentRows(text(agent, 'id'), now);
        sql.run('DELETE FROM sessions WHERE user_id = ?', userId);
        // What is counted under the digest of the address stays, so signing up again starts nothing anew.
        sql.run('DELETE FROM owner_daily WHERE owner_id = ?', userId);
        sql.run('DELETE FROM agent_days WHERE owner = ?', userId);
        if (user) {
          sql.run('DELETE FROM codes WHERE email = ?', text(user, 'email'));
        }
        sql.run('DELETE FROM users WHERE id = ?', userId);
      });
    },

    // Agents

    createAgent(
      ownerId: string,
      agent: IAgentFields & { id: string; slug: string; zoneChosen?: boolean },
      now: number,
    ):
      | { kind: 'ok'; agent: IAgentRecord }
      | { kind: 'limit_reached' | 'slug_taken' | 'daily_limit' } {
      return sql.transaction(() => {
        const owned = num(
          sql.all('SELECT COUNT(*) AS n FROM agents WHERE owner_id = ?', ownerId)[0] ?? {},
          'n',
        );
        if (owned >= LIMITS.agentsPerOwner) return { kind: 'limit_reached' } as const;
        const ownerKey = ownerKeyOf(ownerId);
        const made = num(
          sql.all(
            'SELECT count FROM agent_days WHERE owner = ? AND day = ?',
            ownerKey,
            dayOf(now),
          )[0] ?? {},
          'count',
        );
        if (made >= AGENTS_PER_OWNER_DAY) return { kind: 'daily_limit' } as const;
        if (sql.all('SELECT 1 FROM agents WHERE slug = ?', agent.slug).length > 0)
          return { kind: 'slug_taken' } as const;
        sql.run(
          'INSERT INTO agents (id, owner_id, slug, name, purpose, greeting, starters, locale, accent, takes_messages, time_zone, zone_chosen, published, suspended, created_at, updated_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)',
          agent.id,
          ownerId,
          agent.slug,
          agent.name,
          agent.purpose,
          agent.greeting,
          JSON.stringify(agent.starters),
          agent.locale,
          agent.accent,
          agent.takesMessages ? 1 : 0,
          agent.timeZone,
          agent.zoneChosen ? 1 : 0,
          now,
          now,
        );
        sql.run(
          'INSERT INTO agent_days (owner, day, count) VALUES (?, ?, 1) ON CONFLICT(owner, day) DO UPDATE SET count = count + 1',
          ownerKey,
          dayOf(now),
        );
        const created = ownedAgent(ownerId, agent.id, now);
        if (!created) throw new Error('agent vanished');
        return { kind: 'ok', agent: created } as const;
      });
    },

    /** The owner's agents, and what all of them answered today (deleted ones included). */
    listAgents(ownerId: string, now: number): { agents: IAgentRecord[]; messagesToday: number } {
      const agents = sql
        .all(`${agentSelect} WHERE a.owner_id = ? ORDER BY a.created_at, a.id`, dayOf(now), ownerId)
        .map(agentOf);
      const today = sql.all(
        'SELECT messages FROM owner_daily WHERE owner_id = ? AND day = ?',
        ownerKeyOf(ownerId),
        dayOf(now),
      )[0];
      return { agents, messagesToday: today ? num(today, 'messages') : 0 };
    },

    getAgent: ownedAgent,

    /** Any agent by its public address, whatever its state; the caller decides who may see it. */
    agentBySlug(slug: string, now: number): IAgentRecord | undefined {
      const row = sql.all(`${agentSelect} WHERE a.slug = ?`, dayOf(now), slug)[0];
      return row ? agentOf(row) : undefined;
    },

    updateAgent(
      ownerId: string,
      agentId: string,
      patch: Partial<IAgentFields>,
      now: number,
    ): IAgentRecord | undefined {
      return sql.transaction(() => {
        const current = ownedAgent(ownerId, agentId, now);
        if (!current) return undefined;
        const next = { ...current, ...patch };
        sql.run(
          'UPDATE agents SET name = ?, purpose = ?, greeting = ?, starters = ?, locale = ?, accent = ?, takes_messages = ?, time_zone = ?, zone_chosen = CASE WHEN ? THEN 1 ELSE zone_chosen END, updated_at = ? WHERE id = ?',
          next.name,
          next.purpose,
          next.greeting,
          JSON.stringify(next.starters),
          next.locale,
          next.accent,
          next.takesMessages ? 1 : 0,
          next.timeZone,
          patch.timeZone === undefined ? 0 : 1,
          now,
          agentId,
        );
        return ownedAgent(ownerId, agentId, now);
      });
    },

    setPublished(
      ownerId: string,
      agentId: string,
      published: boolean,
      now: number,
    ): IAgentRecord | undefined {
      return sql.transaction(() => {
        if (!ownedAgent(ownerId, agentId, now)) return undefined;
        if (published)
          sql.run(
            'UPDATE agents SET published = 1, published_at = ?, updated_at = ? WHERE id = ?',
            now,
            now,
            agentId,
          );
        else
          // The thirty days of reports run from here.
          sql.run(
            'UPDATE agents SET published = 0, published_at = CASE WHEN published = 1 THEN ? ELSE published_at END, updated_at = ? WHERE id = ?',
            now,
            now,
            agentId,
          );
        return ownedAgent(ownerId, agentId, now);
      });
    },

    /** Takes an agent down, or with `owner` every agent of its owner, those they publish later too. */
    setSuspended(
      slug: string,
      suspended: boolean,
      owner: boolean,
      now: number,
      digest?: string,
    ): boolean {
      return sql.transaction(() => {
        const row = sql.all('SELECT id, owner_id FROM agents WHERE slug = ?', slug)[0];
        if (!row) {
          // An agent deleted a moment ago still has an owner to take down.
          const gone = owner
            ? sql.all('SELECT owner_id FROM gone_agents WHERE slug = ?', slug)[0]
            : undefined;
          return gone ? holdOwner(text(gone, 'owner_id'), suspended, now, digest) : false;
        }
        if (owner) return holdOwner(text(row, 'owner_id'), suspended, now, digest);
        if (suspended)
          sql.run(
            'UPDATE agents SET published_at = CASE WHEN published = 1 AND suspended = 0 THEN ? ELSE published_at END WHERE slug = ?',
            now,
            slug,
          );
        sql.run(
          'UPDATE agents SET suspended = ?, updated_at = ? WHERE slug = ?',
          suspended ? 1 : 0,
          now,
          slug,
        );
        return true;
      });
    },

    deleteAgent(ownerId: string, agentId: string, now: number = Date.now()): boolean {
      return sql.transaction(() => {
        const row = sql.all(
          'SELECT id FROM agents WHERE id = ? AND owner_id = ?',
          agentId,
          ownerId,
        )[0];
        if (!row) return false;
        removeAgentRows(agentId, now);
        return true;
      });
    },

    // Knowledge

    listKnowledge(ownerId: string, agentId: string, now: number): IKnowledgeRecord[] | undefined {
      if (!ownedAgent(ownerId, agentId, now)) return undefined;
      return sql
        .all('SELECT * FROM knowledge WHERE agent_id = ? ORDER BY created_at, id', agentId)
        .map(knowledgeOf);
    },

    addKnowledge(
      ownerId: string,
      agentId: string,
      entry: { id: string; title: string; text: string; sourceUrl?: string; cut?: boolean },
      now: number,
    ): IKnowledgeRecord | 'not_found' | 'limit_reached' {
      return sql.transaction(() => {
        if (!ownedAgent(ownerId, agentId, now)) return 'not_found' as const;
        // A page imported again takes the place of its earlier entry, with the same id.
        const earlier = entry.sourceUrl
          ? sql.all(
              'SELECT id, chars FROM knowledge WHERE agent_id = ? AND source_url = ? LIMIT 1',
              agentId,
              entry.sourceUrl,
            )[0]
          : undefined;
        const totals =
          sql.all(
            'SELECT COUNT(*) AS n, COALESCE(SUM(chars), 0) AS chars FROM knowledge WHERE agent_id = ?',
            agentId,
          )[0] ?? {};
        const chars = codePoints(entry.text);
        const others = num(totals, 'chars') - (earlier ? num(earlier, 'chars') : 0);
        if (
          (!earlier && num(totals, 'n') >= LIMITS.knowledgeEntries) ||
          others + chars > LIMITS.knowledgeTotalChars
        )
          return 'limit_reached' as const;
        if (earlier) {
          sql.run(
            'UPDATE knowledge SET title = ?, text = ?, chars = ?, cut = ?, updated_at = ? WHERE id = ?',
            entry.title,
            entry.text,
            chars,
            entry.cut ? 1 : 0,
            now,
            text(earlier, 'id'),
          );
        } else {
          sql.run(
            'INSERT INTO knowledge (id, agent_id, title, text, chars, source_url, created_at, updated_at, cut) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            entry.id,
            agentId,
            entry.title,
            entry.text,
            chars,
            entry.sourceUrl ?? null,
            now,
            now,
            entry.cut ? 1 : 0,
          );
        }
        sql.run('UPDATE agents SET updated_at = ? WHERE id = ?', now, agentId);
        return knowledgeOf(
          sql.all(
            'SELECT * FROM knowledge WHERE id = ?',
            earlier ? text(earlier, 'id') : entry.id,
          )[0] ?? {},
        );
      });
    },

    getKnowledge(
      ownerId: string,
      agentId: string,
      entryId: string,
      now: number,
    ): IKnowledgeRecord | undefined {
      if (!ownedAgent(ownerId, agentId, now)) return undefined;
      const row = sql.all(
        'SELECT * FROM knowledge WHERE id = ? AND agent_id = ?',
        entryId,
        agentId,
      )[0];
      return row ? knowledgeOf(row) : undefined;
    },

    updateKnowledge(
      ownerId: string,
      agentId: string,
      entryId: string,
      entry: { title: string; text: string },
      now: number,
    ): IKnowledgeRecord | 'not_found' | 'limit_reached' {
      return sql.transaction(() => {
        if (!ownedAgent(ownerId, agentId, now)) return 'not_found' as const;
        const current = sql.all(
          'SELECT chars FROM knowledge WHERE id = ? AND agent_id = ?',
          entryId,
          agentId,
        )[0];
        if (!current) return 'not_found' as const;
        const others = num(
          sql.all(
            'SELECT COALESCE(SUM(chars), 0) AS chars FROM knowledge WHERE agent_id = ? AND id <> ?',
            agentId,
            entryId,
          )[0] ?? {},
          'chars',
        );
        const chars = codePoints(entry.text);
        if (others + chars > LIMITS.knowledgeTotalChars) return 'limit_reached' as const;
        sql.run(
          'UPDATE knowledge SET title = ?, text = ?, chars = ?, cut = 0, updated_at = ? WHERE id = ?',
          entry.title,
          entry.text,
          chars,
          now,
          entryId,
        );
        sql.run('UPDATE agents SET updated_at = ? WHERE id = ?', now, agentId);
        return knowledgeOf(sql.all('SELECT * FROM knowledge WHERE id = ?', entryId)[0] ?? {});
      });
    },

    deleteKnowledge(ownerId: string, agentId: string, entryId: string, now: number): boolean {
      return sql.transaction(() => {
        if (!ownedAgent(ownerId, agentId, now)) return false;
        const found =
          sql.all('SELECT id FROM knowledge WHERE id = ? AND agent_id = ?', entryId, agentId)
            .length > 0;
        if (found) sql.run('DELETE FROM knowledge WHERE id = ?', entryId);
        return found;
      });
    },

    /** What the agent searches: every entry of one agent. */
    knowledgeFor(agentId: string): { id: string; title: string; text: string }[] {
      return sql
        .all(
          'SELECT id, title, text FROM knowledge WHERE agent_id = ? ORDER BY created_at, id',
          agentId,
        )
        .map((row) => ({
          id: text(row, 'id'),
          title: text(row, 'title'),
          text: text(row, 'text'),
        }));
    },

    // Messages left for the owner

    listMessages(
      ownerId: string,
      agentId: string,
      before: { at: number; id: string } | undefined,
      now: number,
    ): { messages: ILeftMessageRecord[]; more: boolean } | undefined {
      if (!ownedAgent(ownerId, agentId, now)) return undefined;
      const rows = before
        ? sql.all(
            'SELECT * FROM left_messages WHERE agent_id = ? AND (created_at < ? OR (created_at = ? AND id < ?)) ORDER BY created_at DESC, id DESC LIMIT ?',
            agentId,
            before.at,
            before.at,
            before.id,
            PAGE_SIZE + 1,
          )
        : sql.all(
            'SELECT * FROM left_messages WHERE agent_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
            agentId,
            PAGE_SIZE + 1,
          );
      return {
        messages: rows.slice(0, PAGE_SIZE).map((row) => ({
          id: text(row, 'id'),
          name: text(row, 'name'),
          contact: text(row, 'contact'),
          note: text(row, 'note'),
          read: num(row, 'read') === 1,
          conversationId: text(row, 'conversation_id'),
          createdAt: num(row, 'created_at'),
        })),
        more: rows.length > PAGE_SIZE,
      };
    },

    markRead(ownerId: string, agentId: string, messageId: string, now: number): boolean {
      return sql.transaction(() => {
        if (!ownedAgent(ownerId, agentId, now)) return false;
        const found =
          sql.all('SELECT id FROM left_messages WHERE id = ? AND agent_id = ?', messageId, agentId)
            .length > 0;
        if (found) sql.run('UPDATE left_messages SET read = 1 WHERE id = ?', messageId);
        return found;
      });
    },

    deleteMessage(ownerId: string, agentId: string, messageId: string, now: number): boolean {
      return sql.transaction(() => {
        if (!ownedAgent(ownerId, agentId, now)) return false;
        const found =
          sql.all('SELECT id FROM left_messages WHERE id = ? AND agent_id = ?', messageId, agentId)
            .length > 0;
        if (found) sql.run('DELETE FROM left_messages WHERE id = ?', messageId);
        return found;
      });
    },

    // Conversations the owner reads back (a try-out is not one)

    listConversations(
      ownerId: string,
      agentId: string,
      before: { lastAt: number; id: string } | undefined,
      now: number,
    ): { conversations: IConversationRecord[]; more: boolean } | undefined {
      if (!ownedAgent(ownerId, agentId, now)) return undefined;
      const rows = before
        ? sql.all(
            'SELECT * FROM conversations WHERE agent_id = ? AND tryout = 0 AND (last_at < ? OR (last_at = ? AND id < ?)) ORDER BY last_at DESC, id DESC LIMIT ?',
            agentId,
            before.lastAt,
            before.lastAt,
            before.id,
            PAGE_SIZE + 1,
          )
        : sql.all(
            'SELECT * FROM conversations WHERE agent_id = ? AND tryout = 0 ORDER BY last_at DESC, id DESC LIMIT ?',
            agentId,
            PAGE_SIZE + 1,
          );
      return {
        conversations: rows.slice(0, PAGE_SIZE).map((row) => ({
          id: text(row, 'id'),
          opening: text(row, 'opening'),
          messages: num(row, 'messages'),
          startedAt: num(row, 'created_at'),
          lastAt: num(row, 'last_at'),
        })),
        more: rows.length > PAGE_SIZE,
      };
    },

    getConversation(
      ownerId: string,
      agentId: string,
      conversationId: string,
      now: number,
    ): (IConversationRecord & { turns: IConversationTurnRecord[] }) | undefined {
      if (!ownedAgent(ownerId, agentId, now)) return undefined;
      const row = sql.all(
        'SELECT * FROM conversations WHERE id = ? AND agent_id = ? AND tryout = 0',
        conversationId,
        agentId,
      )[0];
      if (!row) return undefined;
      return {
        id: text(row, 'id'),
        opening: text(row, 'opening'),
        messages: num(row, 'messages'),
        startedAt: num(row, 'created_at'),
        lastAt: num(row, 'last_at'),
        turns: turnsOf(conversationId),
      };
    },

    /** The conversation and what was left in it. */
    deleteConversation(
      ownerId: string,
      agentId: string,
      conversationId: string,
      now: number,
    ): boolean {
      return sql.transaction(() => {
        if (!ownedAgent(ownerId, agentId, now)) return false;
        return removeConversation(agentId, conversationId);
      });
    },

    // A turn

    /**
     * Counts a visitor message and opens its turn in one step: the conversation and the agent's day
     * must have room, and a conversation has one open turn at a time.
     */
    beginTurn(input: {
      agentId: string;
      conversationId?: string;
      newConversationId: string;
      turnId: string;
      text: string;
      tryout: boolean;
      /** The digest of the network that asks; a visitor's, not the owner's try-out. */
      net?: string;
      /** What the platform's day is worth, for the shares one network and one owner may use. */
      dailyUnits?: number;
      /** The tokens of the instructions and tools of the run, as the caller composed them. */
      promptTokens?: number;
      /** The agent has knowledge a search may read. */
      searches?: boolean;
      now: number;
    }): TBegin {
      return sql.transaction(() => {
        const { now } = input;
        const owner = sql.all('SELECT owner_id FROM agents WHERE id = ?', input.agentId)[0];
        if (!owner) return { kind: 'not_found' } as const;
        const ownerKey = ownerKeyOf(text(owner, 'owner_id'));
        const known = sql.all(
          'SELECT t.*, c.tryout AS tryout FROM turns t JOIN conversations c ON c.id = t.conversation_id WHERE t.id = ?',
          input.turnId,
        )[0];
        if (known) {
          // The same message again, because the answer was lost: the same turn, counted once.
          if (
            text(known, 'agent_id') !== input.agentId ||
            text(known, 'text') !== input.text ||
            (num(known, 'tryout') === 1) !== input.tryout ||
            (input.conversationId && input.conversationId !== text(known, 'conversation_id'))
          )
            return { kind: 'invalid' } as const;
          return {
            kind: 'ok',
            conversationId: text(known, 'conversation_id'),
            history: historyOf(
              text(known, 'conversation_id'),
              num(known, 'created_at'),
              input.turnId,
            ),
            existing: {
              status: text(known, 'status') as TTurnState,
              submitted: num(known, 'submitted') === 1,
            },
          } as const;
        }
        let conversationId = input.conversationId;
        let messages = 0;
        let history: IHistoryEntry[] = [];
        if (conversationId) {
          const row = sql.all(
            'SELECT * FROM conversations WHERE id = ? AND agent_id = ? AND tryout = ?',
            conversationId,
            input.agentId,
            input.tryout ? 1 : 0,
          )[0];
          if (!row) return { kind: 'not_found' } as const;
          messages = num(row, 'messages');
          const stale = sql.all(
            "SELECT * FROM turns WHERE conversation_id = ? AND status IN ('working', 'confirm') AND updated_at < ?",
            conversationId,
            now - STALE_TURN_MS,
          );
          for (const turn of stale) {
            sql.run(
              "UPDATE turns SET status = 'failed', error = 'unavailable', draft = NULL, updated_at = ? WHERE id = ?",
              now,
              text(turn, 'id'),
            );
            // A message whose run never started was not answered: it is given back. One that did start
            // keeps what it reserved when it began.
            if (num(turn, 'submitted') === 0) refundTurn(turn);
            sql.run('UPDATE turns SET settled = 1 WHERE id = ?', text(turn, 'id'));
          }
          messages = num(
            sql.all('SELECT messages FROM conversations WHERE id = ?', conversationId)[0] ?? {},
            'messages',
          );
          const open = sql.all(
            "SELECT 1 FROM turns WHERE conversation_id = ? AND status IN ('working', 'confirm')",
            conversationId,
          );
          if (open.length > 0) return { kind: 'busy' } as const;
          history = historyOf(conversationId, Number.MAX_SAFE_INTEGER, input.turnId);
        }
        if (messages >= LIMITS.conversationMessages) return { kind: 'conversation_full' } as const;
        const day = dayOf(now);
        if (dailyCount(input.agentId, day, 'messages') >= LIMITS.agentMessagesPerDay)
          return { kind: 'agent_daily_limit' } as const;
        const ownerToday = num(
          sql.all(
            'SELECT messages FROM owner_daily WHERE owner_id = ? AND day = ?',
            ownerKey,
            day,
          )[0] ?? {},
          'messages',
        );
        if (ownerToday >= LIMITS.ownerMessagesPerDay) return { kind: 'owner_daily_limit' } as const;
        // What the platform reported for finished turns: a share of the service's day for one owner's
        // agents together, and a smaller one for one network.
        // The shares of the day are checked when the caller names what the day is worth.
        const daily = input.dailyUnits ?? Number.POSITIVE_INFINITY;
        const spent = (key: string) =>
          num(
            sql.all('SELECT units FROM unit_days WHERE key = ? AND day = ?', key, day)[0] ?? {},
            'units',
          );
        if (spent(`o:${ownerKey}`) >= daily * OWNER_UNIT_SHARE)
          return { kind: 'owner_daily_limit' } as const;
        if (input.net !== undefined && spent(`n:${input.net}`) >= daily * NETWORK_UNIT_SHARE)
          return { kind: 'visitor_daily_limit' } as const;
        if (input.tryout && input.net !== undefined) {
          const tried = num(
            sql.all(
              'SELECT messages FROM tryout_net_daily WHERE net = ? AND day = ?',
              input.net,
              day,
            )[0] ?? {},
            'messages',
          );
          if (tried >= TRYOUTS_PER_NETWORK_DAY) return { kind: 'visitor_daily_limit' } as const;
        }
        const net = input.tryout ? undefined : input.net;
        if (net !== undefined) {
          const here = num(
            sql.all(
              'SELECT messages FROM visitor_daily WHERE agent_id = ? AND net = ? AND day = ?',
              input.agentId,
              net,
              day,
            )[0] ?? {},
            'messages',
          );
          const everywhere = num(
            sql.all('SELECT messages FROM net_daily WHERE net = ? AND day = ?', net, day)[0] ?? {},
            'messages',
          );
          if (here >= LIMITS.visitorMessagesPerDay || everywhere >= NETWORK_MESSAGES_PER_DAY)
            return { kind: 'visitor_daily_limit' } as const;
          sql.run(
            'INSERT INTO visitor_daily (agent_id, net, day, messages) VALUES (?, ?, ?, 1) ON CONFLICT(agent_id, net, day) DO UPDATE SET messages = messages + 1',
            input.agentId,
            net,
            day,
          );
          sql.run(
            'INSERT INTO net_daily (net, day, messages) VALUES (?, ?, 1) ON CONFLICT(net, day) DO UPDATE SET messages = messages + 1',
            net,
            day,
          );
        }
        if (input.tryout && input.net !== undefined)
          sql.run(
            'INSERT INTO tryout_net_daily (net, day, messages) VALUES (?, ?, 1) ON CONFLICT(net, day) DO UPDATE SET messages = messages + 1',
            input.net,
            day,
          );
        bumpDaily(input.agentId, day, 'messages');
        sql.run(
          'INSERT INTO owner_daily (owner_id, day, messages) VALUES (?, ?, 1) ON CONFLICT(owner_id, day) DO UPDATE SET messages = messages + 1',
          ownerKey,
          day,
        );
        if (conversationId) {
          sql.run(
            'UPDATE conversations SET messages = messages + 1, last_at = ? WHERE id = ?',
            now,
            conversationId,
          );
        } else {
          conversationId = input.newConversationId;
          sql.run(
            'INSERT INTO conversations (id, agent_id, tryout, opening, messages, created_at, last_at) VALUES (?, ?, ?, ?, 1, ?, ?)',
            conversationId,
            input.agentId,
            input.tryout ? 1 : 0,
            [...input.text].slice(0, OPENING_CHARS).join(''),
            now,
            now,
          );
        }
        // What the turn is taken to cost, held back at once in the same step that checked the shares,
        // so turns begun together cannot all pass. The end replaces it with what the platform reports.
        const prompt =
          (input.promptTokens ?? 0) +
          estimateTokens(JSON.stringify(history).slice(-7_000)) +
          estimateTokens(input.text);
        const reserve = Math.min(
          RESERVE_CAP_UNITS,
          prompt + (input.searches === false ? 0 : RESERVE_SEARCH_UNITS) + RESERVE_REPLY_UNITS,
        );
        sql.run(
          "INSERT INTO turns (id, conversation_id, agent_id, status, text, steps, created_at, updated_at, submitted, net, units, held) VALUES (?, ?, ?, 'working', ?, '[]', ?, ?, 0, ?, ?, ?)",
          input.turnId,
          conversationId,
          input.agentId,
          input.text,
          now,
          now,
          input.net ?? null,
          reserve,
          prompt,
        );
        addUnits({ net: input.net ?? null, agent_id: input.agentId }, reserve, day);
        return { kind: 'ok', conversationId, history } as const;
      });
    },

    getTurn: readTurn,

    /** The platform reported these units for the turn: they replace what was counted, once, also downwards. */
    recordUnits(turnId: string, units: number | undefined, now: number = Date.now()): void {
      sql.transaction(() => {
        const row = sql.all('SELECT * FROM turns WHERE id = ?', turnId)[0];
        if (!row || num(row, 'settled') === 1) return;
        // Nothing reported: what was held back is the count.
        const final =
          units === undefined
            ? num(row, 'units')
            : Math.max(0, Math.min(Math.floor(units), 50_000_000));
        // What was held back stays on the day the turn began; the difference counts on the day it is known.
        addUnits(row, final - num(row, 'units'), dayOf(now));
        sql.run('UPDATE turns SET units = ?, settled = 1 WHERE id = ?', final, turnId);
      });
    },

    /**
     * Search results were handed to the run: the next model call reads them again with everything before,
     * and that counts as it goes, on the day it is added. With `passages`, what is handed over holds some:
     * the far end of the shares is asked again here, in the step that counts, so turns read at the same
     * moment cannot all pass it. `false` says that it was passed and the action decided anew, as a limit for
     * a turn that has read nothing and as nothing more to read for one that has.
     */
    handOver(
      turnId: string,
      tokens: number,
      actionId: string,
      now: number = Date.now(),
      passages?: { dailyUnits: number | undefined; searched: boolean },
    ): boolean {
      return sql.transaction(() => {
        const row = sql.all('SELECT * FROM turns WHERE id = ?', turnId)[0];
        // The same action handed over twice (two readers) counts once.
        if (!row || num(row, 'settled') === 1 || row.handed === actionId) return true;
        const past = passages && shareUsedUp(row, passages.dailyUnits, now, OVERRUN_UNIT_SHARE);
        if (past) {
          sql.run(
            'UPDATE turns SET outcome_action = ?, outcome_enough = ? WHERE id = ?',
            actionId,
            READINGS.indexOf(passages.searched ? 'nothing' : past),
            turnId,
          );
          return false;
        }
        const held = num(row, 'held') + Math.max(0, Math.floor(tokens));
        const next = Math.min(num(row, 'units') + held, 50_000_000);
        addUnits(row, next - num(row, 'units'), dayOf(now));
        sql.run(
          'UPDATE turns SET held = ?, units = ?, handed = ? WHERE id = ?',
          held,
          next,
          actionId,
          turnId,
        );
        return true;
      });
    },

    /**
     * Claims the round that settles the turns nobody reads: one request in a window wins it, however
     * many overlap, so the platform is asked once a minute at most.
     */
    claimSettle(now: number, everyMs: number): boolean {
      return sql.transaction(() => {
        const row = sql.all("SELECT value FROM meta WHERE key = 'settled_at'")[0];
        if (row && now - Number(row.value) < everyMs) return false;
        sql.run(
          "INSERT INTO meta (key, value) VALUES ('settled_at', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
          String(now),
        );
        return true;
      });
    },

    /**
     * Turns whose runs were handed to the platform and whose end nobody has read for a while. A turn that
     * waits for a card that is still valid is left out, and those tried longest ago come first, so a few
     * turns that stay open never hold the others up.
     */
    openTurns(now: number, olderThanMs: number, limit: number): string[] {
      return sql.transaction(() => {
        const ids = sql
          .all(
            "SELECT id FROM turns WHERE settled = 0 AND submitted = 1 AND status IN ('working', 'confirm') AND created_at <= ? AND NOT (status = 'confirm' AND updated_at > ?) ORDER BY tried_at, created_at LIMIT ?",
            now - olderThanMs,
            now - STALE_TURN_MS,
            limit,
          )
          .map((row) => text(row, 'id'));
        for (const id of ids) sql.run('UPDATE turns SET tried_at = ? WHERE id = ?', now, id);
        return ids;
      });
    },

    /**
     * Decides, once for an action, what the turn may still read. Within the shares of the day all of it;
     * past them a smaller first search, then only the line that enough was read, and an agent that goes on
     * after that line is stopped, because every further step reads everything before it again. Once the
     * turns let in together have gone past a share by as much as they may, one that has read nothing is
     * stopped too. The answer
     * is kept with the action, so a search beside a message card, or a retry after the platform did not
     * answer, hands over and records what the first time did.
     */
    decideReading(
      turnId: string,
      actionId: string,
      dailyUnits: number | undefined,
      searched: boolean,
      now: number,
    ): TReading {
      return sql.transaction(() => {
        const row = sql.all('SELECT * FROM turns WHERE id = ?', turnId)[0];
        if (!row) return 'all';
        const before = num(row, 'outcome_enough');
        if (row.outcome_action === actionId) return READINGS[before] ?? 'all';
        const used = shareUsedUp(row, dailyUnits, now);
        const told = before >= READINGS.indexOf('nothing');
        const past = shareUsedUp(row, dailyUnits, now, OVERRUN_UNIT_SHARE);
        const first: TReading = past ?? 'less';
        const next: TReading = told && used ? used : 'nothing';
        const reading: TReading = !used ? 'all' : searched ? next : first;
        sql.run(
          'UPDATE turns SET outcome_action = ?, outcome_enough = ? WHERE id = ?',
          actionId,
          READINGS.indexOf(reading),
          turnId,
        );
        return reading;
      });
    },

    /** The address of an account, for a digest the caller computes. */
    emailOf(userId: string): string | undefined {
      const row = sql.all('SELECT email FROM users WHERE id = ?', userId)[0];
      return row ? text(row, 'email') : undefined;
    },

    /** The run of the turn is with the platform now. */
    markSubmitted(turnId: string): void {
      sql.run('UPDATE turns SET submitted = 1 WHERE id = ?', turnId);
    },

    /**
     * Records what the agent did, once per tool call however many readers see it; `anew` replaces what was
     * recorded of an action that was decided anew.
     */
    addSteps(turnId: string, steps: TStoredStep[], now: number, anew = false): void {
      sql.transaction(() => {
        const row = sql.all('SELECT steps FROM turns WHERE id = ?', turnId)[0];
        if (!row) return;
        const known = JSON.parse(text(row, 'steps')) as TStoredStep[];
        const fresh = steps.filter((step) => !known.some((entry) => entry.key === step.key));
        const kept = anew
          ? known.map((entry) => steps.find((step) => step.key === entry.key) ?? entry)
          : known;
        if (fresh.length === 0 && !anew) return;
        sql.run(
          'UPDATE turns SET steps = ?, updated_at = ? WHERE id = ?',
          JSON.stringify([...kept, ...fresh]),
          now,
          turnId,
        );
      });
    },

    /** Holds the turn for the visitor's decision on a drafted message. */
    setConfirm(turnId: string, draft: IDraft, steps: TStoredStep[], now: number): boolean {
      return sql.transaction(() => {
        const row = sql.all('SELECT status, steps, decision FROM turns WHERE id = ?', turnId)[0];
        if (!row) return false;
        const status = text(row, 'status');
        const decided =
          row.decision !== null &&
          (JSON.parse(text(row, 'decision')) as IDecision).callId === draft.callId;
        if (decided || (status !== 'working' && status !== 'confirm')) return false;
        const known = JSON.parse(text(row, 'steps')) as TStoredStep[];
        const fresh = steps.filter((step) => !known.some((entry) => entry.key === step.key));
        sql.run(
          "UPDATE turns SET status = 'confirm', draft = ?, steps = ?, updated_at = ? WHERE id = ?",
          JSON.stringify(draft),
          JSON.stringify([...known, ...fresh]),
          now,
          turnId,
        );
        return true;
      });
    },

    /**
     * The first decision on a drafted message wins: it stores the message once, counts the notice to the
     * owner, and returns the turn to `working`. Anyone after it is handed the winner.
     */
    claimDecision(turnId: string, decision: IDecision, messageId: string, now: number): TClaim {
      return sql.transaction(() => {
        const row = sql.all('SELECT * FROM turns WHERE id = ?', turnId)[0];
        if (!row) return { kind: 'not_waiting' } as const;
        const existing =
          row.decision === null ? undefined : (JSON.parse(text(row, 'decision')) as IDecision);
        if (existing && existing.callId === decision.callId)
          return { kind: 'taken', decision: existing } as const;
        const draft = row.draft === null ? undefined : (JSON.parse(text(row, 'draft')) as IDraft);
        if (text(row, 'status') !== 'confirm' || !draft || draft.callId !== decision.callId)
          return { kind: 'not_waiting' } as const;
        let notify = false;
        let stored: string | undefined;
        if (decision.approve) {
          sql.run(
            'INSERT OR IGNORE INTO left_messages (id, agent_id, conversation_id, turn_id, tool_call_id, name, contact, note, read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)',
            messageId,
            text(row, 'agent_id'),
            text(row, 'conversation_id'),
            turnId,
            decision.callId,
            decision.name,
            decision.contact,
            decision.note,
            now,
          );
          stored = messageId;
          const day = dayOf(now);
          if (dailyCount(text(row, 'agent_id'), day, 'notices') < OWNER_NOTICES_PER_DAY) {
            bumpDaily(text(row, 'agent_id'), day, 'notices');
            notify = true;
          }
        }
        const known = JSON.parse(text(row, 'steps')) as TStoredStep[];
        const step: TStoredStep = {
          key: `message:${decision.callId}`,
          step: { kind: 'message', sent: decision.approve },
        };
        sql.run(
          "UPDATE turns SET status = 'working', draft = NULL, decision = ?, steps = ?, updated_at = ? WHERE id = ?",
          JSON.stringify(decision),
          JSON.stringify([...known, step]),
          now,
          turnId,
        );
        return {
          kind: 'claimed',
          decision,
          notify,
          ...(stored ? { messageId: stored } : {}),
        } as const;
      });
    },

    completeTurn(turnId: string, reply: string, now: number, cut = false): void {
      sql.transaction(() => {
        sql.run(
          "UPDATE turns SET status = 'done', reply = ?, cut = ?, draft = NULL, updated_at = ? WHERE id = ? AND status IN ('working', 'confirm')",
          reply,
          cut ? 1 : 0,
          now,
          turnId,
        );
        sql.run(
          "INSERT INTO meta (key, value) VALUES ('failures_in_row', '0') ON CONFLICT(key) DO UPDATE SET value = '0'",
        );
      });
    },

    /**
     * Notes a turn that failed for a reason the visitor did not cause, and says whether the operator is
     * to be told: once a day for each cause that stops everyone (a spent budget, a refused key), and for
     * any other cause once a day after a run of failures with no answer between.
     */
    noteFailure(cause: string, stops: boolean, now: number): { tell: boolean } {
      return sql.transaction(() => {
        const day = dayOf(now);
        let key = cause;
        if (!stops) {
          const run =
            Number(sql.all("SELECT value FROM meta WHERE key = 'failures_in_row'")[0]?.value ?? 0) +
            1;
          sql.run(
            "INSERT INTO meta (key, value) VALUES ('failures_in_row', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            String(run),
          );
          if (run < FAILURES_IN_ROW) return { tell: false };
          key = 'many-failures';
        }
        const seen = sql.all(
          'SELECT count FROM incidents WHERE cause = ? AND day = ?',
          key,
          day,
        )[0];
        sql.run(
          'INSERT INTO incidents (cause, day, count) VALUES (?, ?, 1) ON CONFLICT(cause, day) DO UPDATE SET count = count + 1',
          key,
          day,
        );
        return { tell: !seen };
      });
    },

    /**
     * Ends a turn with an error; with `refund`, the run never started, so its message is not counted, and
     * with `unused` that is so for a turn that was handed nothing yet. With `unlessCard`, a turn that shows
     * the visitor a card meanwhile stays as it is.
     */
    failTurn(
      turnId: string,
      code: TErrorCode,
      now: number,
      refund: boolean | 'always' | 'unused' = false,
      unlessCard = false,
    ): boolean {
      return sql.transaction(() => {
        const row = sql.all('SELECT * FROM turns WHERE id = ?', turnId)[0];
        if (!row || !['working', 'confirm'].includes(text(row, 'status'))) return false;
        if (unlessCard && text(row, 'status') === 'confirm') return false;
        sql.run(
          "UPDATE turns SET status = 'failed', error = ?, draft = NULL, updated_at = ? WHERE id = ?",
          code,
          now,
          turnId,
        );
        if (refund === 'unused') {
          if (row.handed === null) refundTurn(row, true);
        } else if (refund) refundTurn(row, refund === 'always');
        return true;
      });
    },

    // Reports and what the operator does with them

    /**
     * Keeps a report with the agent as it was (name, greeting, owner, address), for an agent that is
     * published or was in the last thirty days. It says whether the day still has room to mail it: the
     * report is kept either way.
     */
    addReport(
      slug: string,
      reason: string,
      detail: string,
      reportId: string,
      now: number,
      net?: string,
    ):
      | { kind: 'ok'; report: IReportRecord; kept: boolean; mail: boolean; last: boolean }
      | { kind: 'not_found' } {
      return sql.transaction(() => {
        const row = sql.all(`${agentSelect} WHERE a.slug = ?`, dayOf(now), slug)[0];
        const agent = row ? agentOf(row) : undefined;
        const gone = agent
          ? undefined
          : sql.all('SELECT * FROM gone_agents WHERE slug = ?', slug)[0];
        let snapshot: { id: string; name: string; greeting: string; ownerId: string } | undefined;
        if (agent) {
          // Public now, or was within the last thirty days (the time is set when it stops being public).
          const recent =
            agent.publishedAt !== undefined && now - agent.publishedAt <= REPORT_WINDOW_MS;
          if ((agent.published && !agent.suspended) || recent)
            snapshot = {
              id: agent.id,
              name: agent.name,
              greeting: agent.greeting,
              ownerId: agent.ownerId,
            };
        } else if (gone) {
          const last = gone.last_public_at === null ? undefined : num(gone, 'last_public_at');
          if (
            last !== undefined &&
            now - last <= REPORT_WINDOW_MS &&
            now - num(gone, 'deleted_at') <= GONE_AGENT_MS
          )
            snapshot = {
              id: text(gone, 'agent_id'),
              name: text(gone, 'name'),
              greeting: text(gone, 'greeting'),
              ownerId: text(gone, 'owner_id'),
            };
        }
        if (!snapshot) return { kind: 'not_found' } as const;
        const report: IReportRecord = {
          id: reportId,
          agentId: snapshot.id,
          slug,
          agentName: snapshot.name,
          greeting: snapshot.greeting,
          ownerId: snapshot.ownerId,
          reason,
          detail,
          createdAt: now,
        };
        const day = dayOf(now);
        const reported = (agentId: string) =>
          num(
            sql.all(
              'SELECT count FROM report_days WHERE net = ? AND agent_id = ? AND day = ?',
              net ?? '',
              agentId,
              day,
            )[0] ?? {},
            'count',
          );
        const bumpReported = (agentId: string) =>
          sql.run(
            'INSERT INTO report_days (net, agent_id, day, count) VALUES (?, ?, ?, 1) ON CONFLICT(net, agent_id, day) DO UPDATE SET count = count + 1',
            net ?? '',
            agentId,
            day,
          );
        // One network may keep only so many, of one agent and of all: the rest are not kept.
        if (
          net !== undefined &&
          (reported(snapshot.id) >= REPORTS_PER_NETWORK_AGENT_DAY ||
            reported('*') >= REPORTS_PER_NETWORK_DAY)
        )
          return { kind: 'ok', report, kept: false, mail: false, last: false } as const;
        const first = net === undefined || reported(snapshot.id) === 0;
        if (net !== undefined) {
          bumpReported(snapshot.id);
          bumpReported('*');
        }
        sql.run(
          'INSERT INTO reports (id, agent_id, slug, agent_name, greeting, owner_id, reason, detail, created_at, net) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          report.id,
          report.agentId,
          report.slug,
          report.agentName,
          report.greeting,
          report.ownerId,
          report.reason,
          report.detail,
          report.createdAt,
          net ?? null,
        );
        // One mail a network and agent, and a daily bound for the agent; the last says more wait.
        const mailed = dailyCount(snapshot.id, day, 'reports');
        const mail = first && mailed < REPORTS_PER_DAY;
        if (mail) bumpDaily(snapshot.id, day, 'reports');
        return {
          kind: 'ok',
          report,
          kept: true,
          mail,
          last: mail && mailed + 1 === REPORTS_PER_DAY,
        } as const;
      });
    },

    listReports(
      before: { at: number; id: string } | undefined,
      slug?: string,
    ): { reports: IReportRecord[]; more: boolean } {
      const where = [
        before ? '(created_at < ? OR (created_at = ? AND id < ?))' : '',
        slug ? 'slug = ?' : '',
      ]
        .filter(Boolean)
        .join(' AND ');
      const params: TSqlValue[] = [
        ...(before ? [before.at, before.at, before.id] : []),
        ...(slug ? [slug] : []),
        REPORTS_PAGE + 1,
      ];
      const rows = sql.all(
        `SELECT * FROM reports ${where ? `WHERE ${where}` : ''} ORDER BY created_at DESC, id DESC LIMIT ?`,
        ...params,
      );
      return {
        reports: rows.slice(0, REPORTS_PAGE).map((row) => ({
          id: text(row, 'id'),
          agentId: text(row, 'agent_id'),
          slug: text(row, 'slug'),
          agentName: text(row, 'agent_name'),
          greeting: text(row, 'greeting'),
          ownerId: text(row, 'owner_id'),
          reason: text(row, 'reason'),
          detail: text(row, 'detail'),
          createdAt: num(row, 'created_at'),
        })),
        more: rows.length > REPORTS_PAGE,
      };
    },

    /** Takes down or lifts an owner by their id: it works when the agent that was reported is gone. */
    setOwnerSuspended(
      ownerId: string,
      suspended: boolean,
      now: number = Date.now(),
      digest?: string,
    ): boolean {
      return sql.transaction(() => holdOwner(ownerId, suspended, now, digest));
    },

    /** Conversations of an agent in a time, for a request by a visitor to read or delete theirs. */
    operatorConversations(
      slug: string,
      from: number,
      to: number,
    ): IConversationRecord[] | undefined {
      const agent = sql.all('SELECT id FROM agents WHERE slug = ?', slug)[0];
      if (!agent) return undefined;
      return sql
        .all(
          'SELECT * FROM conversations WHERE agent_id = ? AND tryout = 0 AND last_at >= ? AND created_at <= ? ORDER BY created_at LIMIT ?',
          text(agent, 'id'),
          from,
          to,
          REPORTS_PAGE,
        )
        .map((row) => ({
          id: text(row, 'id'),
          opening: text(row, 'opening'),
          messages: num(row, 'messages'),
          startedAt: num(row, 'created_at'),
          lastAt: num(row, 'last_at'),
        }));
    },

    operatorConversation(
      slug: string,
      conversationId: string,
    ): (IConversationRecord & { turns: IConversationTurnRecord[] }) | undefined {
      const row = sql.all(
        'SELECT c.* FROM conversations c JOIN agents a ON a.id = c.agent_id WHERE a.slug = ? AND c.id = ?',
        slug,
        conversationId,
      )[0];
      if (!row) return undefined;
      return {
        id: text(row, 'id'),
        opening: text(row, 'opening'),
        messages: num(row, 'messages'),
        startedAt: num(row, 'created_at'),
        lastAt: num(row, 'last_at'),
        turns: turnsOf(conversationId),
      };
    },

    operatorDeleteConversation(slug: string, conversationId: string): boolean {
      return sql.transaction(() => {
        const agent = sql.all('SELECT id FROM agents WHERE slug = ?', slug)[0];
        return agent ? removeConversation(text(agent, 'id'), conversationId) : false;
      });
    },

    // Retention

    /** Conversations and turns after their time (left messages stay), spent codes and sessions, old counters. */
    sweep(now: number): void {
      sql.transaction(() => {
        const cutoff = now - RETENTION_MS;
        sql.run(
          'DELETE FROM turns WHERE conversation_id IN (SELECT id FROM conversations WHERE last_at < ?)',
          cutoff,
        );
        sql.run('DELETE FROM conversations WHERE last_at < ?', cutoff);
        sql.run('DELETE FROM turns WHERE created_at < ?', cutoff);
        sql.run('DELETE FROM codes WHERE expires_at < ?', now);
        sql.run('DELETE FROM sessions WHERE expires_at < ?', now);
        const oldest = dayOf(now - COUNTER_RETENTION_DAYS * DAY_MS);
        sql.run('DELETE FROM daily WHERE day < ?', oldest);
        sql.run('DELETE FROM incidents WHERE day < ?', oldest);
        // Counts kept per network or under a digest of an address last as long as the day they count.
        const oldestCode = dayOf(now - CODE_COUNTER_RETENTION_DAYS * DAY_MS);
        for (const table of [
          'owner_daily',
          'visitor_daily',
          'net_daily',
          'code_days',
          'report_days',
          'refund_days',
          'tryout_net_daily',
          'agent_days',
          'unit_days',
        ])
          sql.run(`DELETE FROM ${table} WHERE day < ?`, oldestCode);
        // The code of a network goes from the records with the counts: nothing says which network asked.
        const forgotten = Date.parse(`${oldestCode}T00:00:00Z`);
        sql.run('UPDATE turns SET net = NULL WHERE net IS NOT NULL AND created_at < ?', forgotten);
        sql.run(
          'UPDATE reports SET net = NULL WHERE net IS NOT NULL AND created_at < ?',
          forgotten,
        );
        sql.run('DELETE FROM reports WHERE created_at < ?', now - REPORT_RETENTION_MS);
        sql.run('DELETE FROM gone_agents WHERE deleted_at < ?', now - GONE_AGENT_MS);
      });
    },
  };
}

export type IDeskStore = ReturnType<typeof createStore>;
/** The names a remote caller may invoke. */
export const STORE_METHODS = [
  'ping',
  'issueCode',
  'redeemCode',
  'getSession',
  'endSession',
  'deleteAccount',
  'createAgent',
  'listAgents',
  'getAgent',
  'agentBySlug',
  'updateAgent',
  'setPublished',
  'setSuspended',
  'deleteAgent',
  'listKnowledge',
  'addKnowledge',
  'getKnowledge',
  'updateKnowledge',
  'deleteKnowledge',
  'knowledgeFor',
  'listMessages',
  'markRead',
  'deleteMessage',
  'listConversations',
  'getConversation',
  'beginTurn',
  'getTurn',
  'markSubmitted',
  'recordUnits',
  'handOver',
  'decideReading',
  'openTurns',
  'claimSettle',
  'emailOf',
  'addSteps',
  'setConfirm',
  'claimDecision',
  'completeTurn',
  'failTurn',
  'addReport',
  'listReports',
  'setOwnerSuspended',
  'operatorConversations',
  'operatorConversation',
  'operatorDeleteConversation',
  'deleteConversation',
  'noteFailure',
  'withdrawCode',
  'confirmCode',
  'sweep',
] as const satisfies readonly (keyof IDeskStore)[];

/** The store as the API sees it: every call may cross to the Durable Object, so each answers later. */
export type TRemoteStore = {
  [K in keyof IDeskStore]: IDeskStore[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<R>
    : never;
};

/** The same methods answering at once, for tests and for any caller that holds the store itself. */
export function remoteOf(store: IDeskStore): TRemoteStore {
  const remote: Record<string, unknown> = {};
  for (const name of STORE_METHODS) {
    const method = store[name] as (...args: unknown[]) => unknown;
    remote[name] = async (...args: unknown[]) => method(...args);
  }
  return remote as TRemoteStore;
}
