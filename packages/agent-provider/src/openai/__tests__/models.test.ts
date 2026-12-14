import { describe, expect, it } from 'vitest';

import { OPENAI_MODELS, OPENAI_TABLES } from '../models';
import { createOpenAIProviderDefinition } from '../provider-definition';

import type { IProviderModelEffortTable } from '@robota-sdk/agent-core';

/** The effort literal as it stood before the facts moved into model rows. */
const PREVIOUS_EFFORT_TABLE: IProviderModelEffortTable = {
  verifiedAt: '2026-09-11',
  sourceUrl: 'https://platform.openai.com/docs/api-reference/responses',
  models: {
    'gpt-5.1': {
      supportedEfforts: ['none', 'low', 'medium', 'high'],
      defaultEffort: 'none',
      nativeControlId: 'responses.reasoning.effort',
    },
  },
};

describe('OpenAI model rows', () => {
  it('projects the effort table the adapter published before the rows existed, plus the snapshot of its row', () => {
    expect(OPENAI_TABLES.effort).toEqual({
      ...PREVIOUS_EFFORT_TABLE,
      models: {
        ...PREVIOUS_EFFORT_TABLE.models,
        'gpt-5.1-2025-11-13': PREVIOUS_EFFORT_TABLE.models['gpt-5.1'],
      },
    });
  });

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
    expect(OPENAI_TABLES.limits?.verifiedAt).toBe('2026-12-14');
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
    expect(OPENAI_TABLES.catalog.find((entry) => entry.id === 'o3')?.lifecycle).toBe('unavailable');
  });

  it('still discovers models live instead of offering a catalog', () => {
    expect(createOpenAIProviderDefinition().modelCatalog).toBeUndefined();
  });
});
