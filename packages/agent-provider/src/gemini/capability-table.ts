/**
 * What Gemini's models can do.
 *
 * A vendor default with no deviations. The catalog declared one entry carrying this exact list; as a
 * default it now answers for every Gemini model rather than only the one that happened to be
 * enumerated — which is the behaviour a per-model gate needs, since a model absent from a catalog was
 * previously indistinguishable from a model that declares nothing.
 *
 * The claim and the date are the ones this repository already made.
 */

import { GEMINI_MODELS } from './models.js';

import type { IProviderCapabilityTable } from '@robota-sdk/agent-core';

export const GEMINI_CAPABILITY_TABLE: IProviderCapabilityTable = {
  vendorDefault: ['tools', 'vision', 'json_schema', 'reasoning', 'streaming'],
  // The date this claim was last checked; it is not the model tables' date.
  verifiedAt: '2026-12-02',
  sourceUrl: GEMINI_MODELS.sources.models.sourceUrl,
};
