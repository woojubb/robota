// Resolve every SDK import from the same source tree, including published peer ranges in product
// packages. The runtime image ships the resulting Node bundle without workspace or browser tools.
import { build } from 'esbuild';
import { dirname, join } from 'node:path';
import {
  workspaceSdkFile,
  workspaceSdkManifests,
} from '../../scripts/dev/workspace-sdk-manifests.mjs';

const manifests = workspaceSdkManifests(new URL('../../', import.meta.url));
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
          const { path } = workspaceSdkFile(manifests, args.path);
          // Only the pinned HTTPS adapter is part of this workload; other Node exports bring
          // filesystem OAuth locks and native stdio backends the managed runtime never uses.
          return args.path === '@robota-sdk/agent-mcp/node'
            ? { path: join(dirname(path), 'node/http-egress.ts') }
            : { path };
        });
      },
    },
  ],
});
