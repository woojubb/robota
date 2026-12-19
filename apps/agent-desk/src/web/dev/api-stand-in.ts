import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Plugin } from 'vite';

import {
  ACCENTS,
  LIMITS,
  type IAgentList,
  type IAgentSummary,
  type IAgentView,
  type ICodeRequest,
  type ICreateAgentBody,
  type IConversationDetail,
  type IDecisionBody,
  type IKnowledgeDetail,
  type ILeftMessage,
  type IOpenSessionBody,
  type IPublicAgent,
  type ISayBody,
  type ITurnView,
  type TAccent,
  type TErrorCode,
  type TLocale,
} from '../../shared/contract';

/**
 * The service as far as the pages can tell, in the memory of the development server, so they can be
 * built and looked at on their own. It is never part of a build.
 *
 * Sign in with any address and the code 123456; an address that starts with `new` has no agents yet.
 * An address that starts with `full` has used up the day's answers, partly with an agent since deleted.
 * A message with `lost` in it arrives, but its first two answers do not; `lost6` loses the first six.
 * `DESK_GUIDE=off` leaves out the agent on the front page.
 */
const CODE = '123456';
const CODE_RESEND_MS = 60_000;
const CODE_LIFETIME_MS = 10 * 60_000;
const STEP_MS = Number(process.env.DESK_STEP_MS ?? 900);
/** How long a drafted message can be sent; shorter by `DESK_CARD_MS` to see one that waited too long. */
const CARD_MS = Number(process.env.DESK_CARD_MS ?? 15 * 60_000);

interface IScript {
  match?: string[];
  searches?: { query: string; titles: string[] }[];
  draft?: NonNullable<ITurnView['draft']>;
  reply?: string;
  declined?: string;
  error?: TErrorCode;
  /** The answer after a message that was sent does not come. */
  silent?: boolean;
}
interface ITalker {
  name: string;
  greeting: string;
  starters: string[];
  accent: string;
  exchanges: IScript[];
  fallback: IScript;
}
interface IAgentFixture extends ITalker {
  slug: string;
  purpose: string;
  takesMessages: boolean;
  published: boolean;
  messagesToday: number;
  knowledge: { title: string; text: string; size: number; sourceUrl?: string }[];
  messages: { name: string; contact: string; note: string; minutesAgo: number; read: boolean }[];
  conversations: { minutesAgo: number; turns: { text: string; reply?: string }[] }[];
}
interface IFixture {
  guide: ITalker;
  agents: IAgentFixture[];
}

interface IAgentRecord {
  owner: string;
  view: IAgentView;
  texts: Map<string, string>;
  messages: ILeftMessage[];
  conversations: IConversationDetail[];
  script: ITalker;
}
interface ITurnRecord {
  view: ITurnView;
  text: string;
  /** Answers still to lose on their way back. */
  lose: number;
  script: IScript;
  /** What happens next, one change at a time. */
  queue: ((turn: ITurnView) => ITurnView)[];
  changeAt: number;
}

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: TErrorCode,
  ) {
    super(code);
  }
}

const fixture = (locale: TLocale) =>
  JSON.parse(
    readFileSync(new URL(`./__fixtures__/${locale}.json`, import.meta.url), 'utf8'),
  ) as IFixture;
