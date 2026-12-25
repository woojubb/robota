import { afterEach, describe, expect, it } from 'vitest';

import { MemoryStorage } from '../adapters/storage/memory.js';
import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import type { IConnectionKind } from '../domain/capability.js';
import type { TClock } from '../kernel/clock.js';
import { DomainError } from '../kernel/errors.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { OPERATOR, startHarness, TEST_KEYRING, type IHarness } from './helpers.js';
import { STORAGES } from './storages.js';
import { CONNECTION_READ, connectionReadBinding, demoConnectionKind } from './toy.js';

/** A kind whose connections sign in at a made-up service: the code `good` is worth a token. */
const signedKind: IConnectionKind = {
  ...demoConnectionKind,
  kind: 'signed',
  signIn: {
    clientMetadata: ({ redirectUri, clientMetadataUrl, clientName }) => ({
      client_id: clientMetadataUrl,
      client_name: clientName,
      redirect_uris: [redirectUri],
    }),
    status: (_config, secretNames, attention) =>
      !secretNames.includes('token')
        ? 'needed'
        : attention?.reason === 'consent'
          ? 'more_consent'
          : 'signed_in',
    async begin({ redirectUri, state, clientMetadataUrl, attention }) {
      const url = new URL('https://service.test/authorize');
      url.searchParams.set('state', state);
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('client_id', clientMetadataUrl);
      if (attention?.detail) url.searchParams.set('consent', attention.detail);
      return { url: url.toString(), pending: { verifier: `v-${state}` } };
    },
    async complete({ query, pending }) {
      if (query.code !== 'good') throw new DomainError('invalid_request', 'bad code');
      return { secrets: { token: `tok-${pending.verifier ?? ''}` } };
    },
  },
};

