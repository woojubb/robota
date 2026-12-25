import type { DatabaseSync } from 'node:sqlite';

import { PlatformClient } from '@robota-sdk/agent-platform/client';
import { fakePlatform } from '@robota-sdk/agent-platform-robota/testing';
import type { ILimiter, IMail, ISql } from '@robota-sdk/service-kit';
import { nodeSql } from '@robota-sdk/service-kit/testing/node';

import { createApi, type IApiDeps } from '../api';
import { createStore, remoteOf, type IDeskStore } from '../store';

let turnCounter = 0;
/** A turn id of the length the page sends, different on every call; ids sort in the order they were made. */
export function newTurnId(): string {
  turnCounter += 1;
  return `turn${String(turnCounter).padStart(18, '0')}`;
}

/** A parsed JSON body, as the tests read it. */
export type TAny = ReturnType<typeof JSON.parse>;

export const START = Date.UTC(2026, 11, 19, 12, 0, 0);

export interface IHarness {
  store: IDeskStore;
  sql: ISql;
  db: DatabaseSync;
  platform: ReturnType<typeof fakePlatform>;
  mails: IMail[];
  logs: { event: string; detail: Record<string, unknown> }[];
  shown: string[];
  clock: { now: number };
  sleeps: number[];
  /** How long the platform's client rested before it asked again. */
  pauses: number[];
  limited: Set<string>;
  background: Promise<unknown>[];
  pages: Map<
    string,
    { status?: number; headers?: Record<string, string>; body: string; location?: string }
  >;
  fetched: string[];
  call(
    method: string,
    path: string,
    options?: {
      body?: unknown;
      cookie?: string;
      headers?: Record<string, string>;
      raw?: string;
      origin?: boolean;
    },
  ): Promise<{ status: number; body: TAny; headers: Headers }>;
  signIn(email: string): Promise<string>;
  api: (request: Request) => Promise<Response>;
  deps: IApiDeps;
}

export const SECRET = 'a-test-secret-of-at-least-32-characters!!';

