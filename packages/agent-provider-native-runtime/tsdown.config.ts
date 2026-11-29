import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts'],
  format: { esm: {} },
  outDir: 'dist/node',
  platform: 'node',
  clean: true,
  dts: true,
  sourcemap: false,
  treeshake: true,
  outExtensions: () => ({ js: '.js', dts: '.d.ts' }),
  deps: {
    neverBundle: [
      /^@robota-sdk\//u,
      /^@anthropic-ai\//u,
      /^@modelcontextprotocol\//u,
      /^zod(?:\/|$)/u,
    ],
  },
});
