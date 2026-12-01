import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const entry = fileURLToPath(new URL('../harness/cli-replay-smoke.mjs', import.meta.url));
const publicBounds = {
  endpoint: 'https://api.anthropic.com/v1/messages',
  model: 'claude-haiku-4-5-20251001',
  maxPromptTokens: 200_000,
  maxOutputTokens: 64_000,
  maxPromptNanoUsdPerToken: 1_250,
  maxOutputNanoUsdPerToken: 5_000,
};

it.each([
  ['without live opt-in', [], publicBounds],
  [
    'for a different host',
    ['--live'],
    { ...publicBounds, endpoint: 'https://example.invalid/v1/messages' },
  ],
  ['for an alias', ['--live'], { ...publicBounds, model: 'claude-haiku-4-5' }],
  ['for an understated prompt limit', ['--live'], { ...publicBounds, maxPromptTokens: 10_000 }],
  [
    'for an understated write rate',
    ['--live'],
    { ...publicBounds, maxPromptNanoUsdPerToken: 1_000 },
  ],
  ['for a missing tariff', ['--live'], { ...publicBounds, maxOutputNanoUsdPerToken: undefined }],
])(
  'refuses the capped smoke %s without printing configuration or credentials',
  (_label, flags, contract) => {
    const canary = 'synthetic-smoke-auth-canary';
    const proc = spawnSync(process.execPath, [entry, ...flags], {
      env: {
        ROBOTA_LIVE_MESSAGES_CONTRACT: JSON.stringify(contract),
        ROBOTA_LIVE_MESSAGES_API_KEY: canary,
      },
      encoding: 'utf8',
      timeout: 5_000,
    });
    expect(proc.status).toBe(1);
    expect(proc.stdout).toBe('');
    expect(proc.stderr).toBe(
      'Capped source CLI smoke failed. Request content and credentials were not logged.\n',
    );
  },
);
