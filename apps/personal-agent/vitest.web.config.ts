import { designAssets } from '@robota-sdk/product-design/vite';
import { mergeConfig } from 'vitest/config';
import { fromSource } from '../../vitest.shared';
export default mergeConfig(fromSource, {
  plugins: [designAssets],
  test: {
    include: ['web/**/*.test.{ts,tsx}'],
    environment: 'node',
    setupFiles: ['./web/testing/setup.ts'],
  },
});
