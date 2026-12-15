import { describe, expect, it } from 'vitest';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';

import { PRODUCT_MODEL_ALIASES } from '../../product/model-aliases.js';
import { contextWindowNotice, createStartupNoticeDelivery } from '../context-window-notice.js';

import type { IAIProvider } from '@robota-sdk/agent-core';

const providerStating = (limits: Record<string, number>): IAIProvider =>
  ({
    ...createScriptedProvider([]).provider,
    modelLimits: (model: string) =>
      limits[model] === undefined ? undefined : { contextWindow: limits[model] },
  }) as unknown as IAIProvider;

describe('the context window notice', () => {
  it('names the profile key that states the window when nothing does', () => {
    const notice = contextWindowNotice(providerStating({}), 'vendor/unlisted-model');
    expect(notice).toContain('vendor/unlisted-model');
    expect(notice).toContain('options.models["vendor/unlisted-model"].contextWindow');
  });

  it('says nothing for a model whose window the provider states', () => {
    expect(contextWindowNotice(providerStating({ listed: 64_000 }), 'listed')).toBeUndefined();
  });
});

describe('delivering a startup notice into the TUI transcript', () => {
  it('adds the notices to the first channel only, and nothing when there are none', () => {
    const added: unknown[] = [];
    const channel = { stateManager: { addEntry: (entry: unknown) => added.push(entry) } };
    const deliver = createStartupNoticeDelivery(['capabilities withheld', 'window unknown']);
    deliver(channel);
    deliver(channel);
    expect(added).toHaveLength(2);
    expect(JSON.stringify(added[0])).toContain('capabilities withheld');
    expect(JSON.stringify(added[1])).toContain('window unknown');

    createStartupNoticeDelivery([])(channel);
    expect(added).toHaveLength(2);
  });
});

describe('the product model aliases', () => {
  it('define the short names for Anthropic alone, so no other vendor is sent them', () => {
    expect(Object.keys(PRODUCT_MODEL_ALIASES)).toEqual(['anthropic']);
    expect(Object.keys(PRODUCT_MODEL_ALIASES['anthropic']!).sort()).toEqual([
      'haiku',
      'opus',
      'sonnet',
    ]);
  });
});
