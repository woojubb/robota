import { describe, expect, it } from 'vitest';

import { DEFAULT_ANTHROPIC_PROVIDER_MODEL } from '../provider-definition.js';
import { ANTHROPIC_MODELS, ANTHROPIC_TABLES } from '../models.js';

import type { IProviderModelEffortTable } from '@robota-sdk/agent-core';

/** The effort literal as it stood before the facts moved into model rows. */
const PREVIOUS_EFFORT_TABLE: IProviderModelEffortTable = {
  verifiedAt: '2026-12-01',
  sourceUrl: 'https://platform.claude.com/docs/en/build-with-claude/effort',
  models: {
    'claude-opus-4-5': {
      supportedEfforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-opus-4-5-20251101': {
      supportedEfforts: ['low', 'medium', 'high'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-opus-4-6': {
      supportedEfforts: ['low', 'medium', 'high', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-sonnet-4-6': {
      supportedEfforts: ['low', 'medium', 'high', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-opus-4-7': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-opus-4-8': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-opus-5': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-sonnet-5': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-sonnet-5-5': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-fable-5': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-fable-5-1': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-fable-5-2': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      nativeControlId: 'output_config.effort',
    },
    'claude-opus-5-5': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'medium',
      nativeControlId: 'output_config.effort',
    },
    'claude-haiku-5-5': {
      supportedEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'medium',
      nativeControlId: 'output_config.effort',
    },
  },
};

describe('Anthropic model rows', () => {
  it('projects the effort table the adapter published before the rows existed', () => {
    expect(ANTHROPIC_TABLES.effort).toEqual(PREVIOUS_EFFORT_TABLE);
  });

  it('dates each kind of fact by its own source', () => {
    const { sources, rows } = ANTHROPIC_MODELS;
    const kinds = {
      limits: Object.values(rows).some((row) => row.limits !== undefined),
      price: Object.values(rows).some((row) => row.price !== undefined),
      effort: Object.values(rows).some((row) => row.effort !== undefined),
    };
    for (const [kind, present] of Object.entries(kinds)) {
      if (present) expect(sources[kind as keyof typeof kinds]).toBeDefined();
    }
    expect(ANTHROPIC_TABLES.limits?.verifiedAt).toBe('2026-12-14');
    expect(ANTHROPIC_TABLES.price?.sourceUrl).toBe(
      'https://platform.claude.com/docs/en/about-claude/pricing',
    );
  });

  it('names a row for every snapshot, and answers a snapshot with its row', () => {
    for (const [snapshotId, rowId] of Object.entries(ANTHROPIC_MODELS.snapshots ?? {})) {
      expect(ANTHROPIC_MODELS.rows[rowId]).toBeDefined();
      expect(ANTHROPIC_TABLES.limits?.models[snapshotId]).toEqual(
        ANTHROPIC_TABLES.limits?.models[rowId],
      );
      expect(ANTHROPIC_TABLES.price?.models[snapshotId]).toEqual(
        ANTHROPIC_TABLES.price?.models[rowId],
      );
    }
  });

  it('lists rows with a declared context window, once each and never a snapshot, retired ones tagged', () => {
    const ids = ANTHROPIC_TABLES.catalog.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const entry of ANTHROPIC_TABLES.catalog) {
      expect(ANTHROPIC_TABLES.limits?.models[entry.id]?.contextWindow).toBeGreaterThan(0);
      expect(ANTHROPIC_MODELS.snapshots?.[entry.id]).toBeUndefined();
    }
    expect(
      ANTHROPIC_TABLES.catalog.find((entry) => entry.id === 'claude-sonnet-4-5')?.lifecycle,
    ).toBe('unavailable');
  });

  it('has the definition default as an active row', () => {
    const row = ANTHROPIC_MODELS.rows[DEFAULT_ANTHROPIC_PROVIDER_MODEL];
    expect(row).toBeDefined();
    expect(row?.lifecycle ?? 'active').toBe('active');
  });
});
