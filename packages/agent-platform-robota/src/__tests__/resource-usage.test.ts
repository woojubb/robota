import type { IResourceMeasure, IUsage } from '@robota-sdk/agent-platform';
import { describe, expect, it } from 'vitest';

import { AGENT_RUN, AGENT_TURN, MCP_SIGN_IN, MCP_TOOLS, runResourceMeters } from '../index.js';
import { callsUsage } from '../model-usage.js';

function project(detail: IUsage['detail'], units = 15, status: IUsage['status'] = 'reported') {
  const rows = runResourceMeters[AGENT_RUN]({ detail, units, status });
  const find = (service: string, action: string) =>
    rows.find((row) => row.service === service && row.action === action);
  const knownCost = rows.reduce((sum, row) => sum + (row.costMicroUsd ?? 0), 0);
  return { rows, find, knownCost };
}

const tokens = { promptTokens: 10, completionTokens: 5 };

describe('service measures from one finished agent run', () => {
  it('folds just the observed charges when another provider gives only an estimate', () => {
    const billed = {
      kind: 'managed-request',
      callId: 'one',
      frameId: 'first',
      providerId: 'test',
      modelId: 'model',
      usage: { provenance: 'complete', ...tokens, totalTokens: 15 },
      cost: { status: 'billed', amountMicroUsd: 10 },
    } as const;
    const usage = callsUsage([
      billed,
      billed,
      { ...billed, callId: 'two', cost: { status: 'estimated', amountMicroUsd: 999 } },
    ]);
    expect(usage.detail).toMatchObject({
      modelCalls: 2,
      chargeMicroUsd: 10,
      unstatedCharges: 1,
    });
    expect(usage.units).toBe(30);
  });

  it('preserves a known zero model charge even when another call has no receipt', () => {
    const { find } = project({
      ...tokens,
      modelCalls: 2,
      chargeMicroUsd: 12,
      webSearches: 1,
      webLookupSearches: 1,
      webChargeMicroUsd: 12,
      unstatedCharges: 1,
    });
    expect(find('model', 'inference')).toMatchObject({ costMicroUsd: 0, costIncomplete: true });
  });

  it('does not upgrade a partial report with a known zero token count into a complete zero', () => {
    const { find } = project(
      { promptTokens: 10, completionTokens: 0, estimatedUnits: 12 },
      22,
      'unknown',
    );
    expect(find('model', 'output')).toMatchObject({ quantity: 0, quantityIncomplete: true });
  });

  it('reconciles a member lookup recorded before call counts were available', () => {
    const { find, knownCost } = project({
      ...tokens,
      chargeMicroUsd: 1564,
      webSearches: 1,
      webLookupSearches: 1,
      webChargeMicroUsd: 1245,
    });
    expect(find('model', 'inference')).toMatchObject({ quantity: null, costMicroUsd: 319 });
    expect(find('model', 'input')).toMatchObject({ quantity: 10, unit: 'token' });
    expect(find('model', 'output')).toMatchObject({ quantity: 5, unit: 'token' });
    expect(find('web', 'search')).toMatchObject({ quantity: 1, costMicroUsd: 1245 });
    expect(knownCost).toBe(1564);
  });

  it('preserves unsplit historical observations without attributing them to a single service', () => {
    const { find, knownCost } = project({
      ...tokens,
      webSearches: 2,
      webPages: 3,
      chargeMicroUsd: 97,
    });
    expect(find('web', 'lookup')).toMatchObject({ quantity: 2 });
    expect(find('web', 'page')).toMatchObject({ quantity: 3 });
    expect(find('web', 'search')).toBeUndefined();
    expect(find('web', 'read')).toBeUndefined();
    expect(find('model', 'inference')?.costMicroUsd).toBeNull();
    expect(find('unattributed', 'combined')).toMatchObject({ quantity: 1, costMicroUsd: 97 });
    expect(knownCost).toBe(97);
  });

  it('keeps a known search portion even if an older segment has no attribution', () => {
    const { find, knownCost } = project({
      ...tokens,
      webSearches: 2,
      webLookupSearches: 1,
      webChargeMicroUsd: 14,
      chargeMicroUsd: 40,
    });
    expect(find('web', 'search')).toMatchObject({ quantity: 1, costMicroUsd: 14 });
    expect(find('web', 'lookup')?.quantity).toBe(1);
    expect(find('unattributed', 'combined')?.costMicroUsd).toBe(26);
    expect(knownCost).toBe(40);
  });

  it('separates weather and site searches, and counts a rendered page only once', () => {
    const { rows, find } = project({
      ...tokens,
      modelCalls: 3,
      chargeMicroUsd: 21,
      webSearches: 4,
      webLookupSearches: 2,
      webSiteSearches: 1,
      weatherForecasts: 1,
      weatherObservations: 1,
      webChargeMicroUsd: 5,
      webPages: 3,
      webBrowserPages: 2,
      webReadPages: 1,
    });
    expect(find('weather', 'forecast')?.quantity).toBe(1);
    expect(find('weather', 'observation')?.quantity).toBe(1);
    expect(find('web', 'site-search')?.quantity).toBe(1);
    expect(find('web', 'search')).toMatchObject({ quantity: 1, costMicroUsd: 5 });
    expect(find('model', 'inference')).toMatchObject({ quantity: 3, costMicroUsd: 16 });
    expect(rows.filter((row) => row.unit === 'page')).toHaveLength(2);
    expect(find('web', 'browse')?.quantity).toBe(2);
    expect(find('web', 'read')?.quantity).toBe(1);
    expect(find('web', 'lookup')).toBeUndefined();
  });

  it('keeps a missing model charge distinct from a known search with an unpriced fallback', () => {
    const { find, knownCost } = project({
      ...tokens,
      modelCalls: 1,
      chargeMicroUsd: 12,
      unstatedCharges: 2,
      webSearches: 1,
      webLookupSearches: 1,
      webChargeMicroUsd: 12,
      webUnstatedCharges: 1,
    });
    expect(find('model', 'inference')?.costMicroUsd).toBeNull();
    expect(find('web', 'search')).toMatchObject({ costMicroUsd: 12, costIncomplete: true });
    expect(knownCost).toBe(12);
  });

  it('keeps a reported zero and never prices estimated tokens', () => {
    const { find, knownCost } = project(
      {
        ...tokens,
        modelCalls: 2,
        chargeMicroUsd: 0,
        estimatedUnits: 28,
      },
      43,
      'unknown',
    );
    expect(find('model', 'inference')?.costMicroUsd).toBe(0);
    expect(find('model', 'estimate')?.quantity).toBe(28);
    expect(find('model', 'estimate')).not.toHaveProperty('costMicroUsd');
    expect(find('model', 'output')?.quantityIncomplete).toBe(true);
    expect(knownCost).toBe(0);
  });

  it('never allocates a corrupt provider subset twice or leaks unexpected detail keys', () => {
    const { rows, knownCost } = project({
      ...tokens,
      chargeMicroUsd: 3,
      webChargeMicroUsd: 5,
      webSearches: 1,
      webLookupSearches: 1,
      webPages: 1,
      webBrowserPages: 4,
      doNotEcho: 123,
    });
    expect(knownCost).toBe(3);
    expect(JSON.stringify(rows)).not.toContain('doNotEcho');
    expect(rows.filter((row) => row.unit === 'page').map(({ quantity }) => quantity)).toEqual([1]);
  });

  it('retains partial charges and separates estimates from unclassified token units in turns', () => {
    const rows = runResourceMeters[AGENT_TURN]({
      detail: { modelCalls: 2, unstatedCharges: 1, chargeMicroUsd: 11 },
      units: 18,
      status: 'reported',
    });
    expect(rows).toContainEqual(
      expect.objectContaining({
        action: 'inference',
        quantity: 2,
        costMicroUsd: 11,
        costIncomplete: true,
      }),
    );
    expect(rows).toContainEqual(expect.objectContaining({ action: 'unspecified', quantity: 18 }));
  });

  it('does not invent activity or zero provider costs for missing usage', () => {
    const { find } = project({}, 0, 'unknown');
    expect(find('model', 'inference')).toMatchObject({ quantity: null, costMicroUsd: null });
    expect(project({}, 0).rows).toEqual([]);
  });

  it.each([
    [MCP_TOOLS, 'tools', 'listing'],
    [MCP_SIGN_IN, 'sign-in', 'exchange'],
  ])('keeps %s in its own native units', (id, action, unit) => {
    const meter = runResourceMeters[id];
    const measured: IResourceMeasure = {
      service: 'mcp',
      action,
      unit,
      quantity: 1,
      costMicroUsd: null,
    };
    expect(meter({ units: 1, detail: {}, status: 'reported' })).toEqual([measured]);
    expect(meter({ units: 0, detail: {}, status: 'unknown' })[0].quantity).toBeNull();
  });
});
