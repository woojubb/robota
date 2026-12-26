import { expect, it, vi } from 'vitest';

import { createScriptedProvider } from '../testing/scripted-provider.js';
import { createProviderFromConfig } from './provider-factory.js';

const LONGEST = 2_147_483_647;

it.each([
  { set: 750, given: 750 },
  { set: LONGEST, given: LONGEST },
  { set: LONGEST + 1, given: LONGEST },
  { set: Infinity, given: LONGEST },
])('a provider set to time out after $set ms is built with $given', ({ set, given }) => {
  const createProvider = vi.fn(() => createScriptedProvider([]).provider);
  createProviderFromConfig({ name: 'fake', model: 'm', timeout: set }, [
    { type: 'fake', createProvider },
  ]);
  expect(createProvider).toHaveBeenCalledWith({ name: 'fake', model: 'm', timeout: given });
});
