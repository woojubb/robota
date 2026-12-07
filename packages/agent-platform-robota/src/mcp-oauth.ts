import {
  ExecutionError,
  type IConnectionSecret,
  type IConnectionSignIn,
  type IExecutionContext,
} from '@robota-sdk/agent-platform';

/**
 * Signing a project's `mcp` connection in through its server's authorization server, as the MCP
 * authorization spec describes: the server's protected-resource metadata names the authorization
 * server; the platform is its client by its client ID metadata document when the server accepts one,
 * else by a dynamic registration; the person consents in their browser; the code comes back with PKCE
 * and the resource indicator. The tokens are the connection's secrets, and the executor refreshes the
 * access token before it connects.
 */

/** The secrets an OAuth-signed connection keeps; none of them is a request header. */
export const OAUTH_SECRET = {
  accessToken: 'oauth_access_token',
  refreshToken: 'oauth_refresh_token',
  expiresAt: 'oauth_expires_at',
  tokenEndpoint: 'oauth_token_endpoint',
  clientId: 'oauth_client_id',
  clientSecret: 'oauth_client_secret',
  resource: 'oauth_resource',
  /** The connection address the tokens were issued for; they are never sent anywhere else. */
  serverUrl: 'oauth_server_url',
  /** The scopes the tokens were granted, so a request for more asks for these too. */
  scope: 'oauth_scope',
  /** How a confidential client presents its secret: `client_secret_basic` or `client_secret_post`. */
  clientAuth: 'oauth_client_auth',
  /** A returned code, kept until the run that exchanges it with the client secret. */
  pendingCode: 'oauth_pending_code',
  pendingVerifier: 'oauth_pending_verifier',
  pendingRedirect: 'oauth_pending_redirect',
} as const;

/** The capability whose run exchanges a confidential client's code: only an executor reads its secret. */
export const MCP_SIGN_IN = 'mcp.sign-in@1';

type TClientAuth = 'client_secret_basic' | 'client_secret_post';

/** The attention a run leaves when a server asks for more consent than the tokens carry. */
export const CONSENT_ATTENTION = 'consent';

/** Scope strings joined without repeats, in the order first seen. */
export function unionScopes(...scopes: (string | undefined)[]): string {
  return [...new Set(scopes.flatMap((scope) => (scope ?? '').split(/\s+/)).filter(Boolean))].join(
    ' ',
  );
}

/** A token is refreshed this long before it would expire, so a segment never starts with a dying one. */
const REFRESH_EARLY_MS = 60_000;
const TIMEOUT_MS = 15_000;

export interface IMcpSignInOptions {
  /**
   * How sign-in requests leave the host: discovery, registration and token calls. A host on a network
   * with private addresses passes one that refuses them.
   */
  fetch: typeof fetch;
  /** The name a dynamic registration gives the platform, shown on the service's consent page. */
  clientName?: string;
}

const isOAuth = (config: Record<string, unknown>) => config.auth === 'oauth';

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(new Uint8Array(digest)) };
}

const trimSlash = (value: string) => value.replace(/\/+$/, '');

/** Sign-in requests never follow a redirect: one from an authorization server is an error here. */
function manual(send: typeof fetch): typeof fetch {
  return (input, init) =>
    send(input, {
      ...init,
      redirect: 'manual',
      signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS),
    });
}

class OAuthTokenError extends Error {
  constructor(readonly code: string) {
    super(`The authorization server refused: ${code}`);
    this.name = 'OAuthTokenError';
  }
}

/** RFC 6749 §2.3.1: the client id and secret, form-encoded, as the basic credentials. */
function basicCredentials(clientId: string, clientSecret: string): string {
  const encode = (value: string) => encodeURIComponent(value).replace(/%20/g, '+');
  const bytes = new TextEncoder().encode(`${encode(clientId)}:${encode(clientSecret)}`);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `Basic ${btoa(binary)}`;
}

