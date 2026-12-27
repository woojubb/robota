import {
  cleanupTestProductRuntimes,
  createTestProductRuntime,
} from '../../__tests__/helpers/product-runtime.js';
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  realpathSync,
  renameSync,
} from 'node:fs';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ClientRequest, IncomingMessage } from 'node:http';

/** Raw HTTP GET that sends `rawPath` verbatim (no client-side URL normalization) — to exercise the
 * traversal guard, since `fetch` collapses `../` before it reaches the server. */
function rawGet(
  url: string,
  rawPath: string,
  headers?: Record<string, string>,
): Promise<{ status: number; body: string }> {
  const { hostname, port } = new URL(url);
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname, port, path: rawPath, method: 'GET', ...(headers ? { headers } : {}) },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

/**
 * A login whose body never completes. `handled` settles when the server has the request: it writes
 * `100 Continue` and runs its handler in the same turn.
 */
function unfinishedLogin(url: string): {
  req: ClientRequest;
  handled: Promise<void>;
  dropped: Promise<void>;
} {
  const req = request(`${url}/__monitor_login`, {
    method: 'POST',
    headers: { 'content-length': '1000', expect: '100-continue' },
  });
  const dropped = new Promise<void>((resolve) => req.once('error', () => resolve()));
  const handled = new Promise<void>((resolve) => req.once('continue', () => resolve()));
  return { req, handled, dropped };
}

/** The server's side of the next request, and when it has read `text`. */
function nextServerRequest(text: string): {
  received: Promise<IncomingMessage>;
  read: Promise<void>;
} {
  let receive!: (incoming: IncomingMessage) => void;
  const received = new Promise<IncomingMessage>((resolve) => (receive = resolve));
  const read = new Promise<void>((resolve) => {
    const onRequest = (message: unknown): void => {
      unsubscribe('http.server.request.start', onRequest);
      let body = '';
      const { request: incoming } = message as { request: IncomingMessage };
      receive(incoming);
      incoming.on('data', (chunk: Buffer | string) => {
        body += String(chunk);
        if (body.includes(text)) resolve();
      });
    };
    subscribe('http.server.request.start', onRequest);
  });
  return { received, read };
}

import {
  resolveProductWebRoot,
  servedAtMessage,
  startMonitorUiServer,
  type IMonitorUiServer,
} from '../serve-monitor-ui.js';

afterAll(cleanupTestProductRuntimes);
afterEach(() => vi.useRealTimers());

it('requires a separate product to supply its own browser entry file', () => {
  const runtime = createTestProductRuntime('cedar');
  const artifact = { version: '1.2.3' };
  const webRoot = mkdtempSync(join(tmpdir(), 'consumer-web-'));
  const consumer = { ...runtime, artifact: { ...artifact, webRoot } };
  try {
    expect(() => resolveProductWebRoot({ ...runtime, artifact })).toThrow(
      'webRoot containing index.html',
    );
    expect(() => resolveProductWebRoot(consumer)).toThrow('webRoot containing index.html');
    writeFileSync(join(webRoot, 'index.html'), '<html></html>');
    expect(resolveProductWebRoot(consumer)).toBe(webRoot);
  } finally {
    rmSync(webRoot, { recursive: true, force: true });
  }
});

/**
 * The CLI-served web monitor static host. Verifies: index.html gets the live `ws-url` injected, a
 * static asset is served, a missing path is 404, and a path-traversal attempt is rejected (403).
 */
