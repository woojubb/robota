import { expect, it, vi } from 'vitest';

import { createScriptedProvider } from '../testing/scripted-provider.js';
import { createProviderFromConfig } from './provider-factory.js';

import type { IProviderDefinitionConfig } from '../interfaces/provider-definition.js';

const LONGEST = 2_147_483_647;

it.each([
  { set: 750, given: 750 },
  { set: LONGEST, given: LONGEST },
  { set: LONGEST + 1, given: LONGEST },
  { set: 1.5, given: 2 },
])('a provider set to time out after $set ms is built with $given', ({ set, given }) => {
  const createProvider = vi.fn(() => createScriptedProvider([]).provider);
  createProviderFromConfig({ name: 'fake', model: 'm', timeout: set }, [
    { type: 'fake', createProvider },
  ]);
  expect(createProvider).toHaveBeenCalledWith({ name: 'fake', model: 'm', timeout: given });
});

it.each([0, -1, NaN, Infinity])(
  'a provider set to time out after %d ms is built without a timeout',
  (set) => {
    const createProvider = vi.fn((_config: IProviderDefinitionConfig) => {
      return createScriptedProvider([]).provider;
    });
    createProviderFromConfig({ name: 'fake', model: 'm', timeout: set }, [
      { type: 'fake', createProvider },
    ]);
    expect(createProvider.mock.calls).toStrictEqual([[{ name: 'fake', model: 'm' }]]);
  },
);
