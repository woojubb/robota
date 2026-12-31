import { describe, expect, it, vi } from 'vitest';

const identity = vi.hoisted(() => ({
  displayName: 'Selected Product',
  websiteUrl: undefined as string | undefined,
  repositoryUrl: undefined as string | undefined,
}));
vi.mock('@/lib/product-config.generated', () => ({ productPublicConfig: { identity } }));

import { getOgCopy } from '@/lib/og-image';
import expected from './__fixtures__/og-copy.json';
import { GET as englishImage, dynamic as englishMode } from './og-en.png/route';
import { GET as koreanImage, dynamic as koreanMode } from './og-ko.png/route';

describe('localized exported social images', () => {
  it('uses the selected product identity in both locales', () => {
    expect(getOgCopy('en').brand).toBe('Selected Product');
    expect(getOgCopy('ko').brand).toBe('Selected Product');
    expect(getOgCopy('ko').heading).toContain(expected.koHeadingWord);
    expect(getOgCopy('en').footer).toContain('Provider charges');
    expect(getOgCopy('ko').license).toContain(expected.koLicense);
    expect(getOgCopy('en').paths.map((item) => item.label)).toEqual(['SDK', 'CLI']);
  });

  it.each(['ko', 'en'] as const)('promotes both services on the official %s preview', (locale) => {
    const original = { ...identity };
    try {
      identity.websiteUrl = 'https://robota.io';
      identity.repositoryUrl = 'https://github.com/woojubb/robota';
      expect(getOgCopy(locale).paths.map((item) => item.label)).toEqual(['Robota Console', 'Robota Desk']);
    } finally {
      Object.assign(identity, original);
    }
  });

  it.each([
    ['en', englishImage, englishMode],
    ['ko', koreanImage, koreanMode],
  ] as const)('exports a %s 1200 × 630 PNG', async (_locale, render, mode) => {
    expect(mode).toBe('force-static');
    const response = await render();
    expect(response.headers.get('content-type')).toContain('image/png');
    const buffer = Buffer.from(await response.arrayBuffer());
    expect(buffer.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    expect(buffer.readUInt32BE(16)).toBe(1200);
    expect(buffer.readUInt32BE(20)).toBe(630);
  });
});
