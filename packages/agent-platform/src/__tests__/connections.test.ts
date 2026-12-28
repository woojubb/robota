import { afterEach, describe, expect, it } from 'vitest';

import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import { PlatformApiError } from '../client/client.js';
import type { ICapabilityContext } from '../domain/capability.js';
import { DomainError } from '../kernel/errors.js';
import { createSecretBox } from '../kernel/secret-box.js';
import { startHarness, TEST_KEYRING, type IHarness } from './helpers.js';
import { STORAGES } from './storages.js';
import {
  CONNECTION_READ,
  TEXT_ECHO,
  connectionReadBinding,
  demoConnectionKind,
  textEchoBinding,
} from './toy.js';

const demo = {
  kind: 'demo',
  config: { endpoint: 'https://svc.example' },
  secrets: { authorization: 'Bearer s3cret' },
};

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof PlatformApiError || error instanceof DomainError) return error.code;
    throw error;
  }
  return 'ok';
}

describe('project connections through the gateway', () => {
  let h: IHarness;
  afterEach(() => h?.close());

  async function setup() {
    h = await startHarness({
      capabilities: [connectionReadBinding()],
      connectionKinds: [demoConnectionKind],
    });
    const project = await h.client.createProject('connected');
    return { project, client: h.client };
  }

  it('describes the kinds a project can define', async () => {
    const { client } = await setup();
    expect((await client.capabilities()).connectionKinds).toEqual([
      expect.objectContaining({
        kind: 'demo',
        title: 'Demo service',
        fields: [expect.objectContaining({ key: 'endpoint' })],
      }),
    ]);
  });

  it('uses the same private project scope for discovery and admission without sharing settings in the catalogue', async () => {
    const binding = connectionReadBinding();
    const scopes: ICapabilityContext[] = [];
    h = await startHarness({
      capabilities: [
        {
          ...binding,
          capability: {
            ...binding.capability,
            describeAccess(context) {
              scopes.push(context);
              return {
                connected: context.connections.some(
                  (entry) => entry.config?.endpoint === demo.config.endpoint,
                ),
              };
            },
            normalize(raw, context) {
              scopes.push(context);
              return binding.capability.normalize(raw, context);
            },
          },
        },
      ],
      connectionKinds: [demoConnectionKind],
    });
    const { id: ownerId } = await h.host.accounts.create(
      'member@example.com',
      'correct horse battery',
    );
    const owned = await h.host.directory.createProject('owned', {}, ownerId);
    const other = await h.client.createProject('other');
    const ownKey = await h.client.issueKey(owned.id, 'member');
    const runner = h.client.withToken(ownKey.secret);
    const outsider = h.client.withToken((await h.client.issueKey(other.id, 'other')).secret);
    const publicView = await runner.capabilities();
    expect(scopes).toEqual([]);
    const expected = (connected: boolean) => ({
      ...publicView,
      capabilities: [{ ...publicView.capabilities[0], access: { connected } }],
    });
    await h.client.putConnection(owned.id, 'service', demo);
    expect(await runner.projectCapabilities()).toEqual(expected(true));
    await runner.runToCompletion('run-my-service', {
      capability: CONNECTION_READ,
      request: { name: 'service' },
    });
    const scope = {
      projectId: owned.id,
      ownerId,
      connections: [{ name: 'service', kind: demo.kind, config: demo.config }],
    };
    expect(scopes).toEqual([scope, scope]);
    expect(await outsider.projectCapabilities()).toEqual(expected(false));
    await h.client.putConnection(owned.id, 'service', {
      ...demo,
      config: { endpoint: 'https://new.example' },
    });
    expect(await runner.projectCapabilities()).toEqual(expected(false));
    await h.client.deleteConnection(owned.id, 'service');
    expect(await runner.projectCapabilities()).toEqual(expected(false));
    expect(scopes.at(-1)?.connections).toEqual([]);
    expect(await runner.capabilities()).toEqual(publicView);
  });

  it('checks restricted switches against project ownership, even for operator writes', async () => {
    h = await startHarness({
      connectionKinds: [
        {
          kind: 'options',
          describe: () => ({
            title: 'Options',
            description: 'Public configuration only.',
            fields: [
              { key: 'paid', label: 'Paid', type: 'boolean', operatorOnly: true },
              { key: 'read', label: 'Read', type: 'boolean', memberOnly: true },
              { key: 'consent', label: 'Consent', type: 'boolean', memberConsentFor: ['read'] },
            ],
            secrets: { enabled: false, label: '', help: '', example: '' },
          }),
          normalize: (config) => ({ config }),
        },
      ],
    });
    const { id: owner } = await h.host.accounts.create(
      'member@example.com',
      'correct horse battery',
    );
    const owned = await h.host.directory.createProject('member', {}, owner);
    const operated = await h.client.createProject('operated');
    const options = { kind: 'options', config: { paid: true } };
    await expect(h.client.putConnection(owned.id, 'a', options)).rejects.toMatchObject({
      code: 'forbidden',
      status: 403,
      reason: 'project_restricted',
    });
    expect(
      await code(h.client.putConnection(operated.id, 'a', { ...options, secrets: { k: 'x' } })),
    ).toBe('invalid_request');
    for (const key of ['read', 'consent']) {
      const selection = { ...options, config: { [key]: true } };
      await expect(h.client.putConnection(operated.id, 'a', selection)).rejects.toMatchObject({
        code: 'forbidden',
        status: 403,
        reason: 'project_restricted',
      });
      expect(await code(h.client.putConnection(owned.id, 'a', selection))).toBe('ok');
    }
    expect(await code(h.client.putConnection(operated.id, 'a', options))).toBe('ok');
    expect(
      await code(h.client.putConnection(owned.id, 'a', { ...options, config: { paid: false } })),
    ).toBe('ok');
  });

  it('stores a connection and shows its secrets by name only', async () => {
    const { project, client } = await setup();
    const saved = await client.putConnection(project.id, 'svc', demo);
    expect(saved).toMatchObject({
      name: 'svc',
      kind: 'demo',
      config: { endpoint: 'https://svc.example' },
      secretNames: ['authorization'],
    });
    expect(JSON.stringify(saved)).not.toContain('s3cret');
    const listed = await client.listConnections(project.id);
    expect(listed.map((entry) => entry.name)).toEqual(['svc']);
    expect(JSON.stringify(listed)).not.toContain('s3cret');
  });

  it('keeps the secrets when a connection is replaced without them', async () => {
    const { project, client } = await setup();
    await client.putConnection(project.id, 'svc', demo);
    const edited = await client.putConnection(project.id, 'svc', {
      kind: 'demo',
      config: { endpoint: 'https://svc2.example' },
    });
    expect(edited).toMatchObject({
      config: { endpoint: 'https://svc2.example' },
      secretNames: ['authorization'],
    });
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    const run = await runner.runToCompletion('run-conn-keep', {
      capability: CONNECTION_READ,
      request: { name: 'svc' },
    });
    expect(run.result).toEqual({
      kind: 'demo',
      config: { endpoint: 'https://svc2.example' },
      authorization: true,
    });
  });

  it('requires explicit deletion to change kind, preserving the service and its credentials', async () => {
    h = await startHarness({
      capabilities: [connectionReadBinding()],
      connectionKinds: [demoConnectionKind, { ...demoConnectionKind, kind: 'other' }],
      directory: { lockConnectionKinds: true },
    });
    const { id } = await h.client.createProject('isolated');
    const other = { kind: 'other', config: { endpoint: 'https://other.example' } };
    await h.client.putConnection(id, 'desk', demo);
    expect(await code(h.client.putConnection(id, 'desk', other))).toBe('invalid_request');
    expect(await h.client.listConnections(id)).toMatchObject([
      { name: 'desk', kind: demo.kind, config: demo.config, secretNames: ['authorization'] },
    ]);
    await h.client.deleteConnection(id, 'desk');
    expect(await h.client.putConnection(id, 'desk', other)).toMatchObject({
      kind: 'other',
      secretNames: [],
    });
  });

  it('refuses unknown kinds, invalid config and bad names, and deletes', async () => {
    const { project, client } = await setup();
    expect(await code(client.putConnection(project.id, 'svc', { ...demo, kind: 'other' }))).toBe(
      'invalid_request',
    );
    expect(
      await code(
        client.putConnection(project.id, 'svc', { ...demo, config: { endpoint: 'http://x' } }),
      ),
    ).toBe('invalid_request');
    expect(await code(client.putConnection(project.id, 'Bad Name', demo))).toBe('invalid_request');
    await client.putConnection(project.id, 'svc', demo);
    await client.deleteConnection(project.id, 'svc');
    expect(await client.listConnections(project.id)).toEqual([]);
    expect(await code(client.deleteConnection(project.id, 'svc'))).toBe('not_found');
  });

  it('is managed by accounts and operators, not by project keys', async () => {
    const { project, client } = await setup();
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    expect(await code(runner.listConnections(project.id))).not.toBe('ok');
    expect(await code(runner.putConnection(project.id, 'svc', demo))).not.toBe('ok');
  });

  it('refuses a run naming a connection the project lacks, and hands the executor its secrets', async () => {
    const { project, client } = await setup();
    const runner = client.withToken((await client.issueKey(project.id, 'k')).secret);
    expect(
      await code(
        runner.putRun('run-conn-miss', { capability: CONNECTION_READ, request: { name: 'svc' } }),
      ),
    ).toBe('invalid_request');
    await client.putConnection(project.id, 'svc', demo);
    const run = await runner.runToCompletion('run-conn-read', {
      capability: CONNECTION_READ,
      request: { name: 'svc' },
    });
    expect(run.result).toEqual({
      kind: 'demo',
      config: { endpoint: 'https://svc.example' },
      authorization: true,
    });
    expect(JSON.stringify(run)).not.toContain('s3cret');
  });
});

