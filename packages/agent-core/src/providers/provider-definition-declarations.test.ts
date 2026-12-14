import { describe, expect, it } from 'vitest';
import { createProviderFromConfig } from './provider-factory.js';
import { createScriptedProvider } from '../testing/scripted-provider.js';
import { createScriptedManagedProvider } from '../testing/scripted-managed-provider.js';
import { credentialMustBeReference } from '../interfaces/provider-definition.js';
import type { IProviderDefinition } from '../interfaces/provider-definition.js';
import type { TExecutionProvider } from '../interfaces/managed-provider.js';

const stepProvider = createScriptedProvider([]).provider;
const managedProvider = createScriptedManagedProvider([], { name: 'fake' }).provider;

function fake(
  build: () => TExecutionProvider,
  overrides: Partial<IProviderDefinition<TExecutionProvider>> = {},
): IProviderDefinition<TExecutionProvider> {
  return { type: 'fake', createProvider: build, ...overrides };
}

describe('definition declarations at construction', () => {
  const held = fake(() => stepProvider, {
    credentialRequirement: { anyOf: ['apiKey'], held: 'reference' },
  });

  it('refuses a profile that holds the secret text for a reference-held definition', () => {
    expect(() =>
      createProviderFromConfig({ name: 'fake', model: 'm', apiKey: 'secret-text' }, [held]),
    ).toThrow(/credential reference/);
  });

  it('accepts an environment reference or a resolved host reference', () => {
    expect(
      createProviderFromConfig(
        { name: 'fake', model: 'm', apiKey: 'resolved', apiKeyEnv: 'FAKE_KEY' },
        [held],
      ),
    ).toBe(stepProvider);
    expect(
      createProviderFromConfig(
        { name: 'fake', model: 'm', apiKey: 'resolved', apiKeyRef: { service: 's', account: 'a' } },
        [held],
      ),
    ).toBe(stepProvider);
  });

  it('lets a definition without the declaration hold the secret text', () => {
    const open = fake(() => stepProvider, { credentialRequirement: { anyOf: ['apiKey'] } });
    expect(createProviderFromConfig({ name: 'fake', model: 'm', apiKey: 'text' }, [open])).toBe(
      stepProvider,
    );
  });

  it('refuses a provider whose kind differs from the declaration, in both directions', () => {
    expect(() =>
      createProviderFromConfig({ name: 'fake', model: 'm' }, [
        fake(() => stepProvider, { executionKind: 'managed-run' }),
      ]),
    ).toThrow(/declares execution kind managed-run but built a model-step/);
    expect(() =>
      createProviderFromConfig({ name: 'fake', model: 'm' }, [fake(() => managedProvider)]),
    ).toThrow(/declares execution kind model-step but built a managed-run/);
    expect(
      createProviderFromConfig({ name: 'fake', model: 'm' }, [
        fake(() => managedProvider, { executionKind: 'managed-run' }),
      ]),
    ).toBe(managedProvider);
  });
});

describe('credentialMustBeReference', () => {
  it('answers from the declaration or from the host', () => {
    const held = fake(() => stepProvider, {
      credentialRequirement: { anyOf: ['apiKey'], held: 'reference' },
    });
    const open = fake(() => stepProvider, { requiresApiKey: true });
    expect(credentialMustBeReference(held)).toBe(true);
    expect(credentialMustBeReference(open)).toBe(false);
    expect(credentialMustBeReference(open, { requireReference: true })).toBe(true);
    expect(credentialMustBeReference(undefined)).toBe(false);
  });
});