/** A token request, with the client's secret presented the way the authorization server takes it. */
async function postForm(
  send: typeof fetch,
  url: string,
  fields: Record<string, string>,
  client: IKeptClient,
): Promise<Record<string, unknown>> {
  if (!url.startsWith('https://')) throw new OAuthTokenError('insecure_token_endpoint');
  const basic = client.clientSecret !== undefined && client.clientAuth === 'client_secret_basic';
  const response = await manual(send)(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      ...(basic ? { authorization: basicCredentials(client.clientId, client.clientSecret!) } : {}),
    },
    body: new URLSearchParams({
      ...fields,
      ...(basic ? {} : { client_id: client.clientId }),
      ...(client.clientSecret !== undefined && !basic
        ? { client_secret: client.clientSecret }
        : {}),
    }).toString(),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new OAuthTokenError(
      typeof body.error === 'string' ? body.error : `HTTP ${response.status}`,
    );
  }
  return body;
}

/** What a sign-in needs to know about a server's authorization server, each link checked. */
interface IAuthorizationServer {
  /** The resource indicator (RFC 8707) the server's own metadata names. */
  resource: string;
  issuer: string;
  metadata: {
    authorization_endpoint: string;
    token_endpoint: string;
    registration_endpoint?: string;
    client_id_metadata_document_supported?: boolean;
    token_endpoint_auth_methods_supported?: string[];
  };
  scope?: string;
}

const sameUrl = (a: string, b: string) =>
  URL.canParse(a) && URL.canParse(b) && new URL(a).href === new URL(b).href;

function https(value: unknown, what: string): string {
  if (typeof value !== 'string' || !URL.canParse(value) || new URL(value).protocol !== 'https:')
    throw new Error(`The ${what} is not an https URL`);
  return value;
}

async function json(send: typeof fetch, url: URL): Promise<Record<string, unknown> | undefined> {
  const response = await manual(send)(url.toString(), { headers: { accept: 'application/json' } });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error(`Discovery failed at ${url.host}`);
  const body: unknown = await response.json().catch(() => undefined);
  if (typeof body !== 'object' || body === null) throw new Error(`Discovery failed at ${url.host}`);
  return body as Record<string, unknown>;
}

/**
 * Finds a server's authorization server as the MCP authorization spec asks: the protected-resource
 * metadata (RFC 9728) at the endpoint's path, then at its origin, must name this endpoint (or its
 * origin, found there); its first authorization server's metadata (RFC 8414, or OpenID discovery) must
 * name that issuer, use https endpoints and offer PKCE with S256. Nothing is guessed: a server without
 * that metadata cannot be signed in to.
 */
async function discover(
  send: typeof fetch,
  serverUrl: string,
  configuredScope: string,
): Promise<IAuthorizationServer> {
  const endpoint = new URL(https(serverUrl, 'server address'));
  endpoint.hash = '';
  const path = endpoint.pathname === '/' ? '' : endpoint.pathname;
  // The MCP spec's first mechanism: an unauthenticated request is refused with a challenge that links
  // the metadata and may name the scope. A link is followed only on the server's own origin.
  const challenge = await challengeOf(send, endpoint);
  if (challenge.metadataUrl) {
    const linked = await json(send, challenge.metadataUrl).catch(() => undefined);
    if (linked && sameUrl(String(linked.resource ?? ''), endpoint.href)) {
      return fromResourceMetadata(send, linked, endpoint, configuredScope || challenge.scope || '');
    }
  }
  const candidates = [
    ...(path
      ? [{ url: new URL(`/.well-known/oauth-protected-resource${path}`, endpoint), origin: false }]
      : []),
    { url: new URL('/.well-known/oauth-protected-resource', endpoint), origin: true },
  ];
  let found: { metadata: Record<string, unknown>; origin: boolean } | undefined;
  for (const candidate of candidates) {
    const metadata = await json(send, candidate.url);
    if (metadata) {
      found = { metadata, origin: candidate.origin };
      break;
    }
  }
  if (!found) throw new Error('The server publishes no protected-resource metadata');
  const resource = String(found.metadata.resource ?? '');
  if (!sameUrl(resource, endpoint.href) && !(found.origin && sameUrl(resource, endpoint.origin)))
    throw new Error('The protected-resource metadata names another resource');
  return fromResourceMetadata(
    send,
    found.metadata,
    endpoint,
    configuredScope || challenge.scope || '',
  );
}

