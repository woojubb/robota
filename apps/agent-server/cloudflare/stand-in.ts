/**
 * The Worker run in a test: its own code over stand-ins for the runtime's objects. The data object keeps
 * its records in an in-memory SQLite, and no executor answers.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

import { vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      protected readonly ctx: unknown,
      protected readonly env: unknown,
    ) {}
  },
}));
vi.mock('@cloudflare/containers', () => ({
  Container: class {},
  ContainerProxy: class {},
  getContainer: (
    binding: {
      delivered?: string[];
      renderStatuses?: number[];
      fail?: string;
      states?: Record<string, string[]>;
    },
    name: string,
  ) => ({
    fetch: async (req: Request) => {
      binding.delivered?.push(name);
      if (req.url === 'http://renderer.internal/render' && binding.renderStatuses)
        return Response.json({}, { status: binding.renderStatuses.shift() ?? 503 });
      if (req.method === 'GET' && new URL(req.url).pathname === '/healthz') {
        if (req.headers.has('authorization')) throw new Error('Unexpected credential');
        return Response.json({ ok: name !== binding.fail });
      }
      return new Response(null, { status: 202 });
    },
    attestedConfigState: async (version: string) => {
      if (version !== 'fixture-version') return 'stale';
      return (
        binding.states?.[name]?.shift() ??
        (['executor-2', 'executor-3'].includes(name) ? 'stopped' : 'fresh')
      );
    },
  }),
}));

const { default: worker, PlatformData, Executor } = await import('./worker.js');

export const OPERATOR = 'operator-token-0123456789';

/** The bookmark the stand-in answers for a time, in the runtime's shape. */
const bookmarkAt = (time: string | Date): string =>
  `${new Date(time).getTime().toString(16).padStart(16, '0')}-00000001-00000002-${'c'.repeat(32)}`;

/** A SQLite-backed object's storage, which notes the bookmarks it is asked to restore. */
export function standInStorage(restores: string[] = []) {
  const db = new DatabaseSync(':memory:');
  return {
    close: () => db.close(),
    getBookmarkForTime: async (time: Date) => bookmarkAt(time),
    onNextSessionRestoreBookmark: async (bookmark: string) => {
      restores.push(bookmark);
      return bookmarkAt(new Date());
    },
    sql: {
      exec: (query: string, ...values: SQLInputValue[]) => ({
        toArray: () => db.prepare(query).all(...values),
      }),
      get databaseSize() {
        const pages = db.prepare('PRAGMA page_count').get();
        const size = db.prepare('PRAGMA page_size').get();
        return Number(pages?.page_count) * Number(size?.page_size);
      },
    },
    async transaction<T>(closure: () => Promise<T>): Promise<T> {
      db.exec('SAVEPOINT tx');
      try {
        const result = await closure();
        db.exec('RELEASE tx');
        return result;
      } catch (error) {
        db.exec('ROLLBACK TO tx');
        db.exec('RELEASE tx');
        throw error;
      }
    },
  };
}

export function startWorker(
  overrides: Record<string, unknown> = {},
  storage?: ReturnType<typeof standInStorage>,
) {
  const deferred: Promise<unknown>[] = [];
  const mails: { to: string; text: string }[] = [];
  const restores: string[] = [];
  let restarts = 0;
  const ctx = {
    storage: storage ?? standInStorage(restores),
    abort: () => void (restarts += 1),
    waitUntil: (work: Promise<unknown>) => void deferred.push(work),
  };
  const env: Record<string, unknown> = {
    CF_VERSION_METADATA: { id: 'fixture-version' },
    OPERATOR_TOKENS: OPERATOR,
    GATEWAY_TOKEN: 'gateway-token-0123456789',
    EXECUTOR_TOKEN: 'executor-token-0123456789',
    DISPATCH_TOKEN: 'dispatch-token-0123456789',
    PROVIDER_API_KEY: 'fixture-key',
    SESSION_SECRET: 'session-secret-for-tests-0123456789abcdef',
    CONNECTION_KEYS: `k1:${btoa('a'.repeat(32))}`,
    MODELS: 'fixture-echo',
    ENVIRONMENT: 'test',
    API_HOST: 'api.example',
    CONSOLE_HOST: 'console.example',
    MAIL_FROM: 'platform@mail.example',
    EMAIL: { send: async (mail: { to: string; text: string }) => void mails.push(mail) },
    ACCOUNT_LIMITER: { limit: async () => ({ success: true }) },
    MAIL_LIMITER: { limit: async () => ({ success: true }) },
    EXECUTOR: {},
    ...overrides,
  };
  const data = new PlatformData(ctx as never, env as never);
  env.DATA = { idFromName: (name: string) => name, get: () => data };
  return {
    mails,
    browser: (request: Request) =>
      Executor.outboundByHost['browser-render.internal']!(request as never, env as never, {} as never),
    /** The bookmarks the data object was asked to restore, and how often it was restarted. */
    restores,
    restarts: () => restarts,
    bookmarkAt,
    fetch: async (url: string, init?: RequestInit): Promise<Response> => {
      const response = await worker.fetch(
        new Request(url, init) as never,
        env as never,
        { waitUntil: (work: Promise<unknown>) => void deferred.push(work) } as never,
      );
      await Promise.all(deferred.splice(0));
      return response as unknown as Response;
    },
  };
}
