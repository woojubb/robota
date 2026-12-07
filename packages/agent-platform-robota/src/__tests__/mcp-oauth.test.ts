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
  const signedIn = (expiresAt: string): IConnectionSecret => ({
    name: 'drive',
    kind: 'mcp',
    config: oauthConfig,
    secrets: {
      [OAUTH_SECRET.accessToken]: 'at-old',
      [OAUTH_SECRET.refreshToken]: 'rt-old',
      [OAUTH_SECRET.expiresAt]: expiresAt,
      [OAUTH_SECRET.tokenEndpoint]: `${AUTH}/token`,
      [OAUTH_SECRET.clientId]: CLIENT_DOC,
      [OAUTH_SECRET.resource]: MCP,
    },
    updatedAt: '2026-12-07T00:00:00.000Z',
  });
  const now = () => Date.parse('2026-12-07T09:00:00.000Z');

  it('uses a fresh token as it is, and sends it as the bearer, never the other secrets', async () => {
    const connection = signedIn('2026-12-07T10:00:00.000Z');
    const context = { connection: async () => connection, saveConnectionSecrets: async () => true };
    const token = await oauthAccessToken(connection, context, undefined, now);
    expect(token).toBe('at-old');
    expect(mcpServerOf(connection, token).headers).toEqual({ authorization: 'Bearer at-old' });
    // A connection switched back to headers never sends its tokens as headers.
    expect(mcpServerOf({ ...connection, config: { url: MCP } }).headers).toBeUndefined();
  });

  it('refreshes an expiring token and saves the new ones before using them', async () => {
    const { send } = servers();
    const connection = signedIn('2026-12-07T09:00:30.000Z');
    const saved: Record<string, string>[] = [];
    const context = {
      connection: async () => connection,
      saveConnectionSecrets: async (
        _name: string,
        secrets: Record<string, string>,
        since: string,
      ) => {
        expect(since).toBe(connection.updatedAt);
        saved.push(secrets);
        return true;
      },
    };
    expect(await oauthAccessToken(connection, context, send, now)).toBe('at-refresh_token');
    expect(saved[0]).toMatchObject({ [OAUTH_SECRET.refreshToken]: 'rt-next' });
  });

  it('uses what another run saved first, and asks for a new sign-in when nothing fresh is left', async () => {
    const { send } = servers({ refresh: 'refused' });
    const stale = signedIn('2026-12-07T08:00:00.000Z');
    const renewedElsewhere = signedIn('2026-12-07T10:00:00.000Z');
    renewedElsewhere.secrets[OAUTH_SECRET.accessToken] = 'at-elsewhere';
    expect(
      await oauthAccessToken(
        stale,
        { connection: async () => renewedElsewhere, saveConnectionSecrets: async () => false },
        send,
        now,
      ),
    ).toBe('at-elsewhere');
    await expect(
      oauthAccessToken(
        stale,
        { connection: async () => stale, saveConnectionSecrets: async () => false },
        send,
        now,
      ),
    ).rejects.toMatchObject({ reason: 'agent.run/connection-signed-out' });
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
    expect(() => kind.normalize({ url: MCP, auth: 'magic' }, undefined)).toThrow();
  });
});
