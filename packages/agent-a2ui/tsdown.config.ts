import { builtinModules } from 'node:module';

import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { index: 'src/index.ts', react: 'src/react.tsx' },
  format: { esm: {}, cjs: {} },
  outDir: 'dist',
  platform: 'neutral',
  clean: true,
  dts: true,
  sourcemap: false,
  treeshake: true,
  minify: true,
  outExtensions: ({ format }) => ({
    js: format === 'cjs' ? '.cjs' : '.js',
    dts: format === 'cjs' ? '.d.cts' : '.d.ts',
  }),
  deps: {
    dts: { alwaysBundle: [/^@a2ui\/web_core/], neverBundle: [/^react($|\/)/, /^zod($|\/)/] },
    neverBundle: [/^@robota-sdk\/.*/, /^@a2ui\//, /^node:/, /^react($|\/)/, ...builtinModules],
  },
});
