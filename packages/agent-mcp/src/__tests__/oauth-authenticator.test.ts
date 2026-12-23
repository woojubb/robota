/**
 * The OAuth authenticator and what it stands on: an identity-and-URL-keyed owner-only store, one
 * refresh at a time in a process and across processes, a 401 that refreshes once, and failures
 * that ask for a new sign-in or name a missing scope — never a token.
 */

import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { holdProcessMarker, leaveProcessMarker } from '@robota-sdk/agent-os/node-lock/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { createOAuthAuthenticator } from '../client/oauth/authenticator.js';
import { MCPOAuthError } from '../client/oauth/errors.js';
import { oauthCredentialKey } from '../client/oauth/store.js';
import { createStreamableHttpAdapter } from '../client/transport.js';
import { AS_URL, MCP_URL, createFakeOAuthServer } from './fixtures/fake-oauth-server.js';

import type { TMCPOAuthNotice } from '../client/oauth/authenticator.js';
import type { IMCPOAuthRefreshLock } from '../client/oauth/refresh-lock.js';
import type { IMCPOAuthCredential } from '../client/oauth/store.js';
import type { IFakeOAuthServer } from './fixtures/fake-oauth-server.js';
import { createNodeHttpEgress } from '../node/http-egress.js';
import { createFileOAuthCredentialStore, credentialKeyDigest } from '../node/oauth-file-store.js';
import { createNodeOAuthNetwork } from '../node/oauth-network.js';
import { createFileOAuthRefreshLock } from '../node/oauth-refresh-lock.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'agent-test-oauth-'));
  directories.push(directory);
  return join(directory, 'mcp-credentials');
}

const KEY = oauthCredentialKey('identity-1', MCP_URL);
const NOW = 1_000_000;

function credential(overrides: Partial<IMCPOAuthCredential> = {}): IMCPOAuthCredential {
  return {
    issuer: AS_URL,
    authorizationEndpoint: 'https://auth.example.test/authorize',
    tokenEndpoint: 'https://auth.example.test/token',
    resource: MCP_URL,
    clientId: 'dynamic-client',
    accessToken: 'at-initial',
    refreshToken: 'rt-initial',
    expiresAt: NOW + 3_600_000,
    ...overrides,
  };
}

function setup(
  server: IFakeOAuthServer,
  directory = temporaryDirectory(),
  now: () => number = () => NOW,
  lock?: IMCPOAuthRefreshLock,
) {
  const store = createFileOAuthCredentialStore(directory);
  const notices: TMCPOAuthNotice[] = [];
  const authenticator = createOAuthAuthenticator({
    serverId: 'files',
    securityIdentity: 'identity-1',
    serverUrl: MCP_URL,
    config: {},
    store,
    lock: lock ?? createFileOAuthRefreshLock(directory, { pollMs: 5 }),
    network: createNodeOAuthNetwork({ fetch: server.fetch, lookup: server.lookup }),
    notify: (notice) => notices.push(notice),
    now,
  });
  return { store, notices, authenticator, directory };
}

const request = { serverId: 'files', securityIdentity: 'identity-1', url: new URL(MCP_URL) };

async function failure(promise: Promise<unknown>): Promise<MCPOAuthError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(MCPOAuthError);
  return error as MCPOAuthError;
}

describe('OAuth credential store', () => {
  it('keys a credential by security identity and canonical URL together', async () => {
    const directory = temporaryDirectory();
    const store = createFileOAuthCredentialStore(directory);
    await store.set(KEY, credential());
    await expect(store.get(KEY)).resolves.toMatchObject({ accessToken: 'at-initial' });
    // Same URL, another definition (a shadowing entry): nothing.
    await expect(store.get(oauthCredentialKey('identity-2', MCP_URL))).resolves.toBeUndefined();
    // Same definition, edited to another URL: nothing.
    await expect(
      store.get(oauthCredentialKey('identity-1', 'https://mcp.example.test/other')),
    ).resolves.toBeUndefined();
    // Spelling differences of one URL are one key.
    expect(oauthCredentialKey('identity-1', 'https://MCP.example.test:443/mcp#x')).toEqual(KEY);
    await store.delete(KEY);
    await expect(store.get(KEY)).resolves.toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')('writes 0600 files in a 0700 directory', async () => {
    const directory = temporaryDirectory();
    await createFileOAuthCredentialStore(directory).set(KEY, credential());
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    for (const name of readdirSync(directory)) {
      expect(statSync(join(directory, name)).mode & 0o777).toBe(0o600);
    }
  });

  it('refuses a record written for another key instead of reading it', async () => {
    const directory = temporaryDirectory();
    const store = createFileOAuthCredentialStore(directory);
    await store.set(KEY, credential());
    const other = oauthCredentialKey('identity-2', MCP_URL);
    const path = join(directory, `${credentialKeyDigest(other)}.json`);
    const copied = JSON.stringify({ version: 1, key: KEY, credential: credential() });
    writeFileSync(path, copied, { mode: 0o600 });
    const error = await failure(store.get(other));
    expect(error.reason).toBe('store-failed');
  });
});