const newId = () => randomBytes(8).toString('hex');
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function createDesk() {
  const agents = new Map<string, IAgentRecord>();
  const turns = new Map<string, ITurnRecord>();
  const sessions = new Map<string, string>();
  /** The latest request of each address that brought a mail; only that one's code works. */
  const codeRequests = new Map<string, { requestId: string; at: number }>();
  const owners = new Set<string>();
  /** Answers of agents that are gone, which count for their owner all the same. */
  const deleted = new Map<string, number>();

  function add(owner: string, locale: TLocale, from: IAgentFixture) {
    const texts = new Map<string, string>();
    const knowledge = from.knowledge.map(({ title, text, size, sourceUrl }, index) => {
      const id = newId();
      texts.set(id, text);
      return { id, title, chars: size, sourceUrl, updatedAt: minutesAgo(index * 900 + 60) };
    });
    const id = newId();
    const conversations = from.conversations.map(({ minutesAgo: ago, turns: said }) => ({
      id: newId(),
      opening: said[0]?.text ?? '',
      messages: said.length,
      startedAt: minutesAgo(ago + said.length),
      lastAt: minutesAgo(ago),
      turns: said.map((turn, index) => ({ ...turn, at: minutesAgo(ago + said.length - index) })),
    }));
    const record: IAgentRecord = {
      owner,
      texts,
      script: from,
      conversations,
      messages: from.messages.map((message) => ({
        id: newId(),
        name: message.name,
        contact: message.contact,
        note: message.note,
        read: message.read,
        conversationId: conversations[0]?.id ?? newId(),
        createdAt: minutesAgo(message.minutesAgo),
      })),
      view: {
        id,
        slug: from.slug,
        name: from.name,
        purpose: from.purpose,
        greeting: from.greeting,
        starters: from.starters,
        accent: from.accent as TAccent,
        locale,
        takesMessages: from.takesMessages,
        published: from.published,
        suspended: false,
        messagesToday: from.messagesToday,
        unreadMessages: from.messages.filter(({ read }) => !read).length,
        knowledgeEntries: knowledge.length,
        updatedAt: minutesAgo(60),
        createdAt: minutesAgo(20_000),
        knowledge,
      },
    };
    agents.set(id, record);
    return record;
  }

  /** The data of one owner, in the language the code was asked for in. */
  function open(email: string, locale: TLocale) {
    if (owners.has(email)) return;
    owners.add(email);
    if (email.startsWith('new')) return;
    if (email.startsWith('full')) deleted.set(email, LIMITS.ownerMessagesPerDay);
    for (const from of fixture(locale).agents) {
      const taken = [...agents.values()].some(({ view }) => view.slug === from.slug);
      add(email, locale, taken ? { ...from, slug: newId().slice(0, 10) } : from);
    }
  }
  for (const locale of ['en', 'ko'] as const) {
    open(`demo-${locale}@example.com`, locale);
    const { guide } = fixture(locale);
    add('desk', locale, {
      ...guide,
      slug: `guide${locale}x23`,
      purpose: '',
      takesMessages: true,
      published: true,
      messagesToday: 0,
      knowledge: [],
      messages: [],
      conversations: [],
    });
  }

  const total = (owner: string) => {
    const own = [...agents.values()].filter((record) => record.owner === owner);
    const sum = own.reduce(
      (count, { view }) => count + view.messagesToday,
      deleted.get(owner) ?? 0,
    );
    return Math.min(sum, LIMITS.ownerMessagesPerDay);
  };

  /** `own`: the owner tries their agent, and is told which of the two limits it was. */
  function say(record: IAgentRecord, body: ISayBody, own = false): ITurnView {
    const { turnId, text, conversationId } = body;
    if (!text?.trim() || text.length > LIMITS.messageChars) throw new Refusal(400, 'invalid');
    if (!/^[\w-]{22,64}$/u.test(turnId)) throw new Refusal(400, 'invalid');
    const again = turns.get(turnId);
    if (again) {
      if (again.text !== text) throw new Refusal(400, 'invalid');
      if (again.lose-- > 0) throw new Refusal(503, 'unavailable');
      return again.view;
    }
    for (const turn of turns.values()) {
      lapse(turn);
      const { view } = turn;
      const open = view.status === 'working' || view.status === 'confirm';
      if (open && view.conversationId === conversationId) throw new Refusal(429, 'busy');
    }
    if (record.view.messagesToday >= LIMITS.agentMessagesPerDay)
      throw new Refusal(429, 'agent_daily_limit');
    if (total(record.owner) >= LIMITS.ownerMessagesPerDay)
      throw new Refusal(429, own ? 'owner_daily_limit' : 'agent_daily_limit');
    const words = text.toLowerCase();
    const script =
      record.script.exchanges.find(({ match }) => match?.some((word) => words.includes(word))) ??
      record.script.fallback;
    record.view.messagesToday += 1;
    const view: ITurnView = {
      id: turnId,
      conversationId: conversationId ?? newId(),
      status: 'working',
      steps: [],
    };
    const queue: ITurnRecord['queue'] = (script.searches ?? []).flatMap((search) => [
      (turn) => ({ ...turn, steps: [...turn.steps, { kind: 'search', ...search, titles: [] }] }),
      (turn) => ({
        ...turn,
        steps: turn.steps.map((step, index) =>
          index === turn.steps.length - 1 && step.kind === 'search' ? { ...step, ...search } : step,
        ),
      }),
    ]);
    queue.push((turn) => {
      if (script.error) return { ...turn, status: 'failed', error: script.error };
      if (script.draft) return { ...turn, status: 'confirm', draft: script.draft };
      return { ...turn, status: 'done', reply: script.reply };
    });
    const lost = /lost(\d*)/u.exec(words);
    const lose = lost ? Number(lost[1] || 2) - 1 : 0;
    turns.set(view.id, { view, text, lose, script, queue, changeAt: Date.now() + STEP_MS });
    if (lost) throw new Refusal(503, 'unavailable');
    return view;
  }

  /** A card nobody decided about ends the turn, and its message goes nowhere. */
  function lapse(turn: ITurnRecord) {
    if (turn.view.status !== 'confirm' || Date.now() < turn.changeAt - STEP_MS + CARD_MS) return;
    const { draft: _, ...rest } = turn.view;
    turn.view = { ...rest, status: 'failed', error: 'unavailable' };
  }

  async function read(id: string, seconds: number): Promise<ITurnView> {
    const turn = turns.get(id);
    if (!turn) throw new Refusal(404, 'not_found');
    lapse(turn);
    const until = Date.now() + seconds * 1000;
    while (turn.view.status === 'working' && Date.now() < until) {
      if (Date.now() < turn.changeAt) {
        await wait(60);
        continue;
      }
      const next = turn.queue.shift();
      if (!next) break;
      turn.view = next(turn.view);
      turn.changeAt = Date.now() + STEP_MS;
      break;
    }
    return turn.view;
  }

  function decide(id: string, { approve }: IDecisionBody): ITurnView {
    const turn = turns.get(id);
    if (!turn) throw new Refusal(404, 'not_found');
    lapse(turn);
    if (turn.view.status !== 'confirm') return turn.view;
    const { draft: _, ...rest } = turn.view;
    turn.view = {
      ...rest,
      status: 'working',
      steps: [...turn.view.steps, { kind: 'message', sent: approve }],
    };
    turn.queue = [
      (view) =>
        turn.script.silent
          ? { ...view, status: 'failed', error: 'unavailable' }
          : {
              ...view,
              status: 'done',
              reply: approve ? turn.script.reply : turn.script.declined,
            },
    ];
    turn.changeAt = Date.now() + STEP_MS;
    return turn.view;
  }

  const bySlug = (slug: string) => {
    const record = [...agents.values()].find(({ view }) => view.slug === slug);
    if (!record?.view.published || record.view.suspended) throw new Refusal(404, 'not_found');
    return record;
  };
  const summary = ({ view }: IAgentRecord): IAgentSummary => {
    const { id, slug, name, accent, published, suspended, messagesToday, updatedAt } = view;
    const { unreadMessages, knowledgeEntries } = view;
    return {
      ...{ id, slug, name, accent, published, suspended, messagesToday, updatedAt },
      ...{ unreadMessages, knowledgeEntries },
    };
  };

  return async function answer(
    method: string,
    path: string[],
    query: URLSearchParams,
    body: unknown,
    session: string | undefined,
  ): Promise<{ status?: number; body: unknown; session?: string | null }> {
    const [area, first, second, third, fourth] = path;
    const email = session ? sessions.get(session) : undefined;

    if (area === 'session' && first === 'code') {
      const asked = body as { email: string; locale: TLocale };
      open(asked.email, asked.locale);
      const answer: ICodeRequest = { requestId: newId() };
      const latest = codeRequests.get(asked.email);
      // Within a minute no other mail goes out, and the answer does not tell. The code of the earlier
      // request then is the one that works.
      if (!latest || Date.now() - latest.at >= CODE_RESEND_MS)
        codeRequests.set(asked.email, { ...answer, at: Date.now() });
      return { status: 202, body: answer };
    }
    if (area === 'session') {
      if (method === 'GET') return { body: { user: email ? { email } : null } };
      if (method === 'DELETE') return { body: {}, session: null };
      const asked = body as IOpenSessionBody;
      const latest = codeRequests.get(asked.email);
      if (latest?.requestId !== asked.requestId || Date.now() - latest.at >= CODE_LIFETIME_MS)
        throw new Refusal(401, 'code_expired');
      if (asked.code !== CODE) throw new Refusal(401, 'code_wrong');
      codeRequests.delete(asked.email);
      const token = newId();
      sessions.set(token, asked.email);
      open(asked.email, 'en');
      return { body: { user: { email: asked.email } }, session: token };
    }
    if (area === 'public' && first) {
      const { view, ...record } = bySlug(first);
      if (second === 'messages')
        return { status: 202, body: say({ ...record, view }, body as ISayBody) };
      if (second === 'reports') return { status: 202, body: {} };
      const { slug, name, greeting, starters, locale, accent } = view;
      return { body: { slug, name, greeting, starters, locale, accent } satisfies IPublicAgent };
    }
    if (area === 'turns' && first) {
      if (second === 'decision') return { body: decide(first, body as IDecisionBody) };
      return { body: await read(first, Math.min(20, Number(query.get('wait') ?? 0))) };
    }

    if (!email) throw new Refusal(401, 'signed_out');
    if (area === 'account') {
      for (const [id, { owner }] of agents) if (owner === email) agents.delete(id);
      owners.delete(email);
      return { body: {}, session: null };
    }
    if (area !== 'agents') throw new Refusal(404, 'not_found');
    const own = [...agents.values()].filter(({ owner }) => owner === email);
    if (!first) {
      if (method === 'GET')
        return {
          body: { agents: own.map(summary), messagesToday: total(email) } satisfies IAgentList,
        };
      if (own.length >= LIMITS.agentsPerOwner) throw new Refusal(409, 'limit_reached');
      const { name, purpose, locale } = body as ICreateAgentBody;
      const example = fixture(locale).agents[1]!;
      const { view } = add(email, locale, {
        ...example,
        slug: newId().slice(0, 10),
        name,
        purpose,
        accent: ACCENTS[1],
        messagesToday: 0,
      });
      return { status: 201, body: view };
    }
    const record = own.find(({ view }) => view.id === first);
    if (!record) throw new Refusal(404, 'not_found');
    const { view } = record;
    const touch = (change: Partial<IAgentView>) => {
      Object.assign(view, change, { updatedAt: new Date().toISOString() });
      return view;
    };
    if (!second) {
      if (method === 'DELETE') {
        agents.delete(first);
        deleted.set(email, (deleted.get(email) ?? 0) + view.messagesToday);
      }
      return { body: method === 'PATCH' ? touch(body as Partial<IAgentView>) : view };
    }
    if (second === 'try') return { status: 202, body: say(record, body as ISayBody, true) };
    if (second === 'published') return { body: touch(body as { published: boolean }) };
    if (second === 'messages') {
      const unread = () => record.messages.filter(({ read: seen }) => !seen).length;
      if (!third) return { body: { messages: record.messages } };
      if (fourth === 'read')
        record.messages = record.messages.map((message) =>
          message.id === third ? { ...message, read: true } : message,
        );
      else record.messages = record.messages.filter(({ id }) => id !== third);
      touch({ unreadMessages: unread() });
      return { body: {} };
    }
    if (second === 'conversations') {
      if (third) {
        const found = record.conversations.find(({ id }) => id === third);
        if (!found) throw new Refusal(404, 'not_found');
        return { body: found };
      }
      return {
        body: { conversations: record.conversations.map(({ turns: _, ...rest }) => rest) },
      };
    }
    if (second !== 'knowledge') throw new Refusal(404, 'not_found');

    const set = (knowledge: IAgentView['knowledge']) =>
      touch({ knowledge, knowledgeEntries: knowledge.length });
    if (!third) {
      if (view.knowledge.length >= LIMITS.knowledgeEntries) throw new Refusal(409, 'limit_reached');
      const given = body as { title?: string; text?: string; url?: string };
      if (given.url) {
        await wait(1_200);
        if (given.url.includes('broken')) throw new Refusal(422, 'import_failed');
      }
      const text = given.text ?? view.purpose.repeat(8);
      const entry = {
        id: newId(),
        title: given.title ?? new URL(given.url!).pathname.split('/').at(-1) ?? given.url!,
        chars: [...text].length,
        sourceUrl: given.url,
        updatedAt: new Date().toISOString(),
      };
      record.texts.set(entry.id, text);
      set([entry, ...view.knowledge]);
      return { status: 201, body: entry };
    }
    const entry = view.knowledge.find(({ id }) => id === third);
    if (!entry) throw new Refusal(404, 'not_found');
    if (method === 'DELETE') {
      set(view.knowledge.filter(({ id }) => id !== third));
      return { body: {} };
    }
    if (method === 'PUT') {
      const { title, text } = body as { title: string; text: string };
      record.texts.set(third, text);
      const saved = { ...entry, title, chars: [...text].length };
      set(view.knowledge.map((other) => (other.id === third ? saved : other)));
      return { body: saved };
    }
    return { body: { ...entry, text: record.texts.get(third) ?? '' } satisfies IKnowledgeDetail };
  };
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : undefined;
}

