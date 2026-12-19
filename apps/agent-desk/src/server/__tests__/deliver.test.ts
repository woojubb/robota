import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { schemaOfHealth, schemaOfSource, schemaRefusal } from '../../../scripts/schema.mjs';
import { SCHEMA_VERSION } from '../store';

describe('a delivery never takes a store back', () => {
  it('reads the commit’s schema from the store source without running it', () => {
    const source = readFileSync(new URL('../store.ts', import.meta.url), 'utf8');
    expect(schemaOfSource(source)).toBe(SCHEMA_VERSION);
    expect(() => schemaOfSource('const nothing = 1;')).toThrow(/SCHEMA_VERSION/u);
  });

  it('reads the live schema from the health answer, if it names one', () => {
    expect(schemaOfHealth({ ok: true, schema: 3 })).toBe(3);
    expect(schemaOfHealth({ ok: true })).toBeUndefined();
    expect(schemaOfHealth({ ok: true, schema: '3' })).toBeUndefined();
    expect(schemaOfHealth(undefined)).toBeUndefined();
  });

  it('refuses a commit older than the live store', () => {
    expect(schemaRefusal(4, 3)).toMatch(/schema 4.*writes 3/u);
  });

  it('goes on for the same or a newer commit, and when the live site names no schema', () => {
    expect(schemaRefusal(3, 3)).toBeUndefined();
    expect(schemaRefusal(3, 4)).toBeUndefined();
    expect(schemaRefusal(undefined, 1)).toBeUndefined();
  });
});
