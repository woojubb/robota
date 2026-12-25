/**
 * Signing in: dynamic registration or a pre-registered client, PKCE, `state`, the RFC 9207 `iss`
 * check, the resource indicator, a token POST that never follows a redirect — and a loopback
 * callback that accepts exactly one well-formed redirect.
 */

import { request as httpRequest } from 'node:http';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { MCPOAuthError } from '../client/oauth/errors.js';
import { runMCPOAuthLogin } from '../client/oauth/login.js';
import { oauthCredentialKey } from '../client/oauth/store.js';
import { loopbackOAuthCallbackListener, startOAuthCallbackServer } from '../node/oauth-callback.js';
import { createFileOAuthCredentialStore } from '../node/oauth-file-store.js';
import { createNodeOAuthNetwork } from '../node/oauth-network.js';
import { createFileOAuthRefreshLock } from '../node/oauth-refresh-lock.js';
import {
  AS_URL,
  CLIENT_DOCUMENT_URL,
  MCP_URL,
  SECRET_DESCRIPTION,
  createFakeOAuthServer,
} from './fixtures/fake-oauth-server.js';
import { createFakeCallbackListener } from './fixtures/fake-callback-listener.js';
import { HANG_ONLY_MS } from './fixtures/session-timeouts.js';

import type { IMCPOAuthConfig } from '../definition/types.js';
import type { IFakeOAuthServer } from './fixtures/fake-oauth-server.js';

const directories: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'agent-test-oauth-'));
  directories.push(directory);
  return join(directory, 'mcp-credentials');
}

/** A raw loopback request, so the Host header and method are exactly what the test says. */
function rawRequest(
  url: string,
  options: { method?: string; host?: string } = {},
): Promise<{ status: number; body: string }> {
  const target = new URL(url);
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        host: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method ?? 'GET',
        headers: { host: options.host ?? target.host },
      },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk: string) => (body += chunk));
        response.on('end', () => resolve({ status: response.statusCode ?? 0, body }));
      },
    );
    request.on('error', reject);
    request.end();
  });
}

/** Whether a redirect is accepted there. Once a listener has closed, its port may be anybody's. */
function signsIn(url: string): Promise<boolean> {
  return rawRequest(url).then(
    (page) => page.body.includes('Signed in'),
    () => false,
  );
}

function fixedOpened(opened: readonly URL[]): URL {
  const authorization = opened[0];
  if (authorization === undefined) throw new Error('the authorization page was not shown first');
  return authorization;
}

function login(
  server: IFakeOAuthServer,
  options: {
    config?: IMCPOAuthConfig;
    clientSecret?: string;
    clientMetadataUrl?: string;
    browse?: (url: URL) => URL;
    directory?: string;
    /** Listen on a real loopback port the system picks, and let the browser reach it there. */
    loopback?: boolean;
  } = {},
) {
  const directory = options.directory ?? temporaryDirectory();
  const store = createFileOAuthCredentialStore(directory);
  const opened: URL[] = [];
  const fileLock = createFileOAuthRefreshLock(directory);
  const locked: string[] = [];
  const listener = createFakeCallbackListener();
  const result = runMCPOAuthLogin({
    clientName: 'Test Client',
    lock: {
      withLock: (key, critical, signal) => {
        locked.push(key.serverUrl);
        return fileLock.withLock(key, critical, signal);
      },
    },
    securityIdentity: 'identity-1',
    serverUrl: MCP_URL,
    config: options.config ?? {},
    ...(options.clientSecret === undefined ? {} : { clientSecret: options.clientSecret }),
    ...(options.clientMetadataUrl === undefined
      ? {}
      : { clientMetadataUrl: options.clientMetadataUrl }),
    store,
    callbackListener: options.loopback ? loopbackOAuthCallbackListener : listener,
    network: createNodeOAuthNetwork({ fetch: server.fetch, lookup: server.lookup }),
    openBrowser: async (url) => {
      opened.push(url);
      const redirect = (options.browse ?? server.approve)(url);
      // The browser follows the redirect on its own; the sign-in does not wait on it.
      if (options.loopback) void rawRequest(redirect.href).catch(() => undefined);
      else listener.follow(redirect);
    },
  });
  return { result, store, opened, directory, locked, listener };
}