export function apiStandIn(): Plugin {
  return {
    name: 'desk:api-stand-in',
    apply: 'serve',
    configureServer(server) {
      const answer = createDesk();
      const respond = async (request: IncomingMessage, response: ServerResponse) => {
        const url = new URL(request.url ?? '/', 'http://localhost');
        const session = /desk_session=(\w+)/u.exec(request.headers.cookie ?? '')?.[1];
        let status = 200;
        let body: unknown;
        try {
          const path = url.pathname.split('/').slice(2).filter(Boolean).map(decodeURIComponent);
          const result = await answer(
            request.method ?? 'GET',
            path,
            url.searchParams,
            await readBody(request),
            session,
          );
          ({ status = 200, body } = result);
          if (result.session !== undefined)
            response.setHeader(
              'set-cookie',
              `desk_session=${result.session ?? ''}; Path=/; HttpOnly; SameSite=Lax${result.session ? '' : '; Max-Age=0'}`,
            );
        } catch (error) {
          const refusal = error instanceof Refusal ? error : new Refusal(500, 'unavailable');
          if (refusal !== error) server.config.logger.error(String(error));
          status = refusal.status;
          body = { error: { code: refusal.code, message: refusal.code } };
        }
        response.statusCode = status;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify(body));
      };
      server.middlewares.use((request, response, next) => {
        // Mounting on `/api` would also take the module `/api.ts`.
        if (request.url?.startsWith('/api/')) void respond(request, response);
        else next();
      });
      // The addresses the server answers with one of the two pages.
      server.middlewares.use((request, _response, next) => {
        const [path = '/', query] = (request.url ?? '/').split('?');
        const page = /^\/a\/[^/]+$/u.test(path)
          ? '/chat.html'
          : /^\/(?:ko|en|terms|privacy|app(?:\/.*)?)?$/u.test(path)
            ? '/index.html'
            : undefined;
        if (page) request.url = query ? `${page}?${query}` : page;
        next();
      });
    },
    transformIndexHtml: (html) =>
      html.replace(
        '<!--desk-guide-->',
        process.env.DESK_GUIDE === 'off'
          ? ''
          : '<meta name="desk-guide" content="en:guideenx23 ko:guidekox23">',
      ),
  };
}
