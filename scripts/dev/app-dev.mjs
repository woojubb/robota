#!/usr/bin/env node
/**
 * `pnpm app:dev` — the desktop app against the repo's code.
 *
 * Builds the Electron shell (`agent-app`) with everything it depends on — the page (`agent-gui-web`) and
 * the workspace libraries the page bundles — so the window never loads a stale `dist`. Then starts
 * Electron with `PRODUCT_GUI_SIDECAR_CMD` pointing at `scripts/dev/agent`, so the window drives the repo
 * CLI from source rather than whatever the selected CLI is on PATH. A value you set yourself wins (e.g. the scripted
 * sidecar). The daemon serves the directory the command was started from (or `PRODUCT_DEV_CWD`); in a
 * folder not trusted yet the window asks first.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { robotaEnvironment } from '../../products/robota.mjs';
import { homedir } from 'node:os';

const useWorkspaceSdk = process.argv.slice(2).includes('--workspace-sdk');
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const appRoot = join(repoRoot, 'apps', 'agent-app');
const output = join(appRoot, 'dist');
const environment = robotaEnvironment({ ...process.env }, process.env.HOME ?? homedir());

function pnpm(args) {
  const build = spawnSync('pnpm', args, { cwd: repoRoot, env: environment, stdio: 'inherit' });
  if (build.error) process.stderr.write(`app:dev: could not run pnpm: ${build.error.message}\n`);
  if (build.status !== 0) process.exit(build.status ?? 1);
}

if (useWorkspaceSdk) {
  const development = join(appRoot, 'node_modules', '.cache', 'workspace-sdk');
  // Keep source-mode artifacts outside the packaged app's dist directory.
  pnpm([
    '--filter',
    '@robota-sdk/agent-gui-web',
    'exec',
    'vite',
    'build',
    '--mode',
    'desktop-workspace-sdk',
    '--outDir',
    join(development, 'renderer'),
  ]);
  pnpm([
    '--filter',
    '@robota-sdk/agent-app',
    'exec',
    'node',
    '--import',
    join(repoRoot, 'node_modules', 'tsx', 'dist', 'esm', 'index.mjs'),
    '--import',
    join(repoRoot, 'scripts', 'dev', 'workspace-sdk.mjs'),
    'scripts/build-electron.mjs',
    '--workspace-sdk',
  ]);
} else {
  pnpm(['--filter', '@robota-sdk/agent-app...', 'build']);
}

/** The `electron` package's main export is the path of its binary. */
const electron = createRequire(join(appRoot, 'package.json'))('electron');
const entry = useWorkspaceSdk
  ? join(repoRoot, 'scripts', 'dev', 'electron-workspace-sdk.mjs')
  : join(output, 'electron', 'main.js');
const app = spawn(electron, [entry], {
  cwd: process.env.PRODUCT_DEV_CWD ?? process.env.INIT_CWD ?? process.cwd(),
  env: {
    ...environment,
    PRODUCT_GUI_SIDECAR_CMD:
      process.env.PRODUCT_GUI_SIDECAR_CMD ??
      join(repoRoot, 'scripts', 'dev', useWorkspaceSdk ? 'agent-workspace-sdk' : 'agent'),
  },
  stdio: 'inherit',
});
app.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => app.kill(signal));
