/**
 * The linear trimmers must be *exactly* the regexes they replaced.
 *
 * The equivalence is checked exhaustively rather than by example: every string over the relevant alphabet up to
 * length 12 is compared against the original `replace(/^[c]+|[c]+$/g, '')` / `replace(/[c]+$/, '')`. That is the
 * property a reviewer needs, because the point of the change was to keep the accepted set identical while
 * removing the quadratic scan.
 */
import { describe, expect, it } from 'vitest';

import { trimEdgeChars, trimTrailingChars } from '../trim-char.js';

const MAX_LEN = 12;

function everyStringOver(alphabet: readonly string[], maxLen: number): string[] {
  const all: string[] = [];
  const walk = (prefix: string): void => {
    all.push(prefix);
    if (prefix.length >= maxLen) return;
    for (const c of alphabet) walk(prefix + c);
  };
  walk('');
  return all;
}

describe('trimEdgeChars', () => {
  it('equals /^-+|-+$/g over every string of a/- up to 12 characters', () => {
    const mismatches = everyStringOver(['a', '-'], MAX_LEN).filter(
      (s) => trimEdgeChars(s, '-') !== s.replace(/^-+|-+$/g, ''),
    );
    expect(mismatches).toEqual([]);
  });

  it('equals /^_+|_+$/g over every string of a/_/- up to 8 characters', () => {
    const mismatches = everyStringOver(['a', '_', '-'], 8).filter(
      (s) => trimEdgeChars(s, '_') !== s.replace(/^_+|_+$/g, ''),
    );
    expect(mismatches).toEqual([]);
  });

  it('treats `chars` as a set, like a character class', () => {
    expect(trimEdgeChars('_-_a-b_-_', '_-')).toBe('a-b');
    expect(trimEdgeChars('___', '_-')).toBe('');
  });
});

describe('trimTrailingChars', () => {
  it('equals /\\/+$/ over every string of a// up to 12 characters', () => {
    const mismatches = everyStringOver(['a', '/'], MAX_LEN).filter(
      (s) => trimTrailingChars(s, '/') !== s.replace(/\/+$/, ''),
    );
    expect(mismatches).toEqual([]);
  });

  it('equals /[_-]+$/g over every string of a/_/- up to 8 characters', () => {
    const mismatches = everyStringOver(['a', '_', '-'], 8).filter(
      (s) => trimTrailingChars(s, '_-') !== s.replace(/[_-]+$/g, ''),
    );
    expect(mismatches).toEqual([]);
  });

  it('leaves leading characters alone', () => {
    expect(trimTrailingChars('///a///', '/')).toBe('///a');
  });
});

describe('linearity', () => {
  // The regexes these functions stand in for need some minutes for a run this long, so the case of a
  // scan that is not linear exceeds the hang bound; it returns, and is reported, within a CI job.
  const PUMP = 1_000_000;

  it('trimEdgeChars leaves a very long run between two other characters alone', () => {
    const value = `x${'-'.repeat(PUMP)}y`;
    expect(trimEdgeChars(value, '-') === value).toBe(true);
  });

  it('trimTrailingChars leaves a very long run between two other characters alone', () => {
    const value = `x${'/'.repeat(PUMP)}y`;
    expect(trimTrailingChars(value, '/') === value).toBe(true);
  });

  it('removes a very long run at an end', () => {
    const run = '-'.repeat(PUMP);
    expect(trimEdgeChars(`${run}x${run}`, '-')).toBe('x');
    expect(trimTrailingChars(`x${run}`, '-')).toBe('x');
  });
});
