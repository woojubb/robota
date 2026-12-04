import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  creationAccountId,
  creationBinding,
  type ICreationIntent,
} from '../accounts/creation-operation.js';
import type { IAddAccountInput } from '../control-plane.js';
import { HostError } from '../errors.js';
import * as files from '../fs-util.js';
import { unitSpecOf } from '../unit-spec.js';
import { addInput, cleanTempDirs, makeHost, type IHost } from './harness.js';

afterEach(cleanTempDirs);

function fixture(key = randomBytes(32).toString('hex'), extra: Partial<ICreationIntent> = {}) {
  const intent: ICreationIntent = {
    projectId: 'catalog',
    space: 'docs',
    slot: 'primary',
    operationId: randomUUID(),
    ownerGeneration: randomUUID(),
    credentialVersion: randomUUID(),
    slotGeneration: 1,
    release: 'guide@1',
    keyProof: '',
    ...extra,
  };
  const {
    projectId,
    space,
    slot,
    operationId,
    ownerGeneration,
    credentialVersion,
    slotGeneration,
    release,
  } = intent;
  intent.keyProof = createHmac('sha256', key)
    .update(
      JSON.stringify([
        'robota-create-key-v1',
        projectId,
        space,
        slot,
        operationId,
        slotGeneration,
        ownerGeneration,
        credentialVersion,
        release,
      ]),
    )
    .digest('hex');
  const binding = creationBinding(intent);
  const id = creationAccountId(binding);
  const input: Omit<IAddAccountInput, 'apiKey'> = {
    id,
    provider: { type: 'openai', model: 'sample' },
    keySource: 'account',
    projectId,
    projectBinding: binding,
    release,
    maxProjectAccounts: 2,
  };
  return { intent, binding, id, input, key };
}

async function setup(enroll = true): Promise<IHost> {
  const h = await makeHost();
  h.config.releaseCatalog = [
    {
      id: 'guide@1',
      imageId: 'sha256:' + 'a'.repeat(64),
      stateSchema: 'basic-v1',
      contract: 'basic-v1',
      recipe: {},
    },
  ];
  if (enroll) await h.plane.protectCreationProjects(['catalog']);
  return h;
}

