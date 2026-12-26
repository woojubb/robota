/**
 * A loopback-only server for a product's built web GUI, admitted by a one-time access code.
 *
 * The GUI's index carries what the page needs to reach its runtime (such as the WebSocket URL with
 * its credential), so it is the one thing a co-resident program must not read. The index is served
 * only after a person types the access code the product printed: the code is exchanged once for an
 * HttpOnly, SameSite=Strict cookie scoped to an unpredictable path, and only that path serves the
 * index. A request whose Host is not a loopback name is refused, closing DNS rebinding, and every
 * served path is resolved once into a descriptor inside the web root. Localhost is treated as
 * hostile throughout: no request may crash the process that serves it.
 *
 * Published to other machines, the server still listens on loopback only: a TLS reverse proxy on the
 * same host forwards one configured public host, which joins the loopback names the server accepts,
 * and over https the cookie is also Secure. The access code can then be kept, so it survives restarts.
 *
 * Any product composition root that serves its GUI on this machine uses this one server, so the
 * login gate has one implementation. A product that needs its own data on the page supplies an API
 * handler: it is reached only under the session path, so only a browser holding the cookie reaches
 * it, and a request that changes something must also carry a header a cross-site form cannot set.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, sep } from 'node:path';

import { isPathInside } from '@robota-sdk/agent-core/node';

const LOOPBACK = '127.0.0.1';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Whether the request `Host` header is a loopback name (port stripped) — closes DNS-rebinding. A missing
 * `Host` is rejected (a well-formed HTTP/1.1 client always sends one). */
function isLoopbackHostHeader(host: string | undefined): boolean {
  if (!host) return false;
  return LOOPBACK_HOSTS.has(hostName(host));
}

/** The host name of a `Host` header, its port stripped. */
function hostName(host: string): string {
  const name = host.startsWith('[')
    ? host.slice(0, host.indexOf(']') + 1)
    : host.slice(0, host.lastIndexOf(':') === -1 ? host.length : host.lastIndexOf(':'));
  return name.toLowerCase();
}

/** Text of the access-code page. */
export interface ILoopbackGuiLabels {
  readonly title: string;
  readonly prompt: string;
  readonly submit: string;
}

const DEFAULT_LABELS: ILoopbackGuiLabels = {
  title: 'Monitor access',
  prompt: 'Access code from your terminal',
  submit: 'Open monitor',
};

/** A request the product's API handler answers: its path below `api/`, the query, and a parsed JSON body. */
export interface ILoopbackGuiApiRequest {
  readonly method: string;
  /** The path below the session's `api/`, starting with `/`, percent-decoded per segment. */
  readonly path: string;
  readonly segments: readonly string[];
  readonly query: URLSearchParams;
  readonly body: unknown;
}

/** What the handler answers: a status and a JSON body. */
export interface ILoopbackGuiApiResponse {
  readonly status: number;
  readonly body: unknown;
}

/** What a landing page answers: a status and a fixed page of markup. */
export interface ILoopbackGuiLanding {
  readonly status: number;
  readonly html: string;
}

/**
 * The longest request line a landing path accepts. A redirect back from another site carries a code
 * and a state, which fit well inside it; anything longer is not one.
 */
const LANDING_URL_LIMIT = 4096;

/** The header every API request that changes something must carry; a cross-site form cannot set it. */
export const LOOPBACK_GUI_API_HEADER = 'x-robota-api';

const API_BODY_LIMIT = 1024 * 1024;
const BODY_TIMEOUT_MS = 10_000;

export interface ILoopbackGuiServerOptions {
  /** The built GUI; its `index.html` is served only after the access code. */
  readonly webRoot: string;
  /** Markup placed before `</head>`; a function can wait for the runtime by returning undefined. */
  readonly headHtml: string | (() => string | undefined);
  readonly labels?: Partial<ILoopbackGuiLabels>;
  /** The product's API under the session path's `api/`, reached only with the access cookie. */
  readonly api?: (request: ILoopbackGuiApiRequest) => Promise<ILoopbackGuiApiResponse>;
  /**
   * The address a TLS reverse proxy on this host publishes the GUI at, such as
   * `https://agent.example.com`. Its host is accepted besides the loopback names; over https the
   * cookie is Secure. The server itself still listens on loopback only.
   */
  readonly publicOrigin?: string;
  /** A fixed loopback port for the proxy to reach; an OS-assigned one when absent. */
  readonly port?: number;
  /** A kept access code (at least 32 characters) instead of a new one for each start. */
  readonly accessCode?: string;
  /**
   * How long a client may stay silent within the body of a request, and take over the whole access
   * code, before its connection ends: ten seconds unless named. At 0 only the five minutes remain that
   * Node gives a whole request.
   */
  readonly bodyTimeoutMs?: number;
  /**
   * One path a browser reaches when another site sends it back, such as an authorization server's
   * redirect. It is served without the access cookie, because a strict cookie is not sent on a
   * redirect from another site, so the handler decides by what the request itself carries (a
   * one-time `state`, say). Only a GET to exactly this path, under the same Host rule, and only the
   * fixed page the handler returns.
   */
  readonly landing?: {
    readonly path: string;
    readonly handle: (query: URLSearchParams) => Promise<ILoopbackGuiLanding>;
  };
}

