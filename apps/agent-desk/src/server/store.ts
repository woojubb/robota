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
import { codePoints } from './text';

export type TSqlValue = string | number | null;
export type TRow = Record<string, TSqlValue>;

export interface ISql {
  all(sql: string, ...params: TSqlValue[]): TRow[];
  run(sql: string, ...params: TSqlValue[]): void;
  /** Everything inside commits together; a throw undoes it all. */
  transaction<T>(fn: () => T): T;
}

/** 2: codes and their counters are kept per network; turns say whether their run was submitted; owners can be suspended. */
const SCHEMA_VERSION = 2;
const DAY_MS = 86_400_000;
export const CODE_LIFETIME_MS = 10 * 60_000;
export const CODE_RESEND_MS = 60_000;
/** Per address and requesting network. */
export const CODES_PER_DAY = 5;
export const CODES_PER_ADDRESS_DAY = 20;
export const GUESSES_PER_NETWORK_DAY = 10;
export const GUESSES_PER_ADDRESS_DAY = 200;
/** The row of a counter that holds an address's total over all networks. */
const EVERY_NETWORK = '*';
export const CODE_TRIES = 5;
export const SESSION_LIFETIME_MS = 30 * DAY_MS;
export const OWNER_NOTICES_PER_DAY = 20;
export const REPORTS_PER_DAY = 10;
export const HISTORY_TURNS = 20;
export const RETENTION_MS = LIMITS.conversationDays * DAY_MS;
/** A turn nobody has touched this long is given up on, so a vanished visitor cannot wedge a conversation. */
export const STALE_TURN_MS = 15 * 60_000;
const COUNTER_RETENTION_DAYS = 7;
const CODE_COUNTER_RETENTION_DAYS = 2;
export const PAGE_SIZE = 20;
const MESSAGES_LISTED = 200;
const OPENING_CHARS = 80;

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, suspended INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id)',
  'CREATE TABLE IF NOT EXISTS codes (email TEXT NOT NULL, net TEXT NOT NULL, hash TEXT NOT NULL, issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, tries INTEGER NOT NULL, spent INTEGER NOT NULL, PRIMARY KEY (email, net))',
  'CREATE TABLE IF NOT EXISTS code_days (email TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (email, net, day))',
  'CREATE TABLE IF NOT EXISTS guess_days (email TEXT NOT NULL, net TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (email, net, day))',
  'CREATE TABLE IF NOT EXISTS agents (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, purpose TEXT NOT NULL, greeting TEXT NOT NULL, starters TEXT NOT NULL, locale TEXT NOT NULL, accent TEXT NOT NULL, takes_messages INTEGER NOT NULL, published INTEGER NOT NULL, suspended INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS agents_owner ON agents (owner_id)',
  'CREATE TABLE IF NOT EXISTS knowledge (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL, chars INTEGER NOT NULL, source_url TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS knowledge_agent ON knowledge (agent_id, created_at)',
  'CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, tryout INTEGER NOT NULL, opening TEXT NOT NULL, messages INTEGER NOT NULL, created_at INTEGER NOT NULL, last_at INTEGER NOT NULL)',
  'CREATE INDEX IF NOT EXISTS conversations_agent ON conversations (agent_id, last_at)',
  'CREATE INDEX IF NOT EXISTS conversations_last ON conversations (last_at)',
  'CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, agent_id TEXT NOT NULL, status TEXT NOT NULL, text TEXT NOT NULL, reply TEXT, error TEXT, steps TEXT NOT NULL, draft TEXT, decision TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, submitted INTEGER NOT NULL DEFAULT 1)',
  'CREATE INDEX IF NOT EXISTS turns_conversation ON turns (conversation_id, created_at)',
  'CREATE TABLE IF NOT EXISTS left_messages (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, conversation_id TEXT NOT NULL, turn_id TEXT NOT NULL, tool_call_id TEXT NOT NULL, name TEXT NOT NULL, contact TEXT NOT NULL, note TEXT NOT NULL, read INTEGER NOT NULL, created_at INTEGER NOT NULL, UNIQUE (turn_id, tool_call_id))',
  'CREATE INDEX IF NOT EXISTS left_messages_agent ON left_messages (agent_id, created_at)',
  'CREATE TABLE IF NOT EXISTS owner_daily (owner_id TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL, PRIMARY KEY (owner_id, day))',
  'CREATE TABLE IF NOT EXISTS daily (agent_id TEXT NOT NULL, day TEXT NOT NULL, messages INTEGER NOT NULL DEFAULT 0, notices INTEGER NOT NULL DEFAULT 0, reports INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (agent_id, day))',
];

