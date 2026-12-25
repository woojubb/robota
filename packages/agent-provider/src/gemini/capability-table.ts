/**
 * What Gemini's models can do.
 *
 * A vendor default with no deviations, so it answers for every Gemini model and not only for one
 * that is enumerated. A per-model gate needs that: a model absent from an enumeration would be
 * indistinguishable from a model that declares nothing.
 */

import { GEMINI_MODELS } from './models.js';

import type { IProviderCapabilityTable } from '@robota-sdk/agent-core';

export const GEMINI_CAPABILITY_TABLE: IProviderCapabilityTable = {
  vendorDefault: ['tools', 'vision', 'json_schema', 'reasoning', 'streaming'],
  // The date this claim was last checked; it is not the model tables' date.
  verifiedAt: '2026-12-02',
  sourceUrl: GEMINI_MODELS.sources.models.sourceUrl,
};
