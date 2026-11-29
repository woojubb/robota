/**
 * A terminal that stays open to debugger attach by the developer's opt-out is not asked for a
 * passphrase either: the refusal comes before the prompt, so nothing is typed into a process that
 * will not open the keys, and the person is told which variable to unset.
 */
import { KeyHolder } from '@robota-sdk/agent-local-host';
import {
  FIXTURE_PASSPHRASE,
  createMemoryKeyringStore,
  fixtureKeyring,
} from '@robota-sdk/agent-local-host/testing';
import { describe, expect, it, vi } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { scriptedSecureTerminal } from '../../secure/__tests__/helpers.js';
import {
  DEBUGGER_ATTACH_OPT_OUT_ENV,
  denyDebuggerAttachForReadKeys,
  readKeysRefusal,
  resetDebuggerAttachStateForTests,
} from '../../secure/debugger-attach.js';
import { createProcessKeyCustody } from '../key-custody.js';

async function custodyWith(readKeysRefusal: () => string | undefined) {
  const { keyring } = await fixtureKeyring();
  const store = createMemoryKeyringStore(keyring);
  const holder = new KeyHolder({ store, policy: { idleMs: 0 } });
  const typist = scriptedSecureTerminal({ passphrase: FIXTURE_PASSPHRASE });
  const openTerminal = vi.fn(() => typist.session);
  const custody = createProcessKeyCustody({
    holder,
    keyringStore: store,
    productRuntime: createTestProductRuntime(),
    openTerminal,
    inspectorOpen: () => false,
    readKeysRefusal,
  });
  return { holder, custody, openTerminal, person: typist };
}

describe('the unlock gate in a process that stays open to debugger attach', () => {
  it('says the opt-out under the name the product accepts', async () => {
    denyDebuggerAttachForReadKeys({
      platform: 'darwin',
      environment: { [DEBUGGER_ATTACH_OPT_OUT_ENV]: '1' },
      envPrefix: 'ROBOTA_',
    });
    try {
      const refused = await custodyWith(readKeysRefusal);
      const result = await refused.custody.commands.unlock();
      expect(result.notices[0]).toContain('ROBOTA_ALLOW_DEBUGGER_ATTACH');
      expect(result.notices[0]).not.toContain('PRODUCT_ALLOW');
    } finally {
      resetDebuggerAttachStateForTests();
    }
  });

  it('asks for no passphrase and keeps the keys locked, naming the variable', async () => {
    const { holder, custody, openTerminal, person } = await custodyWith(
      () => 'PRODUCT_ALLOW_DEBUGGER_ATTACH keeps this process open to debugger attach',
    );

    const result = await custody.commands.unlock();

    expect(result.outcome).toBe('unavailable');
    expect(result.notices).toEqual([
      'The keys stay locked: PRODUCT_ALLOW_DEBUGGER_ATTACH keeps this process open to debugger attach.',
    ]);
    expect(openTerminal).not.toHaveBeenCalled();
    expect(person.prompts()).toEqual([]);
    expect(holder.isUnlocked).toBe(false);
  });

  it('asks as usual when nothing refuses', async () => {
    const { holder, custody, person } = await custodyWith(() => undefined);

    await expect(custody.commands.unlock()).resolves.toMatchObject({ outcome: 'unlocked' });

    expect(person.prompts()).toEqual(['Passphrase: ']);
    expect(holder.isUnlocked).toBe(true);
  });
});
