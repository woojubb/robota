/**
 * The authorship side of the port as the product sealers offer it. Only the sealer
 * over the key holder can tag, since only it reaches unlocked keys; the write-only and process-local
 * sealers hold no secret and offer neither tags nor unlock notices. A store subscribes to unlocks to
 * tag what it wrote while locked, and the sealer holds that subscription weakly, so a store nothing
 * else refers to is still collected.
 */
import { Buffer } from 'node:buffer';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { isArtifactLockedError } from '@robota-sdk/agent-core';
import { NodeSessionStore } from '@robota-sdk/agent-session/node';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  KeyHolderArtifactSealer,
  ProcessLocalArtifactSealer,
  WriteOnlyArtifactSealer,
} from '@robota-sdk/agent-local-host';
import { KeyHolder } from '@robota-sdk/agent-local-host';
import { FIXTURE_PASSPHRASE, createMemoryKeyringStore, fixtureKeyring } from './helpers.js';

const context = { kind: 'session-record', id: 'sess_tagged' } as const;
const envelope = Buffer.from('{"schemaVersion":1}');
const passphrase = { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE } as const;

async function holderAndSealer(): Promise<{ holder: KeyHolder; sealer: KeyHolderArtifactSealer }> {
  const holder = new KeyHolder({
    store: createMemoryKeyringStore((await fixtureKeyring()).keyring),
    policy: { idleMs: 0 },
  });
  return { holder, sealer: new KeyHolderArtifactSealer(holder) };
}

/**
 * Stands in for the engine's `WeakRef`, so that a test decides when a target is collected: from then
 * on `deref()` finds nothing. Which targets were held this way, and nothing about when V8 collects
 * them, is what the sealer's code decides.
 */
function controlWeakReferences(): {
  held: object[];
  registrations: { target: object; heldValue: unknown; token: unknown }[];
  referenceTo(target: object): unknown;
  collect(target: object): void;
} {
  const held: object[] = [];
  const references = new Map<object, unknown>();
  const registrations: { target: object; heldValue: unknown; token: unknown }[] = [];
  const collected = new WeakSet<object>();
  vi.stubGlobal(
    'WeakRef',
    class {
      readonly #target: object;
      constructor(target: object) {
        this.#target = target;
        held.push(target);
        references.set(target, this);
      }
      deref(): object | undefined {
        return collected.has(this.#target) ? undefined : this.#target;
      }
    },
  );
  // The registry accepts only real weak targets and unregister tokens, which the stand-in is not.
  vi.stubGlobal(
    'FinalizationRegistry',
    class {
      register(target: object, heldValue: unknown, token?: unknown): void {
        registrations.push({ target, heldValue, token });
      }
      unregister(): void {}
    },
  );
  return {
    held,
    registrations,
    referenceTo: (target) => references.get(target),
    collect: (target) => void collected.add(target),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('KeyHolderArtifactSealer authorship tags', () => {
  it('tag and verify through the holder while unlocked, and say locked otherwise', async () => {
    const { holder, sealer } = await holderAndSealer();
    await holder.unlock(passphrase);
    const tag = sealer.tagAuthorship(envelope, context);

    expect(sealer.verifyAuthorship(envelope, tag, context)).toBe(true);
    expect(sealer.verifyAuthorship(envelope, tag, { ...context, id: 'sess_other' })).toBe(false);
    holder.lock('explicit');
    for (const call of [
      () => sealer.tagAuthorship(envelope, context),
      () => sealer.verifyAuthorship(envelope, tag, context),
    ]) {
      let thrown: unknown;
      try {
        call();
      } catch (error) {
        thrown = error;
      }
      expect(isArtifactLockedError(thrown)).toBe(true);
    }
  });

  it('are not offered by a sealer that holds no secret', async () => {
    const { sealer } = await holderAndSealer();
    for (const keyless of [
      new WriteOnlyArtifactSealer(sealer.writeGrant()),
      new ProcessLocalArtifactSealer(),
    ]) {
      expect('tagAuthorship' in keyless).toBe(false);
      expect('verifyAuthorship' in keyless).toBe(false);
      expect('onUnlock' in keyless).toBe(false);
    }
  });
});

describe('KeyHolderArtifactSealer unlock listeners', () => {
  it('hear each unlock of the holder until they unsubscribe or the sealer is disposed', async () => {
    const { holder, sealer } = await holderAndSealer();
    let first = 0;
    let second = 0;
    const listenFirst = (): void => {
      first += 1;
    };
    const listenSecond = (): void => {
      second += 1;
    };
    const stopFirst = sealer.onUnlock(listenFirst);
    sealer.onUnlock(listenSecond);

    await holder.unlock(passphrase);
    stopFirst();
    holder.lock('explicit');
    await holder.unlock(passphrase);
    sealer.dispose();
    holder.lock('explicit');
    await holder.unlock(passphrase);

    expect([first, second]).toEqual([1, 2]);
  });

  it('hold a listener weakly, so the subscriber is collected while the sealer lives', async () => {
    const weak = controlWeakReferences();
    const { holder, sealer } = await holderAndSealer();
    let heard = 0;
    const listener = (): void => {
      heard += 1;
    };
    sealer.onUnlock(listener);
    // The registry must be handed the weak reference only: a listener it held would never be collected.
    const registration = weak.registrations.find(({ target }) => target === listener);
    expect(weak.referenceTo(listener)).toBeDefined();
    expect(registration?.heldValue).toBe(weak.referenceTo(listener));
    expect(registration?.token).toBe(weak.referenceTo(listener));
    await holder.unlock(passphrase);
    weak.collect(listener);
    holder.lock('explicit');
    await holder.unlock(passphrase);

    // Once collected it is out of reach: the sealer kept no other reference to call.
    expect(weak.held).toContain(listener);
    expect(heard).toBe(1);
  });

  it('do not keep alive a sealing store that nothing else refers to', async () => {
    const weak = controlWeakReferences();
    const { sealer } = await holderAndSealer();
    const subscribe = vi.spyOn(sealer, 'onUnlock');
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sealer-authorship-')));
    try {
      new NodeSessionStore(dir, { sealing: { sealer } });

      // The store's only tie to the sealer is what it subscribes, and each of those is held weakly.
      expect(subscribe).toHaveBeenCalled();
      for (const [listener] of subscribe.mock.calls) expect(weak.held).toContain(listener);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
