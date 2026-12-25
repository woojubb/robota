/**
 * The shop's authorization server for its MCP server, as the MCP authorization spec describes it: the
 * MCP endpoint publishes protected-resource metadata naming this server; clients are known by a client
 * ID metadata document (an https URL) or by dynamic registration; a person approves on a consent page;
 * codes need PKCE (S256) and are used once; access tokens last an hour and refresh tokens rotate.
 *
 * Nothing is stored but used codes and refresh tokens: every client id, code and token is a payload
 * signed with the site's OAuth secret, so the Worker needs no database to run it.
 */

export const SCOPE = 'catalog:read';
/**
 * Stock levels need a second scope. The resource metadata advertises only the first, so a client that
 * asks for what is advertised meets the step-up flow when it reads a product's stock.
 */
export const STOCK_SCOPE = 'catalog:stock';
const SCOPES = [SCOPE, STOCK_SCOPE];
const ACCESS_SECONDS = 3_600;
const REFRESH_SECONDS = 30 * 86_400;
const CODE_SECONDS = 300;
const CONSENT_SECONDS = 600;
const MAX_DOCUMENT_BYTES = 10_000;
const encoder = new TextEncoder();

/** Remembers what was used once, so a code or refresh token cannot be replayed. */
export interface IOnceStore {
  /** True the first time a key is claimed within its lifetime, false after. */
  claim(key: string, ttlSeconds: number): Promise<boolean>;
}

export function memoryOnce(now: () => number = Date.now): IOnceStore {
  const used = new Map<string, number>();
  return {
    async claim(key, ttlSeconds) {
      const claimedAt = now();
      if ((used.get(key) ?? 0) > claimedAt) return false;
      used.set(key, claimedAt + ttlSeconds * 1000);
      return true;
    },
  };
}

export function kvOnce(kv: KVNamespace): IOnceStore {
  return {
    async claim(key, ttlSeconds) {
      if ((await kv.get(`oauth-used:${key}`)) !== null) return false;
      await kv.put(`oauth-used:${key}`, '1', { expirationTtl: Math.max(60, ttlSeconds) });
      return true;
    },
  };
}

export interface IOAuthDeps {
  /** Signs every client id, code and token. */
  secret: string;
  /** This site's origin, such as `https://agent-demo.robota.io`. */
  origin: string;
  once: IOnceStore;
  /** Reaches client ID metadata documents. */
  fetch: typeof fetch;
  now: () => Date;
  /** A client this server issued an id and a secret to, which must present that secret for tokens. */
  registered?: { id: string; secret: string; name: string; redirectUris: string[] };
}

interface IClient {
  id: string;
  name: string;
  redirectUris: string[];
}

const resourceOf = (origin: string) => `${origin}/mcp`;

export function protectedResourceMetadata(origin: string): Record<string, unknown> {
  return {
    resource: resourceOf(origin),
    authorization_servers: [origin],
    scopes_supported: [SCOPE],
    bearer_methods_supported: ['header'],
    resource_name: 'Kiln & Co. catalog',
  };
}

export function authorizationServerMetadata(origin: string): Record<string, unknown> {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    scopes_supported: SCOPES,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/** What a 401 from the MCP endpoint says, so a client can find this server. */
export function challenge(origin: string): string {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource", scope="${SCOPE}"`;
}

// Signed payloads.

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): string {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

async function hmac(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return base64Url(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message))));
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let difference = 0;
  for (let i = 0; i < a.length; i += 1) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

async function seal(secret: string, kind: string, payload: object): Promise<string> {
  const body = base64Url(encoder.encode(JSON.stringify(payload)));
  return `${kind}.${body}.${await hmac(secret, `${kind}.${body}`)}`;
}

async function unseal<T>(secret: string, kind: string, value: string): Promise<T | undefined> {
  const parts = value.split('.');
  const [given, body, signature] = parts;
  if (parts.length !== 3 || given !== kind || !body || !signature) return undefined;
  if (!sameText(signature, await hmac(secret, `${kind}.${body}`))) return undefined;
  try {
    return JSON.parse(fromBase64Url(body)) as T;
  } catch {
    return undefined;
  }
}

const seconds = (now: Date) => Math.floor(now.getTime() / 1000);
const nonce = () => base64Url(crypto.getRandomValues(new Uint8Array(16)));

// Clients.