describe('signing a connection in through the browser', () => {
  let h: IHarness;
  let storage: MemoryStorage;
  afterEach(() => h?.close());

  async function setup(clock?: TClock) {
    storage = new MemoryStorage();
    h = await startHarness({
      capabilities: [connectionReadBinding()],
      connectionKinds: [signedKind],
      storage,
      ...(clock ? { clock } : {}),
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
    const state = url.searchParams.get('state') ?? '';
    expect(url.toString()).not.toContain(`v-${state}`);
    const back = await callback({ state, code: 'good' }, cookie);
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toContain(`#/projects/${project.id}/connections`);
    expect(back.headers.get('location')).toContain('sign-in=signed-in&connection=svc');
    expect(back.headers.get('set-cookie')).toContain('Max-Age=0');
    const [listed] = await h.client.listConnections(project.id);
    expect(listed).toMatchObject({ signIn: 'signed_in', secretNames: ['token'] });
    const stored = await storage.transaction((tx) => tx.getConnection(project.id, 'svc'));
    expect(JSON.stringify(stored)).not.toContain(`tok-v-${state}`);
    expect(stored?.sealedSecrets).toBeDefined();
  });

  it("reports a run's consent note as more consent and passes it to the next sign-in", async () => {
    const project = await setup();
    const { url, cookie } = await begin(project.id);
    await callback({ state: url.searchParams.get('state') ?? '', code: 'good' }, cookie);
    const ref = { projectId: project.id, runId: 'run-consent-note' };
    await h.host.ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    await h.host.ledger.claim(ref, 'w', 45_000);
    await h.host.ledger.flagConnection(ref, 'w', 'svc', { reason: 'consent', detail: 'more' });
    expect((await h.client.listConnections(project.id))[0]).toMatchObject({
      signIn: 'more_consent',
      attention: { reason: 'consent', detail: 'more' },
    });
    const again = await begin(project.id);
    expect(again.url.searchParams.get('consent')).toBe('more');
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
      expect(back.headers.get('location')).not.toContain('sign-in=signed-in');
    }
    await h.client.putConnection(project.id, 'svc', {
      kind: 'signed',
      config: { endpoint: 'https://moved.example' },
    });
    const changed = await callback({ state, code: 'good' }, cookie);
    expect(changed.headers.get('location')).toContain('sign-in=changed');
    expect((await h.client.listConnections(project.id))[0]?.signIn).toBe('needed');
  });

  it('takes a return within ten minutes of leaving, and none after', async () => {
    let now = new Date('2026-12-10T10:00:00.000Z');
    const project = await setup(() => now);
    const { url, cookie } = await begin(project.id);
    const query = { state: url.searchParams.get('state') ?? '', code: 'good' };
    now = new Date('2026-12-10T10:10:00.001Z');
    const late = await callback(query, cookie);
    expect(late.headers.get('location')).toContain('sign-in=expired');
    expect((await h.client.listConnections(project.id))[0]?.signIn).toBe('needed');
    now = new Date('2026-12-10T10:10:00.000Z');
    const back = await callback(query, cookie);
    expect(back.headers.get('location')).toContain('sign-in=signed-in');
  });

  it('serves the client metadata that names its callback, and refuses connections that do not sign in', async () => {
    const project = await setup();
    const document = (await (
      await fetch(`${h.baseUrl}/v1/connections/client-metadata.json`)
    ).json()) as Record<string, unknown>;
    expect(document).toMatchObject({
      client_id: `${h.baseUrl}/v1/connections/client-metadata.json`,
      redirect_uris: [`${h.baseUrl}/v1/connections/callback`],
      client_name: 'Platform',
    });
    // Behind a proxy that ends TLS, the addresses are the https ones the browser sees.
    const proxied = await fetch(`${h.baseUrl}/v1/projects/${project.id}/connections/svc/sign-in`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${OPERATOR}`,
        'content-type': 'application/json',
        'x-forwarded-proto': 'https',
      },
      body: '{}',
    });
    const { url } = (await proxied.json()) as { url: string };
    expect(new URL(url).searchParams.get('redirect_uri')).toMatch(
      /^https:\/\/127\.0\.0\.1:\d+\/v1\/connections\/callback$/,
    );
    expect(proxied.headers.get('set-cookie')).toContain('; Secure');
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

/**
 * A kind whose service wants a client secret with the code: the gateway may not read the stored one,
 * so the return keeps it, stores the code, and a run finishes the sign-in.
 */
function finishedKind(finishCapability: string): IConnectionKind {
  return {
    ...demoConnectionKind,
    kind: 'confidential',
    signIn: {
      status: (_config, secretNames) =>
        secretNames.includes('code')
          ? 'finishing'
          : secretNames.includes('token')
            ? 'signed_in'
            : 'needed',
      async begin({ state, secretNames }) {
        const url = new URL('https://service.test/authorize');
        url.searchParams.set('state', state);
        url.searchParams.set('confidential', String(secretNames.includes('client_secret')));
        return { url: url.toString(), pending: {} };
      },
      async complete({ name, query, secretNames }) {
        expect(secretNames).toContain('client_secret');
        return {
          secrets: { code: query.code ?? '' },
          keepSecrets: ['client_secret'],
          finish: { capability: finishCapability, request: { name } },
        };
      },
    },
  };
}

describe('finishing a sign-in in a run', () => {
  let h: IHarness;
  afterEach(() => h?.close());

  async function signIn(finishCapability: string) {
    h = await startHarness({
      capabilities: [connectionReadBinding()],
      connectionKinds: [finishedKind(finishCapability)],
    });
    const project = await h.client.createProject('confidential');
    await h.client.putConnection(project.id, 'svc', {
      kind: 'confidential',
      config: { endpoint: 'https://svc.example' },
      secrets: { client_secret: 'cs', token: 'old' },
    });
    const started = await fetch(`${h.baseUrl}/v1/projects/${project.id}/connections/svc/sign-in`, {
      method: 'POST',
      headers: { authorization: `Bearer ${OPERATOR}`, 'content-type': 'application/json' },
      body: '{}',
    });
    const { url } = (await started.json()) as { url: string };
    expect(new URL(url).searchParams.get('confidential')).toBe('true');
    const cookie = (started.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const back = await fetch(
      `${h.baseUrl}/v1/connections/callback?${new URLSearchParams({ state: new URL(url).searchParams.get('state') ?? '', code: 'c0de' })}`,
      { headers: { cookie }, redirect: 'manual' },
    );
    return { project, location: back.headers.get('location') ?? '' };
  }

  it('keeps the named secrets beside the returned ones and submits the run that finishes', async () => {
    const { project, location } = await signIn(CONNECTION_READ);
    expect(location).toContain('sign-in=signed-in');
    expect((await h.client.listConnections(project.id))[0]).toMatchObject({
      signIn: 'finishing',
      secretNames: ['client_secret', 'code'],
    });
    const { runs } = await h.client.listRuns(project.id);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ capability: CONNECTION_READ });
    expect(runs[0]?.id).toMatch(/^connection-sign-in-/);
  });

  it('drops what it stored for a run it could not submit', async () => {
    const { project, location } = await signIn('missing.capability@1');
    expect(location).toContain('sign-in=failed');
    expect((await h.client.listConnections(project.id))[0]).toMatchObject({
      signIn: 'needed',
      secretNames: ['client_secret'],
    });
  });
});

describe.each(STORAGES)('keeping stored secrets beside new ones over %s storage', (_name, make) => {
  it('keeps only the named ones, opened on the data host, and none across a change of kind', async () => {
    const storage = make();
    const secretBox = createSecretBox(TEST_KEYRING);
    const directory = new Directory(storage, undefined, { secretBox });
    const ledger = new Ledger(storage, { secretBox });
    const project = await directory.createProject('p', { maxConcurrentRuns: 5 });
    await directory.putConnection(project.id, 'svc', {
      kind: 'signed',
      config: {},
      secrets: { client_secret: 'cs', token: 'old' },
    });
    await directory.putConnection(project.id, 'svc', {
      kind: 'signed',
      config: {},
      secrets: { code: 'c' },
      keepSecrets: ['client_secret', 'absent'],
    });
    const ref = { projectId: project.id, runId: 'run-keep' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    await ledger.claim(ref, 'w', 45_000);
    expect((await ledger.connection(ref, 'w', 'svc'))?.secrets).toEqual({
      client_secret: 'cs',
      code: 'c',
    });
    await directory.putConnection(project.id, 'svc', {
      kind: 'other',
      config: {},
      secrets: { code: 'd' },
      keepSecrets: ['client_secret'],
    });
    expect((await ledger.connection(ref, 'w', 'svc'))?.secrets).toEqual({ code: 'd' });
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
    // One run renews at a time; saving ends its claim.
    const other = { projectId: project.id, runId: 'run-save-2' };
    await ledger.admit({ ...other, capability: 'c@1', request: {}, requestDigest: 'd2' });
    await ledger.claim(other, 'w', 45_000);
    expect(await ledger.claimConnectionRenewal(other, 'w', 'svc', 30_000)).toBe(true);
    expect(await ledger.claimConnectionRenewal(ref, 'w', 'svc', 30_000)).toBe(false);
    expect(await ledger.claimConnectionRenewal(ref, 'intruder', 'svc', 30_000)).toBe(false);
    const renewing = await ledger.connection(other, 'w', 'svc');
    expect(
      await ledger.saveConnectionSecrets(other, 'w', 'svc', { token: 'next' }, renewing!.updatedAt),
    ).toBe(true);
    expect(await ledger.claimConnectionRenewal(ref, 'w', 'svc', 30_000)).toBe(true);
    // The version it read is gone: a second save from the same read loses.
    expect(
      await ledger.saveConnectionSecrets(ref, 'w', 'svc', { token: 'late' }, read!.updatedAt),
    ).toBe(false);
  });
});

describe.each(STORAGES)('notes runs leave on connections over %s storage', (_name, make) => {
  it('lets only the run holder note a connection, shows the note, and clears it on any write', async () => {
    const storage = make();
    const secretBox = createSecretBox(TEST_KEYRING);
    const directory = new Directory(storage, undefined, { secretBox });
    const ledger = new Ledger(storage, { secretBox });
    const project = await directory.createProject('p', { maxConcurrentRuns: 5 });
    await directory.putConnection(project.id, 'svc', {
      kind: 'signed',
      config: {},
      secrets: { token: 't' },
    });
    const ref = { projectId: project.id, runId: 'run-note' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    await ledger.claim(ref, 'w', 45_000);
    const before = await ledger.connection(ref, 'w', 'svc');
    const note = { reason: 'consent', detail: 'read write' };
    expect(await ledger.flagConnection(ref, 'intruder', 'svc', note)).toBe(false);
    expect(await ledger.flagConnection(ref, 'w', 'svc', note)).toBe(true);
    const [listed] = await directory.listConnections(project.id);
    expect(listed?.attention).toEqual(note);
    // A note is not a new version: a renewal that read before it still saves.
    expect((await ledger.connection(ref, 'w', 'svc'))?.updatedAt).toBe(before?.updatedAt);
    await expect(ledger.flagConnection(ref, 'w', 'svc', { reason: '' })).rejects.toThrow();
    await directory.putConnection(project.id, 'svc', { kind: 'signed', config: { v: 2 } });
    expect((await directory.listConnections(project.id))[0]?.attention).toBeUndefined();
  });
});
