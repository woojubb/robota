import { projectVendorModels } from '../model-rows.js';

import type { IVendorModels } from '../model-rows.js';

const TEXT_GENERATION_URL =
  'https://www.alibabacloud.com/help/en/model-studio/text-generation-model';

/**
 * Qwen's model facts. Prices depend on input-length tiers (and, for `qwen-plus`, on thinking mode), so
 * none is stated; the vendor states no maximum output for these models.
 */
export const QWEN_MODELS: IVendorModels = {
  sources: {
    models: { verifiedAt: '2026-12-14', sourceUrl: TEXT_GENERATION_URL },
    limits: { verifiedAt: '2026-12-14', sourceUrl: TEXT_GENERATION_URL },
  },
  rows: {
    'qwen-plus': { displayName: 'Qwen Plus', limits: { contextWindow: 1_000_000 } },
    'qwen-max': { displayName: 'Qwen Max', limits: { contextWindow: 32_000 } },
    'qwen-flash': { displayName: 'Qwen Flash', limits: { contextWindow: 1_000_000 } },
  },
  snapshots: {
    'qwen-plus-2025-12-01': 'qwen-plus',
    'qwen-plus-latest': 'qwen-plus',
    'qwen-flash-2025-07-28': 'qwen-flash',
  },
};

export const QWEN_TABLES = projectVendorModels(QWEN_MODELS);
