import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Counts calls into both forms of `crypto.scrypt` while still running the real thing. The bounds
// check has to refuse BEFORE any derivation, and a call count is the only direct evidence of that.
// The asynchronous form works on the thread pool; the synchronous one would hold the event loop.
const scryptCalls = vi.hoisted(() => ({ async: 0, sync: 0 }));

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:crypto')>();
  const counted = {
    ...actual,
    scrypt: ((...args: Parameters<typeof actual.scrypt>) => {
      scryptCalls.async += 1;
      return (actual.scrypt as (...rest: unknown[]) => void)(...args);
    }) as typeof actual.scrypt,
    scryptSync: ((...args: Parameters<typeof actual.scryptSync>) => {
      scryptCalls.sync += 1;
      return actual.scryptSync(...args);
    }) as typeof actual.scryptSync,
  };
  return { ...counted, default: counted };
});

import {
  changePassphrase,
  createKeyring,
  parseKeyring,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
  type IKeyring,
  type IScryptParameters,
} from '../index.js';
import {
  assertScryptParametersInBounds,
  DEFAULT_SCRYPT_PARAMETERS,
  SCRYPT_BOUNDS,
} from '../kdf.js';
import {
  codeOf,
  codeOfAsync,
  FIXTURE_PASSPHRASE_AS_TYPED,
  FIXTURE_RECOVERY_KEY,
  LOWEST_SCRYPT_COST,
} from './helpers.js';

const fixtureText = readFileSync(
  fileURLToPath(new URL('./fixtures/keyring-v1.json', import.meta.url)),
  'utf8',
);
const fixture = parseKeyring(fixtureText);

function withKdf(change: Record<string, number>): IKeyring {
  const [passphrase, recovery] = fixture.slots;
  if (passphrase.type !== 'passphrase') throw new Error('fixture layout changed');
  return {
    ...fixture,
    slots: [{ ...passphrase, kdf: { ...passphrase.kdf, ...change } }, recovery],
  };
}

beforeEach(() => {
  scryptCalls.async = 0;
  scryptCalls.sync = 0;
});

describe('scrypt cost bounds', () => {
  it('accepts the default cost and the inclusive edges of the range', () => {
    expect(() => assertScryptParametersInBounds(DEFAULT_SCRYPT_PARAMETERS)).not.toThrow();
    for (const [N, r] of [
      [SCRYPT_BOUNDS.minN, SCRYPT_BOUNDS.minR],
      [SCRYPT_BOUNDS.minN, SCRYPT_BOUNDS.maxR],
      [SCRYPT_BOUNDS.maxN, SCRYPT_BOUNDS.minR], // exactly the 512 MiB ceiling
    ]) {
      expect(() => assertScryptParametersInBounds({ N, r, p: 1 })).not.toThrow();
    }
  });

  it('caps the memory a keyring may request, whatever N and r are combined', () => {
    // Each of N and r is in range on its own; together they would need 1 GiB.
    expect(
      codeOf(() =>
        assertScryptParametersInBounds({ N: SCRYPT_BOUNDS.maxN, r: SCRYPT_BOUNDS.maxR, p: 1 }),
      ),
    ).toBe('kdf-parameters-out-of-bounds');
  });

  it('refuses a cost outside the range, with its own error code', () => {
    const outside = [
      { N: 2 ** 14, r: 8, p: 1 },
      { N: 2 ** 20, r: 8, p: 1 }, // above the ceiling
      { N: 2 ** 21, r: 8, p: 1 },
      { N: 3 * 2 ** 15, r: 8, p: 1 }, // in range but not a power of two
      { N: 2 ** 17, r: 7, p: 1 },
      { N: 2 ** 17, r: 17, p: 1 },
      { N: 2 ** 17, r: 8, p: 2 },
      { N: 2 ** 17, r: 8, p: 0 },
      { N: 2 ** 17 + 0.5, r: 8, p: 1 },
      { N: Number.NaN, r: 8, p: 1 },
    ];
    for (const parameters of outside) {
      expect(codeOf(() => assertScryptParametersInBounds(parameters))).toBe(
        'kdf-parameters-out-of-bounds',
      );
    }
  });
});

