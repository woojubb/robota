/**
 * What the page and the server say to each other. Every path is same-origin under `/api`, bodies are
 * JSON, and a refusal is `{ error: { code, message } }`: the page shows its own words for a code, so a
 * message is only for logs and developers.
 */
export type TLocale = 'en' | 'ko';
export const LOCALES: readonly TLocale[] = ['en', 'ko'];

/** Bounds both sides check: the page to guide, the server to refuse. */
export const LIMITS = {
  agentsPerOwner: 3,
  nameChars: 40,
  purposeChars: 2_000,
  greetingChars: 300,
  starters: 4,
  starterChars: 80,
  knowledgeEntries: 50,
  knowledgeTitleChars: 120,
  /** One entry's text. */
  knowledgeChars: 60_000,
  /** All of an agent's knowledge together. */
  knowledgeTotalChars: 300_000,
  messageChars: 2_000,
  /** Visitor messages in one conversation. */
  conversationMessages: 40,
  /** Messages an agent answers in a UTC day, its owner's tries included. */
  agentMessagesPerDay: 100,
  /** The same for all agents of one owner together, deleted ones included. */
  ownerMessagesPerDay: 200,
  /** What one network may ask one agent in a UTC day, so nobody can use up an agent alone. */
  visitorMessagesPerDay: 40,
  contactChars: 120,
  /** As long as a visitor's message, so whatever they wrote can be passed on whole. */
  noteChars: 2_000,
  /** How long a conversation is kept after its last message. */
  conversationDays: 90,
} as const;

export type TErrorCode =
  | 'invalid'
  | 'signed_out'
  | 'forbidden'
  | 'not_found'
  | 'code_wrong'
  | 'code_expired'
  | 'rate_limited'
  /** This agent answered as many messages as it may today. */
  | 'agent_daily_limit'
  /** Told to the owner only: all of their agents together answered as many as they may today. */
  | 'owner_daily_limit'
  /** This visitor's network asked this agent as much as it may today; others are still answered. */
  | 'visitor_daily_limit'
  /** This network asked for as many sign-in codes as it may today, whoever they were for. */
  | 'codes_daily_limit'
  /** The owner made as many agents as they may in a day, also counting those deleted since. */
  | 'agents_daily_limit'
  /** The conversation is as long as it may get; a new one can start. */
  | 'conversation_full'
  /** The owner already has as many agents, entries or characters as allowed. */
  | 'limit_reached'
  /** Everyone's free capacity for today is used up. */
  | 'service_daily_limit'
  /**
   * Nobody is answered for now and trying again shortly does not help; the operator has been told. The
   * message is not counted.
   */
  | 'paused'
  /** Too many are being answered right now; trying again shortly works. */
  | 'busy'
  /** The name would pass for the service itself. */
  | 'name_reserved'
  | 'import_failed'
  | 'unavailable';

export interface IErrorBody {
  error: { code: TErrorCode; message: string };
}

// Signing in: a six-digit code by email, then a cookie the page cannot read.

export interface ISessionView {
  user: { email: string } | null;
  /** Whether someone new may sign in; who has an account always may. */
  signUp: boolean;
}
/** POST /api/session/code → ICodeRequest (202), the same kind of answer for every well-formed address. */
export interface IRequestCodeBody {
  email: string;
  locale: TLocale;
}
/**
 * Names one request for a code, also when no mail was sent. The code of that mail opens a session only
 * together with it, so nobody can guess at a code somebody else asked for, nor use it up.
 */
export interface ICodeRequest {
  requestId: string;
}
/** POST /api/session → ISessionView. DELETE /api/session signs out; DELETE /api/account deletes everything. */
export interface IOpenSessionBody {
  email: string;
  code: string;
  /** Of the latest request the page made for this address. */
  requestId: string;
}

// The owner's side. Every path names an agent the signed-in owner has; another's is `not_found`.

export interface IAgentSettings {
  name: string;
  /** What the agent is for and how it should behave, in the owner's words. */
  purpose: string;
  greeting: string;
  /** Questions a visitor can start with. */
  starters: string[];
  /** The language of the page around the chat; the agent answers in the visitor's language. */
  locale: TLocale;
  accent: TAccent;
  /** Whether the agent may offer to pass a message to the owner. */
  takesMessages: boolean;
  /** An IANA name, such as `Asia/Seoul`: what day and hour it is where the owner is. */
  timeZone: string;
}
export const ACCENTS = ['ink', 'moss', 'clay', 'ocean', 'plum'] as const;
export type TAccent = (typeof ACCENTS)[number];

export interface IAgentSummary {
  id: string;
  /** The public address: `/a/<slug>`. */
  slug: string;
  name: string;
  accent: TAccent;
  published: boolean;
  /** Taken down by the operator; the owner sees it, visitors do not. */
  suspended: boolean;
  messagesToday: number;
  unreadMessages: number;
  knowledgeEntries: number;
  updatedAt: string;
}

/** The owner's agents, and what they all answered today of `ownerMessagesPerDay`. */
export interface IAgentList {
  agents: IAgentSummary[];
  messagesToday: number;
}

export interface IAgentView extends IAgentSummary, IAgentSettings {
  createdAt: string;
  knowledge: IKnowledgeView[];
}