const isHttpsUrl = (value: string) => URL.canParse(value) && new URL(value).protocol === 'https:';
const isRedirectUri = (value: string) => {
  if (value.length > 2_048 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return (
    url.protocol === 'https:' ||
    // IPv6 loopback is left out: a bracketed address cannot be named in the consent page's form-action.
    (url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))
  );
};

/**
 * A client by its id: one this server issued with a secret, a metadata document it publishes, or a
 * registration this server signed.
 */
async function resolveClient(deps: IOAuthDeps, clientId: string): Promise<IClient | undefined> {
  if (deps.registered && clientId === deps.registered.id) {
    const { id, name, redirectUris } = deps.registered;
    return { id, name, redirectUris };
  }
  if (clientId.startsWith('client.')) {
    const found = await unseal<{ n: string; r: string[] }>(deps.secret, 'client', clientId);
    return found ? { id: clientId, name: found.n, redirectUris: found.r } : undefined;
  }
  if (!isHttpsUrl(clientId) || new URL(clientId).pathname === '/') return undefined;
  try {
    const response = await deps.fetch(clientId, {
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok || Number(response.headers.get('content-length') ?? 0) > MAX_DOCUMENT_BYTES)
      return undefined;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_DOCUMENT_BYTES) return undefined;
    const text = new TextDecoder().decode(bytes);
    const document = JSON.parse(text) as Record<string, unknown>;
    const redirectUris = document.redirect_uris;
    // The document must name itself exactly, as the client ID metadata document draft requires.
    if (document.client_id !== clientId || !Array.isArray(redirectUris)) return undefined;
    return {
      id: clientId,
      name:
        typeof document.client_name === 'string' ? document.client_name : new URL(clientId).host,
      redirectUris: redirectUris.filter(
        (uri): uri is string => typeof uri === 'string' && isRedirectUri(uri),
      ),
    };
  } catch {
    return undefined;
  }
}

export async function register(deps: IOAuthDeps, request: Request): Promise<Response> {
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return oauthError('invalid_client_metadata', 'A JSON body is required', 400);
  }
  const uris = body.redirect_uris;
  if (
    !Array.isArray(uris) ||
    uris.length === 0 ||
    uris.length > 5 ||
    !uris.every((uri) => typeof uri === 'string' && isRedirectUri(uri))
  ) {
    return oauthError('invalid_redirect_uri', 'redirect_uris: https or loopback addresses', 400);
  }
  const name =
    typeof body.client_name === 'string' && body.client_name.trim()
      ? body.client_name.trim().slice(0, 80)
      : 'An MCP client';
  const clientId = await seal(deps.secret, 'client', { n: name, r: uris });
  return Response.json(
    {
      client_id: clientId,
      client_id_issued_at: seconds(deps.now()),
      client_name: name,
      redirect_uris: uris,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    { status: 201, headers: { 'cache-control': 'no-store' } },
  );
}

// Authorization.

interface IAsk {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
  scope: string;
}

/** Checks an authorization request; a problem with the client or its address is never redirected. */
async function readAsk(
  deps: IOAuthDeps,
  params: URLSearchParams,
): Promise<{ ask: IAsk; client: IClient } | { error: string }> {
  const clientId = params.get('client_id') ?? '';
  const redirectUri = params.get('redirect_uri') ?? '';
  const client = await resolveClient(deps, clientId);
  if (!client) return { error: 'This application is not known to the shop.' };
  if (!client.redirectUris.includes(redirectUri))
    return { error: 'This application asked to return to an address it did not register.' };
  if (params.get('response_type') !== 'code')
    return { error: 'Only the authorization code flow is offered.' };
  if (params.get('code_challenge_method') !== 'S256' || !params.get('code_challenge'))
    return { error: 'The request needs PKCE with S256.' };
  const resource = params.get('resource');
  if (resource !== null && resource !== resourceOf(deps.origin))
    return { error: 'The request names a resource this server does not protect.' };
  const asked = params.get('scope')?.trim() || SCOPE;
  if (asked.split(/\s+/).some((entry) => !SCOPES.includes(entry)))
    return { error: `The scopes offered are ${SCOPES.join(' and ')}.` };
  if (!asked.split(/\s+/).includes(SCOPE)) return { error: `${SCOPE} is always needed.` };
  const scope = SCOPES.filter((entry) => asked.split(/\s+/).includes(entry)).join(' ');
  return {
    client,
    ask: {
      clientId,
      redirectUri,
      challenge: params.get('code_challenge') ?? '',
      state: params.get('state') ?? '',
      scope,
    },
  };
}

