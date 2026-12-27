import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

export default withNextIntl({
  output: 'export',
  transpilePackages: ['@robota-sdk/product-design'],
  // Static export can't run the Image Optimization API at runtime; make the strategy
  // explicit (parity with apps/docs) so `next/image` resolves unoptimized assets.
  images: { unoptimized: true },
} satisfies NextConfig);
