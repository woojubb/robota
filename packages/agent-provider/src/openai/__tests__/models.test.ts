import { describe, expect, it } from 'vitest';

import { OPENAI_MODELS, OPENAI_TABLES } from '../models';
import { createOpenAIProviderDefinition } from '../provider-definition';

describe('OpenAI model rows', () => {
  it('dates each kind of fact by its own source', () => {
    const { sources, rows } = OPENAI_MODELS;
    const kinds = {
      limits: Object.values(rows).some((row) => row.limits !== undefined),
      price: Object.values(rows).some((row) => row.price !== undefined),
      effort: Object.values(rows).some((row) => row.effort !== undefined),
    };
    for (const [kind, present] of Object.entries(kinds)) {
      if (present) expect(sources[kind as keyof typeof kinds]).toBeDefined();
    }
    expect(OPENAI_TABLES.limits?.verifiedAt).toBe('2026-12-24');
    expect(OPENAI_TABLES.price?.sourceUrl).toBe('https://developers.openai.com/api/docs/pricing');
  });

  it('names a row for every snapshot, and answers a snapshot with its row', () => {
    for (const [snapshotId, rowId] of Object.entries(OPENAI_MODELS.snapshots ?? {})) {
      expect(OPENAI_MODELS.rows[rowId]).toBeDefined();
      expect(OPENAI_TABLES.limits?.models[snapshotId]).toEqual(OPENAI_TABLES.limits?.models[rowId]);
      expect(OPENAI_TABLES.price?.models[snapshotId]).toEqual(OPENAI_TABLES.price?.models[rowId]);
    }
  });

  it('lists rows with a declared context window, once each, a shut-down row tagged unavailable', () => {
    const ids = OPENAI_TABLES.catalog.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of OPENAI_TABLES.catalog) {
      expect(OPENAI_TABLES.limits?.models[entry.id]?.contextWindow).toBeGreaterThan(0);
      expect(OPENAI_MODELS.snapshots?.[entry.id]).toBeUndefined();
    }
    const withLifecycle = (lifecycle: string): string[] =>
      OPENAI_TABLES.catalog.filter((entry) => entry.lifecycle === lifecycle).map(({ id }) => id);
    expect(withLifecycle('unavailable')).toEqual(['o3']);
    expect(withLifecycle('deprecated')).toEqual([
      'gpt-5.4-nano',
      'gpt-5.3-codex',
      'gpt-5.1',
      'gpt-4.1',
      'gpt-4.1-mini',
      'gpt-4o',
      'gpt-4o-mini',
    ]);
  });

  it('still discovers models live instead of offering a catalog', () => {
    expect(createOpenAIProviderDefinition().modelCatalog).toBeUndefined();
  });
});