export const TABLES = [
  'users',
  'sessions',
  'codes',
  'code_days',
  'guess_days',
  'agents',
  'knowledge',
  'conversations',
  'turns',
  'left_messages',
  'daily',
  'owner_daily',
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
}
export interface IAgentRecord extends IAgentFields {
  id: string;
  ownerId: string;
  ownerEmail: string;
  slug: string;
  published: boolean;
  suspended: boolean;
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
export interface IDraft {
  callId: string;
  name: string;
  contact: string;
  note: string;
}
export interface IDecision {
  callId: string;
  approve: boolean;
  name: string;
  contact: string;
  note: string;
}
export type TStoredStep = { key: string; step: TTurnStep };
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
  agent: {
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

export type TIssueCode = 'ok' | 'too_soon' | 'daily_limit';
export type TRedeem = { kind: 'ok'; userId: string } | { kind: 'wrong' } | { kind: 'expired' };
export type TBegin =
  | {
      kind: 'ok';
      conversationId: string;
      history: { text: string; reply: string }[];
      /** Present when the turn existed already: nothing was counted. */
      existing?: { status: TTurnState; submitted: boolean };
    }
  | { kind: 'not_found' | 'busy' | 'conversation_full' | 'agent_daily_limit' | 'invalid' };
export type TClaim =
  | { kind: 'claimed'; decision: IDecision; notify: boolean; messageId?: string }
  | { kind: 'taken'; decision: IDecision }
  | { kind: 'not_waiting' };

const text = (row: TRow, key: string): string => String(row[key] ?? '');
const num = (row: TRow, key: string): number => Number(row[key] ?? 0);

/** Brings a database written by an older version up to this one, in place. */
function migrate(sql: ISql, from: number): void {
  if (from < 2) {
    // Codes were kept per address only; the old ones are short-lived and are dropped.
    sql.run('DROP TABLE IF EXISTS codes');
    sql.run('DROP TABLE IF EXISTS code_days');
    sql.run('ALTER TABLE turns ADD COLUMN submitted INTEGER NOT NULL DEFAULT 1');
    sql.run('ALTER TABLE users ADD COLUMN suspended INTEGER NOT NULL DEFAULT 0');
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

  function counter(table: 'code_days' | 'guess_days', email: string, net: string, day: string) {
    return num(
      sql.all(
        `SELECT count FROM ${table} WHERE email = ? AND net = ? AND day = ?`,
        email,
        net,
        day,
      )[0] ?? {},
      'count',
    );
  }
  function bump(table: 'code_days' | 'guess_days', email: string, net: string, day: string) {
    sql.run(
      `INSERT INTO ${table} (email, net, day, count) VALUES (?, ?, ?, 1) ON CONFLICT(email, net, day) DO UPDATE SET count = count + 1`,
      email,
      net,
      day,
    );
  }

  /** Gives back the message of a turn whose run never started. */
  function refundTurn(row: TRow): void {
    const day = dayOf(num(row, 'created_at'));
    bumpDaily(text(row, 'agent_id'), day, 'messages', -1);
    sql.run(
      'UPDATE owner_daily SET messages = MAX(0, messages - 1) WHERE day = ? AND owner_id = (SELECT owner_id FROM agents WHERE id = ?)',
      day,
      text(row, 'agent_id'),
    );
    sql.run(
      'UPDATE conversations SET messages = MAX(0, messages - 1) WHERE id = ?',
      text(row, 'conversation_id'),
    );
  }

  function removeAgentRows(agentId: string): void {
    sql.run('DELETE FROM knowledge WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM turns WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM conversations WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM left_messages WHERE agent_id = ?', agentId);
    sql.run('DELETE FROM daily WHERE agent_id = ?', agentId);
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
      agent: {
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

  /** The latest finished exchanges of a conversation before a turn, oldest first. */
  function historyOf(conversationId: string, before: number, exceptTurn: string) {
    return sql
      .all(
        "SELECT text, reply FROM turns WHERE conversation_id = ? AND status = 'done' AND reply IS NOT NULL AND created_at <= ? AND id <> ? ORDER BY created_at DESC, id DESC LIMIT ?",
        conversationId,
        before,
        exceptTurn,
        HISTORY_TURNS,
      )
      .map((turn) => ({ text: text(turn, 'text'), reply: text(turn, 'reply') }))
      .reverse();
  }

  const readTurn = (turnId: string): ITurnRecord | undefined => {
    const row = sql.all(
      'SELECT t.*, c.tryout AS tryout, a.name AS a_name, a.purpose AS a_purpose, a.locale AS a_locale, ' +
        'a.takes_messages AS a_takes, a.slug AS a_slug, a.published AS a_published, a.suspended AS a_suspended, ' +
        'u.suspended AS u_suspended, u.email AS a_owner_email ' +
        'FROM turns t JOIN conversations c ON c.id = t.conversation_id ' +
        'JOIN agents a ON a.id = t.agent_id JOIN users u ON u.id = a.owner_id WHERE t.id = ?',
      turnId,
    )[0];
    return row ? turnOf(row) : undefined;
  };

  return {
    ping(): true {
      sql.all('SELECT 1 AS ok');
      return true;
    },

    // Sign-in

    /**
     * A code belongs to an address and the network that asked for it; a new one replaces only that
     * network's own, so a stranger asking for codes cannot spend the owner's. One per minute and a few a
     * day for each address and network, and a larger number over all networks.
     */
    issueCode(email: string, net: string, hash: string, now: number): TIssueCode {
      return sql.transaction(() => {
        const day = dayOf(now);
        const previous = sql.all(
          'SELECT issued_at FROM codes WHERE email = ? AND net = ?',
          email,
          net,
        )[0];
        if (previous && now - num(previous, 'issued_at') < CODE_RESEND_MS) return 'too_soon';
        if (
          counter('code_days', email, net, day) >= CODES_PER_DAY ||
          counter('code_days', email, EVERY_NETWORK, day) >= CODES_PER_ADDRESS_DAY
        )
          return 'daily_limit';
        bump('code_days', email, net, day);
        bump('code_days', email, EVERY_NETWORK, day);
        sql.run(
          'INSERT INTO codes (email, net, hash, issued_at, expires_at, tries, spent) VALUES (?, ?, ?, ?, ?, 0, 0) ' +
            'ON CONFLICT(email, net) DO UPDATE SET hash = excluded.hash, issued_at = excluded.issued_at, expires_at = excluded.expires_at, tries = 0, spent = 0',
          email,
          net,
          hash,
          now,
          now + CODE_LIFETIME_MS,
        );
        return 'ok';
      });
    },

    /**
     * Checks a code against every live code of the address and, when one is right, spends them all and
     * opens a session, creating the user on first use. A wrong try counts against the guessing network's
     * own code (five end it) and against a daily budget for the network and for all networks together;
     * past it the answer is `expired`.
     */
    redeemCode(
      email: string,
      net: string,
      hash: string,
      sessionHash: string,
      userId: string,
      now: number,
    ): TRedeem {
      return sql.transaction(() => {
        const day = dayOf(now);
        if (
          counter('guess_days', email, net, day) >= GUESSES_PER_NETWORK_DAY ||
          counter('guess_days', email, EVERY_NETWORK, day) >= GUESSES_PER_ADDRESS_DAY
        )
          return { kind: 'expired' } as const;
        const live = sql.all(
          'SELECT hash FROM codes WHERE email = ? AND spent = 0 AND expires_at > ? AND tries < ?',
          email,
          now,
          CODE_TRIES,
        );
        if (live.length === 0) return { kind: 'expired' } as const;
        if (!live.some((row) => text(row, 'hash') === hash)) {
          sql.run('UPDATE codes SET tries = tries + 1 WHERE email = ? AND net = ?', email, net);
          bump('guess_days', email, net, day);
          bump('guess_days', email, EVERY_NETWORK, day);
          return { kind: 'wrong' } as const;
        }
        sql.run('UPDATE codes SET spent = 1 WHERE email = ?', email);
        sql.run(
          'INSERT OR IGNORE INTO users (id, email, created_at) VALUES (?, ?, ?)',
          userId,
          email,
          now,
        );
        const user = sql.all('SELECT id FROM users WHERE email = ?', email)[0];
        const id = text(user ?? {}, 'id');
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
    deleteAccount(userId: string): void {
      sql.transaction(() => {
        const user = sql.all('SELECT email FROM users WHERE id = ?', userId)[0];
        for (const agent of sql.all('SELECT id FROM agents WHERE owner_id = ?', userId))
          removeAgentRows(text(agent, 'id'));
        sql.run('DELETE FROM sessions WHERE user_id = ?', userId);
        sql.run('DELETE FROM owner_daily WHERE owner_id = ?', userId);
        if (user) {
          sql.run('DELETE FROM codes WHERE email = ?', text(user, 'email'));
          sql.run('DELETE FROM code_days WHERE email = ?', text(user, 'email'));
          sql.run('DELETE FROM guess_days WHERE email = ?', text(user, 'email'));
        }
        sql.run('DELETE FROM users WHERE id = ?', userId);
      });
    },

    // Agents

    createAgent(
      ownerId: string,
      agent: IAgentFields & { id: string; slug: string },
      now: number,
    ): { kind: 'ok'; agent: IAgentRecord } | { kind: 'limit_reached' | 'slug_taken' } {
      return sql.transaction(() => {
        const owned = num(
          sql.all('SELECT COUNT(*) AS n FROM agents WHERE owner_id = ?', ownerId)[0] ?? {},
          'n',
        );
        if (owned >= LIMITS.agentsPerOwner) return { kind: 'limit_reached' } as const;
        if (sql.all('SELECT 1 FROM agents WHERE slug = ?', agent.slug).length > 0)
          return { kind: 'slug_taken' } as const;
        sql.run(
          'INSERT INTO agents (id, owner_id, slug, name, purpose, greeting, starters, locale, accent, takes_messages, published, suspended, created_at, updated_at) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)',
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
          now,
          now,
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
        ownerId,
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
          'UPDATE agents SET name = ?, purpose = ?, greeting = ?, starters = ?, locale = ?, accent = ?, takes_messages = ?, updated_at = ? WHERE id = ?',
          next.name,
          next.purpose,
          next.greeting,
          JSON.stringify(next.starters),
          next.locale,
          next.accent,
          next.takesMessages ? 1 : 0,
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
        sql.run(
          'UPDATE agents SET published = ?, updated_at = ? WHERE id = ?',
          published ? 1 : 0,
          now,
          agentId,
        );
        return ownedAgent(ownerId, agentId, now);
      });
    },

    /** Takes an agent down, or with `owner` every agent of its owner, those they publish later too. */
    setSuspended(slug: string, suspended: boolean, owner: boolean, now: number): boolean {
      return sql.transaction(() => {
        const row = sql.all('SELECT id, owner_id FROM agents WHERE slug = ?', slug)[0];
        if (!row) return false;
        if (owner)
          sql.run(
            'UPDATE users SET suspended = ? WHERE id = ?',
            suspended ? 1 : 0,
            text(row, 'owner_id'),
          );
        else
          sql.run(
            'UPDATE agents SET suspended = ?, updated_at = ? WHERE slug = ?',
            suspended ? 1 : 0,
            now,
            slug,
          );
        return true;
      });
    },

    deleteAgent(ownerId: string, agentId: string): boolean {
      return sql.transaction(() => {
        const row = sql.all(
          'SELECT id FROM agents WHERE id = ? AND owner_id = ?',
          agentId,
          ownerId,
        )[0];
        if (!row) return false;
        removeAgentRows(agentId);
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
      entry: { id: string; title: string; text: string; sourceUrl?: string },
      now: number,
    ): IKnowledgeRecord | 'not_found' | 'limit_reached' {
      return sql.transaction(() => {
        if (!ownedAgent(ownerId, agentId, now)) return 'not_found' as const;
        const totals =
          sql.all(
            'SELECT COUNT(*) AS n, COALESCE(SUM(chars), 0) AS chars FROM knowledge WHERE agent_id = ?',
            agentId,
          )[0] ?? {};
        const chars = codePoints(entry.text);
        if (
          num(totals, 'n') >= LIMITS.knowledgeEntries ||
          num(totals, 'chars') + chars > LIMITS.knowledgeTotalChars
        )
          return 'limit_reached' as const;
        sql.run(
          'INSERT INTO knowledge (id, agent_id, title, text, chars, source_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          entry.id,
          agentId,
          entry.title,
          entry.text,
          chars,
          entry.sourceUrl ?? null,
          now,
          now,
        );
        sql.run('UPDATE agents SET updated_at = ? WHERE id = ?', now, agentId);
        return knowledgeOf(sql.all('SELECT * FROM knowledge WHERE id = ?', entry.id)[0] ?? {});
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
          'UPDATE knowledge SET title = ?, text = ?, chars = ?, updated_at = ? WHERE id = ?',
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

    listMessages(ownerId: string, agentId: string, now: number): ILeftMessageRecord[] | undefined {
      if (!ownedAgent(ownerId, agentId, now)) return undefined;
      return sql
        .all(
          'SELECT * FROM left_messages WHERE agent_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
          agentId,
          MESSAGES_LISTED,
        )
        .map((row) => ({
          id: text(row, 'id'),
          name: text(row, 'name'),
          contact: text(row, 'contact'),
          note: text(row, 'note'),
          read: num(row, 'read') === 1,
          conversationId: text(row, 'conversation_id'),
          createdAt: num(row, 'created_at'),
        }));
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
    ):
      | (IConversationRecord & { turns: { text: string; reply?: string; at: number }[] })
      | undefined {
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
        turns: sql
          .all(
            'SELECT text, reply, created_at FROM turns WHERE conversation_id = ? ORDER BY created_at, id',
            conversationId,
          )
          .map((turn) => ({
            text: text(turn, 'text'),
            ...(turn.reply === null ? {} : { reply: text(turn, 'reply') }),
            at: num(turn, 'created_at'),
          })),
      };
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
      now: number;
    }): TBegin {
      return sql.transaction(() => {
        const { now } = input;
        const owner = sql.all('SELECT owner_id FROM agents WHERE id = ?', input.agentId)[0];
        if (!owner) return { kind: 'not_found' } as const;
        const ownerId = text(owner, 'owner_id');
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
        let history: { text: string; reply: string }[] = [];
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
            // A message whose run never started was not answered: it is given back.
            if (num(turn, 'submitted') === 0) refundTurn(turn);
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
            ownerId,
            day,
          )[0] ?? {},
          'messages',
        );
        if (ownerToday >= LIMITS.ownerMessagesPerDay) return { kind: 'agent_daily_limit' } as const;
        bumpDaily(input.agentId, day, 'messages');
        sql.run(
          'INSERT INTO owner_daily (owner_id, day, messages) VALUES (?, ?, 1) ON CONFLICT(owner_id, day) DO UPDATE SET messages = messages + 1',
          ownerId,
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
        sql.run(
          "INSERT INTO turns (id, conversation_id, agent_id, status, text, steps, created_at, updated_at, submitted) VALUES (?, ?, ?, 'working', ?, '[]', ?, ?, 0)",
          input.turnId,
          conversationId,
          input.agentId,
          input.text,
          now,
          now,
        );
        return { kind: 'ok', conversationId, history } as const;
      });
    },

    getTurn: readTurn,

    /** The run of the turn is with the platform now. */
    markSubmitted(turnId: string): void {
      sql.run('UPDATE turns SET submitted = 1 WHERE id = ?', turnId);
    },

    /** Records what the agent did, once per tool call however many readers see it. */
    addSteps(turnId: string, steps: TStoredStep[], now: number): void {
      sql.transaction(() => {
        const row = sql.all('SELECT steps FROM turns WHERE id = ?', turnId)[0];
        if (!row) return;
        const known = JSON.parse(text(row, 'steps')) as TStoredStep[];
        const fresh = steps.filter((step) => !known.some((entry) => entry.key === step.key));
        if (fresh.length === 0) return;
        sql.run(
          'UPDATE turns SET steps = ?, updated_at = ? WHERE id = ?',
          JSON.stringify([...known, ...fresh]),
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

    completeTurn(turnId: string, reply: string, now: number): void {
      sql.run(
        "UPDATE turns SET status = 'done', reply = ?, draft = NULL, updated_at = ? WHERE id = ? AND status IN ('working', 'confirm')",
        reply,
        now,
        turnId,
      );
    },

    /** Ends a turn with an error; with `refund`, the run never started, so its message is not counted. */
    failTurn(turnId: string, code: TErrorCode, now: number, refund = false): void {
      sql.transaction(() => {
        const row = sql.all('SELECT * FROM turns WHERE id = ?', turnId)[0];
        if (!row || !['working', 'confirm'].includes(text(row, 'status'))) return;
        sql.run(
          "UPDATE turns SET status = 'failed', error = ?, draft = NULL, updated_at = ? WHERE id = ?",
          code,
          now,
          turnId,
        );
        if (refund) refundTurn(row);
      });
    },

    /** Whether an abuse report may be mailed today for this agent. */
    reportSlot(agentId: string, now: number): boolean {
      return sql.transaction(() => {
        const day = dayOf(now);
        if (dailyCount(agentId, day, 'reports') >= REPORTS_PER_DAY) return false;
        bumpDaily(agentId, day, 'reports');
        return true;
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
        sql.run('DELETE FROM owner_daily WHERE day < ?', oldest);
        const oldestCode = dayOf(now - CODE_COUNTER_RETENTION_DAYS * DAY_MS);
        sql.run('DELETE FROM code_days WHERE day < ?', oldestCode);
        sql.run('DELETE FROM guess_days WHERE day < ?', oldestCode);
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
  'addSteps',
  'setConfirm',
  'claimDecision',
  'completeTurn',
  'failTurn',
  'reportSlot',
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
