/**
 * The HTTP API: parse, authorize, limit, call the services, render. No SQL and no call to the platform
 * is written here; those belong to the store and to the chat.
 */
import {
  ACCENTS,
  LIMITS,
  LOCALES,
  REPORT_REASONS,
  type IAgentList,
  type ICodeRequest,
  type IAgentSettings,
  type IAgentView,
  type IConversationDetail,
  type IConversationPage,
  type IConversationSummary,
  type IKnowledgeDetail,
  type IKnowledgeView,
  type ILeftMessage,
  type IPublicAgent,
  type ISessionView,
  type TErrorCode,
  type TLocale,
} from '../shared/contract';
import {
  decide,
  MAX_WAIT_SECONDS,
  readTurn,
  say,
  Unavailable,
  type IChatAgent,
  type IChatDeps,
} from './chat';
import { importPage, ImportFailed } from './importer';
import { composeCode, composeNotice, composeReport, type IMail } from './mail';
import { catalog } from './messages';
import { networkOf } from './network';
import type { IPlatform } from './platform';
import {
  clearedCookie,
  hashCode,
  hashToken,
  isLoopbackHost,
  networkDigest,
  newSessionToken,
  randomCode,
  randomId,
  randomSlug,
  readSessionToken,
  requestDigest,
  safeEqual,
  sessionCookie,
} from './sign-in';
import type { IAgentFields, IAgentRecord, IKnowledgeRecord, TRemoteStore } from './store';
import { bounded, fill, normalizeEmail } from './text';

export interface ILimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface IApiDeps {
  store: TRemoteStore;
  platform: IPlatform;
  /** Signs sign-in codes and session tokens; at least 32 characters. */
  secret: string;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** For importing pages. */
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  /** Per network, except `mail`, which counts the codes sent to everyone together. */
  limiters: { signIn?: ILimiter; mail?: ILimiter; chat?: ILimiter; import?: ILimiter };
  /** Sends a message; absent in a local run, where sending is skipped. */
  send?: (mail: IMail) => Promise<void>;
  /** Keeps work going after the response, such as sending a message. */
  background(work: Promise<unknown>): void;
  mailFrom: string;
  operatorEmail?: string;
  operatorToken?: string;
  publicUrl: string;
  /** Print a sign-in code instead of sending it, on a loopback address only. */
  showCodes: boolean;
  show(code: string): void;
  log(event: string, detail: Record<string, unknown>): void;
}

const MAX_BODY_BYTES = 400_000;
const ID = /^[A-Za-z0-9_-]{1,64}$/u;
const TURN_ID = /^[A-Za-z0-9_-]{22,64}$/u;

const STATUS: Record<TErrorCode, number> = {
  invalid: 400,
  signed_out: 401,
  forbidden: 403,
  not_found: 404,
  code_wrong: 401,
  code_expired: 401,
  rate_limited: 429,
  agent_daily_limit: 429,
  owner_daily_limit: 429,
  conversation_full: 409,
  limit_reached: 409,
  service_daily_limit: 429,
  busy: 429,
  import_failed: 422,
  unavailable: 503,
};

class ApiError extends Error {
  constructor(readonly code: TErrorCode) {
    super(code);
  }
}
const refuse = (code: TErrorCode): never => {
  throw new ApiError(code);
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...headers,
    },
  });
}

function failure(code: TErrorCode): Response {
  return json({ error: { code, message: code.replace(/_/gu, ' ') } }, STATUS[code]);
}

/** Writes must come from this site's own pages: browsers send `Sec-Fetch-Site`, older ones `Origin`. */
function sameOrigin(request: Request, url: URL): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site) return site === 'same-origin';
  return request.headers.get('origin') === url.origin;
}

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (!/^application\/json\s*(;|$)/iu.test(request.headers.get('content-type') ?? ''))
    refuse('invalid');
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > MAX_BODY_BYTES) refuse('invalid');
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) refuse('invalid');
  if (text.trim() === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return refuse('invalid');
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return refuse('invalid');
  return parsed as Record<string, unknown>;
}