describe('OAuth authenticator', () => {
  it('sends the stored token as a bearer credential without contacting anyone', async () => {
    const server = createFakeOAuthServer();
    const { store, authenticator } = setup(server);
    await store.set(KEY, credential());
    await expect(authorize(authenticator)).resolves.toEqual({ Authorization: 'Bearer at-initial' });
    expect(server.requests).toHaveLength(0);
  });

  it('refreshes an expired token once for many concurrent requests', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const { store, authenticator } = setup(server);
    await store.set(KEY, credential({ expiresAt: NOW - 1, signInId: 'first-sign-in' }));
    const all = await Promise.all(Array.from({ length: 8 }, () => authorize(authenticator)));
    expect(new Set(all.map((headers) => headers['Authorization']))).toEqual(
      new Set(['Bearer at-1']),
    );
    expect(server.tokenCalls('refresh_token')).toBe(1);
    const token = server.requests.find((r) => r.url.endsWith('/token'))!;
    expect(new URLSearchParams(token.body).get('resource')).toBe(MCP_URL);
    await expect(store.get(KEY)).resolves.toMatchObject({
      refreshToken: 'rt-1',
      signInId: 'first-sign-in',
    });
  });

  it('refreshes with the origin resource exactly as it was authorized', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const { store, authenticator } = setup(server);
    await store.set(KEY, credential({ resource: 'https://mcp.example.test', expiresAt: NOW - 1 }));
    await authorize(authenticator);
    const token = server.requests.find((request) => request.url.endsWith('/token'))!;
    expect(new URLSearchParams(token.body).get('resource')).toBe('https://mcp.example.test');
  });

  it('refuses to refresh a credential with an invalid resource', async () => {
    const server = createFakeOAuthServer();
    const { store, authenticator } = setup(server);
    await store.set(KEY, credential({ resource: 'not a URL', expiresAt: NOW - 1 }));
    expect((await failure(authorize(authenticator))).reason).toBe('refresh-failed');
    expect(server.tokenCalls()).toBe(0);
  });

  it('requires a new sign-in when rediscovery changes the resource indicator', async () => {
    const server = createFakeOAuthServer();
    server.overrides.rootResourceMetadata = true;
    const { store, authenticator } = setup(server);
    await store.set(KEY, credential({ resource: 'https://mcp.example.test' }));
    const authorization = await authorize(authenticator);
    server.overrides.resource = MCP_URL;
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    expect((await failure(authorize(authenticator))).reason).toBe('login-required');
    expect(server.tokenCalls()).toBe(0);
  });

  it('refreshes once across two store readers sharing the lock', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const directory = temporaryDirectory();
    const first = setup(server, directory);
    const second = setup(server, directory);
    await first.store.set(KEY, credential({ expiresAt: NOW - 1 }));
    const [a, b] = await Promise.all([
      authorize(first.authenticator),
      authorize(second.authenticator),
    ]);
    expect(a).toEqual({ Authorization: 'Bearer at-1' });
    expect(b).toEqual({ Authorization: 'Bearer at-1' });
    // A rotating refresh token spent twice would have signed the user out.
    expect(server.tokenCalls('refresh_token')).toBe(1);
    expect(first.notices).toEqual([]);
    expect(second.notices).toEqual([]);
  });

  it('replaces a cached token once it expires, without waiting for a 401', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    let clock = NOW;
    const { store, authenticator } = setup(server, temporaryDirectory(), () => clock);
    await store.set(KEY, credential({ expiresAt: NOW + 120_000 }));
    expect(await authorize(authenticator)).toEqual({ Authorization: 'Bearer at-initial' });
    clock = NOW + 120_000;
    expect(await authorize(authenticator)).toEqual({ Authorization: 'Bearer at-1' });
    expect(server.tokenCalls('refresh_token')).toBe(1);
  });

  it('refreshes with the client authentication registration settled on', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const { store, authenticator } = setup(server);
    await store.set(
      KEY,
      credential({
        expiresAt: NOW - 1,
        clientSecret: 'cs-value',
        tokenEndpointAuthMethod: 'client_secret_post',
      }),
    );
    await authorize(authenticator);
    const refresh = server.requests.find((r) => r.url.endsWith('/token'))!;
    // Without the stored method a secret would go as HTTP Basic.
    expect(refresh.headers.get('authorization')).toBeNull();
    expect(new URLSearchParams(refresh.body).get('client_secret')).toBe('cs-value');
  });

  it('refreshes only at the endpoint stored with the tokens', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    server.overrides.tokenEndpoint = 'https://auth.example.test/elsewhere';
    const { store, authenticator } = setup(server);
    await store.set(KEY, credential({ expiresAt: NOW - 1 }));
    await authorize(authenticator);
    expect(server.requests.map((r) => r.url)).toEqual(['https://auth.example.test/token']);
  });

  it('answers a 401 with one refresh, then retries with the new token', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const { store, authenticator } = setup(server);
    await store.set(KEY, credential());
    const sent: string[] = [];
    let status = 401;
    const mcpFetch = (async (_input: unknown, init?: RequestInit) => {
      sent.push(new Headers(init?.headers).get('authorization') ?? '');
      const answer = status;
      status = 202;
      return new Response(null, {
        status: answer,
        ...(answer === 401
          ? { headers: { 'www-authenticate': 'Bearer error="invalid_token"' } }
          : {}),
      });
    }) as typeof globalThis.fetch;
    const adapter = createStreamableHttpAdapter({
      egress: createNodeHttpEgress({ lookup: server.lookup, fetch: mcpFetch }),
    });
    const admitted = await adapter.admit({
      url: MCP_URL,
      authenticationRequired: true,
      authentication: { serverId: 'files', securityIdentity: 'identity-1', authenticator },
    });
    if (!admitted.ok) throw new Error(admitted.reason);
    const transport = adapter.construct(admitted.admitted);
    await transport.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(sent).toEqual(['Bearer at-initial', 'Bearer at-1']);
    expect(server.tokenCalls('refresh_token')).toBe(1);
    await transport.close();
  });

  it('many 401s for one token cost one refresh', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const { store, authenticator } = setup(server);
    await store.set(KEY, credential());
    const sent = await Promise.all(Array.from({ length: 5 }, () => authorize(authenticator)));
    const answers = await Promise.all(
      sent.map((authorization) => authenticator.onRejected({ status: 401, authorization })),
    );
    expect(answers).toEqual(Array(5).fill('retry'));
    const again = await Promise.all(Array.from({ length: 5 }, () => authorize(authenticator)));
    expect(new Set(again.map((headers) => headers['Authorization']))).toEqual(
      new Set(['Bearer at-1']),
    );
    expect(server.tokenCalls('refresh_token')).toBe(1);
  });

  it('clears the tokens and asks for a sign-in on invalid_grant', async () => {
    const server = createFakeOAuthServer();
    const { store, authenticator, notices } = setup(server);
    await store.set(KEY, credential({ expiresAt: NOW - 1, refreshToken: 'rt-revoked' }));
    const error = await failure(authorize(authenticator));
    expect(error.reason).toBe('login-required');
    await expect(store.get(KEY)).resolves.toBeUndefined();
    expect(notices).toEqual([{ kind: 'login-required', serverId: 'files' }]);
    // Asked once, not on every request.
    await failure(authorize(authenticator));
    expect(notices).toHaveLength(1);
  });

  it('asks for a sign-in when nothing is stored', async () => {
    const server = createFakeOAuthServer();
    const { authenticator, notices } = setup(server);
    expect((await failure(authorize(authenticator))).reason).toBe('login-required');
    expect(notices).toEqual([{ kind: 'login-required', serverId: 'files' }]);
    expect(server.requests).toHaveLength(0);
  });

  it('fails a 403 insufficient_scope and names the scope', async () => {
    const server = createFakeOAuthServer();
    const { store, authenticator, notices } = setup(server);
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    const answer = await authenticator.onRejected({
      status: 403,
      wwwAuthenticate: 'Bearer error="insufficient_scope", scope="files:write files:admin"',
      authorization,
    });
    expect(answer).toBe('fail');
    expect(notices).toEqual([
      { kind: 'insufficient-scope', serverId: 'files', scope: 'files:write files:admin' },
    ]);
    expect(server.tokenCalls()).toBe(0);
  });

  it('keeps the sign-in when a challenge links metadata for another resource', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const linked = 'https://mcp.example.test/.well-known/oauth-protected-resource/list_labels';
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (String(input) === linked) {
        return Response.json({
          resource: 'https://mcp.example.test',
          authorization_servers: ['https://other-auth.example.test/'],
        });
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator, notices } = setup({ ...server, fetch });
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    expect(
      await authenticator.onRejected({
        status: 401,
        authorization,
        wwwAuthenticate: `Bearer resource_metadata="${linked}"`,
      }),
    ).toBe('retry');
    expect(await authorize(authenticator)).toEqual({ Authorization: 'Bearer at-1' });
    expect(server.tokenCalls('refresh_token')).toBe(1);
    await expect(store.get(KEY)).resolves.toMatchObject({ resource: MCP_URL });
    expect(notices).toEqual([]);
  });

  it('forces a new sign-in when rediscovery finds another authorization server', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const { store, authenticator, notices } = setup(server);
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    server.overrides.authorizationServers = ['https://other-auth.example.test/'];
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    expect((await failure(authorize(authenticator))).reason).toBe('login-required');
    expect(server.tokenCalls()).toBe(0);
    await expect(store.get(KEY)).resolves.toBeUndefined();
    expect(notices).toEqual([{ kind: 'login-required', serverId: 'files' }]);
  });

  it('retries discovery after a temporary metadata failure before refreshing', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    let unavailable = true;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (unavailable && String(input).includes('/.well-known/oauth-protected-resource/mcp')) {
        return new Response(null, { status: 429 });
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator } = setup({ ...server, fetch });
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    expect((await failure(authorize(authenticator))).reason).toBe('discovery-failed');
    unavailable = false;
    server.overrides.authorizationServers = ['https://other-auth.example.test/'];
    expect((await failure(authorize(authenticator))).reason).toBe('login-required');
    expect(server.tokenCalls()).toBe(0);
  });

  it('retries discovery after the credential lock fails', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const directory = temporaryDirectory();
    const original = createFileOAuthRefreshLock(directory, { pollMs: 5 });
    let failLock = true;
    const lock: IMCPOAuthRefreshLock = {
      withLock: (key, critical, signal) => {
        if (failLock) {
          failLock = false;
          return Promise.reject(new MCPOAuthError('lock-timeout'));
        }
        return original.withLock(key, critical, signal);
      },
    };
    const { store, authenticator } = setup(server, directory, () => NOW, lock);
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    server.overrides.rootResourceMetadata = true;
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    expect((await failure(authorize(authenticator))).reason).toBe('lock-timeout');
    expect((await failure(authorize(authenticator))).reason).toBe('login-required');
    expect(server.tokenCalls()).toBe(0);
  });

  it('retries discovery after the credential store fails', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const { store, authenticator, directory } = setup(server);
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    server.overrides.rootResourceMetadata = true;
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    const path = join(directory, `${credentialKeyDigest(KEY)}.json`);
    writeFileSync(path, 'invalid');
    expect((await failure(authorize(authenticator))).reason).toBe('store-failed');
    await store.set(KEY, credential());
    expect((await failure(authorize(authenticator))).reason).toBe('login-required');
    expect(server.tokenCalls()).toBe(0);
  });

  it('does not reuse a completed challenge after the next sign-in', async () => {
    const server = createFakeOAuthServer();
    const oldMetadata = 'https://mcp.example.test/old-resource-document';
    let oldMetadataRequests = 0;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (String(input) === oldMetadata) {
        oldMetadataRequests += 1;
        return Response.json({ resource: MCP_URL, authorization_servers: [AS_URL] });
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator } = setup({ ...server, fetch });
    await store.set(KEY, credential({ resource: 'https://mcp.example.test' }));
    const authorization = await authorize(authenticator);
    expect(
      await authenticator.onRejected({
        status: 401,
        authorization,
        wwwAuthenticate: `Bearer resource_metadata="${oldMetadata}"`,
      }),
    ).toBe('retry');
    expect((await failure(authorize(authenticator))).reason).toBe('login-required');
    await store.set(
      KEY,
      credential({
        resource: 'https://mcp.example.test',
        accessToken: 'at-initial',
        refreshToken: undefined,
        signInId: 'fresh-sign-in',
      }),
    );
    expect(await authorize(authenticator)).toEqual({ Authorization: 'Bearer at-initial' });
    expect(oldMetadataRequests).toBe(1);
    await expect(store.get(KEY)).resolves.toMatchObject({ signInId: 'fresh-sign-in' });
  });

  it('does not apply an old metadata link to a sign-in after a transient failure', async () => {
    const server = createFakeOAuthServer();
    const oldMetadata = 'https://mcp.example.test/old-resource-document';
    let oldMetadataRequests = 0;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (String(input) === oldMetadata) {
        oldMetadataRequests += 1;
        return new Response(null, { status: 503 });
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator } = setup({ ...server, fetch });
    await store.set(KEY, credential({ signInId: 'first-sign-in' }));
    const authorization = await authorize(authenticator);
    expect(
      await authenticator.onRejected({
        status: 401,
        authorization,
        wwwAuthenticate: `Bearer resource_metadata="${oldMetadata}"`,
      }),
    ).toBe('retry');
    expect((await failure(authorize(authenticator))).reason).toBe('discovery-failed');
    server.overrides.rootResourceMetadata = true;
    await store.set(
      KEY,
      credential({
        resource: 'https://mcp.example.test',
        accessToken: 'at-fresh-login',
        signInId: 'fresh-sign-in',
      }),
    );
    expect(await authorize(authenticator)).toEqual({ Authorization: 'Bearer at-fresh-login' });
    expect(oldMetadataRequests).toBe(1);
    await expect(store.get(KEY)).resolves.toMatchObject({ signInId: 'fresh-sign-in' });
  });

  it('does not apply an old metadata link to a sign-in during discovery', async () => {
    const server = createFakeOAuthServer();
    server.overrides.rootResourceMetadata = true;
    const oldMetadata = 'https://mcp.example.test/old-resource-document';
    const directory = temporaryDirectory();
    const signIn = createFileOAuthCredentialStore(directory);
    let replaced = false;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (String(input) === oldMetadata) {
        return Response.json({ resource: MCP_URL, authorization_servers: [AS_URL] });
      }
      if (!replaced && String(input).startsWith('https://auth.example.test/.well-known/')) {
        replaced = true;
        await signIn.set(
          KEY,
          credential({
            resource: 'https://mcp.example.test',
            accessToken: 'at-fresh-login',
            signInId: 'fresh-sign-in',
          }),
        );
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator } = setup({ ...server, fetch }, directory);
    await store.set(KEY, credential({ signInId: 'first-sign-in' }));
    const authorization = await authorize(authenticator);
    expect(
      await authenticator.onRejected({
        status: 401,
        authorization,
        wwwAuthenticate: `Bearer resource_metadata="${oldMetadata}"`,
      }),
    ).toBe('retry');
    expect(await authorize(authenticator)).toEqual({ Authorization: 'Bearer at-fresh-login' });
    await expect(store.get(KEY)).resolves.toMatchObject({ signInId: 'fresh-sign-in' });
  });

  it('keeps rediscovery pending while a cancelled request is unwinding', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    let entered!: () => void;
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (finish = resolve));
    let first = true;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (first && String(input).includes('/.well-known/oauth-protected-resource')) {
        first = false;
        entered();
        await gate;
        if (init?.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator } = setup({ ...server, fetch });
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    server.overrides.rootResourceMetadata = true;
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    const controller = new AbortController();
    const cancelled = authenticator.authorize({ ...request, signal: controller.signal });
    await waiting;
    controller.abort();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    try {
      expect((await failure(authorize(authenticator))).reason).toBe('login-required');
      expect(server.tokenCalls()).toBe(0);
    } finally {
      finish();
    }
  });

  it('does not use a concurrent refresh after the resource changed', async () => {
    const server = createFakeOAuthServer();
    const directory = temporaryDirectory();
    const signIn = createFileOAuthCredentialStore(directory);
    let refreshed = false;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (!refreshed && String(input).startsWith('https://auth.example.test/.well-known/')) {
        refreshed = true;
        await signIn.set(KEY, credential({ accessToken: 'at-refreshed' }));
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator } = setup({ ...server, fetch }, directory);
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    server.overrides.rootResourceMetadata = true;
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    expect((await failure(authorize(authenticator))).reason).toBe('login-required');
    await expect(store.get(KEY)).resolves.toBeUndefined();
  });

  it('rediscovers after a new sign-in if metadata changes while discovery is in flight', async () => {
    const server = createFakeOAuthServer();
    const directory = temporaryDirectory();
    const signIn = createFileOAuthCredentialStore(directory);
    let replaced = false;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (!replaced && String(input).startsWith('https://auth.example.test/.well-known/')) {
        replaced = true;
        await signIn.set(
          KEY,
          credential({ resource: 'https://mcp.example.test', accessToken: 'at-fresh-login' }),
        );
        server.overrides.rootResourceMetadata = false;
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator } = setup({ ...server, fetch }, directory);
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    server.overrides.rootResourceMetadata = true;
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    expect((await failure(authorize(authenticator))).reason).toBe('login-required');
    expect(server.tokenCalls()).toBe(0);
    await expect(store.get(KEY)).resolves.toBeUndefined();
  });

  it('preserves a new sign-in with otherwise identical credentials', async () => {
    const server = createFakeOAuthServer();
    server.validRefreshTokens.add('rt-initial');
    const directory = temporaryDirectory();
    const signIn = createFileOAuthCredentialStore(directory);
    let replaced = false;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (!replaced && String(input).startsWith('https://auth.example.test/.well-known/')) {
        replaced = true;
        await signIn.set(KEY, credential({ signInId: 'second-sign-in' }));
        server.overrides.rootResourceMetadata = false;
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator, notices } = setup({ ...server, fetch }, directory);
    await store.set(KEY, credential({ signInId: 'first-sign-in' }));
    const authorization = await authorize(authenticator);
    server.overrides.rootResourceMetadata = true;
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    expect(await authorize(authenticator)).toEqual({ Authorization: 'Bearer at-initial' });
    await expect(store.get(KEY)).resolves.toMatchObject({ signInId: 'second-sign-in' });
    expect(notices).toEqual([]);
  });

  it('keeps a sign-in made after the 401 when the authorization server moved to it', async () => {
    const server = createFakeOAuthServer();
    const directory = temporaryDirectory();
    const fresh = credential({
      issuer: 'https://other-auth.example.test/',
      tokenEndpoint: 'https://other-auth.example.test/token',
      accessToken: 'at-fresh-login',
    });
    // The user signs in again, against the new server, while rediscovery is on the network —
    // after the authenticator's first read of the store, before the one under the lock.
    const signIn = createFileOAuthCredentialStore(directory);
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (String(input).startsWith('https://other-auth.example.test/.well-known/')) {
        await signIn.set(KEY, fresh);
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator, notices } = setup({ ...server, fetch }, directory);
    await store.set(KEY, credential());
    const authorization = await authorize(authenticator);
    server.overrides.authorizationServers = ['https://other-auth.example.test/'];
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    expect(await authorize(authenticator)).toEqual({ Authorization: 'Bearer at-fresh-login' });
    await expect(store.get(KEY)).resolves.toMatchObject({ accessToken: 'at-fresh-login' });
    expect(notices).toEqual([]);
  });

  it.each([
    ['a new access token', 'at-fresh-login', 'at-fresh-login'],
    ['the same access token', 'at-initial', 'at-1'],
  ])(
    'keeps a new sign-in with %s while rediscovery is in flight',
    async (_case, accessToken, expected) => {
      const server = createFakeOAuthServer();
      server.overrides.rootResourceMetadata = true;
      server.validRefreshTokens.add('rt-initial');
      const directory = temporaryDirectory();
      const signIn = createFileOAuthCredentialStore(directory);
      let replaced = false;
      const fetch = (async (input: string | URL, init?: RequestInit) => {
        if (!replaced && String(input).startsWith('https://auth.example.test/.well-known/')) {
          replaced = true;
          await signIn.set(KEY, credential({ resource: MCP_URL, accessToken }));
          server.overrides.resource = MCP_URL;
        }
        return server.fetch(input, init);
      }) as typeof globalThis.fetch;
      const { store, authenticator, notices } = setup({ ...server, fetch }, directory);
      await store.set(KEY, credential({ resource: 'https://mcp.example.test' }));
      const authorization = await authorize(authenticator);
      expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
      expect(await authorize(authenticator)).toEqual({ Authorization: `Bearer ${expected}` });
      await expect(store.get(KEY)).resolves.toMatchObject({
        resource: MCP_URL,
        accessToken: expected,
      });
      expect(notices).toEqual([]);
    },
  );

  it('keeps tokens and secrets out of every error and notice', async () => {
    const server = createFakeOAuthServer();
    const { store, authenticator, notices } = setup(server);
    await store.set(
      KEY,
      credential({ expiresAt: NOW - 1, refreshToken: 'rt-secret', clientSecret: 'cs-secret' }),
    );
    const error = await failure(authorize(authenticator));
    const text = `${error.message} ${String(error.stack)} ${JSON.stringify(notices)}`;
    expect(text).not.toMatch(/rt-secret|cs-secret|at-initial|leaked-secret/);
  });

  it('retains a changing sign-in when rediscovery cannot settle', async () => {
    const server = createFakeOAuthServer();
    server.overrides.rootResourceMetadata = true;
    server.validRefreshTokens.add('rt-initial');
    const directory = temporaryDirectory();
    const signIn = createFileOAuthCredentialStore(directory);
    let changes = 0;
    const fetch = (async (input: string | URL, init?: RequestInit) => {
      if (changes < 3 && String(input).startsWith('https://auth.example.test/.well-known/')) {
        changes += 1;
        const resource = changes % 2 === 1 ? MCP_URL : 'https://mcp.example.test';
        await signIn.set(KEY, credential({ resource }));
        server.overrides.resource = resource;
      }
      return server.fetch(input, init);
    }) as typeof globalThis.fetch;
    const { store, authenticator, notices } = setup({ ...server, fetch }, directory);
    await store.set(KEY, credential({ resource: 'https://mcp.example.test' }));
    const authorization = await authorize(authenticator);
    expect(await authenticator.onRejected({ status: 401, authorization })).toBe('retry');
    expect((await failure(authorize(authenticator))).reason).toBe('discovery-failed');
    await expect(store.get(KEY)).resolves.toMatchObject({ resource: MCP_URL });
    expect(notices).toEqual([]);
    expect(await authorize(authenticator)).toEqual({ Authorization: 'Bearer at-1' });
  });
});

