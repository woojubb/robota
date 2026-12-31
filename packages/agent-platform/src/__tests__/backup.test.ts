import { afterEach, describe, expect, it } from 'vitest';

import { MAX_COMMAND_BYTES } from '../adapters/rpc/server.js';
import { MemoryStorage } from '../adapters/storage/memory.js';
import { Backup } from '../application/backup.js';
import { MAX_BACKUP_BYTES } from '../contracts/internal.js';
import { createSecretBox } from '../kernel/secret-box.js';
import type { IBackupView } from '../contracts/index.js';
import { createDataHost, createGatewayHost } from '../hosts/split.js';
import { OPERATOR, TEST_KEYRING, startHarness, type IHarness } from './helpers.js';
import { demoConnectionKind } from './toy.js';

const send = async () => new Response(null, { status: 200 });
const OTHER_KEYRING = `x:${btoa('x'.repeat(32))}`;

describe('directory backup', () => {
  const open: IHarness[] = [];
  afterEach(async () => {
    await Promise.all(open.splice(0).map((harness) => harness.close()));
  });
  const start = async (options: Parameters<typeof startHarness>[0] = {}) => {
    const harness = await startHarness({
      connectionKinds: [demoConnectionKind],
      webhookFetch: send,
      ...options,
    });
    open.push(harness);
    return harness;
  };
  const call = (harness: IHarness, method: string, path: string, body?: unknown) =>
    fetch(`${harness.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${OPERATOR}`,
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  it('restores accounts, projects, keys, connections and webhooks into an empty deployment', async () => {
    const source = await start();
    const account = await source.client.createAccount('owner@example.com', 'owner-password-1');
    const project = await source.client.createProject('kept');
    const { secret } = await source.client.issueKey(project.id, 'backend');
    await source.client.putConnection(project.id, 'svc', {
      kind: 'demo',
      config: { endpoint: 'https://svc.example' },
      secrets: { token: 'svc-secret-token' },
    });
    await source.client.putWebhook(project.id, { url: 'https://receiver.example/hook' });

    const exported = await call(source, 'GET', '/v1/backup');
    expect(exported.status).toBe(200);
    const text = await exported.text();
    // What a gateway carries is opaque: no email, key, secret or digest in the clear.
    const [{ digest }] = await source.host.directory
      .listKeys(project.id)
      .then((keys) => keys.map((key) => ({ digest: key.digest })));
    for (const visible of ['owner@example.com', project.id, 'svc-secret-token', secret, digest])
      expect(text).not.toContain(visible);
    const backup = JSON.parse(text) as IBackupView;
    expect(backup.counts).toEqual({
      accounts: 1,
      projects: 1,
      keys: 1,
      connections: 1,
      webhooks: 1,
    });

    const storage = new MemoryStorage();
    const target = await start({ storage });
    const restored = await call(target, 'POST', '/v1/backup/restore', backup);
    expect(restored.status).toBe(200);
    expect(await restored.json()).toEqual({ counts: backup.counts });

    // The project key, the account's password and the connection are the source's.
    expect(await target.client.withToken(secret).usage()).toMatchObject({ projectId: project.id });
    const session = await target.client
      .withToken('')
      .openSession('owner@example.com', 'owner-password-1');
    expect(session.account?.id).toBe(account.id);
    const [connection] = await storage.transaction((tx) => tx.listConnections(project.id));
    expect(connection).toMatchObject({ name: 'svc', secretNames: ['token'] });
    const webhook = await storage.transaction((tx) => tx.getWebhook(project.id));
    expect(webhook).toMatchObject({ url: 'https://receiver.example/hook', failures: 0 });
  });

  it('leaves out addresses nobody confirmed, so sign-ups cannot make it too large', async () => {
    const source = await start();
    await source.client.createAccount('owner@example.com', 'owner-password-1');
    for (let i = 0; i < 6_000; i += 1)
      await source.host.accounts.enroll(`${'x'.repeat(60)}${i}@example.com`);
    const exported = await call(source, 'GET', '/v1/backup');
    expect(exported.status).toBe(200);
    expect(((await exported.json()) as IBackupView).counts.accounts).toBe(1);
  });

  it('keeps an account disabled and its address banned where it is restored', async () => {
    const source = await start();
    const { id } = await source.client.createAccount('banned@example.com', 'owner-password-1');
    await source.client.disableAccount(id);
    await source.client.disableAccount('gone@example.com');
    const backup = await (await call(source, 'GET', '/v1/backup')).json();
    const target = await start();
    expect((await call(target, 'POST', '/v1/backup/restore', backup)).status).toBe(200);
    expect((await target.client.listAccounts())[0]).toMatchObject({ id, status: 'disabled' });
    await target.host.accounts.enroll('gone@example.com');
    expect(await target.client.listAccounts()).toHaveLength(1);
  });

  it('refuses a deployment that holds records, and a backup another keyring sealed', async () => {
    const source = await start();
    await source.client.createProject('one');
    const backup = await (await call(source, 'GET', '/v1/backup')).json();

    const refusal = await call(source, 'POST', '/v1/backup/restore', backup);
    expect(refusal.status).toBe(400);
    expect((await refusal.json()).error.message).toMatch(/empty deployment/);

    const otherKeyring = await start({ connectionKeys: OTHER_KEYRING });
    const wrongKey = await call(otherKeyring, 'POST', '/v1/backup/restore', backup);
    expect(wrongKey.status).toBe(400);
    expect((await wrongKey.json()).error.message).toMatch(/does not open/);
  });

  it('is an operator route', async () => {
    const source = await start();
    const project = await source.client.createProject('guarded');
    const { secret } = await source.client.issueKey(project.id, 'k');
    const asKey = await fetch(`${source.baseUrl}/v1/backup`, {
      headers: { authorization: `Bearer ${secret}` },
    });
    expect(asKey.status).toBe(403);
  });

  it('travels between split hosts through the gateway as an opaque document', async () => {
    const split = () => {
      const data = createDataHost({
        storage: new MemoryStorage(),
        connectionKeys: TEST_KEYRING,
        gatewayTokens: ['gateway-token-0123456789'],
        executorTokens: ['executor-token-0123456789'],
      });
      const gateway = createGatewayHost({
        data: (body) =>
          data.fetch(
            new Request('http://data.internal/', {
              method: 'POST',
              headers: { authorization: 'Bearer gateway-token-0123456789' },
              body,
            }),
          ),
        dispatcher: { dispatch: async () => undefined },
        capabilities: [],
        operatorTokens: [OPERATOR],
      });
      return (method: string, path: string, body?: unknown) =>
        gateway.fetch(
          new Request(`http://gateway.test${path}`, {
            method,
            headers: { authorization: `Bearer ${OPERATOR}`, 'content-type': 'application/json' },
            ...(body ? { body: JSON.stringify(body) } : {}),
          }),
        );
    };
    const source = split();
    const project = await (await source('POST', '/v1/projects', { name: 'moved' })).json();
    const saved = await source('PUT', `/v1/projects/${project.id}/remote-browser`, { network: 'web' });
    expect(saved.status).toBe(200);
    const backup = (await (await source('GET', '/v1/backup')).json()) as IBackupView;
    expect(backup.counts.projects).toBe(1);

    const target = split();
    expect((await target('POST', '/v1/backup/restore', backup)).status).toBe(200);
    const listed = await (await target('GET', '/v1/projects')).json();
    expect(listed.projects).toEqual([{ ...project, remoteBrowserNetwork: 'web' }]);
  });

  it('refuses to export a directory that a restore could not take', async () => {
    expect(MAX_BACKUP_BYTES + 4096).toBeLessThan(MAX_COMMAND_BYTES);
    const storage = new MemoryStorage();
    await storage.transaction((tx) =>
      tx.putProject({
        id: 'p_large',
        name: 'x'.repeat(MAX_BACKUP_BYTES),
        status: 'active',
        limits: { maxConcurrentRuns: 1, dailyUnitLimit: 1 },
        createdAt: new Date(0).toISOString(),
      }),
    );
    const backup = new Backup(storage, createSecretBox(TEST_KEYRING));
    await expect(backup.export()).rejects.toMatchObject({ code: 'payload_too_large' });
  });
});
