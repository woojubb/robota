import { describe, expect, it } from 'vitest';

import { MemoryStorage } from '../adapters/storage/memory.js';
import { Directory } from '../application/directory.js';
import { Keyring } from '../application/keyring.js';
import { Webhooks } from '../adapters/http/webhooks.js';
import { connectionBinding, webhookBinding } from '../domain/records.js';
import { createSecretBox, type ISecretBox } from '../kernel/secret-box.js';
import { OPERATOR, startHarness } from './helpers.js';

const key = (char: string) => `${char}:${btoa(char.repeat(32))}`;
const OLD = key('a');
const BOTH = `${key('a')},${key('b')}`;

/** A project with one sealed connection and a webhook, all sealed with `a`. */
async function sealedWithOld(storage: MemoryStorage) {
  const box = createSecretBox(OLD);
  const directory = new Directory(storage, undefined, { secretBox: box });
  const webhooks = new Webhooks(storage, { secretBox: box, send: async () => new Response() });
  const project = await directory.createProject('sealed');
  await directory.putConnection(project.id, 'svc', {
    kind: 'demo',
    config: {},
    secrets: { token: 'svc-token' },
  });
  await webhooks.putWebhook(project.id, { url: 'https://receiver.example/hook' });
  const stored = () =>
    storage.transaction(async (tx) => ({
      connection: (await tx.getConnection(project.id, 'svc'))!,
      webhook: (await tx.getWebhook(project.id))!,
    }));
  return { projectId: project.id, directory, stored };
}

describe('keyring reseal', () => {
  it('moves every value to the sealing key, keeping the secrets and the records versions', async () => {
    const storage = new MemoryStorage();
    const { projectId, stored } = await sealedWithOld(storage);
    const before = await stored();
    const keyring = new Keyring(storage, createSecretBox(BOTH));

    expect(await keyring.state()).toEqual({ sealingKey: 'b', byKey: { a: 2 } });
    expect(await keyring.reseal()).toEqual({ sealingKey: 'b', byKey: { b: 2 }, resealed: 2 });

    const after = await stored();
    expect(after.connection.updatedAt).toBe(before.connection.updatedAt);
    expect(after.webhook.updatedAt).toBe(before.webhook.updatedAt);
    // Only the new key is needed now, so `a` can leave the keyring.
    const onlyNew = createSecretBox(key('b'));
    expect(
      await onlyNew.open(after.connection.sealedSecrets!, connectionBinding(projectId, 'svc')),
    ).toEqual({ token: 'svc-token' });
    expect(
      (await onlyNew.open(after.webhook.sealedSecret, webhookBinding(projectId))).secret,
    ).toMatch(/^whsec_/);
    expect(await keyring.reseal()).toEqual({ sealingKey: 'b', byKey: { b: 2 }, resealed: 0 });
  });

  it('never replaces a secret written while it resealed', async () => {
    const storage = new MemoryStorage();
    const { projectId, stored } = await sealedWithOld(storage);
    const both = createSecretBox(BOTH);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reach!: () => void;
    const reached = new Promise<void>((resolve) => (reach = resolve));
    // The reseal opens the connection's value, then a person saves new secrets before it writes.
    const slow: ISecretBox = {
      sealingKey: both.sealingKey,
      mark: (text) => both.mark(text),
      seal: (secrets, binding) => both.seal(secrets, binding),
      open: async (sealed, binding) => {
        const opened = await both.open(sealed, binding);
        if (binding === connectionBinding(projectId, 'svc')) {
          reach();
          await held;
        }
        return opened;
      },
    };
    const resealing = new Keyring(storage, slow).reseal();
    await reached;
    const newer = new Directory(storage, undefined, { secretBox: both });
    await newer.putConnection(projectId, 'svc', {
      kind: 'demo',
      config: {},
      secrets: { token: 'rotated' },
    });
    release();
    const result = await resealing;

    expect(result.resealed).toBe(1);
    const { connection } = await stored();
    expect(await both.open(connection.sealedSecrets!, connectionBinding(projectId, 'svc'))).toEqual(
      { token: 'rotated' },
    );
  });

  it('is an operator route, and says so when the deployment has no keyring', async () => {
    const harness = await startHarness();
    const unkeyed = await startHarness({ connectionKeys: null });
    try {
      const call = (base: string, token: string, method: string, path: string) =>
        fetch(`${base}${path}`, { method, headers: { authorization: `Bearer ${token}` } });
      const project = await harness.client.createProject('routed');
      const { secret } = await harness.client.issueKey(project.id, 'k');

      const state = await call(harness.baseUrl, OPERATOR, 'GET', '/v1/keyring');
      expect(state.status).toBe(200);
      expect(await state.json()).toEqual({ sealingKey: 'k2', byKey: {} });
      expect((await call(harness.baseUrl, OPERATOR, 'POST', '/v1/keyring/reseal')).status).toBe(
        200,
      );
      expect((await call(harness.baseUrl, secret, 'GET', '/v1/keyring')).status).toBe(403);
      expect((await call(unkeyed.baseUrl, OPERATOR, 'GET', '/v1/keyring')).status).toBe(400);
    } finally {
      await harness.close();
      await unkeyed.close();
    }
  });
});
