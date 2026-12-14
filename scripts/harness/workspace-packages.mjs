import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';

function manifests(root, family) {
  const dir = path.join(root, family);
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') &&
      !['node_modules', 'dist', 'coverage'].includes(entry.name))
    .map((entry) => path.join(dir, entry.name))
    .filter((entry) => existsSync(path.join(entry, 'package.json')));
}

export const listManifestPackageDirs = (root) => manifests(root, 'packages');
export const listWorkspacePackageDirs = (root) => [...listManifestPackageDirs(root), ...manifests(root, 'apps')];

// Rewrites pnpm-lock.yaml from the manifests without installing anything.
export function regenerateLockfile(root) {
  const args = 'install --lockfile-only --ignore-scripts';
  const [file, argv] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/s', '/c', `pnpm.cmd ${args}`]] : ['pnpm', args.split(' ')];
  const result = spawnSync(file, argv, { cwd: root, stdio: 'inherit', timeout: 300_000 });
  if (result.error || result.status !== 0) throw new Error(`pnpm ${args} failed: ${result.error?.message ?? result.status}`);
}
