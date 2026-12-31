import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ImageResponse } from 'next/og';
import React from 'react';
import { homeCopy } from '@/components/homeCopy';
import enOg from '@/messages/og/en.json';
import koOg from '@/messages/og/ko.json';
import { hostedProducts } from './marketing';
import { productPublicConfig } from './product-config.generated';

type OgLocale = 'en' | 'ko';

/** The social image's text per locale; the brand comes from the selected product. */
const ogCopy: Record<OgLocale, typeof enOg> = { en: enOg, ko: koOg };

export function getOgCopy(locale: OgLocale) {
  const brand = productPublicConfig.identity.displayName || 'Agent SDK + CLI';
  const hosted = hostedProducts(locale);
  const copy = ogCopy[locale];
  const paths = hosted
    ? [
        { label: hosted.console.name, text: homeCopy[locale].hosted.console.body },
        { label: hosted.desk.name, text: homeCopy[locale].hosted.desk.body },
      ]
    : [{ label: 'SDK', text: copy.sdk }, { label: 'CLI', text: copy.cli }];
  return { brand, ...copy, heading: hosted ? homeCopy[locale].hosted.title : copy.heading, paths };
}

const colors = {
  background: '#1c1c1e',
  panel: '#282829',
  border: '#454549',
  accent: '#a5bffa',
  white: '#fdfdfc',
  muted: '#d4d4d6',
};

export async function renderOgImage(locale: OgLocale): Promise<ImageResponse> {
  const copy = getOgCopy(locale);
  const font = await readFile(join(process.cwd(), 'src/assets/og-fonts/korean-bold.otf'));

  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '54px 66px 49px',
        backgroundColor: colors.background,
        color: colors.white,
        fontFamily: 'OgKorean',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'flex-end', width: 48, height: 48, padding: 12, border: `2px solid ${colors.accent}`, borderRadius: 10, marginRight: 17 }}>
            <div style={{ width: 5, height: 17, backgroundColor: colors.accent, borderRadius: 2, marginRight: 5 }} />
            <div style={{ width: 5, height: 23, backgroundColor: colors.accent, borderRadius: 2, marginRight: 5 }} />
            <div style={{ width: 5, height: 14, backgroundColor: colors.accent, borderRadius: 2 }} />
          </div>
          <div style={{ fontSize: copy.brand.length > 22 ? 27 : 37, fontWeight: 700, letterSpacing: -1 }}>
            {copy.brand}
          </div>
        </div>
        <div style={{ display: 'flex', padding: '6px 20px', border: `1px solid ${colors.border}`, borderRadius: 18, backgroundColor: colors.panel, color: colors.accent, fontSize: 17 }}>
          {copy.badge}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', marginTop: 48 }}>
        <div style={{ fontSize: locale === 'ko' ? 56 : 54, fontWeight: 700, letterSpacing: -2, lineHeight: 1.18 }}>
          {copy.heading}
        </div>
        <div style={{ color: colors.muted, fontSize: 30, marginTop: 21 }}>
          {copy.subheading}
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column' }}>
        <div style={{ width: '100%', height: 2, backgroundColor: colors.border, marginBottom: 34 }} />
        <div style={{ display: 'flex' }}>
          {copy.paths.map(({ label, text }, index) => (
            <div
              key={label}
              style={{
                display: 'flex',
                flexDirection: 'column',
                width: 520,
                height: 144,
                padding: '18px 24px',
                marginRight: index === 0 ? 24 : 0,
                border: `1px solid ${colors.border}`,
                borderRadius: 16,
                backgroundColor: colors.panel,
              }}
            >
              <div style={{ color: colors.accent, fontSize: 22 }}>{label}</div>
              <div style={{ fontSize: 21, marginTop: 10, lineHeight: 1.34 }}>{text}</div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', color: '#b9b9bb', fontSize: 17 }}>
        <div>{copy.footer}</div>
        <div>{copy.license}</div>
      </div>
    </div>,
    {
      width: 1200,
      height: 630,
      fonts: [{ name: 'OgKorean', data: font, weight: 700, style: 'normal' }],
    },
  );
}
