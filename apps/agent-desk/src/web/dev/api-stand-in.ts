import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import type { Plugin } from 'vite';

import {
  ACCENTS,
  LIMITS,
  type IAgentSummary,
  type IAgentView,
  type ICreateAgentBody,
  type IConversationDetail,
  type IDecisionBody,
  type IKnowledgeDetail,
  type ILeftMessage,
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
 * `DESK_GUIDE=off` leaves out the agent on the front page.
 */
const CODE = '123456';
const STEP_MS = Number(process.env.DESK_STEP_MS ?? 900);

interface IScript {
  match?: string[];
  searches?: { query: string; titles: string[] }[];
  draft?: NonNullable<ITurnView['draft']>;
  reply?: string;
  declined?: string;
  error?: TErrorCode;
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
  const owners = new Set<string>();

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

  function say(record: IAgentRecord, { text, conversationId }: ISayBody): ITurnView {
    if (!text?.trim() || text.length > LIMITS.messageChars) throw new Refusal(400, 'invalid');
    const words = text.toLowerCase();
    const script =
      record.script.exchanges.find(({ match }) => match?.some((word) => words.includes(word))) ??
      record.script.fallback;
    record.view.messagesToday += 1;
    const view: ITurnView = {
      id: newId(),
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
    turns.set(view.id, { view, script, queue, changeAt: Date.now() + STEP_MS });
    return view;
  }

  async function read(id: string, seconds: number): Promise<ITurnView> {
    const turn = turns.get(id);
    if (!turn) throw new Refusal(404, 'not_found');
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
    if (turn?.view.status !== 'confirm') throw new Refusal(404, 'not_found');
    const { draft: _, ...rest } = turn.view;
    turn.view = {
      ...rest,
      status: 'working',
      steps: [...turn.view.steps, { kind: 'message', sent: approve }],
    };
    turn.queue = [
      (view) => ({
        ...view,
        status: 'done',
        reply: approve ? turn.script.reply : turn.script.declined,
      }),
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
      return { status: 202, body: {} };
    }
    if (area === 'session') {
      if (method === 'GET') return { body: { user: email ? { email } : null } };
      if (method === 'DELETE') return { body: {}, session: null };
      const asked = body as { email: string; code: string };
      if (asked.code !== CODE) throw new Refusal(401, 'code_wrong');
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
      if (method === 'GET') return { body: { agents: own.map(summary) } };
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
      if (method === 'DELETE') agents.delete(first);
      return { body: method === 'PATCH' ? touch(body as Partial<IAgentView>) : view };
    }
    if (second === 'try') return { status: 202, body: say(record, body as ISayBody) };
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
