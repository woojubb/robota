// One Node bundle for the server and one browser script for the console. The bundle resolves every
// SDK import from the same source tree.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../packages/', import.meta.url));
mkdirSync('dist/console', { recursive: true });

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

await build({
  entryPoints: ['src/console/app.ts'],
  outfile: 'dist/console/app.js',
  format: 'iife',
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  minify: true,
  logLevel: 'warning',
});
for (const file of ['index.html', 'style.css'])
  copyFileSync(join('src/console', file), join('dist/console', file));
