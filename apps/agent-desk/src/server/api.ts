/**
 * The HTTP API: parse, authorize, limit, call the services, render. No SQL and no call to the platform
 * is written here; those belong to the store and to the chat.
 */
import {
  addressDigest,
  bounded,
  createHttpFrame,
  createSignIn,
  defaultTimeZone,
  errorKind,
  fill,
  json,
  networkDigest,
  randomId,
  safeEqual,
  senderOf,
  validTimeZone,
  type ILimiter,
  type IMail,
  type THandler,
  type TRoute,
} from '@robota-sdk/service-kit';

import {
  ACCENTS,
  LIMITS,
  LOCALES,
  REPORT_REASONS,
  type IAgentList,
  type IMessagePage,
  type IConversationTurn,
  type IAgentSettings,
  type IAgentView,
  type IConversationDetail,
  type IConversationPage,
  type IConversationSummary,
  type IKnowledgeDetail,
  type IKnowledgeView,
  type ILeftMessage,
  type IPublicAgent,
  type TErrorCode,
  type TLocale,
} from '../shared/contract';
import {
  decide,
  MAX_WAIT_SECONDS,
  readTurn,
  say,
  settleOpen,
  Unavailable,
  type IChatAgent,
  type IChatDeps,
  type TPlatform,
} from './chat';
import { importPage, ImportFailed } from './importer';
import { composeCode, composeIncident, composeNotice, composeReport } from './mail';
import { catalog } from './messages';
import { cookies, randomSlug } from './sign-in';
import { isReservedName } from './names';
import type { IAgentFields, IAgentRecord, IKnowledgeRecord, TRemoteStore } from './store';

export interface IApiDeps {
  store: TRemoteStore;
  platform: TPlatform;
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
  /** Whether someone without an account may sign in. */
  signUp: boolean;
  /** Puts the data back as it was at a time; answers with the bookmark that undoes it. */
  restore?: (target: { at: number } | { bookmark: string }) => Promise<{ undo: string }>;
  /** The guide agents (`locale:slug`), which keep the names the service gave them. */
  guides?: readonly string[];
  /** What the platform project's day is worth in units; the shares one network and one owner may use follow from it. */
  dailyUnits?: number;
  /** Print a sign-in code instead of sending it, on a loopback address only. */
  showCodes: boolean;
  show(code: string): void;
  log(event: string, detail: Record<string, unknown>): void;
}

const MAX_BODY_BYTES = 400_000;
const SETTLE_EVERY_MS = 60_000;
/** The default starters that offer to pass a message on, in every language. */
const PASS_ON_STARTERS = LOCALES.map((locale) => catalog(locale).agent.starters[1] ?? '');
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
  visitor_daily_limit: 429,
  paused: 503,
  name_reserved: 422,
  conversation_full: 409,
  limit_reached: 409,
  service_daily_limit: 429,
  busy: 429,
  import_failed: 422,
  unavailable: 503,
  codes_daily_limit: 429,
  agents_daily_limit: 429,
};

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
    timeZone: agent.timeZone,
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
    ...(entry.cut ? { cut: true as const } : {}),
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