describe('startMonitorUiServer', () => {
  let fixtureRoot: string;
  let webRoot: string;
  let server: IMonitorUiServer;
  const wsUrl = 'ws://127.0.0.1:7070?token=dummy-token';

  async function authenticate(): Promise<{ path: string; cookie: string }> {
    const response = await fetch(`${server.url}/__monitor_login`, {
      method: 'POST',
      body: new URLSearchParams({ code: server.accessCode }),
      redirect: 'manual',
    });
    expect(response.status).toBe(303);
    const path = response.headers.get('location');
    const cookie = response.headers.get('set-cookie');
    if (!path || !cookie) throw new Error('Monitor login did not return a session');
    return { path, cookie: cookie.split(';')[0]! };
  }

  beforeAll(async () => {
    fixtureRoot = realpathSync(mkdtempSync(join(tmpdir(), 'monitor-ui-')));
    webRoot = join(fixtureRoot, 'web');
    mkdirSync(join(webRoot, 'assets'), { recursive: true });
    writeFileSync(
      join(webRoot, 'index.html'),
      '<!DOCTYPE html><html><head><title>M</title></head><body><div id="root"></div></body></html>',
    );
    writeFileSync(join(webRoot, 'assets', 'app.js'), 'export const x = 1;');
    writeFileSync(join(webRoot, 'app-sandbox.html'), '<html>isolated app sandbox</html>');
    writeFileSync(
      join(webRoot, 'assets', 'app-sandbox.html'),
      '<html>ordinary nested asset</html>',
    );
    symlinkSync(join(webRoot, 'app-sandbox.html'), join(webRoot, 'sandbox-alias.html'));
    // a sensitive file OUTSIDE webRoot the traversal test tries to reach
    writeFileSync(join(webRoot, '..', 'secret.txt'), 'top-secret');
    // symlinks INSIDE webRoot that escape it — a lexical containment check cannot see through these
    symlinkSync(join(webRoot, '..'), join(webRoot, 'escape'));
    symlinkSync(join(webRoot, '..', 'secret.txt'), join(webRoot, 'secret-link.txt'));
    server = await startMonitorUiServer(webRoot, wsUrl, createTestProductRuntime());
  });
  afterAll(async () => {
    await server.close();
    rmSync(fixtureRoot, { recursive: true, force: true });
  });

  it('injects the live ws-url meta into index.html', async () => {
    const { path, cookie } = await authenticate();
    const res = await fetch(`${server.url}${path}`, { headers: { cookie } });
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain(`<meta name="ws-url" content="${wsUrl}" />`);
  });

  it('does not expose the token before a valid local login', async () => {
    const landing = await fetch(`${server.url}/`);
    expect(landing.status).toBe(200);
    const page = await landing.text();
    expect(page).not.toContain('dummy-token');
    expect(page).toContain('<title>test-product Agent CLI · Local browser</title>');
    expect(page).toContain('Open local session');
    expect((await fetch(`${server.url}/index.html`)).status).toBe(403);
    const bad = await fetch(`${server.url}/__monitor_login`, {
      method: 'POST',
      body: new URLSearchParams({ code: 'wrong' }),
      redirect: 'manual',
    });
    expect(bad.status).toBe(403);
    const { path, cookie } = await authenticate();
    expect((await fetch(`${server.url}${path}`)).status).toBe(403);
    const allowed = await fetch(`${server.url}${path}`, { headers: { cookie } });
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toContain('dummy-token');
    expect(allowed.headers.get('referrer-policy')).toBe('no-referrer');
    expect((await fetch(`${server.url}${path}assets/app.js`)).status).toBe(403);
    const asset = await fetch(`${server.url}${path}assets/app.js`, { headers: { cookie } });
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain('export const x = 1;');
  });

  it('closes even when a login request has not finished sending its body', async () => {
    const temporary = await startMonitorUiServer(webRoot, wsUrl, createTestProductRuntime());
    const { received } = nextServerRequest('code=partial');
    const { req, handled } = unfinishedLogin(temporary.url);
    await handled;
    req.write('code=partial');
    const incoming = await received;
    try {
      const closing = temporary.close();
      // Closing drops the connection itself: the server's own login limits would end it too, later.
      expect(incoming.socket.destroyed).toBe(true);
      await closing;
    } finally {
      req.destroy();
    }
  });

  it('bounds a login request even while the client keeps sending data', async () => {
    const temporary = await startMonitorUiServer(webRoot, wsUrl, createTestProductRuntime());
    // The login deadline is a timer the server arms when the request arrives.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { received, read } = nextServerRequest('still sending');
    const { req, handled, dropped } = unfinishedLogin(temporary.url);
    try {
      await handled;
      await vi.advanceTimersByTimeAsync(9_999);
      // Data that arrives just before the deadline does not move it.
      req.write('still sending');
      await read;
      const incoming = await received;
      expect(incoming.destroyed).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      // At once: the server's idle limit, which no fake clock holds, would drop it only later.
      expect(incoming.destroyed).toBe(true);
      await dropped;
    } finally {
      req.destroy();
      await temporary.close();
    }
  });

  it('serves a static asset with a JS content-type', async () => {
    const res = await fetch(`${server.url}/assets/app.js`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('javascript');
    expect(await res.text()).toContain('export const x = 1;');
  });

  it.each(['/app-sandbox.html', '/app-sandbox.html?view=counter', '/sandbox-alias.html'])(
    'restricts native connections for the canonical sandbox asset at %s',
    async (path) => {
      const response = await fetch(`${server.url}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('connection-allowlist')).toBe('()');
      expect(await response.text()).toBe('<html>isolated app sandbox</html>');
    },
  );

  it.each(['/', '/assets/app.js', '/assets/app-sandbox.html'])(
    'does not restrict the ordinary host asset at %s',
    async (path) => {
      const response = await fetch(`${server.url}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.has('connection-allowlist')).toBe(false);
    },
  );

  it('keeps serving the startup generation after its public pointer is replaced', async () => {
    const pointer = join(fixtureRoot, 'current');
    const nextPointer = join(fixtureRoot, 'next');
    const replacement = join(fixtureRoot, 'replacement');
    mkdirSync(replacement);
    writeFileSync(join(replacement, 'index.html'), '<html>replacement</html>');
    symlinkSync(webRoot, pointer, 'junction');
    const pinnedServer = await startMonitorUiServer(pointer, wsUrl, createTestProductRuntime());
    try {
      symlinkSync(replacement, nextPointer, 'junction');
      // Windows replacement is explicitly non-atomic; the server must still pin its generation.
      if (process.platform === 'win32') rmSync(pointer);
      renameSync(nextPointer, pointer);
      const response = await fetch(`${pinnedServer.url}/assets/app.js`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('export const x = 1;');
    } finally {
      await pinnedServer.close();
    }
  });

  it('returns 404 for a missing path', async () => {
    const res = await fetch(`${server.url}/does-not-exist.js`);
    expect(res.status).toBe(404);
  });

  it('rejects a path-traversal attempt (403), never leaking a file outside webRoot', async () => {
    // Raw path (no client normalization) so the server actually sees `../` — the guard must reject it.
    const res = await rawGet(server.url, '/../secret.txt');
    expect(res.status).toBe(403);
    expect(res.body).not.toContain('top-secret');
  });

  it('binds loopback only', () => {
    expect(server.url.startsWith('http://127.0.0.1:')).toBe(true);
  });

  it('returns 400 (not a crash) on a malformed percent-encoding', async () => {
    // `GET /%` throws URIError in decodeURIComponent — the handler must catch it and 400, never crash.
    const res = await rawGet(server.url, '/%');
    expect(res.status).toBe(400);
    // the server is still alive afterward
    expect((await fetch(`${server.url}/`)).status).toBe(200);
  });

  it('rejects a non-loopback Host header (403) — DNS-rebinding defense', async () => {
    const res = await rawGet(server.url, '/', { host: 'evil.example.com' });
    expect(res.status).toBe(403);
    expect(res.body).not.toContain('ws-url');
  });

  it('returns 404 (not a crash) when the resolved path is a DIRECTORY', async () => {
    // `existsSync` is true for a directory. A handler going by it alone would reach
    // `readFileSync(dir)`, which throws EISDIR synchronously inside the request callback — an
    // uncaught exception that kills the whole serve host. Localhost is treated as hostile: a
    // co-resident process must not be able to DoS the running agent with a one-line `GET /assets`.
    const res = await rawGet(server.url, '/assets');
    expect(res.status).toBe(404);
    // the server must still be alive afterward
    expect((await fetch(`${server.url}/`)).status).toBe(200);
  });

  it('rejects a bare-dot path instead of crashing on webRoot itself', async () => {
    // `/.` resolves to webRoot, a directory and not a file to read. A `.` is not a plain path
    // segment, so it is refused up front (403 rather than 404).
    const res = await rawGet(server.url, '/.');
    expect(res.status).toBe(403);
    expect((await fetch(`${server.url}/`)).status).toBe(200);
  });

  it('does not follow a symlink under webRoot that escapes it', async () => {
    // A LEXICAL containment check is not enough: `normalize`/`join` do not resolve symlinks, so a
    // link sitting inside webRoot satisfies `startsWith(webRoot + sep)` while `openSync` follows it
    // straight out. `escape` is an ordinary path segment, so segment validation cannot catch this —
    // only canonicalizing the resolved path can.
    const res = await rawGet(server.url, '/escape/secret.txt');
    expect(res.status).toBe(403);
    expect(res.body).not.toContain('top-secret');
  });

  it('does not follow a symlinked FILE under webRoot', async () => {
    const res = await rawGet(server.url, '/secret-link.txt');
    expect(res.status).toBe(403);
    expect(res.body).not.toContain('top-secret');
  });
});

it('identifies the local browser as a view of the terminal session', () => {
  expect(servedAtMessage('http://127.0.0.1:4321', createTestProductRuntime())).toBe(
    'Local browser view for test-product Agent CLI is open at http://127.0.0.1:4321\n',
  );
});
