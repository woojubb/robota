import { describe, expect, it } from 'vitest';

import { carriesSecretValue } from '../index.js';
import korean from './__fixtures__/korean.json';

const key = ['sk', 'ant', 'a'.repeat(24)].join('-');

describe('a secret is judged by its value', () => {
  it.each([
    'Change the bank password',
    'A one-time token expires in ten minutes.',
    'token-refusal-test is the name of a file',
    'Flight KE123 on 2026-12-19 at 10:30',
    'Order number 1234 5678 1234 5678',
    'The door code is kept in the 2nd drawer',
    ...korean.words,
  ])('keeps "%s"', (text) => {
    expect(carriesSecretValue(text)).toBe(false);
  });

  it.each([
    'password=abc',
    'api_key: 1',
    `Sign in with ${key}`,
    '-----BEGIN PRIVATE KEY-----',
    'Card 4111-1111-1111-1111',
    'Order 1234 5678 1234 5678 paid with 3782 822463 10005',
    'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8',
    ...korean.values,
  ])('does not keep "%s"', (text) => {
    expect(carriesSecretValue(text)).toBe(true);
  });
});
