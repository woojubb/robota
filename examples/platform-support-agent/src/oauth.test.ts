import { describe, expect, it } from 'vitest';

import { serveMcp } from './mcp.js';
import {
  accessTokenScopes,
  challenge,
  insufficientScope,
  memoryOnce,
  SCOPE,
  STOCK_SCOPE,
  type IOAuthDeps,
} from './oauth.js';
import { memoryReturns, serveOAuth } from './worker.js';

const ORIGIN = 'https://shop.example';
const PLATFORM_CLIENT = 'https://console.platform.example/oauth/client-metadata.json';
const CALLBACK = 'https://console.platform.example/v1/connections/callback';
const VERIFIER = 'v'.repeat(43) + '-verifier';
const NOW = new Date('2026-12-07T09:00:00.000Z');

async function challengeOf(verifier: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)),
  );
  return btoa(String.fromCharCode(...digest))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const REGISTERED = {
  id: 'robota-platform',
  secret: 'issued sécret:1',
  name: 'Robota Platform (registered client)',
  redirectUris: [CALLBACK],
};

function deps(over: Partial<IOAuthDeps> = {}): IOAuthDeps {
  return {
    secret: 'oauth-secret-for-tests',
    registered: REGISTERED,
    origin: ORIGIN,
    once: memoryOnce(() => NOW.getTime()),
    // The platform's client ID metadata document.
    fetch: async (input) =>
      String(input) === PLATFORM_CLIENT
        ? Response.json({
            client_id: PLATFORM_CLIENT,
            client_name: 'Robota Platform',
            redirect_uris: [CALLBACK],
          })
        : new Response('missing', { status: 404 }),
    now: () => NOW,
    ...over,
  };
}

async function call(d: IOAuthDeps, path: string, init?: RequestInit): Promise<Response> {
  const response = await serveOAuth(new Request(`${ORIGIN}${path}`, init), d);
  if (!response) throw new Error(`no route for ${path}`);
  return response;
}

/** Walks the consent page as a person would: open it, read the ticket, press a button. */
async function consent(
  d: IOAuthDeps,
  query: Record<string, string>,
  decision: 'allow' | 'deny',
): Promise<URL> {
  const page = await call(d, `/oauth/authorize?${new URLSearchParams(query)}`);
  expect(page.status).toBe(200);
  const html = await page.text();
  const ticket = /name="ticket" value="([^"]+)"/.exec(html)?.[1];
  if (!ticket) throw new Error(html);
  const form = new FormData();
  form.set('ticket', ticket.replace(/&amp;/g, '&'));
  form.set('decision', decision);
  const answered = await call(d, '/oauth/authorize', { method: 'POST', body: form });
  expect(answered.status).toBe(302);
  return new URL(answered.headers.get('location') ?? '');
}

