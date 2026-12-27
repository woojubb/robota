import type { IProviderCredentialRequirement } from '@robota-sdk/agent-core';

/** Hosts can validate an API key without loading the optional vendor SDK. */
export const ANTHROPIC_API_KEY_REQUIREMENT = {
  anyOf: ['apiKey'],
  incompatible: {
    environmentNames: ['CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_REFRESH_TOKEN'],
    prefixes: ['sk-ant-oat'],
    message:
      'Use a Console API key for this provider. To use your subscription, sign in directly with Claude Code. A setup-token is not an API key.',
  },
} as const satisfies IProviderCredentialRequirement;
