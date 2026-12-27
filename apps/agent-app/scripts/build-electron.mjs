import { execFileSync } from 'node:child_process';
import { cpSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, buildSync } from 'esbuild';
import { copyProductIdentity } from './copy-product-identity.mjs';

const appDirectory = fileURLToPath(new URL('../', import.meta.url));
const [mode] = process.argv.slice(2);
if (mode !== undefined && mode !== '--workspace-sdk')
  throw new Error(`Unknown Electron build mode: ${mode}`);
const workspaceSdk = mode === '--workspace-sdk';
const outputDirectory = workspaceSdk
  ? join(appDirectory, 'node_modules', '.cache', 'workspace-sdk', 'electron')
  : join(appDirectory, 'dist', 'electron');

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
// Workspace SDK resolution happens when Electron runs this shell. Emit it without checking its
// SDK imports against the installed versions, whose declarations only describe the released SDK.
const emitFlags = workspaceSdk ? ['--noCheck', '--outDir', outputDirectory] : [];
execFileSync(process.execPath, [tsc, '-p', 'electron/tsconfig.build.json', ...emitFlags], {
  cwd: appDirectory,
  stdio: 'inherit',
});

buildSync({
  absWorkingDir: appDirectory,
  entryPoints: ['electron/secure-preload.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: join(outputDirectory, 'secure-preload.js'),
});
copyProductIdentity({ appDirectory, outputDirectory });
for (const page of ['secret', 'skill']) {
  const destination = join(outputDirectory, page);
  rmSync(destination, { recursive: true, force: true });
  cpSync(join(appDirectory, 'electron', page), destination, { recursive: true });
}

// The packaged main process is one module graph built here, not node_modules for electron-builder to collect. A
// generated product reaches each published SDK package under two names, its own scope's alias and the real name the
// published code requires, and electron-builder keeps only one of them; bundled, both resolve to the one installed
// package. Resolving from the TypeScript entry keeps every import on a package's ES module build, so no package also
// loads as CommonJS. The output is an ES module because CLI code it reaches uses top-level await, and splitting keeps
// what the main process imports lazily lazy. koffi stays installed: it loads a native binary from its own directory.
if (!workspaceSdk) {
  for (const file of readdirSync(outputDirectory)) {
    if (/^start(?:-[A-Z0-9]+)?\.mjs$/u.test(file)) rmSync(join(outputDirectory, file));
  }
  await build({
    absWorkingDir: appDirectory,
    entryPoints: { start: 'electron/start.mts' },
    bundle: true,
    splitting: true,
    platform: 'node',
    format: 'esm',
    outdir: outputDirectory,
    outExtension: { '.js': '.mjs' },
    chunkNames: 'start-[hash]',
    // ink's development-only devtools import, reached through the CLI and never loaded by the app.
    external: ['electron', 'koffi', 'react-devtools-core'],
    // CommonJS code in the bundle still requires Node built-ins and reads its own location.
    banner: {
      js: [
        "import { createRequire as __bundleCreateRequire } from 'node:module';",
        "import { fileURLToPath as __bundleFileURLToPath } from 'node:url';",
        "import { dirname as __bundleDirname } from 'node:path';",
        'const require = __bundleCreateRequire(import.meta.url);',
        'const __bundleFilename = __bundleFileURLToPath(import.meta.url);',
        'const __bundleDirectory = __bundleDirname(__bundleFilename);',
      ].join(' '),
    },
    define: { __filename: '__bundleFilename', __dirname: '__bundleDirectory' },
    plugins: [
      {
        // The source bridge to the shared product policy, which the unbundled build replaces with a transpiled copy.
        name: 'product-policy',
        setup(bundler) {
          const electronDirectory = join(appDirectory, 'electron');
          bundler.onResolve({ filter: /^\.\/robota\.js$/ }, ({ resolveDir }) =>
            resolveDir === electronDirectory
              ? { path: join(appDirectory, '..', '..', 'products', 'robota.mjs') }
              : undefined,
          );
        },
      },
    ],
    logLevel: 'warning',
  });
}