export function harness(
  overrides: Partial<IApiDeps> & {
    noMailer?: boolean;
    platformOptions?: Parameters<typeof fakePlatform>[0];
  } = {},
): IHarness {
  const { sql, db } = nodeSql();
  const store = createStore(sql);
  const platform = fakePlatform(overrides.platformOptions);
  const mails: IMail[] = [];
  const logs: IHarness['logs'] = [];
  const shown: string[] = [];
  const clock = { now: START };
  const sleeps: number[] = [];
  const pauses: number[] = [];
  const limited = new Set<string>();
  const background: Promise<unknown>[] = [];
  const pages: IHarness['pages'] = new Map();
  const fetched: string[] = [];
  const limiter = (name: string): ILimiter => ({
    limit: async () => ({ success: !limited.has(name) }),
  });
  const deps: IApiDeps = {
    store: remoteOf(store),
    platform: new PlatformClient({
      baseUrl: 'https://platform.test',
      token: 'test-key',
      fetch: platform.fetch,
      pause: async (ms) => void pauses.push(ms),
    }),
    secret: SECRET,
    now: () => clock.now,
    sleep: async (ms) => void sleeps.push(ms),
    fetch: async (input) => {
      fetched.push(input);
      const page = pages.get(input);
      if (!page) throw new TypeError('unreachable');
      const headers = new Headers(page.headers ?? { 'content-type': 'text/html' });
      if (page.location) headers.set('location', page.location);
      return new Response(page.body, { status: page.status ?? 200, headers });
    },
    limiters: { signIn: limiter('signIn'), chat: limiter('chat'), import: limiter('import') },
    ...(overrides.noMailer ? {} : { send: async (mail: IMail) => void mails.push(mail) }),
    background: (work) => void background.push(work),
    mailFrom: 'desk@mail.test',
    operatorEmail: 'operator@mail.test',
    operatorToken: 'operator-token-value',
    publicUrl: 'https://desk.test',
    signUp: true,
    // The shares of the platform's day are tested on their own; other tests are not stopped by them.
    dailyUnits: 100_000_000_000,
    showCodes: false,
    show: (code) => void shown.push(code),
    log: (event, detail) => void logs.push({ event, detail }),
    ...overrides,
  };
  const api = createApi(deps);
  const requests = new Map<string, string>();
  const call: IHarness['call'] = async (method, path, options = {}) => {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.origin !== false) headers['sec-fetch-site'] = 'same-origin';
    if (options.cookie) headers.cookie = options.cookie;
    let { body } = options;
    if (
      method === 'POST' &&
      /(\/try|\/api\/public\/[^/]+\/messages)$/u.test(path) &&
      typeof body === 'object' &&
      body !== null &&
      !('turnId' in body)
    )
      body = { ...body, turnId: newTurnId() };
    if (method === 'POST' && path === '/api/session' && typeof body === 'object' && body !== null) {
      const given = body as { email?: string; requestId?: string };
      if (!('requestId' in given))
        body = { ...given, requestId: requests.get(given.email ?? '') ?? 'unknown-request-0000' };
    }
    const hasBody = body !== undefined || options.raw !== undefined;
    if (hasBody) headers['content-type'] = headers['content-type'] ?? 'application/json';
    const response = await api(
      new Request(`https://desk.test${path}`, {
        method,
        headers,
        ...(hasBody ? { body: options.raw ?? JSON.stringify(body) } : {}),
      }),
    );
    await Promise.all(background.splice(0));
    const text = await response.text();
    const parsed = text ? JSON.parse(text) : undefined;
    if (method === 'POST' && path === '/api/session/code' && parsed?.requestId)
      requests.set((options.body as { email?: string } | undefined)?.email ?? '', parsed.requestId);
    return { status: response.status, body: parsed, headers: response.headers };
  };
  const signIn: IHarness['signIn'] = async (email) => {
    const before = mails.length;
    const requested = await call('POST', '/api/session/code', { body: { email, locale: 'en' } });
    if (requested.status !== 202 || mails.length === before) throw new Error('no code was sent');
    const code = /\b(\d{6})\b/u.exec(mails[mails.length - 1]?.subject ?? '')?.[1] ?? '';
    const opened = await call('POST', '/api/session', { body: { email, code } });
    if (opened.status !== 200) throw new Error(`sign-in failed: ${opened.status}`);
    const cookie = opened.headers.get('set-cookie') ?? '';
    return cookie.split(';')[0] ?? '';
  };
  return {
    store,
    sql,
    db,
    platform,
    mails,
    logs,
    shown,
    clock,
    sleeps,
    pauses,
    limited,
    background,
    pages,
    fetched,
    call,
    signIn,
    api,
    deps,
  };
}

/** What the newest run was asked and told; there has to be one. */
export function newestRequest(h: IHarness): { input: string; instructions: string } {
  const request = [...h.platform.runs.values()].pop()?.request;
  if (!request?.instructions) throw new Error('no run was asked with instructions');
  return { input: request.input, instructions: request.instructions };
}

/** Creates an agent as `cookie` and returns its view. */
export async function makeAgent(
  h: IHarness,
  cookie: string,
  fields: { name?: string; purpose?: string } = {},
) {
  const created = await h.call('POST', '/api/agents', {
    cookie,
    body: {
      name: fields.name ?? 'Mina',
      purpose: fields.purpose ?? 'Answers questions about my bakery.',
      locale: 'en',
    },
  });
  if (created.status !== 201) throw new Error(`agent not created: ${created.status}`);
  return created.body as { id: string; slug: string };
}

export async function publishAgent(h: IHarness, cookie: string, id: string) {
  const r = await h.call('PUT', `/api/agents/${id}/published`, {
    cookie,
    body: { published: true },
  });
  if (r.status !== 200) throw new Error(`not published: ${r.status}`);
}
