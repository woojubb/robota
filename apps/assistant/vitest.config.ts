import { designAssets } from '@robota-sdk/product-design/vite';
import { mergeConfig } from 'vitest/config';
import { fromSource } from '../../vitest.shared';

export default mergeConfig(fromSource, {
  plugins: [designAssets],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: ['./src/web/__tests__/setup.ts'],
  },
});
