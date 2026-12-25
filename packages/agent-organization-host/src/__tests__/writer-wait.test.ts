import { expect, it } from 'vitest';
import { OrganizationLedger } from '../index.js';
import { fixture } from './fixtures.js';

it('gives SQLite the wait the owner composes, and five seconds without one', () => {
  const f = fixture();
  function sqliteWait(writerWaitMs?: number) {
    const ledger = new OrganizationLedger({ ...f.ledgerOptions, writerWaitMs });
    try {
      return ledger['db'].prepare('PRAGMA busy_timeout').get()?.timeout;
    } finally {
      ledger.close();
    }
  }
  try {
    expect(sqliteWait()).toBe(5000);
    expect(sqliteWait(1)).toBe(1);
    expect(sqliteWait(2_147_483_647)).toBe(2_147_483_647);
    for (const refused of [0, 1.5, 2_147_483_648])
      expect(() => sqliteWait(refused)).toThrow('invalid-schema');
  } finally {
    f.cleanup();
  }
});
