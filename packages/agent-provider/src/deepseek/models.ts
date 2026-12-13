import { projectVendorModels } from '../model-rows.js';

import type { IVendorModels } from '../model-rows.js';

const LIST_MODELS_URL = 'https://api-docs.deepseek.com/api/list-models';
const FLASH_LIMITS = { contextWindow: 1_048_576, maxOutput: 393_216 } as const;

/**
 * DeepSeek's model facts. The vendor prices by peak and off-peak hours rather than a fixed per-token
 * rate, so no price is stated. `deepseek-chat` and `deepseek-reasoner` were discontinued on 2026-07-24
 * (https://api-docs.deepseek.com/updates/) and state no limits, so they have no row.
 */
export const DEEPSEEK_MODELS: IVendorModels = {
  sources: {
    models: { verifiedAt: '2026-12-14', sourceUrl: LIST_MODELS_URL },
    limits: { verifiedAt: '2026-12-14', sourceUrl: LIST_MODELS_URL },
  },
  rows: {
    'deepseek-flash': { displayName: 'DeepSeek V4.1 Flash', limits: FLASH_LIMITS },
    'deepseek-v4-pro': { displayName: 'DeepSeek V4 Pro', limits: FLASH_LIMITS },
  },
  // Retired name the vendor still accepts and serves with `deepseek-flash`.
  snapshots: { 'deepseek-v4-flash': 'deepseek-flash' },
};

export const DEEPSEEK_TABLES = projectVendorModels(DEEPSEEK_MODELS);