export async function authorize(deps: IOAuthDeps, request: Request): Promise<Response> {
  if (request.method === 'GET') {
    const found = await readAsk(deps, new URL(request.url).searchParams);
    if ('error' in found) return page('Cannot sign in', `<p>${escape(found.error)}</p>`, 400);
    // The consent form carries a signed copy of the request, so it cannot be posted blind.
    const ticket = await seal(deps.secret, 'consent', {
      ...found.ask,
      exp: seconds(deps.now()) + CONSENT_SECONDS,
    });
    return page(
      'Allow access to the catalog?',
      `<p><strong>${escape(found.client.name)}</strong> (${escape(hostOf(found.ask.redirectUri))})
       asks to read the Kiln &amp; Co. catalog: products, stock and policies.</p>
       <p class="muted">This demo shop has no accounts, so approving grants read access for this connection only. Nothing you do here buys or changes anything.</p>
       <form method="post" action="/oauth/authorize">
         <input type="hidden" name="ticket" value="${escape(ticket)}" />
         <button type="submit" name="decision" value="allow">Allow</button>
         <button type="submit" name="decision" value="deny" class="secondary">Deny</button>
       </form>`,
      200,
      new URL(found.ask.redirectUri).origin,
    );
  }
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const form = await request.formData();
  const ask = await unseal<IAsk & { exp: number }>(
    deps.secret,
    'consent',
    String(form.get('ticket') ?? ''),
  );
  if (!ask || ask.exp < seconds(deps.now()))
    return page(
      'Cannot sign in',
      '<p>This page expired. Start again from the application.</p>',
      400,
    );
  const back = new URL(ask.redirectUri);
  if (ask.state) back.searchParams.set('state', ask.state);
  back.searchParams.set('iss', deps.origin);
  if (form.get('decision') !== 'allow') {
    back.searchParams.set('error', 'access_denied');
    return Response.redirect(back.toString(), 302);
  }
  const code = await seal(deps.secret, 'code', {
    c: ask.clientId,
    r: ask.redirectUri,
    ch: ask.challenge,
    s: ask.scope,
    n: nonce(),
    exp: seconds(deps.now()) + CODE_SECONDS,
  });
  back.searchParams.set('code', code);
  return Response.redirect(back.toString(), 302);
}

// Tokens.

interface IToken {
  c: string;
  s: string;
  n: string;
  exp: number;
}

async function pkceMatches(verifier: string, challenge: string): Promise<boolean> {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)));
  return sameText(base64Url(digest), challenge);
}

async function issue(deps: IOAuthDeps, clientId: string, scope: string): Promise<Response> {
  const now = seconds(deps.now());
  const access = await seal(deps.secret, 'at', {
    c: clientId,
    s: scope,
    n: nonce(),
    exp: now + ACCESS_SECONDS,
  });
  const refresh = await seal(deps.secret, 'rt', {
    c: clientId,
    s: scope,
    n: nonce(),
    exp: now + REFRESH_SECONDS,
  });
  return Response.json(
    {
      access_token: access,
      token_type: 'Bearer',
      expires_in: ACCESS_SECONDS,
      refresh_token: refresh,
      scope,
    },
    { headers: { 'cache-control': 'no-store', pragma: 'no-cache' } },
  );
}

/**
 * The client a token request comes from (RFC 6749 §2.3.1): basic credentials, whose two halves are
 * form-encoded, or the form's own fields. Undefined when the two disagree or cannot be read.
 */
function presentedClient(
  request: Request,
  form: URLSearchParams,
): { id: string; secret?: string } | undefined {
  const header = request.headers.get('authorization');
  if (!header?.startsWith('Basic ')) {
    const secret = form.get('client_secret');
    return { id: form.get('client_id') ?? '', ...(secret !== null ? { secret } : {}) };
  }
  try {
    const decoded = new TextDecoder().decode(
      Uint8Array.from(atob(header.slice(6)), (char) => char.charCodeAt(0)),
    );
    const colon = decoded.indexOf(':');
    if (colon < 0) return undefined;
    const decode = (part: string) => decodeURIComponent(part.replace(/\+/g, ' '));
    const id = decode(decoded.slice(0, colon));
    const named = form.get('client_id');
    if ((named !== null && named !== id) || form.get('client_secret') !== null) return undefined;
    return { id, secret: decode(decoded.slice(colon + 1)) };
  } catch {
    return undefined;
  }
}

