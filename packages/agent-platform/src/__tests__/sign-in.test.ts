import { afterEach, describe, expect, it } from 'vitest';

import { MemoryStorage } from '../adapters/storage/memory.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import type { IConnectionKind } from '../domain/capability.js';
import { DomainError } from '../kernel/errors.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { OPERATOR, startHarness, TEST_KEYRING, type IHarness } from './helpers.js';
import { STORAGES } from './storages.js';
import { connectionReadBinding, demoConnectionKind } from './toy.js';

/** A kind whose connections sign in at a made-up service: the code `good` is worth a token. */
const signedKind: IConnectionKind = {
  ...demoConnectionKind,
  kind: 'signed',
  signIn: {
    status: (_config, secretNames) => (secretNames.includes('token') ? 'signed_in' : 'needed'),
    async begin({ redirectUri, state, clientMetadataUrl }) {
      const url = new URL('https://service.test/authorize');
      url.searchParams.set('state', state);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('client_id', clientMetadataUrl);
      return { url: url.toString(), pending: { verifier: `v-${state}` } };
    },
    async complete({ query, pending }) {
      if (query.code !== 'good') throw new DomainError('invalid_request', 'bad code');
      return { token: `tok-${pending.verifier ?? ''}` };
    },
  },
};

describe('signing a connection in through the browser', () => {
  let h: IHarness;
  let storage: MemoryStorage;
  afterEach(() => h?.close());

  async function setup() {
    storage = new MemoryStorage();
    h = await startHarness({
      capabilities: [connectionReadBinding()],
      connectionKinds: [signedKind],
      storage,
    });
    const project = await h.client.createProject('signed');
    await h.client.putConnection(project.id, 'svc', {
      kind: 'signed',
      config: { endpoint: 'https://svc.example' },
    });
    return project;
  }

  async function begin(projectId: string) {
    const response = await fetch(`${h.baseUrl}/v1/projects/${projectId}/connections/svc/sign-in`, {
      method: 'POST',
      headers: { authorization: `Bearer ${OPERATOR}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(response.status).toBe(200);
    const { url } = (await response.json()) as { url: string };
    const cookie = (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    return { url: new URL(url), cookie, setCookie: response.headers.get('set-cookie') ?? '' };
  }

  const callback = (query: Record<string, string>, cookie: string) =>
    fetch(`${h.baseUrl}/v1/connections/callback?${new URLSearchParams(query)}`, {
      headers: { cookie },
      redirect: 'manual',
    });

  it('sends the person to the service and stores what comes back, sealed', async () => {
    const project = await setup();
    expect((await h.client.listConnections(project.id))[0]?.signIn).toBe('needed');
    const { url, cookie, setCookie } = await begin(project.id);
    expect(url.searchParams.get('redirect_uri')).toBe(`${h.baseUrl}/v1/connections/callback`);
    expect(url.searchParams.get('client_id')).toBe(
      `${h.baseUrl}/v1/connections/client-metadata.json`,
    );
    // What the service must not see stays in an HttpOnly cookie scoped to the callback.
    expect(setCookie).toMatch(/HttpOnly; SameSite=Lax/);
    expect(setCookie).toContain('Path=/v1/connections/callback');
    expect(url.toString()).not.toContain('v-');
    const state = url.searchParams.get('state') ?? '';
    const back = await callback({ state, code: 'good' }, cookie);
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toContain(`#/projects/${project.id}/connections`);
    expect(back.headers.get('location')).not.toContain('error=1');
    expect(back.headers.get('set-cookie')).toContain('Max-Age=0');
    const [listed] = await h.client.listConnections(project.id);
    expect(listed).toMatchObject({ signIn: 'signed_in', secretNames: ['token'] });
    const stored = await storage.transaction((tx) => tx.getConnection(project.id, 'svc'));
    expect(JSON.stringify(stored)).not.toContain(`tok-v-${state}`);
    expect(stored?.sealedSecrets).toBeDefined();
  });

  it('refuses a return without its cookie, with another state, after a refusal or a change', async () => {
    const project = await setup();
    const { url, cookie } = await begin(project.id);
    const state = url.searchParams.get('state') ?? '';
    for (const [query, sentCookie] of [
      [{ state, code: 'good' }, ''],
      [{ state: 'someone-else', code: 'good' }, cookie],
      [{ state, error: 'access_denied' }, cookie],
      [{ state, code: 'bad' }, cookie],
    ] as const) {
      const back = await callback(query, sentCookie);
      expect(back.status).toBe(302);
      expect(back.headers.get('location')).toContain('error=1');
    }
    await h.client.putConnection(project.id, 'svc', {
      kind: 'signed',
      config: { endpoint: 'https://moved.example' },
    });
    const changed = await callback({ state, code: 'good' }, cookie);
    expect(changed.headers.get('location')).toContain('error=1');
    expect((await h.client.listConnections(project.id))[0]?.signIn).toBe('needed');
  });

  it('serves the client metadata that names its callback, and refuses connections that do not sign in', async () => {
    const project = await setup();
    const document = (await (
      await fetch(`${h.baseUrl}/v1/connections/client-metadata.json`)
    ).json()) as Record<string, unknown>;
    expect(document).toMatchObject({
      client_id: `${h.baseUrl}/v1/connections/client-metadata.json`,
      redirect_uris: [`${h.baseUrl}/v1/connections/callback`],
      token_endpoint_auth_method: 'none',
    });
    await h.close();
    h = await startHarness({ connectionKinds: [demoConnectionKind] });
    const other = await h.client.createProject('plain');
    await h.client.putConnection(other.id, 'svc', {
      kind: 'demo',
      config: { endpoint: 'https://svc.example' },
    });
    const refused = await fetch(`${h.baseUrl}/v1/projects/${other.id}/connections/svc/sign-in`, {
      method: 'POST',
      headers: { authorization: `Bearer ${OPERATOR}`, 'content-type': 'application/json' },
      body: '{}',
    });
    expect(refused.status).toBe(400);
    expect(project.id).toBeDefined();
  });
});

describe.each(STORAGES)('saving refreshed secrets over %s storage', (_name, make) => {
  it('lets only the run holder save, and only over the version it read', async () => {
    const storage = make();
    const secretBox = createSecretBox(TEST_KEYRING);
    const directory = new Directory(storage, undefined, { secretBox });
    const ledger = new Ledger(storage, { secretBox });
    const project = await directory.createProject('p', { maxConcurrentRuns: 5 });
    await directory.putConnection(project.id, 'svc', {
      kind: 'signed',
      config: {},
      secrets: { token: 'old' },
    });
    const ref = { projectId: project.id, runId: 'run-save' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    await ledger.claim(ref, 'w', 45_000);
    const read = await ledger.connection(ref, 'w', 'svc');
    expect(
      await ledger.saveConnectionSecrets(ref, 'intruder', 'svc', { token: 'x' }, read!.updatedAt),
    ).toBe(false);
    expect(await ledger.saveConnectionSecrets(ref, 'w', 'svc', { token: 'x' }, 'long ago')).toBe(
      false,
    );
    expect(
      await ledger.saveConnectionSecrets(ref, 'w', 'svc', { token: 'new' }, read!.updatedAt),
    ).toBe(true);
    expect((await ledger.connection(ref, 'w', 'svc'))?.secrets).toEqual({ token: 'new' });
    // The version it read is gone: a second save from the same read loses.
    expect(
      await ledger.saveConnectionSecrets(ref, 'w', 'svc', { token: 'late' }, read!.updatedAt),
    ).toBe(false);
  });
});
