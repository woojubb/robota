import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountStore } from '../accounts/store.js';
import { RuntimePortError } from '../runtime/port.js';
import type { IAgentRelease } from '../releases.js';
import { addInput as personalInput, cleanTempDirs, makeHost } from './harness.js';
import type { IAddAccountInput } from '../control-plane.js';

function addInput(id: string, extra: Partial<IAddAccountInput> = {}): IAddAccountInput {
  return personalInput(id, { provider: { type: 'openai', model: 'test' }, ...extra });
}

afterEach(cleanTempDirs);

const image = (digit: string): string => 'sha256:' + digit.repeat(64);
const basic = (version: string, imageId = image('a')): IAgentRelease => ({
  id: 'docs@' + version,
  contract: 'basic-v1',
  stateSchema: 'basic-v1',
  imageId,
  recipe: { instructions: 'Release ' + version },
});

describe('isolated release lifecycle', () => {
  it('adopts the exact personal image without touching an active conversation and preserves original ensure calls', async () => {
    const host = await makeHost();
    const account = await host.plane.add(addInput('person'));
    const pin: IAgentRelease = {
      id: 'personal@1',
      contract: 'personal-v1',
      stateSchema: 'personal-v1',
      imageId: account.imageId,
    };
    host.config.releaseCatalog = [
      pin,
      { ...pin, id: 'personal@2', imageId: image('b') },
      basic('1'),
    ];
    host.runtime.writeState('person', 'chats/current', 'conversation');
    const code = await host.plane.accessCode('person');
    const data = await host.plane.add(addInput('docs', { release: 'docs@1' }));
    const oldCalls = host.runtime.calls.length;
    await expect(host.plane.setRelease('person', 'docs@1', null)).rejects.toThrow(
      'personal release',
    );
    const adopted = await host.plane.setRelease('person', 'personal@1', null);
    expect(
      host.runtime.calls
        .slice(oldCalls)
        .filter((call) => call.startsWith('start:') || call.startsWith('stop:')),
    ).toEqual([]);
    expect((await host.plane.setRelease('person', 'personal@1', null)).release).toEqual(
      adopted.release,
    );
    expect((await host.plane.reconcile()).started).toEqual([]);
    expect((await host.plane.health()).healthy).toBe(true);
    expect((await host.plane.ensureAccount(addInput('person'))).release).toEqual(adopted.release);
    await expect(
      host.plane.setRelease('person', 'personal@2', adopted.release!.revision),
    ).rejects.toThrow('Suspend');
    await host.plane.suspend('person');
    const updated = await host.plane.setRelease('person', 'personal@2', adopted.release!.revision);
    expect(updated.state).toBe('suspended');
    const rolledBack = await host.plane.rollbackRelease('person', updated.release!.revision);
    expect(rolledBack.imageId).toBe(account.imageId);
    await host.plane.resume('person');
    expect(await host.plane.accessCode('person')).toBe(code);
    expect(host.runtime.readState('person', 'chats/current')).toBe('conversation');
    expect((await host.plane.show('docs')).release).toEqual(data.release);
    expect((await host.plane.upgrade({ all: true })).skipped).toHaveLength(2);
    const disk = await AccountStore.open(host.dir);
    expect(disk.get('person')?.legacyPersonal).toBe(true);
    expect(
      (JSON.parse(await readFile(join(host.dir, 'accounts.json'), 'utf8')) as { version: number })
        .version,
    ).toBe(5);
  });

  it('enforces project limits, keeps recipe-only upgrades independent and rotates session signing keys on every revision', async () => {
    const host = await makeHost();
    host.config.releaseCatalog = [
      basic('1'),
      basic('2'),
      { ...basic('bad'), stateSchema: 'different' },
    ];
    const create = addInput('a', {
      projectId: 'project',
      projectBinding: 'a'.repeat(64),
      maxProjectAccounts: 1,
      release: 'docs@1',
    });
    const [one, two] = await Promise.all([
      host.plane.ensureAccount(create),
      host.plane.ensureAccount(create),
    ]);
    expect(two.release).toEqual(one.release);
    await expect(host.plane.ensureAccount({ ...create, id: 'b' })).rejects.toThrow('limit');
    await expect(host.plane.ensureAccount({ ...create, projectId: 'other' })).rejects.toThrow(
      'different',
    );
    const revision = one.release!.revision;
    const firstKey = (await host.plane.sessionSigningKey('a', create.projectBinding!)).key;
    await expect(host.plane.setRelease('a', 'docs@bad', revision)).rejects.toThrow('schema');
    await expect(
      host.plane.setRelease('a', 'docs@2', revision, 'user', 'b'.repeat(64)),
    ).rejects.toThrow('No such');
    const [next, replay] = await Promise.all([
      host.plane.setRelease('a', 'docs@2', revision),
      host.plane.setRelease('a', 'docs@2', revision),
    ]);
    expect(replay.release).toEqual(next.release);
    expect(next.imageId).toBe(one.imageId);
    await expect(
      host.plane.sessionSigningKey('a', create.projectBinding!, 'project', revision),
    ).rejects.toThrow('changed');
    expect((await host.plane.sessionSigningKey('a', create.projectBinding!)).key).not.toBe(
      firstKey,
    );
    const last = await host.plane.rollbackRelease('a', next.release!.revision);
    expect(last.release?.id).toBe('docs@1');
    expect((await host.plane.rollbackRelease('a', next.release!.revision)).release).toEqual(
      last.release,
    );
    expect((await host.plane.sessionSigningKey('a', create.projectBinding!)).key).not.toBe(
      firstKey,
    );
    expect(await host.auditText()).not.toContain(firstKey);
    expect((await AccountStore.open(host.dir)).get('a')?.release?.current).toEqual(basic('1'));
    host.config.releaseCatalog[0] = { ...basic('1'), imageId: image('2') };
    await expect(host.plane.add(addInput('b', { release: 'docs@1' }))).rejects.toThrow('immutable');
  });

  it('replays the committed release after the final proxy reload fails', async () => {
    const host = await makeHost();
    host.config.releaseCatalog = [basic('1'), basic('2')];
    const initial = await host.plane.add(addInput('agent', { release: 'docs@1' }));
    const apply = host.proxy.apply.bind(host.proxy);
    vi.spyOn(host.proxy, 'apply')
      .mockImplementationOnce(apply)
      .mockRejectedValueOnce(new Error('Reload unavailable'));
    await expect(
      host.plane.setRelease('agent', 'docs@2', initial.release!.revision),
    ).rejects.toThrow('Reload unavailable');
    expect(host.proxy.siteFor(initial.hostname)?.kind).toBe('unavailable');
    const count = host.runtime.calls.filter((call) => call === 'start:agent').length;
    expect(
      (await host.plane.setRelease('agent', 'docs@2', initial.release!.revision)).release?.id,
    ).toBe('docs@2');
    expect(host.proxy.siteFor(initial.hostname)?.kind).toBe('basic');
    expect(host.runtime.calls.filter((call) => call === 'start:agent')).toHaveLength(count);
  });

  it('confirms the staged key only when supplied, and attests the exact active project instance', async () => {
    const host = await makeHost();
    host.config.releaseCatalog = [basic('1')];
    const binding = 'a'.repeat(64);
    const input = addInput('service', {
      projectId: 'docs',
      projectBinding: binding,
      maxProjectAccounts: 1,
      release: 'docs@1',
      apiKey: 'initial-synthetic-key',
    });
    const created = await host.plane.ensureAccount(input);
    const receipt = created.confirmedCredential!;
    expect(receipt.instanceGeneration).toMatch(/^[a-f0-9]{64}$/);
    expect(receipt.credentialGeneration).toMatch(/^[a-f0-9]{64}$/);
    expect(receipt.credentialGeneration).not.toBe(receipt.instanceGeneration);
    expect((await host.plane.ensureAccount(input)).confirmedCredential).toEqual(receipt);
    expect(
      (await host.plane.ensureAccount({ ...input, apiKey: undefined })).confirmedCredential,
    ).toBeUndefined();
    await expect(
      host.plane.ensureAccount({ ...input, apiKey: 'new-synthetic-key' }),
    ).rejects.toMatchObject({ code: 'conflict' });
    expect((await host.plane.show('service')).confirmedCredential).toBeUndefined();
    const first = await host.plane.projectAttestation('service', binding);
    expect(first).toMatchObject({
      ...receipt,
      projectId: 'docs',
      id: 'service',
      providerRevision: null,
      releaseRevision: created.release!.revision,
      imageId: created.imageId,
      guard: 'verified',
      state: 'ready',
    });
    expect(first.runtimeGeneration).toMatch(/^[a-f0-9]{64}$/);
    expect(await host.plane.projectAttestation('service', binding)).toEqual(first);
    expect(host.runtime.calls).toContain('describe:verify');
    await expect(host.plane.projectAttestation('service', 'b'.repeat(64))).rejects.toMatchObject({
      code: 'not-found',
    });
    await expect(
      host.plane.projectAttestation('service', binding, 'project', randomUUID()),
    ).rejects.toMatchObject({ code: 'conflict' });
    await host.secrets.writeAccountKey('service', 'file-rotated-while-running');
    await expect(host.plane.projectAttestation('service', binding)).rejects.toMatchObject({
      code: 'busy',
    });
    await host.plane.suspend('service');
    await expect(host.plane.projectAttestation('service', binding)).rejects.toMatchObject({
      code: 'busy',
    });
    await host.plane.resume('service');
    const rotated = await host.plane.projectAttestation('service', binding);
    expect(rotated.instanceGeneration).toBe(first.instanceGeneration);
    expect(rotated.credentialGeneration).not.toBe(first.credentialGeneration);
    expect(rotated.runtimeGeneration).not.toBe(first.runtimeGeneration);
    host.runtime.setGuard('unverified');
    await expect(host.plane.projectAttestation('service', binding)).rejects.toMatchObject({
      code: 'guard-unverified',
    });
    host.runtime.setGuard('verified');
    await host.plane.delete('service', 'service');
    await host.plane.ensureAccount(input);
    const replacement = await host.plane.projectAttestation('service', binding);
    expect(replacement.instanceGeneration).not.toBe(first.instanceGeneration);
    expect(replacement.credentialGeneration).not.toBe(first.credentialGeneration);
    expect(JSON.stringify(first)).not.toContain('initial-synthetic-key');
    expect(await host.auditText()).not.toContain('new-synthetic-key');
  });

  it('withholds model and release evidence when a revision or running model differs', async () => {
    const host = await makeHost();
    host.config.releaseCatalog = [basic('1'), basic('2')];
    const id = 'account';
    const binding = 'b'.repeat(64);
    const created = await host.plane.ensureAccount(
      addInput(id, {
        projectId: 'project',
        projectBinding: binding,
        maxProjectAccounts: 1,
        release: 'docs@1',
      }),
    );
    const firstRevision = created.release!.revision;
    const changing = host.plane.setRelease(id, 'docs@2', firstRevision);
    const stale = host.plane.projectAttestation(id, binding, 'project', firstRevision);
    await expect(stale).rejects.toMatchObject({ code: 'conflict' });
    const next = await changing;
    const observed = await host.plane.projectAttestation(
      id,
      binding,
      'project',
      next.release!.revision,
    );
    expect(observed).toMatchObject({
      releaseId: 'docs@2',
      modelId: 'test',
      providerType: 'openai',
    });
    const record = host.store.get(id)!;
    await host.store.put({ ...record, provider: { ...record.provider, model: 'other-model' } });
    await expect(host.plane.projectAttestation(id, binding)).rejects.toMatchObject({
      code: 'busy',
    });
    await host.store.put({ ...record, provider: { type: record.provider.type } });
    await expect(host.plane.projectAttestation(id, binding)).rejects.toMatchObject({
      code: 'busy',
    });
  });

  it.each([
    'model-synthetic-private-key',
    'https://private.example.test/v1',
    'model-https://PRIVATE.example.test/other-path',
  ])('withholds a model ID containing private configuration (%#)', async (model) => {
    const host = await makeHost();
    host.config.releaseCatalog = [basic('1')];
    const binding = 'a'.repeat(64);
    const key = 'synthetic-private-key';
    const provider = {
      type: 'openai',
      model,
      baseUrl: 'https://private.example.test/v1',
    };
    const account = await host.plane.ensureAccount(
      addInput('secret-model', {
        projectId: 'project',
        projectBinding: binding,
        release: 'docs@1',
        maxProjectAccounts: 1,
        provider,
        apiKey: key,
      }),
    );
    expect(account.release?.id).toBe('docs@1');
    await expect(host.plane.projectAttestation(account.id, binding)).rejects.toMatchObject({
      code: 'busy',
      message: 'The runtime identifiers cannot be attested',
    });
    expect(await host.auditText()).not.toContain(key);
  });

  it('keeps credential checks scoped to the observed account', async () => {
    const host = await makeHost();
    host.config.releaseCatalog = [basic('1')];
    await host.plane.ensureAccount(addInput('other', { apiKey: 'public-model-name' }));
    const binding = 'a'.repeat(64);
    await host.plane.ensureAccount(
      addInput('docs', {
        projectId: 'project',
        projectBinding: binding,
        release: 'docs@1',
        maxProjectAccounts: 1,
        provider: { type: 'openai', model: 'public-model-name' },
        apiKey: 'docs-private-key',
      }),
    );
    expect((await host.plane.projectAttestation('docs', binding)).modelId).toBe(
      'public-model-name',
    );
  });

  it('refuses a backup from another workload before touching the destination and restores compatible releases', async () => {
    const host = await makeHost();
    host.config.releaseCatalog = [basic('1'), basic('2')];
    const first = await host.plane.add(addInput('agent', { release: 'docs@1' }));
    await host.plane.add(addInput('person'));
    host.runtime.writeState('agent', 'turn', 'saved');
    const snapshot = await host.plane.backup('agent');
    expect(snapshot.manifest.format).toBe(2);
    const staged = await host.plane.stageUpload(snapshot.stream());
    try {
      await expect(
        host.plane.restore('person', staged, { fromOtherAccount: true }),
      ).rejects.toThrow('workload');
      await host.plane.add(addInput('second', { release: 'docs@1' }));
      await expect(
        host.plane.restore('second', staged, { fromOtherAccount: true }),
      ).rejects.toThrow('original instance');
      await host.plane.setRelease('agent', 'docs@2', first.release!.revision);
      host.runtime.writeState('agent', 'turn', 'later');
      await host.plane.restore('agent', staged, { fromOtherAccount: false });
      expect(host.runtime.readState('agent', 'turn')).toBe('saved');
      await host.plane.delete('agent', 'agent');
      await host.plane.add(addInput('agent', { release: 'docs@1' }));
      await expect(
        host.plane.restore('agent', staged, { fromOtherAccount: false }),
      ).rejects.toThrow('original instance');
    } finally {
      await staged.remove();
      await snapshot.release();
    }
  });

  it('keeps busy work and other instances live and restores an uncommitted candidate on restart', async () => {
    const host = await makeHost();
    host.config.releaseCatalog = [basic('1'), basic('2', image('b'))];
    const old = await host.plane.add(addInput('agent', { release: 'docs@1' }));
    const other = await host.plane.add(addInput('person'));
    host.runtime.writeState('agent', 'session', 'turn');
    vi.spyOn(host.runtime, 'releaseFence').mockRejectedValueOnce(
      new RuntimePortError('busy', 'Busy'),
    );
    const stopCount = host.runtime.calls.filter((c) => c === 'stop:agent').length;
    await expect(host.plane.setRelease('agent', 'docs@2', old.release!.revision)).rejects.toThrow(
      'Busy',
    );
    expect(host.runtime.calls.filter((c) => c === 'stop:agent')).toHaveLength(stopCount);
    host.runtime.failNext('start');
    await expect(host.plane.setRelease('agent', 'docs@2', old.release!.revision)).rejects.toThrow(
      'injected start',
    );
    expect((await host.plane.show('agent')).release).toEqual(old.release);
    expect(host.runtime.calls).toContain('releaseImage:' + image('b'));
    const record = host.store.get('agent')!;
    await host.store.put({ ...record, releaseDrain: randomUUID(), releaseStopping: true });
    const reopened = await makeHost({ dir: host.dir, runtime: host.runtime });
    await reopened.plane.recover();
    expect(reopened.store.get('agent')?.releaseDrain).toBeUndefined();
    expect(host.runtime.readState('agent', 'session')).toBe('turn');
    expect((await reopened.plane.show('person')).imageId).toBe(other.imageId);
    expect(host.runtime.calls.filter((c) => c === 'stop:person')).toHaveLength(0);
  });
});
