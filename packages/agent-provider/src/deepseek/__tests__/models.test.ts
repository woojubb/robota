import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_DEEPSEEK_PROVIDER_MODEL, DeepSeekProvider } from '../index';
import { DEEPSEEK_MODELS, DEEPSEEK_TABLES } from '../models';

import type OpenAI from 'openai';

const VENDOR = 'https://api.deepseek.com';

function injected(baseURL?: string): OpenAI {
  const create = vi.fn();
  return { ...(baseURL !== undefined && { baseURL }), chat: { completions: { create } } } as never;
}

describe('DeepSeek model facts', () => {
  it('answers the window its rows state, and a retired name with its replacement row', () => {
    const provider = new DeepSeekProvider({ client: injected(VENDOR) });
    expect(provider.modelLimits('deepseek-v4-pro')).toEqual({
      contextWindow: 1_048_576,
      maxOutput: 393_216,
    });
    expect(provider.modelLimits('deepseek-v4-flash')).toEqual(
      provider.modelLimits('deepseek-flash'),
    );
    expect(provider.modelLimits('deepseek-chat')).toBeUndefined();
  });

  it('states no price, on any endpoint', () => {
    expect(
      new DeepSeekProvider({ client: injected(VENDOR) }).modelPrice('deepseek-flash'),
    ).toBeUndefined();
  });

  it('answers limits behind a gateway and reports it as not the vendor endpoint', () => {
    const provider = new DeepSeekProvider({ apiKey: 'k', baseURL: 'https://gateway.example/v1' });
    expect(provider.modelLimits('deepseek-flash')?.contextWindow).toBe(1_048_576);
    expect(provider.endpointIsVendorDefault()).toBe(false);
  });

  it('reports the vendor endpoint only for a readable vendor base URL', () => {
    expect(new DeepSeekProvider({ client: injected(VENDOR) }).endpointIsVendorDefault()).toBe(true);
    expect(new DeepSeekProvider({ client: injected() }).endpointIsVendorDefault()).toBe(false);
  });

  it('lets a stated entry win per member', () => {
    const provider = new DeepSeekProvider({
      client: injected(VENDOR),
      models: { 'deepseek-flash': { contextWindow: 64_000 }, 'other-model': { maxOutput: 9 } },
    });
    expect(provider.modelLimits('deepseek-flash')).toEqual({
      contextWindow: 64_000,
      maxOutput: 393_216,
    });
    expect(provider.modelLimits('other-model')).toEqual({ maxOutput: 9 });
  });
});

describe('DeepSeek model rows', () => {
  it('dates each kind of fact present by its own source', () => {
    const { sources, rows } = DEEPSEEK_MODELS;
    expect(Object.values(rows).some((row) => row.limits !== undefined)).toBe(true);
    expect(sources.limits).toBeDefined();
    expect(Object.values(rows).every((row) => row.price === undefined)).toBe(true);
    expect(DEEPSEEK_TABLES.price).toBeUndefined();
  });

  it('names a row for every snapshot, and answers a snapshot with its row', () => {
    for (const [snapshotId, rowId] of Object.entries(DEEPSEEK_MODELS.snapshots ?? {})) {
      expect(DEEPSEEK_MODELS.rows[rowId]).toBeDefined();
      expect(DEEPSEEK_TABLES.limits?.models[snapshotId]).toEqual(
        DEEPSEEK_TABLES.limits?.models[rowId],
      );
    }
  });

  it('offers rows with a declared context window, once each and never a snapshot', () => {
    const ids = DEEPSEEK_TABLES.catalog.map((entry) => entry.id);
    expect(ids).toEqual(['deepseek-flash', 'deepseek-v4-pro']);
    for (const entry of DEEPSEEK_TABLES.catalog) {
      expect(DEEPSEEK_TABLES.limits?.models[entry.id]?.contextWindow).toBeGreaterThan(0);
      expect(DEEPSEEK_MODELS.snapshots?.[entry.id]).toBeUndefined();
    }
  });

  it('has the definition default as an active row', () => {
    const row = DEEPSEEK_MODELS.rows[DEFAULT_DEEPSEEK_PROVIDER_MODEL];
    expect(row).toBeDefined();
    expect(row?.lifecycle ?? 'active').toBe('active');
  });
});
