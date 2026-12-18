import { expect, it } from 'vitest';
import { createProviderFromProfile, providerFromLaunchEnvironment } from '../provider.js';

it('builds the Vercel AI Gateway provider from a profile that names no base URL', () => {
  const provider = createProviderFromProfile(
    { type: 'vercel-ai-gateway', model: 'deepseek/deepseek-v4.1-flash', apiKeyEnv: 'GATEWAY_KEY' },
    { GATEWAY_KEY: 'fixture-key' },
  );
  expect(provider.name).toBe('vercel-ai-gateway');
});

it('takes the gateway type from a launcher without a base URL', () => {
  expect(
    providerFromLaunchEnvironment({
      PERSONAL_AGENT_PROVIDER: 'vercel-ai-gateway',
      PERSONAL_AGENT_MODEL: 'deepseek/deepseek-v4.1-flash',
      PERSONAL_AGENT_BASE_URL: '',
      PERSONAL_AGENT_API_KEY_ENV: 'AI_GATEWAY_API_KEY',
    }),
  ).toEqual({
    type: 'vercel-ai-gateway',
    model: 'deepseek/deepseek-v4.1-flash',
    apiKeyEnv: 'AI_GATEWAY_API_KEY',
  });
});

it('states the launcher window for the launched model', () => {
  const profile = providerFromLaunchEnvironment({
    PERSONAL_AGENT_PROVIDER: 'openai',
    PERSONAL_AGENT_MODEL: 'gateway/model-a',
    PERSONAL_AGENT_API_KEY_ENV: 'GATEWAY_KEY',
    PERSONAL_AGENT_CONTEXT_WINDOW: '262144',
  });
  expect(profile?.options).toEqual({ models: { 'gateway/model-a': { contextWindow: 262_144 } } });
  const provider = createProviderFromProfile(profile!, { GATEWAY_KEY: 'fixture-key' });
  expect(provider.modelLimits?.('gateway/model-a')?.contextWindow).toBe(262_144);
});

it('states the launcher window to a gateway provider, whose models no table lists', () => {
  const profile = providerFromLaunchEnvironment({
    PERSONAL_AGENT_PROVIDER: 'vercel-ai-gateway',
    PERSONAL_AGENT_MODEL: 'deepseek/deepseek-v4.1-flash',
    PERSONAL_AGENT_API_KEY_ENV: 'AI_GATEWAY_API_KEY',
    PERSONAL_AGENT_CONTEXT_WINDOW: '262144',
  });
  const provider = createProviderFromProfile(profile!, { AI_GATEWAY_API_KEY: 'fixture-key' });
  expect(provider.modelLimits?.('deepseek/deepseek-v4.1-flash')?.contextWindow).toBe(262_144);
});

it('refuses a launcher window that is not a positive whole number', () => {
  for (const value of ['0', '-1', '1.5', 'large']) {
    expect(() =>
      providerFromLaunchEnvironment({
        PERSONAL_AGENT_PROVIDER: 'openai',
        PERSONAL_AGENT_MODEL: 'gateway/model-a',
        PERSONAL_AGENT_CONTEXT_WINDOW: value,
      }),
    ).toThrow('PERSONAL_AGENT_CONTEXT_WINDOW');
  }
});

it('passes the model facts a profile states to the provider it builds', () => {
  const profile = {
    type: 'openai',
    model: 'gateway/model-a',
    apiKeyEnv: 'GATEWAY_KEY',
    options: { models: { 'gateway/model-a': { contextWindow: 262_144, maxOutput: 8_192 } } },
  };
  const provider = createProviderFromProfile(profile, { GATEWAY_KEY: 'fixture-key' });
  expect(provider.modelLimits?.('gateway/model-a')).toEqual({
    contextWindow: 262_144,
    maxOutput: 8_192,
  });
  expect(provider.modelLimits?.('gateway/unstated')).toBeUndefined();
});

it('refuses a stated model fact it cannot read, naming the key', () => {
  expect(() =>
    createProviderFromProfile(
      {
        type: 'openai',
        model: 'm',
        apiKeyEnv: 'GATEWAY_KEY',
        options: { models: { m: { contextWindow: 'large' } } },
      },
      { GATEWAY_KEY: 'fixture-key' },
    ),
  ).toThrow(/models\.m\.contextWindow/u);
});
