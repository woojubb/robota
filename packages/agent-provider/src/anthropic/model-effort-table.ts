import type { IProviderModelEffortTable } from '@robota-sdk/agent-core';

/**
 * Anthropic Messages API effort capabilities verified against
 * https://platform.claude.com/docs/en/build-with-claude/effort on 2026-12-01.
 *
 * `xhigh` is documented for Opus 4.7 and later and for the 5 family; Opus 4.6 and Sonnet 4.6 stop at
 * `max` and Opus 4.5 at `high`. Opus 5.5 and Haiku 5.5 default to `medium`. Unknown models
 * deliberately have no entry.
 */
export const ANTHROPIC_MODEL_EFFORT_TABLE: IProviderModelEffortTable = {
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
