import { describe, expect, it } from 'vitest';

import { canDeliverStorage, storageSchemaVersion } from './storage-schema.mjs';

describe('delivery storage compatibility', () => {
  it('reads explicit schema metadata and the older record-version form', () => {
    expect(storageSchemaVersion('const STORAGE_SCHEMA_VERSION = 2;')).toBe(2);
    expect(
      storageSchemaVersion("import { RECORD_SCHEMA_VERSION } from '../../domain/records.js';"),
    ).toBe(1);
    expect(() => storageSchemaVersion('const unrelated = 1;')).toThrow(/Cannot identify/);
  });

  it('allows forward migration and blocks an older binary after migration', () => {
    const oldSource = 'sql.run(\"INSERT INTO meta VALUES (?, ?)\", RECORD_SCHEMA_VERSION);';
    const newSource = 'const STORAGE_SCHEMA_VERSION = 2;';
    expect(canDeliverStorage(oldSource, newSource)).toBe(true);
    expect(canDeliverStorage(newSource, newSource)).toBe(true);
    expect(canDeliverStorage(newSource, oldSource)).toBe(false);
  });
});
