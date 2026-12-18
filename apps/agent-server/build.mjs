// Node bundles of the server: every role in `server.cjs`, and the executor alone in `executor.cjs` for
// the container image. Every SDK import resolves from the same source tree, so each ships as one file
// with no workspace.
import { build } from 'esbuild';
import {
  workspaceSdkFile,
  workspaceSdkManifests,
} from '../../scripts/dev/workspace-sdk-manifests.mjs';

const manifests = workspaceSdkManifests(new URL('../../', import.meta.url));
await build({
  entryPoints: { server: 'src/main.ts', executor: 'src/executor-main.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  format: 'cjs',
  bundle: true,
  platform: 'node',
  target: 'node22',
  logLevel: 'warning',
  external: ['better-sqlite3', 'ws', 'bufferutil', 'utf-8-validate'],
  plugins: [
    {
      // The image ships one file and no native addons. The SDK loads the native FFI library only
      // inside the file-lock and Windows helpers, which the server never calls, so it resolves to a
      // stub that refuses if it ever is.
      name: 'no-native-ffi',
      setup(builder) {
        builder.onResolve({ filter: /^koffi$/ }, () => ({
          path: 'koffi',
          namespace: 'no-native-ffi',
        }));
        builder.onLoad({ filter: /.*/, namespace: 'no-native-ffi' }, () => ({
          loader: 'js',
          contents:
            "const refuse = () => { throw new Error('Native FFI is not available in this server image'); };\n" +
            'module.exports = { load: refuse, errno: refuse, pointer: refuse, opaque: refuse, struct: refuse, out: refuse, sizeof: refuse, os: { errno: {} } };',
        }));
      },
    },
    {
      name: 'workspace-sdk',
      setup(builder) {
        builder.onResolve({ filter: /^@robota-sdk\// }, ({ path }) => ({
          path: workspaceSdkFile(manifests, path).path,
        }));
      },
    },
  ],
});