describe('a deployment without a connection keyring', () => {
  let h: IHarness;
  afterEach(() => h?.close());

  it('stores connections without secrets and refuses any secret', async () => {
    h = await startHarness({
      capabilities: [connectionReadBinding()],
      connectionKinds: [demoConnectionKind],
      connectionKeys: null,
    });
    const project = await h.client.createProject('unkeyed');
    expect(await code(h.client.putConnection(project.id, 'svc', demo))).toBe('invalid_request');
    expect(await h.client.putConnection(project.id, 'svc', { ...demo, secrets: {} })).toMatchObject(
      { secretNames: [] },
    );
  });
});

describe.each(STORAGES)('connection rules over %s storage', (_name, make) => {
  it('stores secrets sealed and bound to their connection, opening them for the executor only', async () => {
    const storage = make();
    const secretBox = createSecretBox(TEST_KEYRING);
    const directory = new Directory(storage, undefined, { secretBox });
    const ledger = new Ledger(storage, { secretBox });
    const project = await directory.createProject('p', { maxConcurrentRuns: 5 });
    await directory.putConnection(project.id, 'svc', demo);
    await directory.putConnection(project.id, 'copy', { kind: 'demo', config: {} });
    const stored = await storage.transaction((tx) => tx.getConnection(project.id, 'svc'));
    expect(stored).toMatchObject({ secretNames: ['authorization'] });
    expect(JSON.stringify(stored)).not.toContain('s3cret');
    // A sealed value moved onto another connection does not open there.
    await storage.transaction((tx) =>
      tx.putConnection({ ...stored!, name: 'copy', secretNames: ['authorization'] }),
    );
    const ref = { projectId: project.id, runId: 'run-sealed' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    await ledger.claim(ref, 'w', 45_000);
    expect(await ledger.connection(ref, 'w', 'svc')).toMatchObject({
      secrets: { authorization: 'Bearer s3cret' },
    });
    await expect(ledger.connection(ref, 'w', 'copy')).rejects.toThrow();
    // A host without the keyring cannot open what another sealed.
    await expect(new Ledger(storage).connection(ref, 'w', 'svc')).rejects.toThrow();
  });

  it('lets only the executor holding a running run read its connection', async () => {
    const storage = make();
    const secretBox = createSecretBox(TEST_KEYRING);
    const directory = new Directory(storage, undefined, { maxConnectionsPerProject: 2, secretBox });
    const ledger = new Ledger(storage, { secretBox });
    const project = await directory.createProject('p', { maxConcurrentRuns: 5 });
    await directory.putConnection(project.id, 'svc', {
      kind: 'demo',
      config: {},
      secrets: { token: 't' },
    });
    const ref = { projectId: project.id, runId: 'run-lease-conn' };
    await ledger.admit({ ...ref, capability: 'c@1', request: {}, requestDigest: 'd' });
    expect(await ledger.connection(ref, 'w', 'svc')).toBeUndefined();
    await ledger.claim(ref, 'w', 45_000);
    expect(await ledger.connection(ref, 'intruder', 'svc')).toBeUndefined();
    expect(await ledger.connection(ref, 'w', 'svc')).toMatchObject({
      name: 'svc',
      secrets: { token: 't' },
    });
    expect(await ledger.connection(ref, 'w', 'nope')).toBeUndefined();
    await ledger.settle(ref, 'w', { status: 'succeeded', result: 1 });
    expect(await ledger.connection(ref, 'w', 'svc')).toBeUndefined();
  });

  it('admits one kind when two creations race for the same name', async () => {
    const directory = new Directory(make(), undefined, { lockConnectionKinds: true });
    const { id } = await directory.createProject('race');
    const results = await Promise.all(
      ['first', 'second'].map((kind) =>
        code(directory.putConnection(id, 'shared', { kind, config: {} })),
      ),
    );
    expect(results.toSorted()).toEqual(['invalid_request', 'ok']);
    expect(await directory.listConnections(id)).toMatchObject([
      { name: 'shared', kind: results[0] === 'ok' ? 'first' : 'second' },
    ]);
  });

  it('caps connections per project and orders them by name', async () => {
    const storage = make();
    const directory = new Directory(storage, undefined, { maxConnectionsPerProject: 2 });
    const project = await directory.createProject('p');
    await directory.putConnection(project.id, 'zeta', { kind: 'demo', config: {} });
    await directory.putConnection(project.id, 'alpha', { kind: 'demo', config: {} });
    expect(
      await code(directory.putConnection(project.id, 'gamma', { kind: 'demo', config: {} })),
    ).toBe('invalid_request');
    await directory.putConnection(project.id, 'alpha', { kind: 'demo', config: { v: 2 } });
    expect((await directory.listConnections(project.id)).map((entry) => entry.name)).toEqual([
      'alpha',
      'zeta',
    ]);
    expect(await code(directory.listConnections('p_missing'))).toBe('not_found');
  });
});

describe('what a capability knows of the project that asks', () => {
  it('is its owner, where it has one, whoever submits the run', async () => {
    const seen: ICapabilityContext[] = [];
    const binding = textEchoBinding();
    const capability: typeof binding.capability = {
      ...binding.capability,
      normalize: (raw, context) => {
        seen.push(context);
        return binding.capability.normalize(raw, context);
      },
    };
    const h = await startHarness({
      capabilities: [{ ...binding, capability }],
      connectionKinds: [demoConnectionKind],
    });
    const { id: owner } = await h.host.accounts.create('ada@example.com', 'correct horse battery');
    const owned = await h.host.directory.createProject('owned', {}, owner);
    const operated = await h.host.directory.createProject('operated');
    await h.client.putConnection(owned.id, 'public', demo);
    for (const { id } of [owned, operated]) {
      const run = { capability: TEXT_ECHO, request: { text: 'hi' } };
      await h.client.runInProject(id, `run-owner-${id}`, run);
    }
    expect(seen).toEqual([
      {
        projectId: owned.id,
        ownerId: owner,
        connections: [{ name: 'public', kind: 'demo', config: demo.config }],
      },
      { projectId: operated.id, connections: [] },
    ]);
    await h.close();
  });
});

describe('a rule that is newer than a run', () => {
  it('refuses a new run, and answers the repeated submission of one that was taken before', async () => {
    const binding = textEchoBinding();
    let strict = false;
    const capability: typeof binding.capability = {
      ...binding.capability,
      check: () => {
        if (strict) throw new DomainError('invalid_request', 'text: no longer taken');
      },
    };
    const h = await startHarness({ capabilities: [{ ...binding, capability }] });
    const { id } = await h.client.createProject('kept');
    const submit = (runId: string, text: string) =>
      h.client.runInProject(id, runId, { capability: TEXT_ECHO, request: { text } });
    const taken = await submit('run-before-rule', 'hi');
    strict = true;
    expect(await submit('run-before-rule', 'hi')).toEqual(taken);
    // Another body is judged like a new run, and neither begins.
    expect(await code(submit('run-before-rule', 'other'))).toBe('invalid_request');
    expect(await code(submit('run-after-rule', 'hi'))).toBe('invalid_request');
    expect(await code(h.client.getProjectRun(id, 'run-after-rule'))).toBe('not_found');
    await h.close();
  });
});
