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
} as const;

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

async function postForm(
  send: typeof fetch,
  url: string,
  fields: Record<string, string>,
): Promise<Record<string, unknown>> {
  if (!url.startsWith('https://')) throw new OAuthTokenError('insecure_token_endpoint');
  const response = await manual(send)(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(fields).toString(),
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
): Promise<{ clientId: string; clientSecret?: string }> {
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
  resource: string;
}

function tokenSecrets(
  body: Record<string, unknown>,
  kept: IKeptClient,
  now: number,
  previousRefresh?: string,
): Record<string, string> {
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
    [OAUTH_SECRET.resource]: kept.resource,
  };
}

/** The browser sign-in of the `mcp` kind, for connections whose `auth` is `oauth`. */
export function mcpSignIn(options: IMcpSignInOptions): IConnectionSignIn {
  return {
    status(config, secretNames) {
      if (!isOAuth(config)) return 'none';
      return secretNames.includes(OAUTH_SECRET.accessToken) ? 'signed_in' : 'needed';
    },
    async begin({ config, redirectUri, clientMetadataUrl, state }) {
      const scope = typeof config.scope === 'string' ? config.scope.trim() : '';
      const server = await discover(options.fetch, String(config.url), scope);
      const client = await clientFor(options, server, redirectUri, clientMetadataUrl);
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
          resource: server.resource,
        },
      };
    },
    async complete({ pending, query, redirectUri }) {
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
      const body = await postForm(options.fetch, kept.tokenEndpoint, {
        grant_type: 'authorization_code',
        code: query.code,
        redirect_uri: redirectUri,
        client_id: kept.clientId,
        code_verifier: pending.verifier ?? '',
        resource: kept.resource,
        ...(kept.clientSecret ? { client_secret: kept.clientSecret } : {}),
      });
      return tokenSecrets(body, kept, Date.now());
    },
  };
}

/**
 * The access token of an OAuth-signed connection, refreshed first when it is about to expire. New tokens
 * are saved before they are used; when another run refreshed meanwhile (a refresh token works once), the
 * stored tokens are read and used instead. A connection that can no longer refresh fails the run by its
 * name and asks for a new sign-in.
 */
export async function oauthAccessToken(
  connection: IConnectionSecret,
  context: Pick<IExecutionContext, 'connection' | 'saveConnectionSecrets'>,
  send: typeof fetch | undefined,
  now: () => number = Date.now,
): Promise<string> {
  const signedOut = () =>
    new ExecutionError('failed', `Sign in to MCP server "${connection.name}" again`, {
      reason: 'agent.run/connection-signed-out',
    });
  const fresh = (secrets: Record<string, string>) =>
    secrets[OAUTH_SECRET.accessToken] !== undefined &&
    Date.parse(secrets[OAUTH_SECRET.expiresAt] ?? '') - REFRESH_EARLY_MS > now();
  const secrets = connection.secrets;
  if (fresh(secrets)) return secrets[OAUTH_SECRET.accessToken]!;
  const refresh = secrets[OAUTH_SECRET.refreshToken];
  if (!refresh || !send) throw signedOut();
  const kept: IKeptClient = {
    tokenEndpoint: secrets[OAUTH_SECRET.tokenEndpoint] ?? '',
    clientId: secrets[OAUTH_SECRET.clientId] ?? '',
    ...(secrets[OAUTH_SECRET.clientSecret]
      ? { clientSecret: secrets[OAUTH_SECRET.clientSecret] }
      : {}),
    resource: secrets[OAUTH_SECRET.resource] ?? '',
  };
  let renewed: Record<string, string> | undefined;
  try {
    const body = await postForm(send, kept.tokenEndpoint, {
      grant_type: 'refresh_token',
      refresh_token: refresh,
      client_id: kept.clientId,
      resource: kept.resource,
      ...(kept.clientSecret ? { client_secret: kept.clientSecret } : {}),
    });
    renewed = tokenSecrets(body, kept, now(), refresh);
  } catch {
    renewed = undefined;
  }
  if (
    renewed &&
    (await context.saveConnectionSecrets(connection.name, renewed, connection.updatedAt))
  )
    return renewed[OAUTH_SECRET.accessToken]!;
  // The refresh failed, or another run saved first: what is stored now decides.
  const current = await context.connection(connection.name);
  if (current && fresh(current.secrets)) return current.secrets[OAUTH_SECRET.accessToken]!;
  throw signedOut();
}