/** The scope and metadata link of the server's refusal of an unauthenticated request, if it sends one. */
async function challengeOf(
  send: typeof fetch,
  endpoint: URL,
): Promise<{ metadataUrl?: URL; scope?: string }> {
  let header: string | null = null;
  try {
    const response = await manual(send)(endpoint.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 0,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'robota-sign-in', version: '1' },
        },
      }),
    });
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 401) header = response.headers.get('www-authenticate');
  } catch {
    return {};
  }
  if (!header) return {};
  const param = (name: string) => new RegExp(`${name}="([^"]*)"`).exec(header ?? '')?.[1];
  const link = param('resource_metadata');
  const metadataUrl =
    link &&
    URL.canParse(link) &&
    new URL(link).origin === endpoint.origin &&
    link.startsWith('https://')
      ? new URL(link)
      : undefined;
  const scope = param('scope');
  return { ...(metadataUrl ? { metadataUrl } : {}), ...(scope ? { scope } : {}) };
}

async function fromResourceMetadata(
  send: typeof fetch,
  resourceMetadata: Record<string, unknown>,
  endpoint: URL,
  configuredScope: string,
): Promise<IAuthorizationServer> {
  const found = { metadata: resourceMetadata };
  const resource = String(resourceMetadata.resource ?? endpoint.href);
  const servers = found.metadata.authorization_servers;
  const issuer = https(Array.isArray(servers) ? servers[0] : undefined, 'authorization server');
  const issuerUrl = new URL(issuer);
  const issuerPath = issuerUrl.pathname === '/' ? '' : issuerUrl.pathname.replace(/\/$/, '');
  const metadataUrls = [
    new URL(`/.well-known/oauth-authorization-server${issuerPath}`, issuerUrl),
    new URL(`/.well-known/openid-configuration${issuerPath}`, issuerUrl),
    ...(issuerPath ? [new URL(`${issuerPath}/.well-known/openid-configuration`, issuerUrl)] : []),
  ];
  let metadata: Record<string, unknown> | undefined;
  for (const url of metadataUrls) {
    metadata = await json(send, url);
    if (metadata) break;
  }
  if (!metadata) throw new Error('The authorization server publishes no metadata');
  if (!sameUrl(String(metadata.issuer ?? ''), issuer))
    throw new Error('The authorization server metadata names another issuer');
  const methods = metadata.code_challenge_methods_supported;
  if (!Array.isArray(methods) || !methods.includes('S256'))
    throw new Error('The authorization server does not offer PKCE with S256');
  const advertised = found.metadata.scopes_supported;
  const scope =
    configuredScope ||
    (Array.isArray(advertised) && advertised.length > 0 ? advertised.join(' ') : '');
  return {
    resource,
    issuer,
    metadata: {
      authorization_endpoint: https(metadata.authorization_endpoint, 'authorization endpoint'),
      token_endpoint: https(metadata.token_endpoint, 'token endpoint'),
      ...(metadata.registration_endpoint !== undefined
        ? { registration_endpoint: https(metadata.registration_endpoint, 'registration endpoint') }
        : {}),
      ...(metadata.client_id_metadata_document_supported === true
        ? { client_id_metadata_document_supported: true }
        : {}),
      ...(Array.isArray(metadata.token_endpoint_auth_methods_supported)
        ? {
            token_endpoint_auth_methods_supported:
              metadata.token_endpoint_auth_methods_supported.filter(
                (method): method is string => typeof method === 'string',
              ),
          }
        : {}),
    },
    ...(scope ? { scope } : {}),
  };
}

