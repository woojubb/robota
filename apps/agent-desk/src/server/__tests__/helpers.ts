import { DatabaseSync } from 'node:sqlite';

import { createApi, type IApiDeps, type ILimiter } from '../api';
import { createPlatform } from '../platform';
import {
  createStore,
  remoteOf,
  type IDeskStore,
  type ISql,
  type TRow,
  type TSqlValue,
} from '../store';
import type { IMail } from '../mail';

/** SQLite on `node:sqlite` behind the store's SQL port. */
export function nodeSql(): { sql: ISql; db: DatabaseSync } {
  const db = new DatabaseSync(':memory:');
  let depth = 0;
  const sql: ISql = {
    all: (statement, ...params) => db.prepare(statement).all(...(params as TSqlValue[])) as TRow[],
    run: (statement, ...params) => void db.prepare(statement).run(...(params as TSqlValue[])),
    transaction: (fn) => {
      const name = `s${depth}`;
      db.exec(depth === 0 ? 'BEGIN' : `SAVEPOINT ${name}`);
      depth += 1;
      try {
        const result = fn();
        depth -= 1;
        db.exec(depth === 0 ? 'COMMIT' : `RELEASE ${name}`);
        return result;
      } catch (error) {
        depth -= 1;
        db.exec(depth === 0 ? 'ROLLBACK' : `ROLLBACK TO ${name}`);
        throw error;
      }
    },
  };
  return { sql, db };
}

let turnCounter = 0;
/** A turn id of the length the page sends, different on every call. */
export function newTurnId(): string {
  turnCounter += 1;
  return `turn${turnCounter}`.padEnd(22, 'x');
}

/** A parsed JSON body, as the tests read it. */
export type TAny = ReturnType<typeof JSON.parse>;

export const START = Date.UTC(2026, 11, 19, 12, 0, 0);

export interface IStage {
  /** What the platform reports for the run once it ends. */
  units?: number;
  /** Written beside the calls of this stage. */
  text?: string;
  calls?: { name: string; arguments: Record<string, unknown> }[];
  output?: string;
  /** The answer reached its longest length. */
  cut?: boolean;
  fail?: string;
  /** The kind of failure, as the run's `error.reason`. */
  reason?: string;
  /** Stay running until `resume`. */
  pause?: boolean;
}
interface IFakeRun {
  id: string;
  status: string;
  request: Record<string, unknown>;
  body: string;
  plan: IStage[];
  action?: {
    id: string;
    request: { toolCalls: { id: string; name: string; arguments: Record<string, unknown> }[] };
  };
  output?: string;
  units?: number;
  steps: unknown[];
  cut?: boolean;
  error?: { code: string; reason?: string };
  answered: {
    actionId: string;
    toolResults: { toolCallId: string; output?: string; isError?: boolean }[];
  }[];
}