export async function token(deps: IOAuthDeps, request: Request): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  const form = new URLSearchParams(await request.text());
  const client = presentedClient(request, form);
  const registered =
    deps.registered && client?.id === deps.registered.id ? deps.registered : undefined;
  // The client issued a secret gets no token without it; the others are public and send only their id.
  if (!client || (registered && !sameText(client.secret ?? '', registered.secret)))
    return oauthError('invalid_client', 'The client did not authenticate', 401);
  const clientId = client.id;
  const now = seconds(deps.now());
  const resource = form.get('resource');
  if (resource !== null && resource !== resourceOf(deps.origin))
    return oauthError('invalid_target', 'This server protects only its MCP endpoint', 400);
  if (form.get('grant_type') === 'authorization_code') {
    const code = await unseal<{
      c: string;
      r: string;
      ch: string;
      s: string;
      n: string;
      exp: number;
    }>(deps.secret, 'code', form.get('code') ?? '');
    if (
      !code ||
      code.exp < now ||
      code.c !== clientId ||
      code.r !== form.get('redirect_uri') ||
      !(await pkceMatches(form.get('code_verifier') ?? '', code.ch)) ||
      !(await deps.once.claim(`code:${code.n}`, CODE_SECONDS))
    ) {
      return oauthError('invalid_grant', 'The code is not valid', 400);
    }
    return issue(deps, clientId, code.s);
  }
  if (form.get('grant_type') === 'refresh_token') {
    const refresh = await unseal<IToken>(deps.secret, 'rt', form.get('refresh_token') ?? '');
    // Each refresh token works once: the answer carries the next one.
    if (
      !refresh ||
      refresh.exp < now ||
      refresh.c !== clientId ||
      !(await deps.once.claim(`refresh:${refresh.n}`, REFRESH_SECONDS))
    ) {
      return oauthError('invalid_grant', 'The refresh token is not valid', 400);
    }
    return issue(deps, clientId, refresh.s);
  }
  return oauthError('unsupported_grant_type', 'authorization_code or refresh_token', 400);
}

/** The scopes of an unexpired access token of this server, or undefined for anything else. */
export async function accessTokenScopes(
  deps: IOAuthDeps,
  value: string,
): Promise<string[] | undefined> {
  const found = await unseal<IToken>(deps.secret, 'at', value);
  if (!found || found.exp < seconds(deps.now())) return undefined;
  const scopes = found.s.split(' ');
  return scopes.includes(SCOPE) ? scopes : undefined;
}

/** What a refusal for want of scope says, naming every scope the request needs. */
export function insufficientScope(origin: string, needed: readonly string[]): string {
  return `Bearer error="insufficient_scope", scope="${needed.join(' ')}", resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
}

function oauthError(error: string, description: string, status: number): Response {
  return Response.json(
    { error, error_description: description },
    { status, headers: { 'cache-control': 'no-store' } },
  );
}

const hostOf = (uri: string) => (URL.canParse(uri) ? new URL(uri).host : uri);

function escape(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );
}

/**
 * An HTML page. A consent page lets its form go to this site and, after the answer, on to the client's
 * own callback: browsers check `form-action` against that redirect too.
 */
function page(title: string, body: string, status = 200, callbackOrigin?: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escape(title)} · Kiln &amp; Co.</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; background: #f7f3ee; color: #2b2622; margin: 0; }
  main { max-width: 32rem; margin: 10vh auto; background: #fff; border: 1px solid #e6ddd3; border-radius: 12px; padding: 2rem; }
  h1 { font-size: 1.35rem; margin: 0 0 1rem; }
  .brand { color: #9a5b34; font-weight: 600; margin-bottom: 1.5rem; }
  .muted { color: #6f655c; font-size: 0.9rem; }
  form { display: flex; gap: 0.75rem; margin-top: 1.5rem; }
  button { font: inherit; padding: 0.6rem 1.2rem; border-radius: 8px; border: 1px solid #9a5b34; background: #9a5b34; color: #fff; cursor: pointer; }
  button.secondary { background: #fff; color: #9a5b34; }
</style></head>
<body><main><div class="brand">Kiln &amp; Co.</div><h1>${escape(title)}</h1>${body}</main></body></html>`,
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${callbackOrigin ? ` ${callbackOrigin}` : ''}; frame-ancestors 'none'`,
      },
    },
  );
}
