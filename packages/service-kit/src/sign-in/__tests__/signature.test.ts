import { expect, it } from 'vitest';

import { signature } from '../digests.js';

it('a signature holds for one secret, one purpose and one text', async () => {
  const secret = 's'.repeat(32);
  const signed = await signature(secret, 'stop', 'letters.x');
  expect(signed).toMatch(/^[\w-]{43}$/u);
  expect(await signature(secret, 'stop', 'letters.x')).toBe(signed);
  for (const [other, purpose, text] of [
    ['t'.repeat(32), 'stop', 'letters.x'],
    [secret, 'session', 'letters.x'],
    [secret, 'stop', 'letters.y'],
  ] as const)
    expect(await signature(other, purpose, text)).not.toBe(signed);
});