async function failure(promise: Promise<unknown>): Promise<MCPOAuthError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(MCPOAuthError);
  return error as MCPOAuthError;
}

describe('OAuth sign-in', () => {
  it('uses the origin resource but keeps the credential bound to the endpoint', async () => {
    const server = createFakeOAuthServer();
    server.overrides.rootResourceMetadata = true;
    const { result, store, opened, locked } = login(server);
    await result;
    expect(opened[0]!.searchParams.get('resource')).toBe('https://mcp.example.test');
    const token = server.requests.find((request) => request.url.endsWith('/token'))!;
    expect(new URLSearchParams(token.body).get('resource')).toBe('https://mcp.example.test');
    expect(locked).toEqual([MCP_URL]);
    await expect(store.get(oauthCredentialKey('identity-1', MCP_URL))).resolves.toMatchObject({
      resource: 'https://mcp.example.test',
    });
    await expect(
      store.get(oauthCredentialKey('identity-1', 'https://mcp.example.test/other')),
    ).resolves.toBeUndefined();
  });

  it('registers, authorizes with PKCE, state and resource, and stores a bearer credential', async () => {
    const server = createFakeOAuthServer();
    const { result, store, opened, directory, locked } = login(server, { loopback: true });
    await expect(result).resolves.toMatchObject({ issuer: AS_URL });
    // Stored under the refresh lock, so a refresh in flight cannot overwrite the new sign-in.
    expect(locked).toEqual([MCP_URL]);

    const authorization = opened[0]!;
    expect(authorization.protocol).toBe('https:');
    expect(authorization.searchParams.get('client_id')).toBe('dynamic-client');
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorization.searchParams.get('resource')).toBe(MCP_URL);
    expect(authorization.searchParams.get('state')?.length).toBeGreaterThanOrEqual(43);
    expect(authorization.searchParams.get('redirect_uri')).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/callback$/,
    );

    const token = server.requests.find((request) => request.url.endsWith('/token'))!;
    expect(new URLSearchParams(token.body).get('resource')).toBe(MCP_URL);
    const stored = await store.get(oauthCredentialKey('identity-1', MCP_URL));
    expect(stored).toMatchObject({
      issuer: AS_URL,
      tokenEndpoint: 'https://auth.example.test/token',
      clientId: 'dynamic-client',
      tokenEndpointAuthMethod: 'none',
      accessToken: expect.stringMatching(/^at-/),
      refreshToken: expect.stringMatching(/^rt-/),
      resource: MCP_URL,
      signInId: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    if (process.platform !== 'win32') {
      expect(statSync(directory).mode & 0o777).toBe(0o700);
    }
  });

  it('uses a state of 32 random bytes in hex', async () => {
    const server = createFakeOAuthServer();
    const { result, opened } = login(server);
    await result;
    expect(opened[0]!.searchParams.get('state')).toMatch(/^[0-9a-f]{64}$/);
  });

  describe('without a callback listener', () => {
    function loginWithoutListener(
      server: IFakeOAuthServer,
      extra: { readRedirect?: () => Promise<string>; config?: IMCPOAuthConfig },
    ) {
      const directory = temporaryDirectory();
      const opened: URL[] = [];
      const result = runMCPOAuthLogin({
        clientName: 'Test Client',
        securityIdentity: 'identity-1',
        serverUrl: MCP_URL,
        config: extra.config ?? {},
        store: createFileOAuthCredentialStore(directory),
        lock: createFileOAuthRefreshLock(directory),
        network: createNodeOAuthNetwork({ fetch: server.fetch, lookup: server.lookup }),
        ...(extra.readRedirect === undefined ? {} : { readRedirect: extra.readRedirect }),
        openBrowser: async (url) => {
          opened.push(url);
        },
      });
      return { result, opened };
    }

    it('refuses a sign-in that needs one before anything is shown to the user', async () => {
      const server = createFakeOAuthServer();
      const { result, opened } = loginWithoutListener(server, {});
      expect((await failure(result)).reason).toBe('callback-unavailable');
      expect(opened).toEqual([]);
      expect(server.tokenCalls()).toBe(0);
    });

    it('refuses a pasted redirect that would need a free port picked, but not one on a fixed port', async () => {
      const server = createFakeOAuthServer();
      const unpicked = loginWithoutListener(server, { readRedirect: async () => 'unused' });
      expect((await failure(unpicked.result)).reason).toBe('callback-unavailable');
      expect(unpicked.opened).toEqual([]);

      const fixed = loginWithoutListener(server, {
        readRedirect: async () => {
          const authorization = fixedOpened(fixed.opened);
          return server.approve(authorization).href;
        },
        config: { clientId: 'agent-test-cli', callbackPort: 41_234 },
      });
      await expect(fixed.result).resolves.toMatchObject({ issuer: AS_URL });
      expect(fixed.opened[0]!.searchParams.get('redirect_uri')).toBe(
        'http://127.0.0.1:41234/callback',
      );
    });
  });

  it('a second sign-in state differs from the first', async () => {
    const server = createFakeOAuthServer();
    const first = login(server);
    await first.result;
    const second = login(server);
    await second.result;
    expect(first.opened[0]!.searchParams.get('state')).not.toBe(
      second.opened[0]!.searchParams.get('state'),
    );
    const key = oauthCredentialKey('identity-1', MCP_URL);
    expect((await first.store.get(key))?.signInId).not.toBe(
      (await second.store.get(key))?.signInId,
    );
  });

  it('uses a pre-registered client on its fixed port, and keeps its secret with the tokens', async () => {
    const server = createFakeOAuthServer();
    const { result, store, opened, listener } = login(server, {
      config: { clientId: 'agent-test-cli', callbackPort: 41_234 },
      clientSecret: 'client-secret-value',
    });
    await result;
    expect(listener.events[0]).toBe('listen 41234');
    expect(opened[0]!.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:41234/callback');
    expect(server.requests.some((request) => request.url.endsWith('/register'))).toBe(false);
    const token = server.requests.find((request) => request.url.endsWith('/token'))!;
    expect(token.headers.get('authorization')).toMatch(/^Basic /);
    const stored = await store.get(oauthCredentialKey('identity-1', MCP_URL));
    expect(stored).toMatchObject({
      clientId: 'agent-test-cli',
      clientSecret: 'client-secret-value',
    });
  });

  it('adds the configured authorization parameters and keeps the ones the sign-in sets', async () => {
    const server = createFakeOAuthServer();
    const { result, opened } = login(server, {
      config: { authorizationParams: { access_type: 'offline', prompt: 'consent' } },
    });
    await result;
    const url = opened[0]!;
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toBe('consent');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('resource')).toBe(MCP_URL);
    expect(url.searchParams.get('state')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses parameters that would replace one the sign-in sets, before anything is shown', async () => {
    const bad: Record<string, string>[] = [
      { state: 'fixed' },
      { redirect_uri: 'https://evil.example/x' },
      { code_challenge: 'abc' },
      { response_mode: 'fragment' },
      { prompt: 'a b' },
    ];
    for (const params of bad) {
      const server = createFakeOAuthServer();
      const attempt = login(server, { config: { authorizationParams: params } });
      const error = await failure(attempt.result);
      expect(error.reason, JSON.stringify(params)).toBe('authorization-params-invalid');
      // Refused before the service heard anything: nothing was discovered or registered.
      expect(attempt.opened).toEqual([]);
      expect(server.requests).toEqual([]);
    }
  });

  it('refuses a client secret for a dynamically registered client', async () => {
    const server = createFakeOAuthServer();
    const error = await failure(login(server, { clientSecret: 'client-secret-value' }).result);
    expect(error.reason).toBe('client-secret-without-client-id');
  });

  it('refuses a redirect whose iss names another issuer, or lacks a promised one', async () => {
    const server = createFakeOAuthServer();
    server.overrides.issParameter = 'other';
    expect((await failure(login(server).result)).reason).toBe('issuer-parameter-mismatch');
    server.overrides.issParameter = 'omit';
    expect((await failure(login(server).result)).reason).toBe('issuer-parameter-mismatch');
    expect(server.tokenCalls()).toBe(0);
    server.overrides.promisesIss = false;
    await expect(login(server).result).resolves.toMatchObject({ issuer: AS_URL });
  });

  it('starts to wait for the redirect only when the authorization page was handed over', async () => {
    const server = createFakeOAuthServer();
    const directory = temporaryDirectory();
    const listener = createFakeCallbackListener();
    const result = runMCPOAuthLogin({
      clientName: 'Test Client',
      securityIdentity: 'identity-1',
      serverUrl: MCP_URL,
      config: {},
      store: createFileOAuthCredentialStore(directory),
      lock: createFileOAuthRefreshLock(directory),
      callbackListener: listener,
      network: createNodeOAuthNetwork({ fetch: server.fetch, lookup: server.lookup }),
      openBrowser: async (url) => {
        // The user takes a moment to answer before the browser opens.
        await new Promise<void>((resolve) => setImmediate(resolve));
        listener.events.push('page handed over');
        listener.follow(server.approve(url));
      },
    });
    await expect(result).resolves.toMatchObject({ issuer: AS_URL });
    expect(listener.events).toEqual(['listen', 'page handed over', 'wait', 'closed']);
  });

  it('never follows a redirect from the token endpoint', async () => {
    const server = createFakeOAuthServer();
    server.overrides.tokenRedirect = 'https://evil.example.test/steal';
    const error = await failure(login(server).result);
    expect(error.reason).toBe('egress-refused');
    expect(server.requests.some((request) => request.url.includes('evil'))).toBe(false);
  });

  it('reports a denied sign-in without the server-supplied description', async () => {
    const server = createFakeOAuthServer();
    const error = await failure(login(server, { browse: server.deny }).result);
    expect(error.reason).toBe('authorization-denied');
    expect(error.message).not.toContain(SECRET_DESCRIPTION);
  });

  it('names failures without codes, tokens or secrets', async () => {
    const server = createFakeOAuthServer();
    const { result } = login(server, {
      browse: (url) => {
        const redirect = server.approve(url);
        redirect.searchParams.set('code', 'stolen-code-value');
        return redirect;
      },
    });
    const error = await failure(result);
    expect(error.reason).toBe('token-exchange-failed');
    expect(`${error.message} ${String(error.stack)}`).not.toMatch(
      /stolen-code-value|leaked-secret|verifier/,
    );
  });
});

describe('how the client is registered', () => {
  const port = 41_234;
  const redirectOn = (port: number): string => `http://127.0.0.1:${port}/callback`;
  const documentFor = (redirects: unknown, clientId: string = CLIENT_DOCUMENT_URL) => ({
    client_id: clientId,
    client_name: 'Test Client',
    redirect_uris: redirects,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
  const registrations = (server: IFakeOAuthServer) =>
    server.requests.filter((request) => request.url.endsWith('/register'));
  const documentFetches = (server: IFakeOAuthServer) =>
    server.requests.filter((request) => request.url === CLIENT_DOCUMENT_URL);

  it('tells the registration standard a loopback redirect is a native application', async () => {
    const server = createFakeOAuthServer();
    await login(server).result;
    const [registration] = registrations(server);
    expect(JSON.parse(registration!.body)).toMatchObject({
      application_type: 'native',
      redirect_uris: [expect.stringMatching(/^http:\/\/127\.0\.0\.1:\d+\/callback$/)],
    });
  });

  it('tells it an https redirect is a web application', async () => {
    const server = createFakeOAuthServer();
    const directory = temporaryDirectory();
    let arrive!: (result: { code: string; iss: string }) => void;
    const arrived = new Promise<{ code: string; iss: string }>((resolve) => {
      arrive = resolve;
    });
    const opened: URL[] = [];
    await runMCPOAuthLogin({
      clientName: 'Test Client',
      securityIdentity: 'identity-1',
      serverUrl: MCP_URL,
      config: {},
      store: createFileOAuthCredentialStore(directory),
      lock: createFileOAuthRefreshLock(directory),
      network: createNodeOAuthNetwork({ fetch: server.fetch, lookup: server.lookup }),
      callbackListener: {
        freePort: async () => 0,
        listen: async () => ({
          redirectUri: 'https://agent.example.test/connector-callback',
          wait: () => arrived,
          close: async () => undefined,
        }),
      },
      openBrowser: async (url) => {
        opened.push(url);
        const redirect = server.approve(url);
        arrive({
          code: redirect.searchParams.get('code')!,
          iss: redirect.searchParams.get('iss')!,
        });
      },
    });
    expect(JSON.parse(registrations(server)[0]!.body)).toMatchObject({
      application_type: 'web',
      redirect_uris: ['https://agent.example.test/connector-callback'],
    });
  });

  it('uses the host’s client metadata document instead of registering, when the server takes one that lists this redirect', async () => {
    const server = createFakeOAuthServer();
    server.overrides.clientDocuments = true;
    server.overrides.clientDocument = documentFor([redirectOn(port)]);
    const { result, store, opened } = login(server, {
      config: { callbackPort: port },
      clientMetadataUrl: CLIENT_DOCUMENT_URL,
    });
    await result;
    expect(registrations(server)).toEqual([]);
    expect(opened[0]!.searchParams.get('client_id')).toBe(CLIENT_DOCUMENT_URL);
    const stored = await store.get(oauthCredentialKey('identity-1', MCP_URL));
    expect(stored).toMatchObject({ clientId: CLIENT_DOCUMENT_URL, issuer: AS_URL });
    expect(stored).not.toHaveProperty('clientSecret');
  });

  it('does not look at the document when the server does not take one, and registers', async () => {
    const server = createFakeOAuthServer();
    server.overrides.clientDocument = documentFor([redirectOn(port)]);
    const { result, opened } = login(server, {
      config: { callbackPort: port },
      clientMetadataUrl: CLIENT_DOCUMENT_URL,
    });
    await result;
    expect(documentFetches(server)).toEqual([]);
    expect(registrations(server)).toHaveLength(1);
    expect(opened[0]!.searchParams.get('client_id')).toBe('dynamic-client');
  });

  it('prefers a client the person registered over the document, and reads no document', async () => {
    const server = createFakeOAuthServer();
    server.overrides.clientDocuments = true;
    server.overrides.clientDocument = documentFor([redirectOn(port)]);
    const { result, opened } = login(server, {
      config: { clientId: 'agent-test-cli', callbackPort: port },
      clientMetadataUrl: CLIENT_DOCUMENT_URL,
    });
    await result;
    expect(documentFetches(server)).toEqual([]);
    expect(registrations(server)).toEqual([]);
    expect(opened[0]!.searchParams.get('client_id')).toBe('agent-test-cli');
  });

  it('registers when the document does not list this sign-in’s redirect address', async () => {
    const server = createFakeOAuthServer();
    server.overrides.clientDocuments = true;
    server.overrides.clientDocument = documentFor([redirectOn(1)]);
    const { result, opened } = login(server, { clientMetadataUrl: CLIENT_DOCUMENT_URL });
    await result;
    expect(documentFetches(server)).toHaveLength(1);
    expect(registrations(server)).toHaveLength(1);
    expect(opened[0]!.searchParams.get('client_id')).toBe('dynamic-client');
  });

  it.each([
    ['cannot be read', undefined],
    [
      'is the document of another address',
      documentFor(['x'], 'https://client.example.test/other.json'),
    ],
    ['lists no redirect addresses', documentFor(undefined)],
    ['lists something that is not an address list', documentFor([1, 2])],
  ])(
    'refuses with a fixed reason, before anything is shown, when the document %s and the server offers no registration',
    async (_name, document) => {
      const server = createFakeOAuthServer();
      server.overrides.clientDocuments = true;
      server.overrides.registration = 'absent';
      if (document !== undefined) server.overrides.clientDocument = document;
      const attempt = login(server, { clientMetadataUrl: CLIENT_DOCUMENT_URL });
      expect((await failure(attempt.result)).reason).toBe('client-metadata-unusable');
      expect(attempt.opened).toEqual([]);
    },
  );

  it('tells the person to register a client when there is no document the server takes and no registration', async () => {
    const withoutUrl = createFakeOAuthServer();
    withoutUrl.overrides.clientDocuments = true;
    withoutUrl.overrides.registration = 'absent';
    expect((await failure(login(withoutUrl).result)).reason).toBe('registration-unavailable');

    const unsupported = createFakeOAuthServer();
    unsupported.overrides.registration = 'absent';
    unsupported.overrides.clientDocument = documentFor(['x']);
    const attempt = login(unsupported, { clientMetadataUrl: CLIENT_DOCUMENT_URL });
    expect((await failure(attempt.result)).reason).toBe('registration-unavailable');
    expect(attempt.opened).toEqual([]);
  });

  it.each([
    ['not https', 'http://client.example.test/clients/agent.json'],
    ['without a path', 'https://client.example.test/'],
    ['not an address', 'not an address'],
    [
      'carrying a user name and password',
      'https://user:pass@client.example.test/clients/agent.json',
    ],
    ['carrying a fragment', 'https://client.example.test/clients/agent.json#top'],
  ])(
    'refuses a client metadata address that is %s before the service hears anything',
    async (_name, url) => {
      const server = createFakeOAuthServer();
      const attempt = login(server, { clientMetadataUrl: url });
      expect((await failure(attempt.result)).reason).toBe('client-metadata-url-invalid');
      expect(attempt.opened).toEqual([]);
      expect(server.requests).toEqual([]);
    },
  );
});

describe('OAuth callback listener', () => {
  it('accepts only GET /callback with the right Host and state, once', async () => {
    const callback = await startOAuthCallbackServer({ expectedState: 'expected-state' });
    const base = callback.redirectUri;
    const port = new URL(base).port;
    try {
      expect(
        (await rawRequest(`${base}?code=c&state=expected-state`, { host: `localhost:${port}` }))
          .status,
      ).toBe(400);
      expect(
        (await rawRequest(`${base}?code=c&state=expected-state`, { host: `evil.test:${port}` }))
          .status,
      ).toBe(400);
      expect((await rawRequest(base.replace('/callback', '/other'))).status).toBe(404);
      expect(
        (await rawRequest(`${base}?code=c&state=expected-state`, { method: 'POST' })).status,
      ).toBe(405);
      expect((await rawRequest(`${base}?code=c&state=wrong-state`)).status).toBe(400);
      expect((await rawRequest(`${base}?code=c`)).status).toBe(400);

      const accepted = await rawRequest(`${base}?code=the-code&state=expected-state&iss=x`);
      expect(accepted.status).toBe(200);
      expect(accepted.body).not.toContain('the-code');
      await expect(callback.wait()).resolves.toEqual({ code: 'the-code', iss: 'x' });
      // Single use: the listener is gone once it has answered.
      expect(await signsIn(`${base}?code=again&state=expected-state`)).toBe(false);
    } finally {
      await callback.close();
    }
  });

  it('never echoes error_description into the page', async () => {
    const callback = await startOAuthCallbackServer({ expectedState: 's' });
    const waited = callback.wait().catch((error: unknown) => error);
    const page = await rawRequest(
      `${callback.redirectUri}?state=s&error=access_denied&error_description=${encodeURIComponent(`<b>${SECRET_DESCRIPTION}</b>`)}`,
    );
    expect(page.body).not.toContain(SECRET_DESCRIPTION);
    expect(page.body).not.toContain('access_denied');
    expect(await waited).toMatchObject({ reason: 'authorization-denied' });
    await callback.close();
  });

  it('gives up after its time limit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const callback = await startOAuthCallbackServer({ expectedState: 's', timeoutMs: 30 });
    const waited = callback.wait().catch((caught: unknown) => caught);
    vi.advanceTimersByTime(30);
    expect(await waited).toMatchObject({ reason: 'callback-timeout' });
    expect(await signsIn(`${callback.redirectUri}?state=s&code=c`)).toBe(false);
  });

  it('counts its time limit from the first wait, not from when it starts to listen', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const callback = await startOAuthCallbackServer({ expectedState: 's', timeoutMs: 30 });
    vi.advanceTimersByTime(HANG_ONLY_MS);
    const waited = callback.wait();
    expect(await signsIn(`${callback.redirectUri}?state=s&code=c`)).toBe(true);
    await expect(waited).resolves.toEqual({ code: 'c' });
  });

  it('names a loopback port for a redirect nobody listens for', async () => {
    const port = await loopbackOAuthCallbackListener.freePort();
    expect(Number.isInteger(port) && port > 0 && port < 65_536).toBe(true);
  });

  it('refuses a port it cannot listen on', async () => {
    const first = await startOAuthCallbackServer({ expectedState: 's' });
    const port = Number(new URL(first.redirectUri).port);
    const error = await startOAuthCallbackServer({ expectedState: 's', port }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toMatchObject({ reason: 'callback-unavailable' });
    await first.close();
  });
});
