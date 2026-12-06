// One Node bundle of the server. Every SDK import resolves from the same source tree, so the image
// ships one file and no workspace.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../packages/', import.meta.url));
await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/server.cjs',
  format: 'cjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  logLevel: 'warning',
  external: ['koffi', 'better-sqlite3', 'ws', 'bufferutil', 'utf-8-validate'],
  plugins: [
    {
      name: 'workspace-sdk',
      setup(builder) {
        builder.onResolve({ filter: /^@robota-sdk\// }, (args) => {
          const [, name, ...subpath] = args.path.split('/');
          const dir = join(root, name);
          const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
          const exported = manifest.exports[subpath.length ? './' + subpath.join('/') : '.'];
          if (!exported?.source) throw new Error('Missing workspace source export: ' + args.path);
          return { path: join(dir, exported.source) };
        });
      },
    },
  ],
});