/** A stand-in for the platform's HTTP API: statuses, actions, conflictsand quota. */
export function fakePlatform(options: { dailyUnitLimit?: number; units?: number } = {}) {
  const runs = new Map<string, IFakeRun>();
  const state = {
    refuseQuota: 0,
    down: false,
    fail5xx: 0,
    tooLarge: 0,
    answerBytes: [] as number[],
    failAnswers: 0,
    refuseAnswerQuota: false,
    refuseAnswerQuotaTimes: 0,
    onAnswer: undefined as undefined | ((id: string) => void),
    requests: 0,
    waits: [] as string[],
    dailyUnitLimit: options.dailyUnitLimit ?? 1_000_000,
    units: options.units ?? 0,
    script: ((): IStage[] => [{ output: 'Hello.' }]) as (run: {
      input: string;
      id: string;
    }) => IStage[],
    putCalls: 0,
    usageCalls: 0,
    expired: new Set<string>(),
  };
  let actions = 0;

  const reply = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const refusal = (status: number, code: string, message: string) =>
    reply(status, { error: { code, message } });

  function advance(run: IFakeRun): void {
    const stage = run.plan.shift();
    delete run.action;
    if (!stage) {
      run.status = 'succeeded';
      run.output = run.output ?? '';
      return;
    }
    if (stage.pause) {
      run.status = 'running';
      return;
    }
    if (stage.units !== undefined) run.units = stage.units;
    if (stage.fail) {
      run.status = 'failed';
      run.error = { code: stage.fail, ...(stage.reason ? { reason: stage.reason } : {}) };
      return;
    }
    if (stage.calls) {
      if (stage.text) run.steps.push({ type: 'message', text: stage.text });
      for (const call of stage.calls)
        run.steps.push({ type: 'tool_call', name: call.name, arguments: call.arguments });
      actions += 1;
      run.status = 'requires_action';
      run.action = {
        id: `act_${actions}`,
        request: {
          toolCalls: stage.calls.map((call, index) => ({
            id: `call_${actions}_${index}`,
            name: call.name,
            arguments: call.arguments,
          })),
        },
      };
      return;
    }
    run.status = 'succeeded';
    if (stage.output) run.steps.push({ type: 'message', text: stage.output });
    run.output = run.steps
      .filter((step) => (step as { type: string }).type === 'message')
      .map((step) => (step as { text: string }).text)
      .join('\n\n');
    if (stage.cut) run.cut = true;
  }

  const view = (run: IFakeRun) => ({
    id: run.id,
    status: run.status,
    ...(run.status === 'succeeded'
      ? { result: { output: run.output, ...(run.cut ? { cut: true } : {}) } }
      : {}),
    ...(run.error ? { error: run.error } : {}),
    ...(run.steps.length > 0 ? { steps: run.steps } : {}),
    ...(['succeeded', 'failed', 'cancelled'].includes(run.status)
      ? { usage: { units: run.units ?? 100, detail: {}, status: 'measured' } }
      : {}),
    ...(run.action ? { action: run.action } : {}),
  });

  const fetchImpl = (async (input: URL | string, init?: RequestInit) => {
    state.requests += 1;
    if (state.down) throw new TypeError('network down');
    if (state.fail5xx > 0) {
      state.fail5xx -= 1;
      return refusal(503, 'unavailable', 'deploying');
    }
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    if (!/^Bearer \S+$/u.test(new Headers(init?.headers).get('authorization') ?? ''))
      return refusal(401, 'unauthorized', 'no key');
    if (url.pathname === '/v1/usage') {
      state.usageCalls += 1;
      return reply(200, {
        day: '2026-12-19',
        dailyUnitLimit: state.dailyUnitLimit,
        capabilities: { 'agent.run@1': { units: state.units, runs: runs.size } },
      });
    }
    const match = /^\/v1\/runs\/([^/]+)(\/answer)?$/u.exec(url.pathname);
    if (!match) return refusal(404, 'not_found', 'no such path');
    const id = decodeURIComponent(match[1] ?? '');
    if (method === 'PUT' && !match[2]) {
      state.putCalls += 1;
      const body = JSON.parse(String(init?.body)) as {
        capability: string;
        request: Record<string, unknown>;
      };
      const existing = runs.get(id);
      if (existing) {
        if (existing.body !== String(init?.body)) return refusal(409, 'run_conflict', 'id used');
        return reply(200, view(existing));
      }
      if (state.refuseQuota > 0) {
        state.refuseQuota -= 1;
        return refusal(429, 'quota_exceeded', 'too many runs');
      }
      if (body.capability !== 'agent.run@1') return refusal(400, 'invalid_request', 'capability');
      const request = body.request;
      const instructions = request.instructions;
      if (typeof request.input !== 'string' || request.input === '')
        return refusal(400, 'invalid_request', 'input: required');
      if (typeof instructions === 'string' && instructions.length > 16_384)
        return refusal(400, 'invalid_request', 'instructions: too long');
      if (Number(request.maxModelCalls) > 24 || Number(request.maxOutputTokens) > 4_096)
        return refusal(400, 'invalid_request', 'bounds');
      const run: IFakeRun = {
        id,
        status: 'queued',
        request,
        body: String(init?.body),
        plan: state.script({ input: String(request.input), id }),
        steps: [],
        answered: [],
      };
      runs.set(id, run);
      advance(run);
      return reply(200, view(run));
    }
    const run = runs.get(id);
    if (!run) return refusal(404, 'not_found', 'no such run');
    const expire = () => {
      if (state.expired.has(id) && run.status === 'requires_action') {
        run.status = 'failed';
        run.error = { code: 'expired' };
        delete run.action;
      }
    };
    if (method === 'GET') {
      state.waits.push(url.search);
      expire();
      return reply(200, view(run));
    }
    if (method === 'POST' && match[2]) {
      // The platform takes a body of this size and no more.
      if (new TextEncoder().encode(String(init?.body)).length > 128 * 1024) {
        state.tooLarge += 1;
        return refusal(413, 'payload_too_large', 'Request body too large');
      }
      state.answerBytes.push(new TextEncoder().encode(String(init?.body)).length);
      if (state.failAnswers > 0) {
        state.failAnswers -= 1;
        return refusal(503, 'unavailable', 'deploying');
      }
      if (state.refuseAnswerQuotaTimes > 0) {
        state.refuseAnswerQuotaTimes -= 1;
        return refusal(429, 'quota_exceeded', 'too many runs');
      }
      if (state.refuseAnswerQuota) return refusal(429, 'quota_exceeded', 'too many runs');
      state.onAnswer?.(id);
      expire();
      const body = JSON.parse(String(init?.body)) as {
        actionId: string;
        answer: { toolResults: { toolCallId: string; output?: string; isError?: boolean }[] };
      };
      if (run.status !== 'requires_action' || run.action?.id !== body.actionId)
        return refusal(409, 'run_conflict', 'not waiting for that');
      const asked = run.action.request.toolCalls.map((call) => call.id).sort();
      const given = body.answer.toolResults.map((result) => result.toolCallId).sort();
      if (asked.join() !== given.join())
        return refusal(400, 'invalid_request', 'answer each asked tool call exactly once');
      run.answered.push({ actionId: body.actionId, toolResults: body.answer.toolResults });
      advance(run);
      return reply(200, view(run));
    }
    return refusal(405, 'method_not_allowed', 'no');
  }) as typeof fetch;

  return {
    fetch: fetchImpl,
    runs,
    state,
    /** Lets a paused run go on to its next stage. */
    resume: (id: string) => {
      const run = runs.get(id);
      if (run) advance(run);
    },
  };
}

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
  const limited = new Set<string>();
  const background: Promise<unknown>[] = [];
  const pages: IHarness['pages'] = new Map();
  const fetched: string[] = [];
  const limiter = (name: string): ILimiter => ({
    limit: async () => ({ success: !limited.has(name) }),
  });
  const deps: IApiDeps = {
    store: remoteOf(store),
    platform: createPlatform({
      baseUrl: 'https://platform.test',
      key: 'test-key',
      fetch: platform.fetch,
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