const iso = (ms: number) => new Date(ms).toISOString();
const isLocale = (value: unknown): value is TLocale => LOCALES.includes(value as TLocale);

function settingsOf(agent: IAgentRecord): IAgentSettings {
  return {
    name: agent.name,
    purpose: agent.purpose,
    greeting: agent.greeting,
    starters: agent.starters,
    locale: agent.locale,
    accent: agent.accent,
    takesMessages: agent.takesMessages,
  };
}

function summaryOf(agent: IAgentRecord) {
  return {
    id: agent.id,
    slug: agent.slug,
    name: agent.name,
    accent: agent.accent,
    published: agent.published,
    suspended: agent.suspended,
    messagesToday: agent.messagesToday,
    unreadMessages: agent.unreadMessages,
    knowledgeEntries: agent.knowledgeEntries,
    updatedAt: iso(agent.updatedAt),
  };
}

function knowledgeView(entry: IKnowledgeRecord): IKnowledgeView {
  return {
    id: entry.id,
    title: entry.title,
    chars: entry.chars,
    ...(entry.sourceUrl ? { sourceUrl: entry.sourceUrl } : {}),
    updatedAt: iso(entry.updatedAt),
  };
}

function agentView(agent: IAgentRecord, knowledge: IKnowledgeRecord[]): IAgentView {
  return {
    ...summaryOf(agent),
    ...settingsOf(agent),
    createdAt: iso(agent.createdAt),
    knowledge: knowledge.map(knowledgeView),
  };
}

function visible(agent: IAgentRecord | undefined): agent is IAgentRecord {
  return agent !== undefined && agent.published && !agent.suspended;
}

function errorKind(error: unknown): string {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code.slice(0, 40) : 'error';
}

type TContext = {
  request: Request;
  url: URL;
  params: string[];
};
type THandler = (context: TContext) => Promise<Response>;

