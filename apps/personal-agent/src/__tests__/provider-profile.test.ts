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
