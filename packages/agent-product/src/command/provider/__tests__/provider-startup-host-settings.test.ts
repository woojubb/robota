import { expect, it, vi } from 'vitest';
import { ProviderConfigError } from '@robota-sdk/agent-framework';
import type { IProviderDefinition } from '@robota-sdk/agent-core';

import { ensureProviderConfig } from '../provider-startup.js';

it('requires host settings access before provider startup', async () => {
  await expect(
    ensureProviderConfig(
      process.cwd(),
      {} as never,
      async () => '',
      { writeLine: () => undefined, writeError: () => undefined } as never,
      [],
      { formatError: () => 'Provider is not configured.' },
    ),
  ).rejects.toThrow('Provider startup requires host settings sources and stores.');
});

const message = 'Use a model API key or sign in separately to use a subscription.';
const definition: IProviderDefinition = {
  type: 'managed',
  defaults: { model: 'model', apiKey: '$ENV:DEFAULT_KEY' },
  credentialRequirement: {
    anyOf: ['apiKey'],
    held: 'reference',
    incompatible: { environmentNames: [], prefixes: ['subscription-'], message },
  },
  createProvider: () => {
    throw new Error('Startup must not create a provider.');
  },
};
const providers = {
  broken: { type: 'managed', model: 'model', apiKey: '$ENV:CUSTOM_KEY' },
  working: { type: 'managed', model: 'model', apiKey: '$ENV:DEFAULT_KEY' },
};

it.each([
  { source: 'active selection', settings: { currentProvider: 'broken', providers } },
  {
    source: 'explicit selection',
    settings: { currentProvider: 'working', providers },
    provider: 'broken',
  },
  {
    source: 'legacy selection',
    settings: { provider: { name: 'managed', apiKey: '$ENV:CUSTOM_KEY' } },
  },
  { source: 'environment default', settings: {}, defaultKey: 'subscription-synthetic-secret' },
])(
  'reports the incompatible $source before prompting or choosing another key',
  async ({ settings, provider, defaultKey }) => {
    const prompt = vi.fn(async () => '');
    const output = vi.fn();
    await expect(
      ensureProviderConfig(
        '/fixture',
        {
          provider,
          settingsSources: [
            {
              kind: 'host',
              scope: 'user',
              displayName: 'fixture',
              read: () => JSON.stringify(settings),
            },
          ],
          settingsStores: [],
        },
        prompt,
        { writeLine: output, writeError: output } as never,
        [definition],
        {
          formatError: () => 'Configure a provider.',
          isInteractive: () => true,
          env: {
            CUSTOM_KEY: 'subscription-synthetic-secret',
            DEFAULT_KEY: defaultKey ?? 'synthetic-key',
          },
        },
      ),
    ).rejects.toThrow(new ProviderConfigError(message));
    expect(prompt).not.toHaveBeenCalled();
    expect(output).not.toHaveBeenCalled();
  },
);

it('checks only the selected profile and leaves incompatible inactive profiles untouched', async () => {
  await expect(
    ensureProviderConfig(
      '/fixture',
      {
        provider: 'working',
        settingsSources: [
          {
            kind: 'host',
            scope: 'user',
            displayName: 'fixture',
            read: () => JSON.stringify({ currentProvider: 'broken', providers }),
          },
        ],
        settingsStores: [],
        env: { DEFAULT_KEY: 'synthetic-key', CUSTOM_KEY: 'subscription-synthetic-secret' },
      },
      async () => '',
      { writeLine: () => undefined, writeError: () => undefined } as never,
      [definition],
      { formatError: () => 'Provider is not configured.' },
    ),
  ).resolves.toBeUndefined();
});
