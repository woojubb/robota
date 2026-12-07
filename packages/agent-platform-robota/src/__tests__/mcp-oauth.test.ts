import { describe, expect, it } from 'vitest';

import type { IConnectionSecret } from '@robota-sdk/agent-platform';

import { createMcpConnectionKind, mcpConnectionKind, mcpServerOf } from '../mcp-connection.js';
import { OAUTH_SECRET, mcpSignIn, oauthAccessToken } from '../mcp-oauth.js';

const MCP = 'https://mcp.example/mcp';
const AUTH = 'https://auth.example';
const CALLBACK = 'https://console.example/v1/connections/callback';
const CLIENT_DOC = 'https://console.example/v1/connections/client-metadata.json';

/** A spec-shaped MCP server and authorization server behind `fetch`, recording what was asked. */
function servers(options: { documents?: boolean; refresh?: 'ok' | 'refused' } = {}) {
  const asked: { url: string; body?: string }[] = [];
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const body = typeof init?.body === 'string' ? init.body : undefined;
    asked.push({ url: url.toString(), ...(body ? { body } : {}) });
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource'))
      return Response.json({
        resource: MCP,
        authorization_servers: [AUTH],
        scopes_supported: ['catalog:read'],
      });
    if (url.origin === AUTH && url.pathname === '/.well-known/oauth-authorization-server')
      return Response.json({
        issuer: AUTH,
        authorization_endpoint: `${AUTH}/authorize`,
        token_endpoint: `${AUTH}/token`,
        registration_endpoint: `${AUTH}/register`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        ...(options.documents === false ? {} : { client_id_metadata_document_supported: true }),
      });
    if (url.toString() === `${AUTH}/register`)
      return Response.json({ client_id: 'registered-client' }, { status: 201 });
    if (url.toString() === `${AUTH}/token`) {
      const form = new URLSearchParams(body);
      if (form.get('grant_type') === 'refresh_token' && options.refresh === 'refused')
        return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({
        access_token: `at-${form.get('grant_type')}`,
        refresh_token: 'rt-next',
        expires_in: 3600,
        token_type: 'Bearer',
      });
    }
    return new Response('not found', { status: 404 });
  };
  return { send, asked };
}

const endpoints = { redirectUri: CALLBACK, clientMetadataUrl: CLIENT_DOC };
const oauthConfig = { url: MCP, auth: 'oauth', requireApproval: 'destructive' };

