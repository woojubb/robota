import { describe, expect, it } from 'vitest';

import { projectVendorModels } from '../model-rows.js';

import type { IVendorModels } from '../model-rows.js';

const SOURCE = { verifiedAt: '2026-01-02', sourceUrl: 'https://example.test/models' };
const EFFORT_SOURCE = { verifiedAt: '2025-05-06', sourceUrl: 'https://example.test/effort' };

const MODELS: IVendorModels = {
  sources: { models: SOURCE, limits: SOURCE, price: SOURCE, effort: EFFORT_SOURCE },
  rows: {
    alpha: {
      displayName: 'Alpha',
      limits: { contextWindow: 100, maxOutput: 10 },
      price: { inputPerMillion: 1, outputPerMillion: 2 },
      effort: { supportedEfforts: ['low'], defaultEffort: 'low', nativeControlId: 'effort' },
    },
    retired: { displayName: 'Retired', lifecycle: 'unavailable', limits: { contextWindow: 50 } },
  },
  snapshots: { 'alpha-20250101': 'alpha' },
};

describe('projectVendorModels', () => {
  it('keys every table by row and by snapshot, and offers only active rows in the catalog', () => {
    const tables = projectVendorModels(MODELS);
    expect(Object.keys(tables.limits?.models ?? {})).toEqual([
      'alpha',
      'retired',
      'alpha-20250101',
    ]);
    for (const table of [tables.price, tables.effort]) {
      expect(Object.keys(table?.models ?? {})).toEqual(['alpha', 'alpha-20250101']);
    }
    expect(tables.limits?.models['alpha-20250101']).toEqual({ contextWindow: 100, maxOutput: 10 });
    expect(tables.catalog.map((entry) => entry.id)).toEqual(['alpha']);
    expect(tables.catalog[0]).toMatchObject({
      displayName: 'Alpha',
      contextWindow: 100,
      lifecycle: 'active',
      lastVerifiedAt: '2026-01-02',
    });
  });

  it('dates the effort table by the effort source', () => {
    expect(projectVendorModels(MODELS).effort).toMatchObject(EFFORT_SOURCE);
  });

  it('yields no table for a kind with no source', () => {
    const tables = projectVendorModels({
      ...MODELS,
      sources: { models: SOURCE, limits: SOURCE },
    });
    expect(tables.price).toBeUndefined();
    expect(tables.effort).toBeUndefined();
    expect(tables.limits).toBeDefined();
  });

  it('rejects a snapshot that names no row', () => {
    expect(() => projectVendorModels({ ...MODELS, snapshots: { x: 'missing' } })).toThrow(
      /missing/,
    );
  });
});