export function createApi(deps: IApiDeps): (request: Request) => Promise<Response> {
  const chatDeps: IChatDeps = {
    store: deps.store,
    platform: deps.platform,
    now: deps.now,
    sleep: deps.sleep,
    newId: () => randomId(16),
    log: deps.log,
    notifyOwner: (input) => {
      deliver(
        composeNotice({
          to: input.agent.ownerEmail,
          from: deps.mailFrom,
          locale: input.agent.locale,
          agent: input.agent.name,
          url: `${deps.publicUrl}/app`,
          name: input.name,
          contact: input.contact,
          note: input.note,
        }),
      );
    },
  };

  function deliver(mail: IMail, devCode?: { code: string; url: URL }): void {
    // A local run may have a mail binding too, one that only writes the mail to a file.
    const shown = devCode && deps.showCodes && isLoopbackHost(devCode.url.hostname);
    if (shown) deps.show(devCode.code);
    if (shown || !deps.send) {
      deps.log('mail skipped', {});
      return;
    }
    deps.background(
      deps
        .send(mail)
        .catch((error: unknown) => deps.log('mail failed', { kind: errorKind(error) })),
    );
  }

  async function limited(limiter: ILimiter | undefined, key: string): Promise<void> {
    if (!limiter) return;
    const { success } = await limiter.limit({ key });
    if (!success) refuse('rate_limited');
  }
  const visitorOf = (request: Request) =>
    networkOf(request.headers.get('cf-connecting-ip') ?? 'unknown');

  async function currentUser(request: Request, url: URL) {
    const token = readSessionToken(request, url);
    if (!token) return undefined;
    const session = await deps.store.getSession(await hashToken(deps.secret, token), deps.now());
    return session;
  }
  async function requireUser(request: Request, url: URL) {
    return (await currentUser(request, url)) ?? refuse('signed_out');
  }
  const idOf = (value: string | undefined): string =>
    value !== undefined && ID.test(value) ? value : refuse('not_found');

  async function ownedAgent(userId: string, agentId: string): Promise<IAgentRecord> {
    return (await deps.store.getAgent(userId, agentId, deps.now())) ?? refuse('not_found');
  }
  async function agentViewOf(userId: string, agentId: string): Promise<IAgentView> {
    const agent = await ownedAgent(userId, agentId);
    const knowledge = (await deps.store.listKnowledge(userId, agentId, deps.now())) ?? [];
    return agentView(agent, knowledge);
  }

  function chatAgentOf(agent: IAgentRecord): IChatAgent {
    return {
      id: agent.id,
      name: agent.name,
      purpose: agent.purpose,
      takesMessages: agent.takesMessages,
      locale: agent.locale,
    };
  }

  // Sign-in

  const requestCode: THandler = async ({ request, url }) => {
    const body = await readBody(request);
    const email = normalizeEmail(body.email);
    if (!email || !isLocale(body.locale)) return refuse('invalid');
    await limited(deps.limiters.signIn, visitorOf(request));
    await limited(deps.limiters.mail, 'everyone');
    const code = randomCode();
    // The answer names the request whether or not a mail goes out, so it tells nothing about either.
    const requestId = randomId(16);
    const issued = await deps.store.issueCode(
      email,
      await networkDigest(deps.secret, visitorOf(request)),
      await requestDigest(deps.secret, requestId),
      await hashCode(deps.secret, email, code),
      deps.now(),
    );
    if (issued === 'ok')
      deliver(composeCode({ to: email, from: deps.mailFrom, code, locale: body.locale }), {
        code,
        url,
      });
    const answer: ICodeRequest = { requestId };
    return json(answer, 202);
  };

  const openSession: THandler = async ({ request, url }) => {
    const body = await readBody(request);
    const email = normalizeEmail(body.email);
    if (!email || typeof body.requestId !== 'string') return refuse('invalid');
    await limited(deps.limiters.signIn, visitorOf(request));
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (!/^\d{6}$/u.test(code)) return refuse('code_wrong');
    const token = newSessionToken();
    const result = await deps.store.redeemCode(
      email,
      await requestDigest(deps.secret, body.requestId.slice(0, 200)),
      await hashCode(deps.secret, email, code),
      await hashToken(deps.secret, token),
      randomId(16),
      deps.now(),
    );
    if (result.kind === 'wrong') return refuse('code_wrong');
    if (result.kind === 'expired') return refuse('code_expired');
    const view: ISessionView = { user: { email } };
    return json(view, 200, { 'set-cookie': sessionCookie(url, token) });
  };

  const sessionView: THandler = async ({ request, url }) => {
    const session = await currentUser(request, url);
    const view: ISessionView = { user: session ? { email: session.email } : null };
    return json(view);
  };

  const signOut: THandler = async ({ request, url }) => {
    const token = readSessionToken(request, url);
    if (token) await deps.store.endSession(await hashToken(deps.secret, token));
    return json({}, 200, { 'set-cookie': clearedCookie(url) });
  };

  const deleteAccount: THandler = async ({ request, url }) => {
    const user = await requireUser(request, url);
    await deps.store.deleteAccount(user.userId);
    return json({}, 200, { 'set-cookie': clearedCookie(url) });
  };

  // Agents

  const listAgents: THandler = async ({ request, url }) => {
    const user = await requireUser(request, url);
    const listed = await deps.store.listAgents(user.userId, deps.now());
    const body: IAgentList = {
      agents: listed.agents.map(summaryOf),
      messagesToday: listed.messagesToday,
    };
    return json(body);
  };

  const createAgent: THandler = async ({ request, url }) => {
    const user = await requireUser(request, url);
    const body = await readBody(request);
    const name = bounded(body.name, LIMITS.nameChars);
    const purpose = bounded(body.purpose, LIMITS.purposeChars, { multiline: true });
    if (!name || !purpose || !isLocale(body.locale)) return refuse('invalid');
    const words = catalog(body.locale).agent;
    const fields: IAgentFields = {
      name,
      purpose,
      greeting: bounded(fill(words.greeting, { name }), LIMITS.greetingChars) ?? '',
      starters: words.starters.slice(0, LIMITS.starters),
      locale: body.locale,
      accent: 'ink',
      takesMessages: true,
    };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const created = await deps.store.createAgent(
        user.userId,
        { ...fields, id: randomId(12), slug: randomSlug() },
        deps.now(),
      );
      if (created.kind === 'ok') return json(agentView(created.agent, []), 201);
      if (created.kind === 'limit_reached') return refuse('limit_reached');
    }
    return refuse('unavailable');
  };

  const getAgent: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    return json(await agentViewOf(user.userId, idOf(params[0])));
  };

  const SETTINGS_KEYS = [
    'name',
    'purpose',
    'greeting',
    'starters',
    'locale',
    'accent',
    'takesMessages',
  ];
  const patchAgent: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const agentId = idOf(params[0]);
    const body = await readBody(request);
    if (Object.keys(body).some((key) => !SETTINGS_KEYS.includes(key))) return refuse('invalid');
    const patch: Partial<IAgentFields> = {};
    if ('name' in body) patch.name = bounded(body.name, LIMITS.nameChars) ?? refuse('invalid');
    if ('purpose' in body)
      patch.purpose =
        bounded(body.purpose, LIMITS.purposeChars, { multiline: true }) ?? refuse('invalid');
    if ('greeting' in body)
      patch.greeting = bounded(body.greeting, LIMITS.greetingChars) ?? refuse('invalid');
    if ('starters' in body) {
      if (!Array.isArray(body.starters) || body.starters.length > LIMITS.starters)
        return refuse('invalid');
      patch.starters = body.starters.map(
        (starter: unknown) => bounded(starter, LIMITS.starterChars) ?? refuse('invalid'),
      );
    }
    if ('locale' in body) patch.locale = isLocale(body.locale) ? body.locale : refuse('invalid');
    if ('accent' in body)
      patch.accent = ACCENTS.find((accent) => accent === body.accent) ?? refuse('invalid');
    if ('takesMessages' in body)
      patch.takesMessages =
        typeof body.takesMessages === 'boolean' ? body.takesMessages : refuse('invalid');
    if (!(await deps.store.updateAgent(user.userId, agentId, patch, deps.now())))
      return refuse('not_found');
    return json(await agentViewOf(user.userId, agentId));
  };

  const deleteAgent: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    if (!(await deps.store.deleteAgent(user.userId, idOf(params[0])))) return refuse('not_found');
    return json({});
  };

  const publish: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const agentId = idOf(params[0]);
    const body = await readBody(request);
    if (typeof body.published !== 'boolean') return refuse('invalid');
    if (!(await deps.store.setPublished(user.userId, agentId, body.published, deps.now())))
      return refuse('not_found');
    return json(await agentViewOf(user.userId, agentId));
  };

  // Knowledge

  const addKnowledge: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const agentId = idOf(params[0]);
    const body = await readBody(request);
    await ownedAgent(user.userId, agentId);
    let entry: { title: string; text: string; sourceUrl?: string };
    if (typeof body.url === 'string') {
      await limited(deps.limiters.import, user.userId);
      try {
        entry = await importPage(body.url, deps.fetch, `RobotaDesk/1 (+${deps.publicUrl})`);
      } catch (error) {
        if (!(error instanceof ImportFailed)) deps.log('import failed', { kind: errorKind(error) });
        return refuse('import_failed');
      }
    } else {
      const title = bounded(body.title, LIMITS.knowledgeTitleChars);
      const text = bounded(body.text, LIMITS.knowledgeChars, { multiline: true });
      if (!title || !text) return refuse('invalid');
      entry = { title, text };
    }
    const added = await deps.store.addKnowledge(
      user.userId,
      agentId,
      { id: randomId(12), ...entry },
      deps.now(),
    );
    if (added === 'not_found') return refuse('not_found');
    if (added === 'limit_reached') return refuse('limit_reached');
    return json(knowledgeView(added), 201);
  };

  const getKnowledge: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const entry = await deps.store.getKnowledge(
      user.userId,
      idOf(params[0]),
      idOf(params[1]),
      deps.now(),
    );
    if (!entry) return refuse('not_found');
    const detail: IKnowledgeDetail = { ...knowledgeView(entry), text: entry.text };
    return json(detail);
  };

  const putKnowledge: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const body = await readBody(request);
    const title = bounded(body.title, LIMITS.knowledgeTitleChars);
    const text = bounded(body.text, LIMITS.knowledgeChars, { multiline: true });
    if (!title || !text) return refuse('invalid');
    const updated = await deps.store.updateKnowledge(
      user.userId,
      idOf(params[0]),
      idOf(params[1]),
      { title, text },
      deps.now(),
    );
    if (updated === 'not_found') return refuse('not_found');
    if (updated === 'limit_reached') return refuse('limit_reached');
    return json(knowledgeView(updated));
  };

  const deleteKnowledge: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    if (
      !(await deps.store.deleteKnowledge(user.userId, idOf(params[0]), idOf(params[1]), deps.now()))
    )
      return refuse('not_found');
    return json({});
  };

  // Messages left and conversations

  const listMessages: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const found = await deps.store.listMessages(user.userId, idOf(params[0]), deps.now());
    if (!found) return refuse('not_found');
    const messages: ILeftMessage[] = found.map((message) => ({
      ...message,
      createdAt: iso(message.createdAt),
    }));
    return json({ messages });
  };

  const readMessage: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    await readBody(request);
    if (!(await deps.store.markRead(user.userId, idOf(params[0]), idOf(params[1]), deps.now())))
      return refuse('not_found');
    return json({});
  };

  const deleteMessage: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    if (
      !(await deps.store.deleteMessage(user.userId, idOf(params[0]), idOf(params[1]), deps.now()))
    )
      return refuse('not_found');
    return json({});
  };

  const summaryView = (conversation: {
    id: string;
    opening: string;
    messages: number;
    startedAt: number;
    lastAt: number;
  }): IConversationSummary => ({
    id: conversation.id,
    opening: conversation.opening,
    messages: conversation.messages,
    startedAt: iso(conversation.startedAt),
    lastAt: iso(conversation.lastAt),
  });

  const listConversations: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const raw = url.searchParams.get('before');
    let before: { lastAt: number; id: string } | undefined;
    if (raw) {
      const match = /^(\d{1,16})\.([A-Za-z0-9_-]{1,64})$/u.exec(raw);
      if (!match) return refuse('invalid');
      before = { lastAt: Number(match[1]), id: match[2] ?? '' };
    }
    const page = await deps.store.listConversations(
      user.userId,
      idOf(params[0]),
      before,
      deps.now(),
    );
    if (!page) return refuse('not_found');
    const last = page.conversations[page.conversations.length - 1];
    const body: IConversationPage = {
      conversations: page.conversations.map(summaryView),
      ...(page.more && last ? { next: `${last.lastAt}.${last.id}` } : {}),
    };
    return json(body);
  };

  const getConversation: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const found = await deps.store.getConversation(
      user.userId,
      idOf(params[0]),
      idOf(params[1]),
      deps.now(),
    );
    if (!found) return refuse('not_found');
    const body: IConversationDetail = {
      ...summaryView(found),
      turns: found.turns.map((turn) => ({
        text: turn.text,
        ...(turn.reply !== undefined ? { reply: turn.reply } : {}),
        at: iso(turn.at),
      })),
    };
    return json(body);
  };

  // Talking to an agent

  async function speak(request: Request, agent: IAgentRecord, tryout: boolean): Promise<Response> {
    const body = await readBody(request);
    const text = bounded(body.text, LIMITS.messageChars, { multiline: true });
    const turnId = typeof body.turnId === 'string' && TURN_ID.test(body.turnId) ? body.turnId : '';
    if (!text || !turnId) return refuse('invalid');
    const conversationId =
      body.conversationId === undefined
        ? undefined
        : typeof body.conversationId === 'string' && ID.test(body.conversationId)
          ? body.conversationId
          : refuse('invalid');
    await limited(deps.limiters.chat, visitorOf(request));
    const said = await say(chatDeps, chatAgentOf(agent), {
      turnId,
      text,
      ...(conversationId ? { conversationId } : {}),
      tryout,
    });
    if (!said.ok) return failure(said.code);
    return json(said.turn, 202);
  }

  const tryAgent: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    return speak(request, await ownedAgent(user.userId, idOf(params[0])), true);
  };

  async function publicAgent(slug: string | undefined): Promise<IAgentRecord> {
    const agent = slug ? await deps.store.agentBySlug(slug, deps.now()) : undefined;
    return visible(agent) ? agent : refuse('not_found');
  }

  const getPublic: THandler = async ({ params }) => {
    const agent = await publicAgent(params[0]);
    const body: IPublicAgent = {
      slug: agent.slug,
      name: agent.name,
      greeting: agent.greeting,
      starters: agent.starters,
      locale: agent.locale,
      accent: agent.accent,
    };
    return json(body, 200, { 'cache-control': 'no-cache' });
  };

  const sayPublic: THandler = async ({ request, params }) =>
    speak(request, await publicAgent(params[0]), false);

  const report: THandler = async ({ request, url, params }) => {
    const body = await readBody(request);
    const reason = REPORT_REASONS.find((entry) => entry === body.reason);
    const detail = bounded(body.detail, LIMITS.noteChars, { multiline: true, allowEmpty: true });
    if (!reason || detail === undefined) return refuse('invalid');
    const agent = params[0] ? await deps.store.agentBySlug(params[0], deps.now()) : undefined;
    if (!agent || !agent.published) return refuse('not_found');
    await limited(deps.limiters.chat, visitorOf(request));
    if (deps.operatorEmail && (await deps.store.reportSlot(agent.id, deps.now())))
      deliver(
        composeReport({
          to: deps.operatorEmail,
          from: deps.mailFrom,
          slug: agent.slug,
          url: `${url.origin}/a/${agent.slug}`,
          reason,
          detail,
        }),
      );
    return json({}, 202);
  };

  // Turns

  const getTurn: THandler = async ({ url, params }) => {
    const id = params[0] ?? '';
    if (!TURN_ID.test(id)) return refuse('not_found');
    const wait = Math.min(
      Math.floor(Number(url.searchParams.get('wait') ?? 0)) || 0,
      MAX_WAIT_SECONDS,
    );
    const turn = await readTurn(chatDeps, id, wait);
    return turn ? json(turn) : refuse('not_found');
  };

  const decideTurn: THandler = async ({ request, params }) => {
    const id = params[0] ?? '';
    if (!TURN_ID.test(id)) return refuse('not_found');
    const body = await readBody(request);
    if (typeof body.approve !== 'boolean') return refuse('invalid');
    for (const key of ['name', 'contact', 'note'])
      if (body[key] !== undefined && typeof body[key] !== 'string') return refuse('invalid');
    const decided = await decide(chatDeps, id, {
      approve: body.approve,
      ...(typeof body.name === 'string' ? { name: body.name } : {}),
      ...(typeof body.contact === 'string' ? { contact: body.contact } : {}),
      ...(typeof body.note === 'string' ? { note: body.note } : {}),
    });
    return decided.ok ? json(decided.turn) : failure(decided.code);
  };

  // Operator

  const suspend: THandler = async ({ request, params }) => {
    if (!deps.operatorToken) return refuse('not_found');
    const presented = /^Bearer (.+)$/u.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
    if (!(await safeEqual(deps.secret, presented, deps.operatorToken))) return refuse('forbidden');
    const body = await readBody(request);
    if (typeof body.suspended !== 'boolean') return refuse('invalid');
    if (body.owner !== undefined && typeof body.owner !== 'boolean') return refuse('invalid');
    const owner = body.owner === true;
    const slug = params[0] ?? '';
    if (!(await deps.store.setSuspended(slug, body.suspended, owner, deps.now())))
      return refuse('not_found');
    return json({ slug, suspended: body.suspended, ...(owner ? { owner } : {}) });
  };

  const health: THandler = async () => {
    const schema = await deps.store.ping();
    return json({ ok: true, schema });
  };

  const SEG = '([^/]+)';
  const routes: [string, RegExp, THandler, { operator?: true }?][] = [
    ['GET', /^\/api\/health$/u, health],
    ['GET', /^\/api\/session$/u, sessionView],
    ['POST', /^\/api\/session\/code$/u, requestCode],
    ['POST', /^\/api\/session$/u, openSession],
    ['DELETE', /^\/api\/session$/u, signOut],
    ['DELETE', /^\/api\/account$/u, deleteAccount],
    ['GET', /^\/api\/agents$/u, listAgents],
    ['POST', /^\/api\/agents$/u, createAgent],
    ['GET', new RegExp(`^/api/agents/${SEG}$`, 'u'), getAgent],
    ['PATCH', new RegExp(`^/api/agents/${SEG}$`, 'u'), patchAgent],
    ['DELETE', new RegExp(`^/api/agents/${SEG}$`, 'u'), deleteAgent],
    ['PUT', new RegExp(`^/api/agents/${SEG}/published$`, 'u'), publish],
    ['POST', new RegExp(`^/api/agents/${SEG}/knowledge$`, 'u'), addKnowledge],
    ['GET', new RegExp(`^/api/agents/${SEG}/knowledge/${SEG}$`, 'u'), getKnowledge],
    ['PUT', new RegExp(`^/api/agents/${SEG}/knowledge/${SEG}$`, 'u'), putKnowledge],
    ['DELETE', new RegExp(`^/api/agents/${SEG}/knowledge/${SEG}$`, 'u'), deleteKnowledge],
    ['GET', new RegExp(`^/api/agents/${SEG}/messages$`, 'u'), listMessages],
    ['PUT', new RegExp(`^/api/agents/${SEG}/messages/${SEG}/read$`, 'u'), readMessage],
    ['DELETE', new RegExp(`^/api/agents/${SEG}/messages/${SEG}$`, 'u'), deleteMessage],
    ['GET', new RegExp(`^/api/agents/${SEG}/conversations$`, 'u'), listConversations],
    ['GET', new RegExp(`^/api/agents/${SEG}/conversations/${SEG}$`, 'u'), getConversation],
    ['POST', new RegExp(`^/api/agents/${SEG}/try$`, 'u'), tryAgent],
    ['GET', new RegExp(`^/api/public/${SEG}$`, 'u'), getPublic],
    ['POST', new RegExp(`^/api/public/${SEG}/messages$`, 'u'), sayPublic],
    ['POST', new RegExp(`^/api/public/${SEG}/reports$`, 'u'), report],
    ['GET', new RegExp(`^/api/turns/${SEG}$`, 'u'), getTurn],
    ['POST', new RegExp(`^/api/turns/${SEG}/decision$`, 'u'), decideTurn],
    ['POST', new RegExp(`^/api/operator/agents/${SEG}$`, 'u'), suspend, { operator: true }],
  ];

  return async (request) => {
    const url = new URL(request.url);
    try {
      for (const [method, pattern, handler, options] of routes) {
        if (request.method !== method) continue;
        const match = pattern.exec(url.pathname);
        if (!match) continue;
        // A bearer token is not something another site can make a browser send.
        if (method !== 'GET' && !options?.operator && !sameOrigin(request, url))
          return refuse('forbidden');
        const params = match.slice(1).map((part) => {
          try {
            return decodeURIComponent(part);
          } catch {
            return '';
          }
        });
        return await handler({ request, url, params });
      }
      return failure('not_found');
    } catch (error) {
      if (error instanceof ApiError) return failure(error.code);
      if (error instanceof Unavailable) return failure('unavailable');
      deps.log('unexpected error', {
        kind: errorKind(error),
        name: (error as Error | undefined)?.name ?? '',
      });
      return failure('unavailable');
    }
  };
}
