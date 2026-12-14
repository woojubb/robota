import { describe, expect, it } from 'vitest';

import { GEMINI_MODELS, GEMINI_TABLES } from '../models';
import { DEFAULT_GEMINI_PROVIDER_MODEL } from '../provider-definition';

import type { IProviderModelEffortTable } from '@robota-sdk/agent-core';

/** The effort literal as it stood before the facts moved into model rows. */
const PREVIOUS_EFFORT_TABLE: IProviderModelEffortTable = {
  verifiedAt: '2026-12-02',
  sourceUrl: 'https://ai.google.dev/gemini-api/docs/thinking',
  models: {
    'gemini-3-flash-preview': {
      supportedEfforts: ['minimal', 'low', 'medium', 'high'],
      defaultEffort: 'high',
      nativeControlId: 'thinkingConfig.thinkingLevel',
    },
    'gemini-3.1-pro-preview': {
      supportedEfforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      nativeControlId: 'thinkingConfig.thinkingLevel',
    },
  },
};

describe('Gemini model rows', () => {
  it('projects the effort table the adapter published before the rows existed', () => {
    expect(GEMINI_TABLES.effort).toEqual(PREVIOUS_EFFORT_TABLE);
  });

  it('dates each kind of fact by its own source', () => {
    const { sources, rows } = GEMINI_MODELS;
    const kinds = {
      limits: Object.values(rows).some((row) => row.limits !== undefined),
      price: Object.values(rows).some((row) => row.price !== undefined),
      effort: Object.values(rows).some((row) => row.effort !== undefined),
    };
    for (const [kind, present] of Object.entries(kinds)) {
      if (present) expect(sources[kind as keyof typeof kinds]).toBeDefined();
    }
    expect(GEMINI_TABLES.limits?.verifiedAt).toBe('2026-12-14');
    expect(GEMINI_TABLES.price?.sourceUrl).toBe('https://ai.google.dev/gemini-api/docs/pricing');
  });

  it('names a row for every snapshot', () => {
    for (const rowId of Object.values(GEMINI_MODELS.snapshots ?? {})) {
      expect(GEMINI_MODELS.rows[rowId]).toBeDefined();
    }
  });

  it('offers every row with a declared context window, once each', () => {
    const ids = GEMINI_TABLES.catalog.map((entry) => entry.id);
    expect(ids).toEqual(['gemini-3-flash-preview', 'gemini-3.1-pro-preview']);
    for (const entry of GEMINI_TABLES.catalog) {
      expect(GEMINI_TABLES.limits?.models[entry.id]?.contextWindow).toBeGreaterThan(0);
    }
  });

  it('has the definition default as an active or preview row', () => {
    const row = GEMINI_MODELS.rows[DEFAULT_GEMINI_PROVIDER_MODEL];
    expect(row).toBeDefined();
    expect(['active', 'preview']).toContain(row?.lifecycle ?? 'active');
  });
});
