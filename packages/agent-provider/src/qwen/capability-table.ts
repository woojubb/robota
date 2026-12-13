/**
 * What Qwen's models can do.
 *
 * A vendor default plus verified deviations. Qwen is the clearest example of why that shape is the
 * right one: `qwen-plus` and `qwen-max` share the vendor's full set, and only `qwen-flash` differs —
 * one line instead of three near-identical rows that drift apart the first time one is edited.
 *
 * Lifted from this package's own model catalog; the claims and the date are the ones this repository
 * already made.
 */

import type { IProviderCapabilityTable } from '@robota-sdk/agent-core';

const QWEN_MODEL_SOURCE_URL =
  'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope';
const QWEN_MODEL_LAST_VERIFIED_AT = '2026-05-04';

export const QWEN_CAPABILITY_TABLE: IProviderCapabilityTable = {
  vendorDefault: ['tools', 'reasoning', 'native_web', 'streaming'],
  deviations: {
    /** The fast model does not reason. */
    'qwen-flash': {
      capabilities: ['tools', 'native_web', 'streaming'],
      verifiedAt: QWEN_MODEL_LAST_VERIFIED_AT,
      sourceUrl: QWEN_MODEL_SOURCE_URL,
    },
  },
  verifiedAt: QWEN_MODEL_LAST_VERIFIED_AT,
  sourceUrl: QWEN_MODEL_SOURCE_URL,
};