describe('unlock refuses hostile KDF parameters before doing any work', () => {
  it('runs no scrypt for any out-of-range slot', async () => {
    const hostile = [
      withKdf({ N: 2 ** 14 }), // a downgrade
      withKdf({ N: 2 ** 21 }), // a memory bomb
      withKdf({ N: 2 ** 19, r: 16 }), // a 1 GiB request, each value in range on its own
      withKdf({ N: 2 ** 20, r: 17 }),
      withKdf({ r: 7 }),
      withKdf({ p: 2 }),
      withKdf({ N: 3 * 2 ** 15 }),
    ];
    for (const keyring of hostile) {
      expect(await codeOfAsync(unlockWithPassphrase(keyring, FIXTURE_PASSPHRASE_AS_TYPED))).toBe(
        'kdf-parameters-out-of-bounds',
      );
    }
    expect(scryptCalls).toEqual({ async: 0, sync: 0 });
  });

  it('checks every passphrase slot before deriving for the first', async () => {
    const [passphrase, recovery] = fixture.slots;
    if (passphrase.type !== 'passphrase') throw new Error('fixture layout changed');
    const hostileSecond = withKdf({ N: 2 ** 21 }).slots[0];
    const keyring: IKeyring = {
      ...fixture,
      slots: [passphrase, { ...hostileSecond, id: 'AAAAAAAAAAAAAAAAAAAAAA' }, recovery],
    };
    expect(await codeOfAsync(unlockWithPassphrase(keyring, FIXTURE_PASSPHRASE_AS_TYPED))).toBe(
      'kdf-parameters-out-of-bounds',
    );
    expect(scryptCalls).toEqual({ async: 0, sync: 0 });
  });

  it('does run scrypt for an in-range slot (so the counter is not vacuous)', async () => {
    // The lowest accepted cost with the fixture's wrapped key: derives a different key, then fails.
    expect(
      await codeOfAsync(unlockWithPassphrase(withKdf({ N: 2 ** 15 }), FIXTURE_PASSPHRASE_AS_TYPED)),
    ).toBe('wrong-credential');
    expect(scryptCalls).toEqual({ async: 1, sync: 0 });
  });

  it('does not refuse the recovery path because of a hostile passphrase slot', async () => {
    // Nothing to unlock with here (the fixture's recovery key is not under test); only that no
    // scrypt ran and no KDF error was raised for a credential that never reaches the passphrase slot.
    expect(
      await codeOfAsync(
        unlockWithRecoveryKey(withKdf({ N: 2 ** 21 }), 'ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ'),
      ),
    ).toBe('wrong-credential');
    expect(scryptCalls).toEqual({ async: 0, sync: 0 });
  });
});

/** The cost the keyring's passphrase slot records. */
function costOf(keyring: IKeyring): IScryptParameters {
  const slot = keyring.slots.find((candidate) => candidate.type === 'passphrase');
  if (slot?.type !== 'passphrase') throw new Error('expected a passphrase slot');
  const { N, r, p } = slot.kdf;
  return { N, r, p };
}

describe('the cost a new passphrase slot is written at', () => {
  const PASSPHRASE = 'a passphrase';
  const DEFAULT_COST = { N: 131072, r: 8, p: 1 };
  const recoveryCredential = { type: 'recoveryKey', recoveryKey: FIXTURE_RECOVERY_KEY } as const;

  it('is the default when none is chosen, derived once', async () => {
    const { keyring } = await createKeyring({ passphrase: PASSPHRASE });
    expect(scryptCalls).toEqual({ async: 1, sync: 0 });
    expect(costOf(keyring)).toEqual(DEFAULT_COST);
  });

  it('is the chosen one, down to the floor, and the unlock derives it off the event loop', async () => {
    const { keyring } = await createKeyring({ passphrase: PASSPHRASE, scrypt: LOWEST_SCRYPT_COST });
    expect(costOf(keyring)).toEqual({ N: 32768, r: 8, p: 1 });
    scryptCalls.async = 0;
    await unlockWithPassphrase(keyring, PASSPHRASE);
    expect(scryptCalls).toEqual({ async: 1, sync: 0 });
  });

  it('is recorded as it was derived, whatever the caller does with its object meanwhile', async () => {
    const chosen = { ...LOWEST_SCRYPT_COST };
    const creating = createKeyring({ passphrase: PASSPHRASE, scrypt: chosen });
    chosen.N *= 2;
    const { keyring } = await creating;
    await expect(unlockWithPassphrase(keyring, PASSPHRASE)).resolves.toMatchObject({
      locked: false,
    });
  });

  it('is chosen anew on a passphrase change, never taken from the old slot', async () => {
    const lowered = await changePassphrase(fixture, recoveryCredential, PASSPHRASE, {
      scrypt: LOWEST_SCRYPT_COST,
    });
    expect(costOf(lowered)).toEqual(LOWEST_SCRYPT_COST);
    const raised = await changePassphrase(lowered, recoveryCredential, PASSPHRASE);
    expect(costOf(raised)).toEqual(DEFAULT_COST);
  });

  it('is refused out of bounds before anything is derived, naming the bound', async () => {
    const refusals: [IScryptParameters, string][] = [
      [{ N: 2 ** 14, r: 8, p: 1 }, 'N must be a power of two from 32768 to 524288'],
      [{ N: 2 ** 20, r: 8, p: 1 }, 'N must be a power of two from 32768 to 524288'],
      [{ N: 2 ** 15, r: 7, p: 1 }, 'r must be a whole number from 8 to 16'],
      [{ N: 2 ** 19, r: 16, p: 1 }, 'N and r together may take at most 536870912 bytes'],
      [{ N: 2 ** 15, r: 8, p: 2 }, 'p must be 1'],
    ];
    for (const [scrypt, bound] of refusals) {
      const refusal = {
        code: 'kdf-parameters-out-of-bounds',
        message: `The scrypt cost of a passphrase slot is out of bounds: ${bound}.`,
      };
      await expect(createKeyring({ passphrase: PASSPHRASE, scrypt })).rejects.toMatchObject(
        refusal,
      );
      // The passphrase is the credential here: it is not derived either.
      const credential = { type: 'passphrase', passphrase: FIXTURE_PASSPHRASE_AS_TYPED } as const;
      await expect(
        changePassphrase(fixture, credential, PASSPHRASE, { scrypt }),
      ).rejects.toMatchObject(refusal);
    }
    expect(scryptCalls).toEqual({ async: 0, sync: 0 });
  });
});