function authorize(
  authenticator: ReturnType<typeof createOAuthAuthenticator>,
): Promise<Readonly<Record<string, string>>> {
  return authenticator.authorize(request);
}

describe('OAuth refresh lock', () => {
  const NAME = credentialKeyDigest(KEY);
  const markerPath = (directory: string): string => join(directory, `${NAME}.owner`);

  /** A process that holds the lock of `directory` until it is told to finish, or is killed. */
  async function holderProcess(directory: string): Promise<ChildProcess> {
    const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
    const module = pathToFileURL(
      fileURLToPath(new URL('../node/oauth-refresh-lock.ts', import.meta.url)),
    ).href;
    const script = [
      `import { createFileOAuthRefreshLock } from ${JSON.stringify(module)};`,
      `const key = ${JSON.stringify(KEY)};`,
      `await createFileOAuthRefreshLock(${JSON.stringify(directory)}).withLock(key, async () => {`,
      `  process.stdout.write('held\\n');`,
      `  await new Promise((resolve) => process.stdin.once('data', resolve));`,
      `});`,
      `process.exit(0);`,
    ].join('\n');
    const child = spawn(process.execPath, ['--import', tsx, '--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr!.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
    try {
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(new Error(`holder did not start: ${stderr}`)),
          5_000,
        );
        child.stdout!.on('data', (chunk: Buffer) => {
          if (!chunk.toString('utf8').includes('held')) return;
          clearTimeout(timeout);
          resolve();
        });
        child.once('exit', (code) => {
          clearTimeout(timeout);
          reject(new Error(`holder exited before acquiring (${code}): ${stderr}`));
        });
      });
    } catch (error) {
      child.kill('SIGKILL');
      throw error;
    }
    return child;
  }

  const contenderOf = (directory: string): IMCPOAuthRefreshLock =>
    createFileOAuthRefreshLock(directory, { timeoutMs: 100, pollMs: 5 });

  it('keeps a second refresh out for as long as one runs in this process, however long', async () => {
    const directory = temporaryDirectory();
    let entered!: () => void;
    let finish!: () => void;
    const waiting = new Promise<void>((resolve) => (entered = resolve));
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const first = createFileOAuthRefreshLock(directory).withLock(KEY, async () => {
      entered();
      await gate;
      return 'first';
    });
    await waiting;
    try {
      expect(
        (await failure(contenderOf(directory).withLock(KEY, async () => 'second'))).reason,
      ).toBe('lock-timeout');
    } finally {
      finish();
    }
    await expect(first).resolves.toBe('first');
    await expect(
      createFileOAuthRefreshLock(directory).withLock(KEY, async () => 'next'),
    ).resolves.toBe('next');
  });

  it('leaves nothing in the directory once the refresh is over, also when it failed', async () => {
    const directory = temporaryDirectory();
    const lock = createFileOAuthRefreshLock(directory);
    await lock.withLock(KEY, async () => {
      expect(readdirSync(directory)).toEqual([`${NAME}.owner`]);
    });
    expect(readdirSync(directory)).toEqual([]);
    await expect(
      lock.withLock(KEY, async () => {
        throw new Error('the refresh failed');
      }),
    ).rejects.toThrow('the refresh failed');
    expect(readdirSync(directory)).toEqual([]);
  });

  it('keeps a separate process out until it has finished', async () => {
    const directory = temporaryDirectory();
    const child = await holderProcess(directory);
    try {
      const contender = contenderOf(directory);
      expect((await failure(contender.withLock(KEY, async () => 'overlap'))).reason).toBe(
        'lock-timeout',
      );
      const exited = new Promise<number | null>((resolve) => child.once('exit', resolve));
      child.stdin!.end('release\n');
      expect(await exited).toBe(0);
      await expect(contender.withLock(KEY, async () => 'next')).resolves.toBe('next');
    } finally {
      child.kill('SIGKILL');
    }
  }, 15_000);

  it('takes the lock at once after the process that held it was killed', async () => {
    const directory = temporaryDirectory();
    const child = await holderProcess(directory);
    try {
      const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill('SIGKILL');
      await exited;
      expect(readdirSync(directory)).toEqual([`${NAME}.owner`]);
      await expect(contenderOf(directory).withLock(KEY, async () => 'next')).resolves.toBe('next');
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      child.kill('SIGKILL');
    }
  }, 15_000);

  it('waits out, and leaves in place, a lock of another machine and a file that is no marker', async () => {
    for (const leave of [
      (directory: string): void => {
        leaveProcessMarker(directory, NAME, { hostname: 'another-host', bootId: 'another-boot' });
      },
      (directory: string): void => {
        mkdirSync(directory);
        writeFileSync(markerPath(directory), 'not a marker');
      },
    ]) {
      const directory = temporaryDirectory();
      leave(directory);
      const before = readFileSync(markerPath(directory), 'utf8');
      const lock = createFileOAuthRefreshLock(directory, { timeoutMs: 50, pollMs: 5 });
      expect((await failure(lock.withLock(KEY, async () => undefined))).reason).toBe(
        'lock-timeout',
      );
      expect(readFileSync(markerPath(directory), 'utf8')).toBe(before);
    }
  });

  it('stops waiting when its signal is aborted', async () => {
    const directory = temporaryDirectory();
    const held = holdProcessMarker(directory, NAME);
    try {
      const controller = new AbortController();
      const waiting = failure(
        createFileOAuthRefreshLock(directory, { pollMs: 5 }).withLock(
          KEY,
          async () => undefined,
          controller.signal,
        ),
      );
      controller.abort();
      expect((await waiting).reason).toBe('cancelled');
    } finally {
      held.abandon();
    }
  });
});