export function createApi(deps: IApiDeps): (request: Request) => Promise<Response> {
  const frame = createHttpFrame<TErrorCode>({
    status: STATUS,
    maxBodyBytes: MAX_BODY_BYTES,
    log: deps.log,
    codeOf: (error) => (error instanceof Unavailable ? 'unavailable' : undefined),
  });
  const { refuse, failure, readBody, limited } = frame;
  const signIn = createSignIn(frame, {
    store: deps.store,
    secret: deps.secret,
    cookies,
    locales: LOCALES,
    composeCode: (input) => composeCode({ ...input, from: deps.mailFrom }),
    ...(deps.send ? { send: deps.send } : {}),
    limiters: deps.limiters,
    signUp: deps.signUp,
    showCodes: deps.showCodes,
    show: deps.show,
    now: deps.now,
    log: deps.log,
  });
  const { requireUser } = signIn;

  const chatDeps: IChatDeps = {
    store: deps.store,
    platform: deps.platform,
    now: deps.now,
    sleep: deps.sleep,
    newId: () => randomId(16),
    ...(deps.dailyUnits ? { dailyUnits: deps.dailyUnits } : {}),
    log: deps.log,
    notifyOperator: ({ cause }) => {
      if (deps.operatorEmail)
        deliver(composeIncident({ to: deps.operatorEmail, from: deps.mailFrom, cause }));
    },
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

  function deliver(mail: IMail): void {
    if (!deps.send) {
      deps.log('mail skipped', {});
      return;
    }
    deps.background(
      deps
        .send(mail)
        .catch((error: unknown) => deps.log('mail failed', { kind: errorKind(error) })),
    );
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
      timeZone: agent.timeZone,
      zoneChosen: agent.zoneChosen,
    };
  }

  const deleteAccount: THandler = async ({ request, url }) => {
    const user = await requireUser(request, url);
    await deps.store.deleteAccount(
      user.userId,
      deps.now(),
      await addressDigest(deps.secret, user.email),
    );
    return json({}, 200, { 'set-cookie': cookies.clear(url) });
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
    if (isReservedName(name)) return refuse('name_reserved');
    // A zone this server does not know is as good as none: the default stands, and was not chosen.
    const named = typeof body.timeZone === 'string' && validTimeZone(body.timeZone);
    const zone = named ? (body.timeZone as string) : defaultTimeZone(body.locale);
    const words = catalog(body.locale).agent;
    const fields: IAgentFields & { zoneChosen: boolean } = {
      name,
      purpose,
      greeting:
        bounded(fill(words.greeting, { name }), LIMITS.greetingChars, { multiline: true }) ?? '',
      starters: words.starters.slice(0, LIMITS.starters),
      locale: body.locale,
      accent: 'ink',
      takesMessages: true,
      timeZone: zone,
      zoneChosen: named,
    };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const created = await deps.store.createAgent(
        user.userId,
        { ...fields, id: randomId(12), slug: randomSlug() },
        deps.now(),
      );
      if (created.kind === 'ok') return json(agentView(created.agent, []), 201);
      if (created.kind === 'limit_reached') return refuse('limit_reached');
      // Many agents made in a day: said openly, it names no address.
      if (created.kind === 'daily_limit') return refuse('agents_daily_limit');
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
    'timeZone',
  ];
  const patchAgent: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const agentId = idOf(params[0]);
    const body = await readBody(request);
    if (Object.keys(body).some((key) => !SETTINGS_KEYS.includes(key))) return refuse('invalid');
    const patch: Partial<IAgentFields> = {};
    if ('name' in body) {
      patch.name = bounded(body.name, LIMITS.nameChars) ?? refuse('invalid');
      // Only a name that changes is checked: an agent keeps the name it was allowed, and a guide its own.
      const current = await ownedAgent(user.userId, agentId);
      const guide = (deps.guides ?? []).some((entry) => entry.split(':')[1] === current.slug);
      if (patch.name !== current.name && isReservedName(patch.name, { allowGuides: guide }))
        return refuse('name_reserved');
    }
    if ('purpose' in body)
      patch.purpose =
        bounded(body.purpose, LIMITS.purposeChars, { multiline: true }) ?? refuse('invalid');
    if ('greeting' in body)
      patch.greeting =
        bounded(body.greeting, LIMITS.greetingChars, { multiline: true }) ?? refuse('invalid');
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
    if ('timeZone' in body)
      patch.timeZone =
        typeof body.timeZone === 'string' && validTimeZone(body.timeZone)
          ? body.timeZone
          : refuse('invalid');
    if (patch.takesMessages === false && !('starters' in body)) {
      // The starter that offers to pass a message on has no point when the agent does not.
      const current = await ownedAgent(user.userId, agentId);
      patch.starters = current.starters.filter((starter) => !PASS_ON_STARTERS.includes(starter));
    }
    if (!(await deps.store.updateAgent(user.userId, agentId, patch, deps.now())))
      return refuse('not_found');
    return json(await agentViewOf(user.userId, agentId));
  };

  const deleteAgent: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    if (!(await deps.store.deleteAgent(user.userId, idOf(params[0]), deps.now())))
      return refuse('not_found');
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
    let entry: { title: string; text: string; sourceUrl?: string; cut?: boolean };
    if (typeof body.url === 'string') {
      await limited(deps.limiters.import, user.userId);
      try {
        entry = await importPage(body.url, deps.fetch, `RobotaFrontDesk/1 (+${deps.publicUrl})`);
        if (!entry.cut) delete entry.cut;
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
    const raw = url.searchParams.get('before');
    let before: { at: number; id: string } | undefined;
    if (raw) {
      const match = /^(\d{1,16})\.([A-Za-z0-9_-]{1,64})$/u.exec(raw);
      if (!match) return refuse('invalid');
      before = { at: Number(match[1]), id: match[2] ?? '' };
    }
    const page = await deps.store.listMessages(user.userId, idOf(params[0]), before, deps.now());
    if (!page) return refuse('not_found');
    const last = page.messages[page.messages.length - 1];
    const body: IMessagePage = {
      messages: page.messages.map((message): ILeftMessage => ({
        ...message,
        createdAt: iso(message.createdAt),
      })),
      ...(page.more && last ? { next: `${last.createdAt}.${last.id}` } : {}),
    };
    return json(body);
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
      turns: found.turns.map((turn): IConversationTurn => ({
        text: turn.text,
        ...(turn.reply !== undefined ? { reply: turn.reply } : {}),
        ...(turn.cut ? { cut: true as const } : {}),
        steps: turn.steps,
        ...(turn.error ? { error: turn.error } : {}),
        at: iso(turn.at),
      })),
    };
    return json(body);
  };

  const deleteConversation: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    if (
      !(await deps.store.deleteConversation(
        user.userId,
        idOf(params[0]),
        idOf(params[1]),
        deps.now(),
      ))
    )
      return refuse('not_found');
    return json({});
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
    await limited(deps.limiters.chat, senderOf(request));
    const said = await say(chatDeps, chatAgentOf(agent), {
      turnId,
      net: await networkDigest(deps.secret, senderOf(request)),
      text,
      ...(conversationId ? { conversationId } : {}),
      tryout,
    });
    if (!said.ok) return failure(said.code);
    return json(said.turn, 202);
  }

  const tryAgent: THandler = async ({ request, url, params }) => {
    const user = await requireUser(request, url);
    const agent = await ownedAgent(user.userId, idOf(params[0]));
    // An owner who is taken down cannot use the agent's own words and the model through the try-out.
    if (agent.ownerSuspended) return refuse('forbidden');
    return speak(request, agent, true);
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

  const report: THandler = async ({ request, params }) => {
    const body = await readBody(request);
    const reason = REPORT_REASONS.find((entry) => entry === body.reason);
    const detail = bounded(body.detail, LIMITS.noteChars, { multiline: true, allowEmpty: true });
    if (!reason || detail === undefined || !params[0]) return refuse('invalid');
    await limited(deps.limiters.chat, senderOf(request));
    // Every report is kept, with the agent as it was; only the mail to the operator has a daily bound.
    const net = await networkDigest(deps.secret, senderOf(request));
    const kept = await deps.store.addReport(
      params[0],
      reason,
      detail,
      randomId(12),
      deps.now(),
      net,
    );
    if (kept.kind === 'not_found') return refuse('not_found');
    if (deps.operatorEmail && kept.mail)
      deliver(
        composeReport({
          to: deps.operatorEmail,
          from: deps.mailFrom,
          slug: kept.report.slug,
          url: `${deps.publicUrl}/a/${kept.report.slug}`,
          ownerId: kept.report.ownerId,
          reason,
          detail,
          more: kept.last,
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

  async function requireOperator(request: Request): Promise<void> {
    if (!deps.operatorToken) return refuse('not_found');
    const presented = /^Bearer (.+)$/u.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
    if (!(await safeEqual(deps.secret, presented, deps.operatorToken))) return refuse('forbidden');
  }

  const suspend: THandler = async ({ request, params }) => {
    await requireOperator(request);
    const body = await readBody(request);
    if (typeof body.suspended !== 'boolean') return refuse('invalid');
    if (body.owner !== undefined && typeof body.owner !== 'boolean') return refuse('invalid');
    const owner = body.owner === true;
    const slug = params[0] ?? '';
    // The owner's digest is kept with the hold, so it holds for owners who have not signed in since.
    const known = owner ? await deps.store.agentBySlug(slug, deps.now()) : undefined;
    const digest = known ? await addressDigest(deps.secret, known.ownerEmail) : undefined;
    if (!(await deps.store.setSuspended(slug, body.suspended, owner, deps.now(), digest)))
      return refuse('not_found');
    return json({ slug, suspended: body.suspended, ...(owner ? { owner } : {}) });
  };

  const suspendOwner: THandler = async ({ request, params }) => {
    await requireOperator(request);
    const body = await readBody(request);
    if (typeof body.suspended !== 'boolean') return refuse('invalid');
    const ownerId = idOf(params[0]);
    const email = await deps.store.emailOf(ownerId);
    const digest = email ? await addressDigest(deps.secret, email) : undefined;
    if (!(await deps.store.setOwnerSuspended(ownerId, body.suspended, deps.now(), digest)))
      return refuse('not_found');
    return json({ owner: ownerId, suspended: body.suspended });
  };

  const operatorReports: THandler = async ({ request, url }) => {
    await requireOperator(request);
    const raw = url.searchParams.get('before');
    let before: { at: number; id: string } | undefined;
    if (raw) {
      const match = /^(\d{1,16})\.([A-Za-z0-9_-]{1,64})$/u.exec(raw);
      if (!match) return refuse('invalid');
      before = { at: Number(match[1]), id: match[2] ?? '' };
    }
    const slug = url.searchParams.get('agent') ?? undefined;
    if (slug !== undefined && !/^[a-z0-9]{1,32}$/u.test(slug)) return refuse('invalid');
    const page = await deps.store.listReports(before, slug);
    const last = page.reports[page.reports.length - 1];
    return json({
      reports: page.reports.map((report) => ({ ...report, createdAt: iso(report.createdAt) })),
      ...(page.more && last ? { next: `${last.createdAt}.${last.id}` } : {}),
    });
  };

  const operatorConversations: THandler = async ({ request, url, params }) => {
    await requireOperator(request);
    const from = Date.parse(url.searchParams.get('from') ?? '');
    const to = Date.parse(url.searchParams.get('to') ?? '');
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return refuse('invalid');
    const found = await deps.store.operatorConversations(params[0] ?? '', from, to);
    if (!found) return refuse('not_found');
    return json({ conversations: found.map(summaryView) });
  };

  const operatorConversation: THandler = async ({ request, params }) => {
    await requireOperator(request);
    const found = await deps.store.operatorConversation(params[0] ?? '', idOf(params[1]));
    if (!found) return refuse('not_found');
    return json({
      ...summaryView(found),
      turns: found.turns.map((turn) => ({ ...turn, at: iso(turn.at) })),
    });
  };

  const operatorDeleteConversation: THandler = async ({ request, params }) => {
    await requireOperator(request);
    if (!(await deps.store.operatorDeleteConversation(params[0] ?? '', idOf(params[1]))))
      return refuse('not_found');
    return json({});
  };

  const RESTORE_REACH_MS = 30 * 86_400_000;
  const RESTORE_MIN_AGE_MS = 60_000;
  /**
   * Puts the data back as it was at a time. Guarded against a slip: without `confirm` it only says what it
   * would do and the exact words to confirm it with; the time must be in the past, at least a minute ago
   * and within what the platform can restore.
   */
  const restore: THandler = async ({ request }) => {
    await requireOperator(request);
    const body = await readBody(request);
    const now = deps.now();
    // Either a time to go back to, or the bookmark an earlier restore answered with (to undo it).
    if (typeof body.undo === 'string') {
      if (!/^[A-Za-z0-9._-]{1,200}$/u.test(body.undo) || body.to !== undefined)
        return refuse('invalid');
      const confirm = `restore all data with bookmark ${body.undo}`;
      if (body.confirm !== confirm)
        return json({
          restored: false,
          undo: body.undo,
          confirm,
          note: 'Nothing was changed. Send the same request with this confirm to restore.',
        });
      if (!deps.restore) return refuse('unavailable');
      const back = await deps.restore({ bookmark: body.undo });
      deps.log('restored', { bookmark: true });
      return json({ restored: true, undo: back.undo });
    }
    const at = typeof body.to === 'string' ? Date.parse(body.to) : Number.NaN;
    if (!Number.isFinite(at)) return refuse('invalid');
    if (at > now - RESTORE_MIN_AGE_MS || at < now - RESTORE_REACH_MS) return refuse('invalid');
    const to = new Date(at).toISOString();
    const confirm = `restore all data to ${to}`;
    if (body.confirm !== confirm)
      return json({
        restored: false,
        to,
        confirm,
        note: 'Nothing was changed. Send the same request with this confirm to restore.',
      });
    if (!deps.restore) return refuse('unavailable');
    const { undo } = await deps.restore({ at });
    deps.log('restored', { to });
    return json({ restored: true, to, undo });
  };

  const health: THandler = async () => {
    const schema = await deps.store.ping();
    return json({ ok: true, schema });
  };

  const SEG = '([^/]+)';
  const operator = { bearer: true } as const;
  const routes: TRoute[] = [
    ['GET', /^\/api\/health$/u, health],
    ...signIn.routes,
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
    ['POST', new RegExp(`^/api/operator/agents/${SEG}$`, 'u'), suspend, operator],
    ['POST', new RegExp(`^/api/operator/owners/${SEG}$`, 'u'), suspendOwner, operator],
    ['GET', /^\/api\/operator\/reports$/u, operatorReports, operator],
    [
      'GET',
      new RegExp(`^/api/operator/agents/${SEG}/conversations$`, 'u'),
      operatorConversations,
      operator,
    ],
    [
      'GET',
      new RegExp(`^/api/operator/agents/${SEG}/conversations/${SEG}$`, 'u'),
      operatorConversation,
      operator,
    ],
    [
      'DELETE',
      new RegExp(`^/api/operator/agents/${SEG}/conversations/${SEG}$`, 'u'),
      operatorDeleteConversation,
      operator,
    ],
    ['POST', /^\/api\/operator\/restore$/u, restore, operator],
    ['DELETE', new RegExp(`^/api/agents/${SEG}/conversations/${SEG}$`, 'u'), deleteConversation],
  ];

  const serve = frame.serve(routes);
  // The turns nobody reads are settled when the next request wakes the service, at most once a minute.
  return async (request) => {
    // The round is claimed in the store, so requests that overlap, or reach other instances, do it once.
    deps.background(
      deps.store
        .claimSettle(deps.now(), SETTLE_EVERY_MS)
        .then((claimed) => (claimed ? settleOpen(chatDeps) : undefined))
        .catch(() => undefined),
    );
    return serve(request);
  };
}
