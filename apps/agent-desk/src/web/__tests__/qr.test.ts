import { describe, expect, it } from 'vitest';

import { encodeQr, MAX_QR_BYTES } from '../qr/qr';
import known from './__fixtures__/qr.json';

const rows = (text: string) =>
  encodeQr(text).map((row) => row.map((dark) => (dark ? '1' : '0')).join(''));

describe('encodeQr', () => {
  // The fixture comes from another encoder, so a mistake here cannot agree with itself.
  it.each(known)('draws the known matrix of $text', ({ text, rows: expected }) => {
    expect(rows(text)).toEqual(expected);
  });

  it('covers every version this encoder has', () => {
    expect([...new Set(known.map(({ rows: { length } }) => length))]).toEqual([21, 25, 29, 33]);
  });

  it('refuses what does not fit instead of drawing a code that reads wrong', () => {
    expect(encodeQr('a'.repeat(MAX_QR_BYTES))).toHaveLength(33);
    expect(() => encodeQr('a'.repeat(MAX_QR_BYTES + 1))).toThrow(RangeError);
  });
});
