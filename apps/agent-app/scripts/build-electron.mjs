import { execFileSync } from 'node:child_process';
import { cpSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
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
const secret = join(outputDirectory, 'secret');
rmSync(secret, { recursive: true, force: true });
cpSync(join(appDirectory, 'electron', 'secret'), secret, { recursive: true });