async function exchange(
  d: IOAuthDeps,
  fields: Record<string, string>,
  headers: Record<string, string> = {},
) {
  const response = await call(d, '/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString(),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe('the shop authorization server', () => {
  it('publishes where to sign in, as the MCP authorization spec asks', async () => {
    const d = deps();
    expect(await (await call(d, '/.well-known/oauth-protected-resource/mcp')).json()).toMatchObject(
      {
        resource: `${ORIGIN}/mcp`,
        authorization_servers: [ORIGIN],
      },
    );
    expect(await (await call(d, '/.well-known/oauth-authorization-server')).json()).toMatchObject({
      issuer: ORIGIN,
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
    });
    const refused = await serveMcp(new Request(`${ORIGIN}/mcp`, { method: 'POST', body: '{}' }), {
      token: 'static',
      today: NOW,
      returns: memoryReturns(),
      accessTokenScopes: (value) => accessTokenScopes(d, value),
      challenge: challenge(ORIGIN),
    });
    expect(refused.status).toBe(401);
    expect(refused.headers.get('www-authenticate')).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`,
    );
  });

  it('signs a client in by its metadata document, with consent and PKCE, and its token opens the MCP server', async () => {
    const d = deps();
    const back = await consent(
      d,
      {
        response_type: 'code',
        client_id: PLATFORM_CLIENT,
        redirect_uri: CALLBACK,
        code_challenge: await challengeOf(VERIFIER),
        code_challenge_method: 'S256',
        state: 'st-1 é ü',
        resource: `${ORIGIN}/mcp`,
        scope: SCOPE,
      },
      'allow',
    );
    expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
    expect(back.searchParams.get('state')).toBe('st-1 é ü');
    expect(back.searchParams.get('iss')).toBe(ORIGIN);
    const code = back.searchParams.get('code') ?? '';
    const base = {
      grant_type: 'authorization_code',
      client_id: PLATFORM_CLIENT,
      redirect_uri: CALLBACK,
      code,
    };
    expect((await exchange(d, { ...base, code_verifier: 'w'.repeat(43) })).status).toBe(400);
    const granted = await exchange(d, { ...base, code_verifier: VERIFIER });
    expect(granted.status).toBe(200);
    expect(granted.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: SCOPE });
    // A code works once.
    expect((await exchange(d, { ...base, code_verifier: VERIFIER })).body.error).toBe(
      'invalid_grant',
    );
    const opened = await serveMcp(
      new Request(`${ORIGIN}/mcp`, {
        method: 'POST',
        headers: { authorization: `Bearer ${String(granted.body.access_token)}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
      {
        token: 'static',
        today: NOW,
        returns: memoryReturns(),
        accessTokenScopes: (value) => accessTokenScopes(d, value),
      },
    );
    expect(opened.status).toBe(200);
    // The refresh token rotates: it works once and the answer carries the next one.
    const refresh = { grant_type: 'refresh_token', client_id: PLATFORM_CLIENT };
    const renewed = await exchange(d, {
      ...refresh,
      refresh_token: String(granted.body.refresh_token),
    });
    expect(renewed.status).toBe(200);
    expect(renewed.body.refresh_token).not.toBe(granted.body.refresh_token);
    expect(
      (await exchange(d, { ...refresh, refresh_token: String(granted.body.refresh_token) })).status,
    ).toBe(400);
  });

  it('registers a client dynamically and refuses addresses it did not register', async () => {
    const d = deps();
    const registered = await call(d, '/oauth/register', {
      method: 'POST',
      body: JSON.stringify({
        client_name: 'Console locale é',
        redirect_uris: ['http://127.0.0.1:8787/cb'],
      }),
    });
    expect(registered.status).toBe(201);
    const { client_id: clientId } = (await registered.json()) as { client_id: string };
    const ask = {
      response_type: 'code',
      client_id: clientId,
      code_challenge: await challengeOf(VERIFIER),
      code_challenge_method: 'S256',
    };
    const wrong = await call(
      d,
      `/oauth/authorize?${new URLSearchParams({ ...ask, redirect_uri: 'https://evil.example/cb' })}`,
    );
    expect(wrong.status).toBe(400);
    const shown = await call(
      d,
      `/oauth/authorize?${new URLSearchParams({ ...ask, redirect_uri: 'http://127.0.0.1:8787/cb' })}`,
    );
    expect(await shown.text()).toContain('Console locale é');
    // The form may lead on to this client's callback, and nowhere else.
    expect(shown.headers.get('content-security-policy')).toContain(
      "form-action 'self' http://127.0.0.1:8787;",
    );
    const denied = await consent(d, { ...ask, redirect_uri: 'http://127.0.0.1:8787/cb' }, 'deny');
    expect(denied.searchParams.get('error')).toBe('access_denied');
    const forged = await call(d, '/oauth/register', {
      method: 'POST',
      body: JSON.stringify({ redirect_uris: ['http://evil.example/cb', 'http://[::1]:8787/cb'] }),
    });
    expect(forged.status).toBe(400);
  });

  it('refuses requests without PKCE, for other resources, or from unknown clients', async () => {
    const d = deps();
    const base = { response_type: 'code', client_id: PLATFORM_CLIENT, redirect_uri: CALLBACK };
    for (const query of [
      base,
      { ...base, code_challenge: 'x', code_challenge_method: 'plain' },
      {
        ...base,
        code_challenge: 'x',
        code_challenge_method: 'S256',
        resource: 'https://other.example/mcp',
      },
      {
        ...base,
        client_id: 'https://unknown.example/client.json',
        code_challenge: 'x',
        code_challenge_method: 'S256',
      },
    ]) {
      expect((await call(d, `/oauth/authorize?${new URLSearchParams(query)}`)).status).toBe(400);
    }
  });

  it('refuses reading stock without the stock scope, naming the scopes to ask for, and serves it after step-up', async () => {
    const d = deps();
    const tokenFor = async (scope: string) => {
      const back = await consent(
        d,
        {
          response_type: 'code',
          client_id: PLATFORM_CLIENT,
          redirect_uri: CALLBACK,
          code_challenge: await challengeOf(VERIFIER),
          code_challenge_method: 'S256',
          scope,
        },
        'allow',
      );
      const granted = await exchange(d, {
        grant_type: 'authorization_code',
        client_id: PLATFORM_CLIENT,
        redirect_uri: CALLBACK,
        code: back.searchParams.get('code') ?? '',
        code_verifier: VERIFIER,
      });
      expect(granted.body.scope).toBe(scope);
      return String(granted.body.access_token);
    };
    const readStock = (token: string) =>
      serveMcp(
        new Request(`${ORIGIN}/mcp`, {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'get_product', arguments: { sku: 'MUG-CLASSIC-BLUE' } },
          }),
        }),
        {
          token: 'static',
          today: NOW,
          returns: memoryReturns(),
          accessTokenScopes: (value) => accessTokenScopes(d, value),
          insufficientScope: (needed) => insufficientScope(ORIGIN, needed),
        },
      );
    const refused = await readStock(await tokenFor(SCOPE));
    expect(refused.status).toBe(403);
    expect(refused.headers.get('www-authenticate')).toContain(
      `error="insufficient_scope", scope="${SCOPE} ${STOCK_SCOPE}"`,
    );
    expect((await readStock(await tokenFor(`${SCOPE} ${STOCK_SCOPE}`))).status).toBe(200);
  });

  it('gives the client it issued a secret tokens only for that secret, by basic credentials or the form', async () => {
    const d = deps();
    const codeFor = async () => {
      const back = await consent(
        d,
        {
          response_type: 'code',
          client_id: REGISTERED.id,
          redirect_uri: CALLBACK,
          code_challenge: await challengeOf(VERIFIER),
          code_challenge_method: 'S256',
          scope: SCOPE,
        },
        'allow',
      );
      return back.searchParams.get('code') ?? '';
    };
    const grant = (code: string) => ({
      grant_type: 'authorization_code',
      redirect_uri: CALLBACK,
      code,
      code_verifier: VERIFIER,
    });
    // Each half of basic credentials is form-encoded first (RFC 6749 §2.3.1).
    const basic = (secret: string) => {
      const encode = (value: string) => encodeURIComponent(value).replace(/%20/g, '+');
      const bytes = new TextEncoder().encode(`${encode(REGISTERED.id)}:${encode(secret)}`);
      return { authorization: `Basic ${btoa(String.fromCharCode(...bytes))}` };
    };
    expect(
      (await exchange(d, { ...grant(await codeFor()), client_id: REGISTERED.id })).status,
    ).toBe(401);
    expect((await exchange(d, grant(await codeFor()), basic('wrong'))).body.error).toBe(
      'invalid_client',
    );
    const byBasic = await exchange(d, grant(await codeFor()), basic(REGISTERED.secret));
    expect(byBasic.status).toBe(200);
    const byForm = await exchange(d, {
      ...grant(await codeFor()),
      client_id: REGISTERED.id,
      client_secret: REGISTERED.secret,
    });
    expect(byForm.status).toBe(200);
    // A renewal authenticates the same way.
    const renewed = await exchange(
      d,
      { grant_type: 'refresh_token', refresh_token: String(byBasic.body.refresh_token) },
      basic(REGISTERED.secret),
    );
    expect(renewed.status).toBe(200);
    expect(
      (await call(d, '/.well-known/oauth-authorization-server').then((r) => r.json())) as Record<
        string,
        unknown
      >,
    ).toMatchObject({
      token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    });
  });

  it('forgets a used key only once its lifetime has passed', async () => {
    let time = NOW.getTime();
    const once = memoryOnce(() => time);
    expect(await once.claim('code', 300)).toBe(true);
    time += 299_999;
    expect(await once.claim('code', 300)).toBe(false);
    time += 1;
    expect(await once.claim('code', 300)).toBe(true);
  });
});
