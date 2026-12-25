import { defineConfig } from 'tsdown';

const outExtensions = ({ format }: { format: string }) => ({
  js: format === 'cjs' ? '.cjs' : '.js',
  dts: format === 'cjs' ? '.d.cts' : '.d.ts',
});

export default defineConfig({
  // The worker is not a separate entry. Something would have to locate it on disk at runtime, and a
  // downstream bundler that inlines this package moves "next to me" one package along. Worker mode
  // is entered through `runSubagentWorkerMain()` from the composition root's own entry, so there is
  // no second artifact and no path to get wrong.
  entry: {
    index: 'src/index.ts',
  },
  format: { esm: {}, cjs: {} },
  outDir: 'dist/node',
  platform: 'node',
  sourcemap: false,
  treeshake: true,
  minify: true,
  dts: true,
  outExtensions,
  clean: true,
  deps: { neverBundle: [/^@robota-sdk\/.*/, /^node:.*/] },
});
