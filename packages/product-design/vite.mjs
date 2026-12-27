import { createRequire } from 'node:module';

// Only workspace packages can use the "source" condition here. The controls' source
// requires a CSS compiler. Resolve their published JavaScript when Vite reads its config.
const resolve = createRequire(import.meta.url).resolve;
export const designAssets = {
  name: 'product-design:compiled-controls',
  config: () => ({
    resolve: {
      alias: {
        '@astryxdesign/core/theme': resolve('@astryxdesign/core/theme'),
        '@astryxdesign/core/Drawer': resolve('@astryxdesign/core/Drawer'),
        '@astryxdesign/core/Button': resolve('@astryxdesign/core/Button'),
      },
    },
  }),
};