describe('durable project instance creation', () => {
  it('commits one account and key generation, retaining the receipt across restart, release removal and explicit deletion', async () => {
    const h = await setup();
    const { intent, id, key, binding, input } = fixture();
    const read = vi.fn().mockResolvedValue(key);
    expect((await h.plane.prepareCreation(intent)).status).toBe('prepared');
    await expect(
      h.plane.executeCreation(intent, input, async () => 'wrong'.repeat(10)),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(h.store.get(id)).toBeUndefined();
    const [first, second] = await Promise.all([
      h.plane.executeCreation(intent, input, read),
      h.plane.executeCreation(intent, input, read),
    ]);
    expect(first.status).toBe('committed');
    expect(second).toEqual(first);
    expect(read).toHaveBeenCalledTimes(1);
    expect(await h.plane.projectAttestation(id, binding)).toMatchObject({
      instanceGeneration: first.instanceGeneration,
      credentialGeneration: first.credentialGeneration,
    });
    h.runtime.writeState(id, 'session', 'original');
    const reopened = await makeHost({ dir: h.dir, runtime: h.runtime });
    await reopened.plane.recover();
    expect(reopened.runtime.readState(id, 'session')).toBe('original');
    expect(await reopened.plane.cancelCreation(intent)).toEqual(first);
    await expect(
      reopened.plane.getCreationOperation(intent.projectId, intent.operationId, 'b'.repeat(64)),
    ).rejects.toMatchObject({ code: 'not-found' });
    await reopened.plane.delete(id, id);
    expect(await reopened.plane.executeCreation(intent, input, read)).toEqual(first);
    expect(reopened.store.get(id)).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    expect(
      await reopened.plane.prepareCreation(intent, undefined, async () => {
        throw Error('unexpected');
      }),
    ).toEqual(first);
    expect(await reopened.auditText()).not.toContain(key);
    expect(await readFile(join(h.dir, 'accounts.json'), 'utf8')).not.toContain(key);
  });

  it('cancels before prepare, fences late legacy creation at the shared lock, and requires the next epoch', async () => {
    const h = await setup();
    const { intent, id, key, binding, input } = fixture();
    const read = vi.fn().mockResolvedValue(key);
    const [cancelled, late] = await Promise.all([
      h.plane.cancelCreation(intent),
      h.plane.prepareCreation(intent),
    ]);
    expect(cancelled.status).toBe('cancelled');
    expect(late).toEqual(cancelled);
    expect(await h.plane.executeCreation(intent, input, read)).toEqual(cancelled);
    expect(read).not.toHaveBeenCalled();
    await expect(h.plane.ensureAccount({ ...input, apiKey: key })).rejects.toMatchObject({
      code: 'conflict',
    });
    await expect(h.plane.add(addInput(id))).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      h.plane.cancelCreation({ ...intent, ownerGeneration: randomUUID() }),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      h.plane.prepareCreation(fixture(undefined, { operationId: randomUUID() }).intent),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(await h.plane.advanceCreationSlot(intent.projectId, binding, 1)).toBe(2);
    const newer = fixture(undefined, { slotGeneration: 2 });
    await h.plane.prepareCreation(newer.intent);
    expect(await h.plane.executeCreation(intent, input, read)).toEqual(cancelled);
    expect(
      (await h.plane.executeCreation(newer.intent, newer.input, async () => newer.key)).status,
    ).toBe('committed');
  });

  it('records cancellation while the runtime is unreachable and ignores late execute without reading any key', async () => {
    const h = await setup();
    const a = fixture();
    const b = fixture(undefined, { slot: 'second' });
    await h.plane.prepareCreation(a.intent);
    const inspect = vi.spyOn(h.runtime, 'inspect').mockRejectedValue(new Error('Runtime offline'));
    const stage = vi.fn().mockRejectedValue(new Error('Stage offline'));
    for (const { intent, input } of [a, b]) {
      const terminal = await h.plane.cancelCreation(intent);
      expect(terminal.status).toBe('cancelled');
      expect(await h.plane.prepareCreation(intent)).toEqual(terminal);
      expect(await h.plane.executeCreation(intent, input, stage)).toEqual(terminal);
    }
    expect(inspect).not.toHaveBeenCalled();
    expect(stage).not.toHaveBeenCalled();
    expect(h.runtime.calls.some((call) => call.startsWith('provision:'))).toBe(false);
  });

  it('grandfathers stored accounts and refuses orphaned runtime or private files without adopting or deleting them', async () => {
    const h = await setup(false);
    const { intent, id, input, key, binding } = fixture();
    await expect(h.plane.cancelCreation(intent)).rejects.toMatchObject({ code: 'not-found' });
    await h.plane.ensureAccount({ ...input, apiKey: key });
    h.runtime.writeState(id, 'chat', 'keep');
    await h.plane.protectCreationProjects([intent.projectId]);
    const check = vi.fn().mockRejectedValue(new Error('no new creation'));
    expect((await h.plane.ensureAccount({ ...input, apiKey: key }, undefined, check)).id).toBe(id);
    expect(check).not.toHaveBeenCalled();
    await expect(h.plane.prepareCreation(intent)).rejects.toMatchObject({ code: 'conflict' });
    await expect(h.plane.cancelCreation(intent)).rejects.toMatchObject({ code: 'conflict' });
    const stored = h.store.get(id)!;
    await h.store.remove(id);
    await h.secrets.removeAccountKeys(id);
    await expect(h.plane.prepareCreation(intent)).rejects.toMatchObject({ code: 'conflict' });
    expect(h.runtime.readState(id, 'chat')).toBe('keep');
    await h.plane.recover();
    expect(h.runtime.readState(id, 'chat')).toBe('keep');
    await h.runtime.destroy(id);
    await h.secrets.createAgentToken(id);
    const orphanRevision = randomUUID();
    await h.secrets.writeAccountKey(id, 'unclaimed-synthetic-secret', orphanRevision);
    await h.plane.recover();
    expect(await h.secrets.readAccountKey(id, orphanRevision)).toBe('unclaimed-synthetic-secret');
    const before = await h.secrets.agentToken(id, stored.release!.revision);
    await expect(h.plane.prepareCreation(intent)).rejects.toMatchObject({ code: 'conflict' });
    await expect(h.plane.advanceCreationSlot(intent.projectId, binding, 1)).rejects.toMatchObject({
      code: 'conflict',
    });
    expect(await h.secrets.agentToken(id, stored.release!.revision)).toBe(before);
  });

  it('keeps an unanswered external dispatch quarantined across restart even when runtime resources appear later', async () => {
    const h = await setup();
    const { intent, id, input, key, binding } = fixture();
    await h.plane.prepareCreation(intent);
    vi.spyOn(h.runtime, 'provision').mockRejectedValueOnce(new Error('Uncertain transport'));
    const uncertain = await h.plane.executeCreation(intent, input, async () => key);
    expect(uncertain).toMatchObject({ status: 'recovery_required', runtimeDispatched: true });
    expect(h.store.get(id)?.state).toBe('provisioning');
    const reopened = await makeHost({ dir: h.dir, runtime: h.runtime });
    await reopened.plane.recover();
    const owned = reopened.store.get(id)!;
    await h.runtime.provision(unitSpecOf(owned, h.config, h.store.installId));
    h.runtime.writeState(id, 'chat', 'late resource');
    await reopened.plane.recover();
    await reopened.plane.reconcile();
    await expect(reopened.plane.delete(id, id)).rejects.toMatchObject({ code: 'busy' });
    await expect(
      reopened.plane.advanceCreationSlot(intent.projectId, binding, 1),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect(await reopened.plane.cancelCreation(intent)).toEqual(uncertain);
    const read = vi.fn();
    expect(await reopened.plane.executeCreation(intent, input, read)).toEqual(uncertain);
    expect(read).not.toHaveBeenCalled();
    expect(h.runtime.readState(id, 'chat')).toBe('late resource');
  });

  it('finishes an interrupted prepare-to-dispatch transition without deleting external resources', async () => {
    const h = await setup();
    const { intent, id, input, key } = fixture();
    await h.plane.prepareCreation(intent);
    const put = h.store.putCreationOperation.bind(h.store);
    vi.spyOn(h.store, 'putCreationOperation').mockImplementation(async (op, account) => {
      if (op.runtimeDispatched || op.status === 'failed') throw Error('Stopped');
      return put(op, account);
    });
    await expect(h.plane.executeCreation(intent, input, async () => key)).rejects.toThrow();
    expect(h.store.getCreationOperation(intent.projectId, intent.operationId)?.status).toBe(
      'executing',
    );
    const restarted = await makeHost({ dir: h.dir, runtime: h.runtime });
    await restarted.plane.recover();
    const result = await restarted.plane.cancelCreation(intent);
    expect(result.status).toBe('failed');
    expect(restarted.store.get(id)).toBeUndefined();
    expect(h.runtime.calls).not.toContain('destroy:' + id);
    expect(h.runtime.calls).not.toContain('provision:' + id);
    expect(await restarted.plane.prepareCreation(intent)).toEqual(result);
  });

  it('recovers a lost commit response without erasing its active account or sending a second creation', async () => {
    const h = await setup();
    await h.plane.add(addInput('existing'));
    const { intent, id, input, key } = fixture();
    await h.plane.prepareCreation(intent);
    const put = h.store.putCreationOperation.bind(h.store);
    vi.spyOn(h.store, 'putCreationOperation').mockImplementation(async (op, account) => {
      await put(op, account);
      if (op.status === 'committed') throw Error('Commit reply lost');
    });
    const receipt = await h.plane.executeCreation(intent, input, async () => key);
    expect(receipt.status).toBe('committed');
    await h.plane.reconcile();
    expect(h.proxy.siteFor(h.store.get(id)!.hostname)?.kind).toBe('basic');
    h.runtime.writeState(id, 'chat', 'persist');
    const restarted = await makeHost({ dir: h.dir, runtime: h.runtime });
    await restarted.plane.recover();
    expect(
      await restarted.plane.executeCreation(intent, input, async () => {
        throw Error('unexpected stage access');
      }),
    ).toEqual(receipt);
    expect(restarted.runtime.readState(id, 'chat')).toBe('persist');
    expect(restarted.store.get(id)?.state).toBe('active');
    expect(h.runtime.calls.filter((call) => call === 'provision:' + id)).toHaveLength(1);
  });

  it('keeps guard failures ahead of dispatch and refuses to start a unit with a substituted stored key', async () => {
    const h = await setup();
    const { intent, id, input, key } = fixture();
    await h.plane.prepareCreation(intent);
    h.runtime.setGuard('unverified');
    await expect(h.plane.executeCreation(intent, input, async () => key)).rejects.toMatchObject({
      code: 'guard-unverified',
    });
    expect(h.store.get(id)).toBeUndefined();
    expect(h.runtime.calls).not.toContain('provision:' + id);
    h.runtime.setGuard('verified');
    const resolve = h.secrets.resolve.bind(h.secrets);
    vi.spyOn(h.secrets, 'resolve').mockImplementation(async (record) => ({
      ...(await resolve(record)),
      modelApiKey: 'unrelated-private-provider-key',
    }));
    expect((await h.plane.executeCreation(intent, input, async () => key)).status).toBe(
      'recovery_required',
    );
    expect(h.runtime.calls).not.toContain('start:' + id);
    expect(await h.auditText()).not.toContain('unrelated-private-provider-key');
  });

  it('requires a successful secret directory sync before acknowledging a committed account', async () => {
    const h = await setup();
    const { intent, id, input, key } = fixture();
    await h.plane.prepareCreation(intent);
    const sync = files.syncDirectory;
    let syncedAfterBothRenames = false;
    const check = vi.spyOn(files, 'syncDirectory').mockImplementation(async (dir, strict) => {
      if (dir === join(h.dir, 'secrets') && strict) {
        expect(await h.secrets.readAccountKey(id)).toBe(key);
        expect(await h.secrets.agentToken(id, h.store.get(id)!.release!.revision)).toMatch(
          /^[a-f0-9]{64}$/,
        );
        syncedAfterBothRenames = true;
        throw new Error('Simulated directory fsync error');
      }
      return sync(dir, strict);
    });
    try {
      const uncertain = await h.plane.executeCreation(intent, input, async () => key);
      expect(syncedAfterBothRenames).toBe(true);
      expect(uncertain.status).toBe('recovery_required');
      expect(h.runtime.calls).not.toContain('start:' + id);
      const reopened = await makeHost({ dir: h.dir, runtime: h.runtime });
      await reopened.plane.recover();
      expect(await reopened.plane.cancelCreation(intent)).toEqual(uncertain);
      expect(reopened.store.get(id)?.state).toBe('provisioning');
      expect(h.runtime.calls).not.toContain('destroy:' + id);
    } finally {
      check.mockRestore();
    }
  });

  it('rechecks the caller inside the shared queue for mutations, slot queries and historical receipts', async () => {
    const h = await setup();
    const { intent, input, binding } = fixture();
    await h.plane.cancelCreation(intent);
    let revoked = false;
    const authenticate = vi.fn(async () => {
      if (revoked) throw new HostError('refused', 'Project credential revoked');
    });
    const stage = vi.fn();
    const freshPolicy = vi.fn();
    const queued = [
      h.plane.protectCreationProjects(['new-project'], undefined, authenticate),
      h.plane.prepareCreation(intent, undefined, freshPolicy, authenticate),
      h.plane.executeCreation(intent, input, stage, undefined, authenticate),
      h.plane.cancelCreation(intent, undefined, authenticate),
      h.plane.getCreationOperation(
        intent.projectId,
        intent.operationId,
        binding,
        undefined,
        authenticate,
      ),
      h.plane.getCreationSlotGeneration(intent.projectId, binding, undefined, authenticate),
      h.plane.advanceCreationSlot(
        intent.projectId,
        binding,
        intent.slotGeneration,
        undefined,
        authenticate,
      ),
    ];
    revoked = true;
    const results = await Promise.allSettled(queued);
    expect(results).toHaveLength(7);
    for (const result of results)
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'refused' } });
    expect(authenticate).toHaveBeenCalledTimes(results.length);
    expect(stage).not.toHaveBeenCalled();
    expect(freshPolicy).not.toHaveBeenCalled();
    expect(h.store.isCreationProjectProtected('new-project')).toBe(false);
    expect(await h.plane.getCreationSlotGeneration(intent.projectId, binding)).toBe(1);
  });

  it('reauthorizes a queued legacy create before its first state change', async () => {
    const h = await setup(false);
    const { input, key, id } = fixture();
    let strict = false;
    const queued = h.plane.ensureAccount({ ...input, apiKey: key }, undefined, async () => {
      if (strict) throw new HostError('conflict', 'Project requires a creation operation');
    });
    strict = true;
    await expect(queued).rejects.toMatchObject({ code: 'conflict' });
    expect(h.store.get(id)).toBeUndefined();
    expect(h.runtime.calls).not.toContain('provision:' + id);
  });
});
