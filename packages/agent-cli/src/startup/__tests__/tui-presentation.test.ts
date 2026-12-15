/**
 * The terminal UI's seam to the product receives every provider definition as composed, so a
 * profile of a managed definition is judged by the session's capability, not hidden as unknown.
 */
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import { describe, expect, it, vi } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { createProductTuiCliAdapter } from '../tui-presentation.js';

import type { TProviderDefinition } from '@robota-sdk/agent-core';
import type { ITuiPresentationFactories } from '../tui-presentation.js';

describe('createProductTuiCliAdapter', () => {
  it('hands the definitions through unfiltered, a managed-run definition included', () => {
    const modelStep: TProviderDefinition = {
      type: 'vendor-a',
      defaults: { model: 'a-model' },
      requiresApiKey: false,
      createProvider: () => {
        throw new Error('not built');
      },
    };
    const managed: TProviderDefinition = {
      type: 'vendor-managed',
      executionKind: 'managed-run',
      createProvider: () => createScriptedManagedProvider([{ reply: 'done' }]).provider,
    };
    const definitions = [modelStep, managed];
    const create = vi.fn(() => ({}) as never);

    createProductTuiCliAdapter(create as ITuiPresentationFactories['createDefaultTuiCliAdapter'], {
      productRuntime: createTestProductRuntime(),
      providerDefinitions: definitions,
      reloadPluginCommandSource: () => undefined,
    });

    const options = (create.mock.calls[0] as unknown as [{ providerDefinitions: unknown }])[0];
    expect(options.providerDefinitions).toEqual(definitions);
    expect(options.providerDefinitions).toContain(managed);
  });
});
