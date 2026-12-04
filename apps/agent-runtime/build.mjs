// Resolve every SDK import from the same source tree, including published peer ranges in product
// packages. The runtime image ships the resulting Node bundle without workspace or browser tools.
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
  // Native tool and transport backends are lazy-loaded by their host adapters. This runtime
  // exposes neither local tools nor stdio transports.
  external: ['koffi', 'better-sqlite3', 'ws', 'bufferutil', 'utf-8-validate'],
  plugins: [
    {
      name: 'workspace-sdk',
      setup(builder) {
        builder.onResolve({ filter: /^@robota-sdk\// }, (args) => {
          const [, name, ...subpath] = args.path.split('/');
          const dir = join(root, name);
          // Only the pinned HTTPS adapter is part of this workload; other Node exports bring
          // filesystem OAuth locks and native stdio backends the managed runtime never uses.
          if (args.path === '@robota-sdk/agent-mcp/node')
            return { path: join(dir, 'src/node/http-egress.ts') };
          const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
          const exported = manifest.exports[subpath.length ? './' + subpath.join('/') : '.'];
          if (!exported?.source) throw new Error('Missing workspace source export: ' + args.path);
          return { path: join(dir, exported.source) };
        });
      },
    },
  ],
});