describe('signing an mcp connection in', () => {
  it('finds the authorization server, is its client by metadata document, and sends PKCE and the resource', async () => {
    const { send } = servers();
    const signIn = mcpSignIn({ fetch: send });
    const { url, pending } = await signIn.begin({ ...endpoints, config: oauthConfig, state: 'st' });
    const asked = new URL(url);
    expect(`${asked.origin}${asked.pathname}`).toBe(`${AUTH}/authorize`);
    expect(Object.fromEntries(asked.searchParams)).toMatchObject({
      response_type: 'code',
      client_id: CLIENT_DOC,
      redirect_uri: CALLBACK,
      code_challenge_method: 'S256',
      state: 'st',
      resource: MCP,
      scope: 'catalog:read',
    });
    expect(asked.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The verifier stays in what is kept, never in the address.
    expect(url).not.toContain(pending.verifier!);
  });

  it('registers itself when the server takes no metadata documents, and exchanges the code for tokens', async () => {
    const { send, asked } = servers({ documents: false });
    const signIn = mcpSignIn({ fetch: send, clientName: 'Platform' });
    const { pending } = await signIn.begin({ ...endpoints, config: oauthConfig, state: 'st' });
    expect(pending.clientId).toBe('registered-client');
    const secrets = await signIn.complete({
      ...endpoints,
      config: oauthConfig,
      pending,
      query: { code: 'c0de', state: 'st', iss: AUTH },
    });
    expect(secrets).toMatchObject({
      [OAUTH_SECRET.accessToken]: 'at-authorization_code',
      [OAUTH_SECRET.refreshToken]: 'rt-next',
      [OAUTH_SECRET.clientId]: 'registered-client',
      [OAUTH_SECRET.resource]: MCP,
      [OAUTH_SECRET.scope]: 'catalog:read',
      [OAUTH_SECRET.serverUrl]: MCP,
    });
    const exchange = new URLSearchParams(asked.at(-1)?.body);
    expect(exchange.get('code_verifier')).toBe(pending.verifier);
    expect(exchange.get('redirect_uri')).toBe(CALLBACK);
    await expect(
      signIn.complete({
        ...endpoints,
        config: oauthConfig,
        pending,
        query: { code: 'c', iss: 'https://evil.example' },
      }),
    ).rejects.toThrow();
    expect(signIn.status(oauthConfig, Object.keys(secrets))).toBe('signed_in');
    expect(signIn.status(oauthConfig, [])).toBe('needed');
    expect(signIn.status({ url: MCP }, [])).toBe('none');
  });
});

describe('a signed-in connection at run time', () => {
  const signedIn = (expiresAt: string, refresh = 'rt-old'): IConnectionSecret => ({
    name: 'drive',
    kind: 'mcp',
    config: oauthConfig,
    secrets: {
      [OAUTH_SECRET.accessToken]: `at-${expiresAt}`,
      [OAUTH_SECRET.refreshToken]: refresh,
      [OAUTH_SECRET.expiresAt]: expiresAt,
      [OAUTH_SECRET.tokenEndpoint]: `${AUTH}/token`,
      [OAUTH_SECRET.clientId]: CLIENT_DOC,
      // A server whose metadata names only its origin: the tokens' resource is the origin.
      [OAUTH_SECRET.resource]: 'https://mcp.example',
      [OAUTH_SECRET.serverUrl]: MCP,
    },
    updatedAt: '2026-12-07T00:00:00.000Z',
  });
  const now = () => Date.parse('2026-12-07T09:00:00.000Z');
  const later = '2026-12-07T10:00:00.000Z';
  const expiring = '2026-12-07T09:00:30.000Z';
  const noWait = async () => undefined;

  /** A store of one connection with the kit's claim and save rules. */
  function store(initial: IConnectionSecret, claimable = true) {
    let current = initial;
    let version = 0;
    const saved: Record<string, string>[] = [];
    return {
      saved,
      replace: (next: IConnectionSecret) => {
        current = { ...next, updatedAt: `v${++version}` };
      },
      context: {
        connection: async () => current,
        claimConnectionRenewal: async () => claimable,
        saveConnectionSecrets: async (
          _name: string,
          secrets: Record<string, string>,
          since: string,
        ) => {
          if (since !== current.updatedAt) return false;
          saved.push(secrets);
          current = { ...current, secrets, updatedAt: `v${++version}` };
          return true;
        },
      },
    };
  }

  it('uses a fresh token as it is, sends it as the bearer, and never to an address it was not signed in for', async () => {
    const connection = signedIn(later);
    const { context } = store(connection);
    const token = await oauthAccessToken(connection, context, undefined, now, noWait);
    expect(token).toBe(`at-${later}`);
    expect(mcpServerOf(connection, token).headers).toEqual({ authorization: `Bearer at-${later}` });
    // A connection switched back to headers never sends its tokens as headers.
    expect(mcpServerOf({ ...connection, config: { url: MCP } }).headers).toBeUndefined();
    const moved = { ...connection, config: { ...oauthConfig, url: 'https://other.example/mcp' } };
    await expect(oauthAccessToken(moved, context, undefined, now, noWait)).rejects.toMatchObject({
      reason: 'agent.run/connection-signed-out',
    });
  });

  it('claims the renewal, renews and saves before using the new token', async () => {
    const { send, asked } = servers();
    const connection = signedIn(expiring);
    const { context, saved } = store(connection);
    expect(await oauthAccessToken(connection, context, send, now, noWait)).toBe('at-refresh_token');
    expect(saved[0]).toMatchObject({
      [OAUTH_SECRET.refreshToken]: 'rt-next',
      [OAUTH_SECRET.serverUrl]: MCP,
    });
    expect(new URLSearchParams(asked.at(-1)?.body).get('refresh_token')).toBe('rt-old');
  });

  it('waits for the run that holds the renewal and uses what it saved, without renewing itself', async () => {
    const { send, asked } = servers();
    const connection = signedIn(expiring);
    const held = store(connection, false);
    let waited = 0;
    const result = oauthAccessToken(connection, held.context, send, now, async () => {
      waited += 1;
      held.replace(signedIn(later, 'rt-renewed'));
    });
    expect(await result).toBe(`at-${later}`);
    expect(waited).toBe(1);
    expect(asked.some((entry) => entry.url === `${AUTH}/token`)).toBe(false);
  });

  it('saves the new tokens over a config change that kept the used renewal token', async () => {
    const { send } = servers();
    const connection = signedIn(expiring);
    const s = store(connection);
    const save = s.context.saveConnectionSecrets;
    let first = true;
    s.context.saveConnectionSecrets = async (name, secrets, since) => {
      if (first) {
        first = false;
        // Someone edits the config while this run renews; the stored renewal token is still the old one.
        s.replace({ ...connection, config: { ...oauthConfig, allowedTools: ['search'] } });
      }
      return save(name, secrets, since);
    };
    expect(await oauthAccessToken(connection, s.context, send, now, noWait)).toBe(
      'at-refresh_token',
    );
    expect(s.saved).toHaveLength(1);
  });

  it('asks for a new sign-in when the service refuses, and not when it cannot be reached', async () => {
    const refused = servers({ refresh: 'refused' });
    const stale = signedIn('2026-12-07T08:00:00.000Z');
    await expect(
      oauthAccessToken(stale, store(stale).context, refused.send, now, noWait),
    ).rejects.toMatchObject({ reason: 'agent.run/connection-signed-out' });
    const down: typeof fetch = async () => {
      throw new Error('offline');
    };
    await expect(
      oauthAccessToken(stale, store(stale).context, down, now, noWait),
    ).rejects.toMatchObject({
      reason: 'agent.run/connection-unavailable',
    });
  });
});

describe('discovery and clients', () => {
  it("follows the metadata link and scope of the server's challenge first", async () => {
    const base = servers();
    const send: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.toString() === MCP && init?.method === 'POST')
        return new Response(null, {
          status: 401,
          headers: {
            'www-authenticate': `Bearer resource_metadata="https://mcp.example/meta/rs.json", scope="drive:write"`,
          },
        });
      if (url.toString() === 'https://mcp.example/meta/rs.json')
        return Response.json({ resource: MCP, authorization_servers: [AUTH] });
      return base.send(input, init);
    };
    const { url } = await mcpSignIn({ fetch: send }).begin({
      ...endpoints,
      config: oauthConfig,
      state: 's',
    });
    expect(new URL(url).searchParams.get('scope')).toBe('drive:write');
  });

  it('uses a client id the service issued, and describes the platform as a client', async () => {
    const signIn = mcpSignIn({ fetch: servers().send });
    const { url, pending } = await signIn.begin({
      ...endpoints,
      config: { ...oauthConfig, clientId: 'issued-id' },
      state: 's',
    });
    expect(new URL(url).searchParams.get('client_id')).toBe('issued-id');
    expect(pending.clientId).toBe('issued-id');
    expect(signIn.clientMetadata?.({ ...endpoints, clientName: 'Platform' })).toMatchObject({
      client_id: CLIENT_DOC,
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: 'none',
    });
  });
});

describe('the mcp kind with sign-in', () => {
  it('offers sign-in only when built with it, and takes no secrets for an oauth connection', () => {
    expect(mcpConnectionKind.signIn).toBeUndefined();
    const kind = createMcpConnectionKind({ signIn: { fetch: servers().send } });
    expect(kind.signIn).toBeDefined();
    expect(kind.normalize({ url: MCP, auth: 'oauth', scope: ' catalog:read ' }, undefined)).toEqual(
      {
        config: { url: MCP, auth: 'oauth', scope: 'catalog:read', requireApproval: 'destructive' },
      },
    );
    expect(() => kind.normalize({ url: MCP, auth: 'oauth' }, { authorization: 'x' })).toThrow();
    expect(() => kind.normalize({ url: MCP, scope: 'x' }, undefined)).toThrow();
    expect(() => kind.normalize({ url: MCP, clientId: 'x' }, undefined)).toThrow();
    expect(() => kind.normalize({ url: MCP, auth: 'magic' }, undefined)).toThrow();
  });
});
