/**
 * The macOS refusal of debugger attach for the secure processes that can hold read keys, and the
 * developer opt-out that trades it for refusing read keys. The kernel's side (an `lldb` attach is
 * refused) cannot be seen through a fake; `debugger-attach-kernel.test.ts` checks it on a real
 * process.
 */
import { KeyHolder } from '@robota-sdk/agent-local-host';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEBUGGER_ATTACH_OPT_OUT_ENV,
  ReadKeysRefusedWhileDebuggableError,
  debuggerAttachState,
  denyDebuggerAttachForReadKeys,
  isDebuggerAttachOptOut,
  readKeysRefusal,
  refuseReadKeysWhileDebuggable,
  resetDebuggerAttachStateForTests,
} from '../debugger-attach.js';

import type { IProcessHardeningKoffi } from '../../process-hardening.js';

function fakeKoffi(ptraceResult = 0): {
  koffi: IProcessHardeningKoffi;
  load: ReturnType<typeof vi.fn>;
  ptrace: ReturnType<typeof vi.fn>;
} {
  const ptrace = vi.fn((..._args: number[]) => ptraceResult);
  const load = vi.fn((_path: string) => ({ func: (_declaration: string) => ptrace }));
  return { koffi: { load }, load, ptrace };
}

afterEach(() => resetDebuggerAttachStateForTests());

describe('denyDebuggerAttachForReadKeys', () => {
  it('asks libSystem for PT_DENY_ATTACH on darwin and records `denied`', () => {
    const { koffi, load, ptrace } = fakeKoffi();

    const outcome = denyDebuggerAttachForReadKeys({
      platform: 'darwin',
      koffi,
      environment: {},
      envPrefix: 'ROBOTA_',
    });

    expect(outcome).toBe('denied');
    expect(debuggerAttachState()).toBe('denied');
    expect(load).toHaveBeenCalledWith('libSystem.B.dylib');
    expect(ptrace).toHaveBeenCalledTimes(1);
    expect(ptrace).toHaveBeenCalledWith(31, 0, 0, 0);
    expect(readKeysRefusal()).toBeUndefined();
  });

  it.each(['linux', 'win32', 'freebsd'] as const)('does nothing on %s', (platform) => {
    const { koffi, load, ptrace } = fakeKoffi();

    const outcome = denyDebuggerAttachForReadKeys({
      platform,
      koffi,
      environment: { [DEBUGGER_ATTACH_OPT_OUT_ENV]: '1' },
      envPrefix: 'ROBOTA_',
    });

    expect(outcome).toBe('not-applicable');
    expect(load).not.toHaveBeenCalled();
    expect(ptrace).not.toHaveBeenCalled();
    expect(readKeysRefusal()).toBeUndefined();
  });

  it.each(['1', 'true', ' TRUE '])('skips the call under the opt-out %j', (value) => {
    const { koffi, load, ptrace } = fakeKoffi();

    const outcome = denyDebuggerAttachForReadKeys({
      platform: 'darwin',
      koffi,
      environment: { [DEBUGGER_ATTACH_OPT_OUT_ENV]: value },
      envPrefix: 'ROBOTA_',
    });

    expect(outcome).toBe('opted-out');
    expect(load).not.toHaveBeenCalled();
    expect(ptrace).not.toHaveBeenCalled();
    // The user is told the name the product accepts, not the canonical one.
    expect(readKeysRefusal()).toContain('ROBOTA_ALLOW_DEBUGGER_ATTACH');
    expect(readKeysRefusal()).not.toContain(DEBUGGER_ATTACH_OPT_OUT_ENV);
  });

  it.each(['', '0', 'false', 'yes'])('does not read %j as the opt-out', (value) => {
    expect(isDebuggerAttachOptOut({ [DEBUGGER_ATTACH_OPT_OUT_ENV]: value })).toBe(false);
    expect(isDebuggerAttachOptOut({})).toBe(false);
  });

  it('records `unavailable` when the call fails, and keeps unlocking allowed', () => {
    const refused = fakeKoffi(-1);
    const missing: IProcessHardeningKoffi = {
      load: () => {
        throw new Error('libSystem.B.dylib: cannot be loaded');
      },
    };

    for (const koffi of [refused.koffi, missing]) {
      expect(
        denyDebuggerAttachForReadKeys({
          platform: 'darwin',
          koffi,
          environment: {},
          envPrefix: 'ROBOTA_',
        }),
      ).toBe('unavailable');
      expect(debuggerAttachState()).toBe('unavailable');
      expect(readKeysRefusal()).toBeUndefined();
    }
  });
});

/** A holder whose store has no keyring: an allowed unlock fails with `missing`, a refused one never gets there. */
function holderWithoutKeyring(): KeyHolder {
  return new KeyHolder({
    store: {
      path: '/nowhere/keyring.json',
      load: () => ({ status: 'missing' }),
    } as never,
  });
}

describe('refuseReadKeysWhileDebuggable', () => {
  const credential = { type: 'passphrase', passphrase: 'x' } as const;

  it('refuses both ways of taking read keys under the opt-out, naming the variable', async () => {
    const holder = holderWithoutKeyring();
    refuseReadKeysWhileDebuggable(holder);
    denyDebuggerAttachForReadKeys({
      platform: 'darwin',
      koffi: fakeKoffi().koffi,
      environment: { [DEBUGGER_ATTACH_OPT_OUT_ENV]: '1' },
      envPrefix: 'ROBOTA_',
    });

    await expect(holder.unlock(credential)).rejects.toThrow(ReadKeysRefusedWhileDebuggableError);
    await expect(holder.unlock(credential)).rejects.toThrow('ROBOTA_ALLOW_DEBUGGER_ATTACH');
    expect(() => holder.unlockWithGrant({} as never)).toThrow('ROBOTA_ALLOW_DEBUGGER_ATTACH');
    expect(holder.isUnlocked).toBe(false);
  });

  it.each(['denied', 'unavailable', 'not-applicable'] as const)(
    'leaves the unlock to the holder when the state is %s',
    async (wanted) => {
      const holder = holderWithoutKeyring();
      refuseReadKeysWhileDebuggable(holder);
      const koffi = wanted === 'unavailable' ? fakeKoffi(-1).koffi : fakeKoffi().koffi;
      denyDebuggerAttachForReadKeys({
        platform: wanted === 'not-applicable' ? 'linux' : 'darwin',
        koffi,
        environment: {},
        envPrefix: 'ROBOTA_',
      });
      expect(debuggerAttachState()).toBe(wanted);

      await expect(holder.unlock(credential)).rejects.toMatchObject({ code: 'missing' });
      expect(() => holder.unlockWithGrant({} as never)).toThrow(/missing|keyring/iu);
    },
  );

  it('leaves a holder that was not guarded to the holder, even under the opt-out', async () => {
    const holder = holderWithoutKeyring();
    denyDebuggerAttachForReadKeys({
      platform: 'darwin',
      koffi: fakeKoffi().koffi,
      environment: { [DEBUGGER_ATTACH_OPT_OUT_ENV]: '1' },
      envPrefix: 'ROBOTA_',
    });

    await expect(holder.unlock(credential)).rejects.toMatchObject({ code: 'missing' });
  });
});