/** A running GUI server: its loopback URL, the code a person types, and a close that ends open connections. */
export interface ILoopbackGuiServer {
  readonly url: string;
  readonly accessCode: string;
  close: () => Promise<void>;
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/** A login may return to a named view, never to another path or origin. */
function loginFragment(value: string | null): string {
  return value !== null && /^[A-Za-z0-9_-]{1,40}$/u.test(value) ? value : '';
}

function sendJson(res: import('node:http').ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body ?? null));
}

/** Read and parse a JSON request body, bounded in size and time; undefined when there is none. */
function readJsonBody(req: import('node:http').IncomingMessage, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.setTimeout(timeoutMs, () => req.destroy());
    req.on('error', reject);
    // A request destroyed before it ended (timeout, client gone) settles as a failure.
    req.on('close', () => {
      if (!req.complete) reject(new Error('request closed'));
    });
    req.on('data', (chunk: string) => {
      body += chunk;
      if (body.length > API_BODY_LIMIT) {
        req.destroy();
        reject(new Error('body too large'));
      }
    });
    req.on('end', () => {
      // The limit is on the body: how long the handler takes for its answer is its own.
      req.setTimeout(0);
      if (body === '') {
        resolve(undefined);
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch (error) {
        reject(error);
      }
    });
  });
}

function injectHead(html: string, headHtml: string): string {
  // A replacer function keeps `$&` and friends in the markup literal.
  return html.includes('</head>') ? html.replace('</head>', () => `    ${headHtml}\n  </head>`) : `${headHtml}\n${html}`;
}

/**
 * Start the server on an OS-assigned loopback port.
 */
