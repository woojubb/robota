/**
 * The library's package writes the shapes of secrets down again, because it may not depend on the SDK.
 * Here, where both are at hand, the two are held against each other.
 */
import { containsSensitiveMemoryContent } from '@robota-sdk/agent-framework';
import { carriesSecretValue } from '@robota-sdk/knowledge-wiki';
import { describe, expect, it } from 'vitest';

const mixed = 'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Jj9Kk1Mm2Nn3';
const digits = '0123456789ABCDEF';
const values = [
  '123-45-6789',
  '4111 1111 1111 1111',
  '4111111111111111',
  `sk-${'a'.repeat(20)}`,
  `sk-ant-${'a'.repeat(20)}`,
  `sk-proj-${'a'.repeat(20)}`,
  ...['ghp', 'gho', 'ghu', 'ghs', 'ghr'].map((kind) => `${kind}_${'a'.repeat(30)}`),
  `github_pat_${'a'.repeat(22)}`,
  `AKIA${digits}`,
  `AIza${'a'.repeat(35)}`,
  ...['xoxb', 'xoxp', 'xoxa'].map((kind) => `${kind}-${'a'.repeat(10)}`),
  `glpat-${'a'.repeat(20)}`,
  `npm_${'a'.repeat(36)}`,
  `sk_live_${'a'.repeat(16)}`,
  `rk_live_${'a'.repeat(16)}`,
  ['eyJ'.padEnd(12, 'a'), 'b'.repeat(9), 'c'.repeat(9)].join('.'),
  mixed.slice(0, 24),
  ['-----BEGIN', 'RSA PRIVATE', 'KEY-----'].join(' '),
];

describe('the shapes of secrets', () => {
  it.each(values)('are the same to the SDK and to the library: %s', (value) => {
    expect(containsSensitiveMemoryContent(`Kept: ${value}`)).toBe(true);
    expect(carriesSecretValue(`Kept: ${value}`)).toBe(true);
  });

  it.each([mixed.slice(0, 23), '4111-1111', `sk-${'a'.repeat(19)}`, '123-456-789'])(
    'are missed by both where nothing is one: %s',
    (value) => {
      expect(containsSensitiveMemoryContent(value)).toBe(false);
      expect(carriesSecretValue(value)).toBe(false);
    },
  );
});
