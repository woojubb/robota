import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_QWEN_PROVIDER_MODEL, QWEN_PROVIDER_BASE_URLS, QwenProvider } from '../index';
import { QWEN_MODELS, QWEN_TABLES } from '../models';

import type OpenAI from 'openai';

function injected(baseURL?: string): OpenAI {
  const create = vi.fn();
  return { ...(baseURL !== undefined && { baseURL }), chat: { completions: { create } } } as never;
}

describe('Qwen model facts', () => {
  it('answers the three windows, with no maximum output, and a snapshot with its row', () => {
    const provider = new QwenProvider({ client: injected(QWEN_PROVIDER_BASE_URLS.singapore) });
    expect(provider.modelLimits('qwen-plus')).toEqual({ contextWindow: 1_000_000 });
    expect(provider.modelLimits('qwen-flash')).toEqual({ contextWindow: 1_000_000 });
    expect(provider.modelLimits('qwen-max')).toEqual({ contextWindow: 32_000 });
    expect(provider.modelLimits('qwen-plus-latest')).toEqual(provider.modelLimits('qwen-plus'));
    expect(provider.modelLimits('qwen-flash-2025-07-28')).toEqual(
      provider.modelLimits('qwen-flash'),
    );
    expect(provider.modelPrice('qwen-plus')).toBeUndefined();
  });

  it('reports the vendor endpoint only for a readable vendor base URL', () => {
    const on = (url?: string): boolean =>
      new QwenProvider({ client: injected(url) }).endpointIsVendorDefault();
    expect(on(QWEN_PROVIDER_BASE_URLS.beijing)).toBe(true);
    expect(on('https://gateway.example/v1')).toBe(false);
    expect(on()).toBe(false);
  });

  it('lets a stated entry win per member', () => {
    const provider = new QwenProvider({
      client: injected(QWEN_PROVIDER_BASE_URLS.singapore),
      models: { 'qwen-max': { maxOutput: 8_000 } },
    });
    expect(provider.modelLimits('qwen-max')).toEqual({ contextWindow: 32_000, maxOutput: 8_000 });
  });
});

describe('Qwen model rows', () => {
  it('dates limits by their source and states no price', () => {
    expect(QWEN_MODELS.sources.limits).toBeDefined();
    expect(QWEN_TABLES.limits?.verifiedAt).toBe('2026-12-14');
    expect(QWEN_TABLES.price).toBeUndefined();
  });

  it('names a row for every snapshot, and answers a snapshot with its row', () => {
    for (const [snapshotId, rowId] of Object.entries(QWEN_MODELS.snapshots ?? {})) {
      expect(QWEN_MODELS.rows[rowId]).toBeDefined();
      expect(QWEN_TABLES.limits?.models[snapshotId]).toEqual(QWEN_TABLES.limits?.models[rowId]);
    }
  });

  it('offers rows with a declared context window, once each and never a snapshot', () => {
    const ids = QWEN_TABLES.catalog.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(['qwen-plus', 'qwen-max', 'qwen-flash']);
    for (const entry of QWEN_TABLES.catalog) {
      expect(QWEN_TABLES.limits?.models[entry.id]?.contextWindow).toBeGreaterThan(0);
      expect(QWEN_MODELS.snapshots?.[entry.id]).toBeUndefined();
    }
  });

  it('has the definition default as an active row', () => {
    const row = QWEN_MODELS.rows[DEFAULT_QWEN_PROVIDER_MODEL];
    expect(row).toBeDefined();
    expect(row?.lifecycle ?? 'active').toBe('active');
  });
});