export async function startLoopbackGuiServer(options: ILoopbackGuiServerOptions): Promise<ILoopbackGuiServer> {
  const { webRoot, headHtml, bodyTimeoutMs = BODY_TIMEOUT_MS } = options;
  const labels = { ...DEFAULT_LABELS, ...options.labels };
  // Canonicalized once: webRoot is a fixed build output for the life of the server, and every
  // request's containment decision is made against this resolved form.
  const webRootReal = realpathSync(webRoot);
  if (options.accessCode !== undefined && options.accessCode.length < 32) {
    throw new Error('A kept access code must be at least 32 characters');
  }
  const accessCode = options.accessCode ?? randomBytes(32).toString('base64url');
  const publicUrl = options.publicOrigin === undefined ? undefined : new URL(options.publicOrigin);
  if (publicUrl !== undefined && publicUrl.protocol !== 'https:' && publicUrl.protocol !== 'http:') {
    throw new Error('The public origin must be an http or https URL');
  }
  const publicHost = publicUrl?.hostname.toLowerCase();
  const secureCookie = publicUrl?.protocol === 'https:' ? '; Secure' : '';
  const hostAccepted = (host: string | undefined): boolean =>
    isLoopbackHostHeader(host) ||
    (publicHost !== undefined && host !== undefined && hostName(host) === publicHost);
  const sessionCookie = randomBytes(32).toString('base64url');
  const sessionPath = `/${randomBytes(24).toString('base64url')}/`;

  const server = createServer((req, res) => {
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    // Defense-in-depth: reject a non-loopback Host so a DNS-rebinding page cannot read the
    // token-carrying index.html from this server, mirroring the WS transport's upgrade check.
    if (!hostAccepted(req.headers.host)) {
      res.writeHead(403).end('Forbidden host');
      return;
    }
    let resolvedHeadHtml: string | undefined;
    try {
      resolvedHeadHtml = typeof headHtml === 'function' ? headHtml() : headHtml;
    } catch {
      // allow-fallback: a host that is still starting is unavailable, not a process crash.
      resolvedHeadHtml = undefined;
    }
    if (resolvedHeadHtml === undefined) {
      res.writeHead(503).end('The host is starting');
      return;
    }
    if (
      options.landing !== undefined &&
      req.method === 'GET' &&
      (req.url ?? '').split('?')[0] === options.landing.path
    ) {
      void serveLanding(options.landing.handle, req, res);
      return;
    }
    if (req.method === 'POST' && req.url === '/__monitor_login') {
      let body = '';
      if (bodyTimeoutMs > 0) {
        const deadline = setTimeout(() => req.destroy(), bodyTimeoutMs);
        deadline.unref();
        req.once('close', () => clearTimeout(deadline));
      }
      req.setEncoding('utf8');
      req.setTimeout(bodyTimeoutMs, () => req.destroy());
      req.on('error', () => {});
      req.on('data', (chunk: string) => {
        body += chunk;
        if (body.length > 1024) req.destroy();
      });
      req.on('end', () => {
        const form = new URLSearchParams(body);
        const supplied = form.get('code') ?? '';
        const expected = Buffer.from(accessCode);
        const actual = Buffer.from(supplied);
        if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
          res.writeHead(403).end('Invalid access code');
          return;
        }
        const fragment = loginFragment(form.get('return'));
        res.writeHead(303, {
          Location: `${sessionPath}${fragment === '' ? '' : `#${fragment}`}`,
          'Set-Cookie': `robota_monitor=${sessionCookie}; HttpOnly; SameSite=Strict; Path=${sessionPath}${secureCookie}`,
        }).end();
      });
      return;
    }
    const method = req.method ?? 'GET';
    const isRead = method === 'GET' || method === 'HEAD';
    const requestPath = (req.url ?? '/').split('?')[0];
    if (requestPath === '/') {
      if (!isRead) {
        res.writeHead(405).end('Method not allowed');
        return;
      }
      const fragment = loginFragment(new URLSearchParams((req.url ?? '').split('?')[1] ?? '').get('return'));
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
        'x-frame-options': 'DENY',
      }).end(
        `<!doctype html><title>${escapeHtml(labels.title)}</title><form method="post" action="/__monitor_login">` +
        (fragment === '' ? '' : `<input type="hidden" name="return" value="${fragment}">`) +
        `<label>${escapeHtml(labels.prompt)} <input name="code" type="password" required autocomplete="off"></label>` +
        `<button type="submit">${escapeHtml(labels.submit)}</button></form>`,
      );
      return;
    }
    const isSession = requestPath.startsWith(sessionPath);
    if (isSession) {
      const cookies = (req.headers.cookie ?? '').split(';').map((cookie) => cookie.trim());
      const sessionCookies = cookies.filter((cookie) => cookie.startsWith('robota_monitor='));
      const supplied = Buffer.from(sessionCookies[0]?.slice('robota_monitor='.length) ?? '');
      const expected = Buffer.from(sessionCookie);
      if (sessionCookies.length !== 1 || supplied.length !== expected.length ||
          !timingSafeEqual(supplied, expected)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      const apiPrefix = `${sessionPath}api/`;
      if (options.api !== undefined && requestPath.startsWith(apiPrefix)) {
        void serveApi(options.api, req, res, requestPath.slice(apiPrefix.length - 1), isRead);
        return;
      }
    }
    if (!isRead) {
      res.writeHead(405).end('Method not allowed');
      return;
    }
    // A malformed percent-encoding (e.g. `GET /%`) must NOT crash the serve host via an uncaught URIError —
    // Localhost is treated as hostile, so a co-resident process must not DoS the running agent.
    let rawPath: string;
    try {
      rawPath = decodeURIComponent((req.url ?? '/').split('?')[0]);
    } catch {
      res.writeHead(400).end('Bad request');
      return;
    }
    const relPath = isSession
      ? rawPath === sessionPath ? '/index.html' : `/${rawPath.slice(sessionPath.length)}`
      : rawPath;
    // Structural containment: split the URL path into segments and admit only plain names.
    // A request cannot escape `webRoot` because it is never given a component that traverses — `..`,
    // `.` and embedded separators are rejected outright rather than normalized away afterwards.
    // This replaces a normalize-then-compare-prefix guard which was correct but only ACCIDENTALLY so:
    // it depended on `normalize` collapsing every traversal form before the comparison, which is
    // exactly the kind of reasoning that breaks the next time the path handling is touched.
    const segments = relPath.split('/').filter((segment) => segment.length > 0);
    const isPlainSegment = (segment: string): boolean =>
      segment !== '.' && segment !== '..' && !segment.includes(sep) && !segment.includes('\\');
    if (segments.length === 0 || !segments.every(isPlainSegment)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const lexicalPath = join(webRootReal, ...segments);
    // Segment validation alone is NOT containment: `escape` is a perfectly plain segment, and if it
    // is a symlink pointing outside webRoot then `join` stays inside lexically while the open follows
    // the link straight out. Only canonicalization sees through that, so containment is decided on
    // the realpath — the same defect, and the same fix, as the agent-tools file-tool path guard.
    let filePath: string;
    try {
      filePath = realpathSync(lexicalPath);
    } catch {
      // allow-fallback: an unresolvable path is simply not a servable asset.
      res.writeHead(404).end('Not found');
      return;
    }
    if (!isPathInside(webRootReal, filePath)) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    // Only a regular FILE may be served. `existsSync` is also true for a directory, and
    // `readFileSync(<dir>)` throws EISDIR synchronously inside this request callback — an uncaught
    // exception that takes the whole serve host down. Localhost is treated as hostile, so a
    // co-resident process must not be able to DoS the running agent with `GET /assets`.
    //
    // The path is resolved EXACTLY ONCE, into a file descriptor, and the kind-check and the read both
    // operate on that descriptor. A path-based `stat` followed by a path-based `read` would be two
    // independent lookups that can disagree; with an fd there is nothing left to swap between them.
    const isIndex = filePath.endsWith(`${sep}index.html`);
    if (isIndex && !isSession) {
      res.writeHead(403).end('Forbidden');
      return;
    }
    const contentType = MIME[extname(filePath)] ?? 'application/octet-stream';
    let body: string | Buffer;
    let fd: number;
    try {
      fd = openSync(filePath, 'r');
    } catch {
      // allow-fallback: a missing or unreadable asset is a 404 for this static host — the only
      // alternative is crashing the agent the monitor is attached to.
      res.writeHead(404).end('Not found');
      return;
    }
    try {
      if (!fstatSync(fd).isFile()) {
        res.writeHead(404).end('Not found');
        return;
      }
      body = isIndex ? injectHead(readFileSync(fd, 'utf8'), resolvedHeadHtml) : readFileSync(fd);
    } catch {
      // allow-fallback: an unreadable asset is a 404, for the same reason as above.
      res.writeHead(404).end('Not found');
      return;
    } finally {
      closeSync(fd);
    }
    res.writeHead(200, {
      'content-type': contentType,
      ...(filePath === join(webRootReal, 'app-sandbox.html')
        ? { 'Connection-Allowlist': '()' }
        : {}),
    });
    res.end(body);
  });

  async function serveLanding(
    handle: NonNullable<ILoopbackGuiServerOptions['landing']>['handle'],
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
  ): Promise<void> {
    const headers = {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy':
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      'x-frame-options': 'DENY',
      'x-content-type-options': 'nosniff',
    };
    if ((req.url ?? '').length > LANDING_URL_LIMIT) {
      res.writeHead(414, headers).end();
      return;
    }
    try {
      const answer = await handle(new URLSearchParams((req.url ?? '').split('?')[1] ?? ''));
      res.writeHead(answer.status, headers).end(answer.html);
    } catch {
      // allow-fallback: a failing handler is a 500 for that request, never a crash of the agent.
      if (!res.headersSent) res.writeHead(500, headers).end();
      else res.end();
    }
  }

  async function serveApi(
    api: NonNullable<ILoopbackGuiServerOptions['api']>,
    req: import('node:http').IncomingMessage,
    res: import('node:http').ServerResponse,
    rawPath: string,
    isRead: boolean,
  ): Promise<void> {
    try {
      if (!isRead) {
        if (req.headers[LOOPBACK_GUI_API_HEADER] !== '1') {
          sendJson(res, 403, { error: `missing ${LOOPBACK_GUI_API_HEADER} header` });
          return;
        }
        const type = req.headers['content-type'] ?? '';
        if (req.headers['content-length'] !== '0' && type !== '' && !type.startsWith('application/json')) {
          sendJson(res, 415, { error: 'expected application/json' });
          return;
        }
      }
      let segments: string[];
      try {
        segments = rawPath.split('/').filter((segment) => segment !== '').map((segment) => decodeURIComponent(segment));
      } catch {
        sendJson(res, 400, { error: 'bad path' });
        return;
      }
      let body: unknown;
      try {
        body = isRead ? undefined : await readJsonBody(req, bodyTimeoutMs);
      } catch {
        sendJson(res, 400, { error: 'bad JSON body' });
        return;
      }
      const query = new URLSearchParams((req.url ?? '').split('?')[1] ?? '');
      // HEAD is answered as the GET it mirrors; Node leaves the body out of a HEAD response.
      const method = req.method === 'HEAD' ? 'GET' : (req.method ?? 'GET');
      const answer = await api({ method, path: `/${segments.join('/')}`, segments, query, body });
      sendJson(res, answer.status, answer.body);
    } catch {
      // allow-fallback: a failing handler is a 500 for that request, never a crash of the agent.
      if (!res.headersSent) sendJson(res, 500, { error: 'internal error' });
      else res.end();
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, LOOPBACK, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
  const url = `http://${LOOPBACK}:${port}`;
  return {
    url,
    accessCode,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    }),
  };
}