export interface IKnowledgeView {
  id: string;
  title: string;
  chars: number;
  /** The page it was imported from. */
  sourceUrl?: string;
  /** The page was longer than an entry may be, so its end is missing. */
  cut?: true;
  updatedAt: string;
}
export interface IKnowledgeDetail extends IKnowledgeView {
  text: string;
}

/**
 * GET /api/agents → IAgentList
 * POST /api/agents { name, purpose, locale, timeZone? } → IAgentView (201)
 * GET /api/agents/:id → IAgentView · PATCH (any of IAgentSettings) → IAgentView · DELETE → {}
 * PUT /api/agents/:id/published { published } → IAgentView
 * POST /api/agents/:id/knowledge IAddKnowledgeBody → IKnowledgeView (201); a page that was imported before
 *   takes the place of its earlier entry and keeps its id
 * GET /api/agents/:id/knowledge/:entryId → IKnowledgeDetail
 * PUT /api/agents/:id/knowledge/:entryId { title, text } → IKnowledgeView · DELETE → {}
 * GET /api/agents/:id/messages?before=<cursor> → IMessagePage, newest first
 * PUT /api/agents/:id/messages/:messageId/read {} → {} · DELETE → {}
 * GET /api/agents/:id/conversations?before=<cursor> → IConversationPage
 * GET /api/agents/:id/conversations/:conversationId → IConversationDetail
 * DELETE /api/agents/:id/conversations/:conversationId → {}: the conversation and what was left in it
 * POST /api/agents/:id/try ISayBody → ITurnView (202): talks to the agent as it is now, published or not
 */
export interface ICreateAgentBody {
  name: string;
  purpose: string;
  locale: TLocale;
  /** The browser's; `Asia/Seoul` or `UTC` by the locale when it names none. */
  timeZone?: string;
}
export type IAddKnowledgeBody = { title: string; text: string } | { url: string };

/** What a visitor asked the agent to pass on. */
export interface ILeftMessage {
  id: string;
  name: string;
  contact: string;
  note: string;
  read: boolean;
  conversationId: string;
  createdAt: string;
}

export interface IMessagePage {
  messages: ILeftMessage[];
  next?: string;
}

export interface IConversationSummary {
  id: string;
  /** The visitor's first message, shortened. */
  opening: string;
  messages: number;
  startedAt: string;
  lastAt: string;
}
export interface IConversationPage {
  conversations: IConversationSummary[];
  next?: string;
}
/** With each answer, what the agent looked up for it and what went wrong. */
export interface IConversationTurn {
  text: string;
  reply?: string;
  cut?: true;
  steps: TTurnStep[];
  error?: TErrorCode;
  at: string;
}
export interface IConversationDetail extends IConversationSummary {
  turns: IConversationTurn[];
}

// A visitor's side. No sign-in: an unguessable conversation id and turn id are what a visitor holds.

/** GET /api/public/:slug → IPublicAgent; an unpublished or suspended agent is `not_found`. */
export interface IPublicAgent {
  slug: string;
  name: string;
  greeting: string;
  starters: string[];
  locale: TLocale;
  accent: TAccent;
}

/** POST /api/public/:slug/messages → ITurnView (202). Without a conversation id it starts one. */
export interface ISayBody {
  /**
   * Chosen by the page, unguessable and URL-safe (22 to 64 characters), as it is what a visitor holds of the
   * turn. Sending the same id and text again answers with the same turn and counts once, so a message whose
   * answer was lost is safe to repeat; a new try after a failed turn takes a new id.
   */
  turnId: string;
  text: string;
  conversationId?: string;
}

/**
 * POST /api/public/:slug/reports { reason, detail } → {} (202). Reports are kept for the operator, also
 * about an agent that was published and no longer is; what one network sends beyond a few a day is not.
 */
export const REPORT_REASONS = ['deceptive', 'harmful', 'personal_data', 'other'] as const;
export interface IReportBody {
  reason: (typeof REPORT_REASONS)[number];
  detail: string;
}

/**
 * One visitor message and the agent's work on it.
 * GET /api/turns/:turnId?wait=<seconds, at most 20> → as soon as it changes.
 * POST /api/turns/:turnId/decision { approve, name?, contact?, note? } → ITurnView: the visitor sends the
 * message, possibly edited, or declines.
 */
export interface ITurnView {
  id: string;
  conversationId: string;
  /** `confirm`: the agent drafted a message for its owner and waits for the visitor. */
  status: 'working' | 'confirm' | 'done' | 'failed';
  /**
   * What the agent did so far, in order. A `message` step with `sent` means the message has reached the
   * owner, also when the turn itself failed afterwards: it must not be offered again.
   */
  steps: TTurnStep[];
  draft?: { name: string; contact: string; note: string };
  reply?: string;
  /** The reply reached its longest length and stops before its end. */
  cut?: true;
  error?: TErrorCode;
}
/** `all`: the knowledge is small enough that the agent read every entry, whatever the words matched. */
export type TTurnStep =
  | { kind: 'search'; query: string; titles: string[]; all?: true }
  | { kind: 'message'; sent: boolean };

export interface IDecisionBody {
  approve: boolean;
  name?: string;
  contact?: string;
  note?: string;
}