/** The platform as a client of this authorization server. */
async function clientFor(
  options: IMcpSignInOptions,
  server: IAuthorizationServer,
  redirectUri: string,
  clientMetadataUrl: string,
  preRegistered: string,
): Promise<{ clientId: string; clientSecret?: string }> {
  // A client id the service issued to this platform comes first.
  if (preRegistered) return { clientId: preRegistered };
  if (
    server.metadata.client_id_metadata_document_supported === true &&
    clientMetadataUrl.startsWith('https://')
  ) {
    return { clientId: clientMetadataUrl };
  }
  const registration = server.metadata.registration_endpoint;
  if (registration === undefined) {
    throw new Error('The authorization server accepts no client this platform can be');
  }
  const response = await manual(options.fetch)(registration, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: options.clientName ?? 'MCP connection',
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || typeof body.client_id !== 'string')
    throw new Error('The authorization server refused to register this platform');
  return {
    clientId: body.client_id,
    ...(typeof body.client_secret === 'string' ? { clientSecret: body.client_secret } : {}),
  };
}

interface IKeptClient {
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  /** How a confidential client presents `clientSecret`; a registered one sends it in the form. */
  clientAuth?: TClientAuth;
  resource: string;
}

/** RFC 8414: an authorization server that names no method takes `client_secret_basic`. */
function clientAuthOf(server: IAuthorizationServer): TClientAuth {
  const methods = server.metadata.token_endpoint_auth_methods_supported ?? ['client_secret_basic'];
  if (methods.includes('client_secret_basic')) return 'client_secret_basic';
  if (methods.includes('client_secret_post')) return 'client_secret_post';
  throw new Error(
    'The authorization server takes a client secret in no way this platform sends one',
  );
}

function keptClientOf(secrets: Record<string, string>): IKeptClient {
  const auth = secrets[OAUTH_SECRET.clientAuth];
  return {
    tokenEndpoint: secrets[OAUTH_SECRET.tokenEndpoint] ?? '',
    clientId: secrets[OAUTH_SECRET.clientId] ?? '',
    ...(secrets[OAUTH_SECRET.clientSecret]
      ? { clientSecret: secrets[OAUTH_SECRET.clientSecret] }
      : {}),
    ...(auth === 'client_secret_basic' || auth === 'client_secret_post'
      ? { clientAuth: auth }
      : {}),
    resource: secrets[OAUTH_SECRET.resource] ?? '',
  };
}

function tokenSecrets(
  body: Record<string, unknown>,
  kept: IKeptClient,
  now: number,
  previousRefresh?: string,
  askedScope?: string,
): Record<string, string> {
  // A token answer without `scope` granted what was asked (RFC 6749 §5.1).
  const granted = typeof body.scope === 'string' ? body.scope : askedScope;
  if (typeof body.access_token !== 'string') throw new OAuthTokenError('no_access_token');
  const refresh = typeof body.refresh_token === 'string' ? body.refresh_token : previousRefresh;
  const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : 3_600;
  return {
    [OAUTH_SECRET.accessToken]: body.access_token,
    ...(refresh ? { [OAUTH_SECRET.refreshToken]: refresh } : {}),
    [OAUTH_SECRET.expiresAt]: new Date(now + expiresIn * 1000).toISOString(),
    [OAUTH_SECRET.tokenEndpoint]: kept.tokenEndpoint,
    [OAUTH_SECRET.clientId]: kept.clientId,
    ...(kept.clientSecret ? { [OAUTH_SECRET.clientSecret]: kept.clientSecret } : {}),
    ...(kept.clientAuth ? { [OAUTH_SECRET.clientAuth]: kept.clientAuth } : {}),
    [OAUTH_SECRET.resource]: kept.resource,
    ...(granted ? { [OAUTH_SECRET.scope]: granted } : {}),
  };
}

