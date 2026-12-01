import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const entry = fileURLToPath(new URL('../harness/cli-replay-smoke.mjs', import.meta.url));
const contract = {
  endpoint: 'https://openrouter.ai/api/v1/chat/completions',
  provider: 'deepinfra/turbo',
  model: 'meta-llama/llama-3.3-70b-instruct',
  validUntil: new Date(Date.now() + 600_000).toISOString(),
  sharedCapacityOnly: true,
  evidence: {
    limits: 'https://openrouter.ai/limits',
    pricing: 'https://openrouter.ai/pricing',
    routing: 'https://openrouter.ai/routing',
  },
};

it.each([
  [[], contract, 'synthetic-auth-canary'],
  [
    ['--live'],
    { ...contract, endpoint: 'https://example.invalid/api/v1/chat/completions' },
    'synthetic-auth-canary',
  ],
  [['--live'], { ...contract, provider: 'deepinfra' }, 'synthetic-auth-canary'],
  [['--live'], { ...contract, sharedCapacityOnly: false }, 'synthetic-auth-canary'],
  [['--live'], { ...contract, validUntil: new Date(0).toISOString() }, 'synthetic-auth-canary'],
  [['--live'], contract, ''],
])(
  'refuses invalid or unapproved source smoke configuration without emitting inputs',
  (flags, input, key) => {
    const proc = spawnSync(process.execPath, [entry, ...flags], {
      env: { ROBOTA_LIVE_CHAT_CONTRACT: JSON.stringify(input), ROBOTA_LIVE_CHAT_API_KEY: key },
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