/** The browser sign-in of the `mcp` kind, for connections whose `auth` is `oauth`. */
export function mcpSignIn(options: IMcpSignInOptions): IConnectionSignIn {
  return {
    clientMetadata: ({ redirectUri, clientMetadataUrl, clientName }) => ({
      client_id: clientMetadataUrl,
      client_name: clientName,
      client_uri: new URL(clientMetadataUrl).origin,
      redirect_uris: [redirectUri],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
    status(config, secretNames, attention) {
      if (!isOAuth(config)) return 'none';
      if (secretNames.includes(OAUTH_SECRET.pendingCode)) return 'finishing';
      if (!secretNames.includes(OAUTH_SECRET.accessToken)) return 'needed';
      return attention?.reason === CONSENT_ATTENTION ? 'more_consent' : 'signed_in';
    },
    async begin({ config, secretNames, redirectUri, clientMetadataUrl, state, attention }) {
      const configured = typeof config.scope === 'string' ? config.scope.trim() : '';
      const discovered = await discover(options.fetch, String(config.url), configured);
      // Step-up: the consent a server asked for, together with what was granted before.
      const server =
        attention?.reason === CONSENT_ATTENTION && attention.detail
          ? { ...discovered, scope: unionScopes(discovered.scope, attention.detail) }
          : discovered;
      const client = await clientFor(
        options,
        server,
        redirectUri,
        clientMetadataUrl,
        typeof config.clientId === 'string' ? config.clientId : '',
      );
      // A client id issued with a secret: the secret stays stored, and a run presents it.
      const confidential =
        typeof config.clientId === 'string' && secretNames.includes(OAUTH_SECRET.clientSecret);
      const clientAuth = confidential ? clientAuthOf(server) : undefined;
      const { verifier, challenge } = await pkce();
      const url = new URL(server.metadata.authorization_endpoint);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('client_id', client.clientId);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('code_challenge', challenge);
      url.searchParams.set('code_challenge_method', 'S256');
      url.searchParams.set('state', state);
      url.searchParams.set('resource', server.resource);
      if (server.scope) url.searchParams.set('scope', server.scope);
      return {
        url: url.toString(),
        pending: {
          verifier,
          issuer: server.issuer,
          tokenEndpoint: server.metadata.token_endpoint,
          clientId: client.clientId,
          ...(client.clientSecret ? { clientSecret: client.clientSecret } : {}),
          ...(clientAuth ? { clientAuth } : {}),
          resource: server.resource,
          ...(server.scope ? { scope: server.scope } : {}),
        },
      };
    },
    async complete({ name, config, pending, query, redirectUri }) {
      if (!query.code) throw new Error('The authorization server sent no code');
      // RFC 9207: a code from another authorization server is not this sign-in's.
      if (query.iss && trimSlash(query.iss) !== trimSlash(pending.issuer ?? ''))
        throw new Error('The code came from another authorization server');
      const kept: IKeptClient = {
        tokenEndpoint: pending.tokenEndpoint ?? '',
        clientId: pending.clientId ?? '',
        ...(pending.clientSecret ? { clientSecret: pending.clientSecret } : {}),
        resource: pending.resource ?? '',
      };
      const issuedFor = { [OAUTH_SECRET.serverUrl]: String(config.url) };
      const clientAuth = pending.clientAuth;
      if (clientAuth === 'client_secret_basic' || clientAuth === 'client_secret_post') {
        // The gateway may not read the stored client secret: it keeps the code for the run that may.
        return {
          secrets: {
            [OAUTH_SECRET.pendingCode]: query.code,
            [OAUTH_SECRET.pendingVerifier]: pending.verifier ?? '',
            [OAUTH_SECRET.pendingRedirect]: redirectUri,
            [OAUTH_SECRET.clientAuth]: clientAuth,
            [OAUTH_SECRET.tokenEndpoint]: kept.tokenEndpoint,
            [OAUTH_SECRET.clientId]: kept.clientId,
            [OAUTH_SECRET.resource]: kept.resource,
            ...(pending.scope ? { [OAUTH_SECRET.scope]: pending.scope } : {}),
            ...issuedFor,
          },
          keepSecrets: [OAUTH_SECRET.clientSecret],
          finish: { capability: MCP_SIGN_IN, request: { connection: name } },
        };
      }
      const body = await postForm(
        options.fetch,
        kept.tokenEndpoint,
        {
          grant_type: 'authorization_code',
          code: query.code,
          redirect_uri: redirectUri,
          code_verifier: pending.verifier ?? '',
          resource: kept.resource,
        },
        kept,
      );
      return {
        secrets: {
          ...tokenSecrets(body, kept, Date.now(), undefined, pending.scope),
          ...issuedFor,
        },
      };
    },
  };
}

/**
 * Exchanges the code a confidential client's sign-in kept, presenting the stored client secret, and
 * stores the tokens in place of what the sign-in kept. A refusal drops the code, keeps the client
 * secret, and leaves the reason on the connection for the people who manage it.
 */
export async function finishOAuthSignIn(
  name: string,
  context: Pick<IExecutionContext, 'connection' | 'saveConnectionSecrets' | 'flagConnection'>,
  send: typeof fetch,
  now: () => number = Date.now,
): Promise<void> {
  const connection = await context.connection(name);
  const secrets = connection?.secrets ?? {};
  const code = secrets[OAUTH_SECRET.pendingCode];
  if (!connection || !code)
    throw new ExecutionError('failed', `MCP server "${name}" has no sign-in to finish`, {
      reason: 'mcp.sign-in/nothing-to-finish',
    });
  const kept = keptClientOf(secrets);
  const issuedFor = secrets[OAUTH_SECRET.serverUrl] ?? '';
  // Over the version read, or over a newer one that still holds this code (its config edited, say): the
  // code is spent either way, so what replaces it is all that is left. Tokens stay bound to `issuedFor`.
  const saveOver = async (next: Record<string, string>): Promise<boolean> => {
    let since = connection.updatedAt;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (await context.saveConnectionSecrets(name, next, since)) return true;
      const latest = await context.connection(name);
      if (latest?.secrets[OAUTH_SECRET.pendingCode] !== code) return false;
      since = latest.updatedAt;
    }
    return false;
  };
  let tokens: Record<string, string>;
  try {
    if (!kept.clientSecret || !sameUrl(issuedFor, String(connection.config.url)))
      throw new Error('The connection changed while signing in');
    const body = await postForm(
      send,
      kept.tokenEndpoint,
      {
        grant_type: 'authorization_code',
        code,
        redirect_uri: secrets[OAUTH_SECRET.pendingRedirect] ?? '',
        code_verifier: secrets[OAUTH_SECRET.pendingVerifier] ?? '',
        resource: kept.resource,
      },
      kept,
    );
    tokens = {
      ...tokenSecrets(body, kept, now(), undefined, secrets[OAUTH_SECRET.scope]),
      [OAUTH_SECRET.serverUrl]: issuedFor,
    };
  } catch (error) {
    // The reason names the server's refusal, never a secret.
    const detail = error instanceof Error ? error.message : 'unknown error';
    await saveOver(kept.clientSecret ? { [OAUTH_SECRET.clientSecret]: kept.clientSecret } : {});
    await context.flagConnection(name, { reason: 'sign-in', detail: detail.slice(0, 256) });
    throw new ExecutionError(
      'failed',
      `Signing in to MCP server "${name}" did not finish: ${detail}`,
      {
        reason: 'mcp.sign-in/refused',
      },
    );
  }
  if (!(await saveOver(tokens)))
    throw new ExecutionError('failed', `MCP server "${name}" changed while its sign-in finished`, {
      reason: 'mcp.sign-in/changed',
    });
}

/** How long a run may hold a connection's renewal, and how long another waits for it to finish. */
const RENEWAL_MS = 30_000;
const WAIT_STEP_MS = 500;

/**
 * The access token of an OAuth-signed connection, renewed first when it is about to expire. One run
 * renews at a time (a renewal token is often good once): it claims the renewal, reads the connection
 * again, renews, and saves before using the result; a run that finds the renewal claimed waits for the
 * new token. A renewal the service refuses fails the run by the connection's name and asks for a new
 * sign-in; a service that cannot be reached fails it without saying the sign-in is gone.
 */
export async function oauthAccessToken(
  connection: IConnectionSecret,
  context: Pick<
    IExecutionContext,
    'connection' | 'saveConnectionSecrets' | 'claimConnectionRenewal'
  >,
  send: typeof fetch | undefined,
  now: () => number = Date.now,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): Promise<string> {
  const failure = (reason: string, message: string) =>
    new ExecutionError('failed', message, { reason });
  const signedOut = () =>
    failure('agent.run/connection-signed-out', `Sign in to MCP server "${connection.name}" again`);
  const fresh = (secrets: Record<string, string>) =>
    secrets[OAUTH_SECRET.accessToken] !== undefined &&
    Date.parse(secrets[OAUTH_SECRET.expiresAt] ?? '') - REFRESH_EARLY_MS > now();
  // Tokens signed in for one address are never sent to another the connection was moved to.
  const issuedFor = connection.secrets[OAUTH_SECRET.serverUrl];
  if (!issuedFor || !sameUrl(issuedFor, String(connection.config.url))) throw signedOut();
  if (fresh(connection.secrets)) return connection.secrets[OAUTH_SECRET.accessToken]!;
  if (!send) throw signedOut();
  let current: IConnectionSecret | undefined = connection;
  const deadline = now() + RENEWAL_MS;
  while (!(await context.claimConnectionRenewal(connection.name, RENEWAL_MS))) {
    if (now() > deadline)
      throw failure(
        'agent.run/connection-unavailable',
        `MCP server "${connection.name}" is still renewing its sign-in`,
      );
    await wait(WAIT_STEP_MS);
    current = await context.connection(connection.name);
    if (!current) throw signedOut();
    if (fresh(current.secrets)) return current.secrets[OAUTH_SECRET.accessToken]!;
  }
  // Holding the claim: what is stored now is the newest, perhaps renewed while this run waited.
  current = await context.connection(connection.name);
  if (!current) throw signedOut();
  if (fresh(current.secrets)) return current.secrets[OAUTH_SECRET.accessToken]!;
  const secrets = current.secrets;
  const refresh = secrets[OAUTH_SECRET.refreshToken];
  if (!refresh) throw signedOut();
  const kept = keptClientOf(secrets);
  let renewed: Record<string, string>;
  try {
    const body = await postForm(
      send,
      kept.tokenEndpoint,
      { grant_type: 'refresh_token', refresh_token: refresh, resource: kept.resource },
      kept,
    );
    renewed = {
      ...tokenSecrets(body, kept, now(), refresh, secrets[OAUTH_SECRET.scope]),
      [OAUTH_SECRET.serverUrl]: issuedFor,
    };
  } catch (error) {
    if (
      error instanceof OAuthTokenError &&
      /^(invalid_grant|invalid_client|unauthorized_client)$/.test(error.code)
    )
      throw signedOut();
    throw failure(
      'agent.run/connection-unavailable',
      `Could not renew the sign-in of MCP server "${connection.name}"`,
    );
  }
  let since = current.updatedAt;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await context.saveConnectionSecrets(connection.name, renewed, since))
      return renewed[OAUTH_SECRET.accessToken]!;
    // Someone changed the connection meanwhile (its config, say) but kept the renewal token this run
    // just used up: the new tokens are the only good ones, so they are saved over that version.
    const latest = await context.connection(connection.name);
    if (!latest || latest.secrets[OAUTH_SECRET.refreshToken] !== refresh) break;
    since = latest.updatedAt;
  }
  const latest = await context.connection(connection.name);
  if (latest && fresh(latest.secrets)) return latest.secrets[OAUTH_SECRET.accessToken]!;
  throw signedOut();
}
