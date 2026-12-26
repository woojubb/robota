import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
export const listExamplePackageDirs = (root) => [...manifests(root, 'examples'), ...manifests(root, 'examples/capabilities')];

// The public packages of a release component: `cli` is the command line, `sdk` every other one, each at its own
// version. A run uploads those of them whose version the registry does not have.
export function releasePackages(root, component) {
  if (component !== 'cli' && component !== 'sdk') throw new Error(`Unknown release component: ${component}`);
  return listManifestPackageDirs(root)
    .filter((dir) => (path.basename(dir) === 'agent-cli') === (component === 'cli'))
    .map((dir) => ({ dir, manifest: JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) }))
    .filter(({ manifest }) => manifest.private !== true)
    .map(({ dir, manifest }) => ({ dir, name: manifest.name }));
}

// Rewrites pnpm-lock.yaml from the manifests without installing anything.
export function regenerateLockfile(root) {
  const args = 'install --lockfile-only --ignore-scripts';
  const [file, argv] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/s', '/c', `pnpm.cmd ${args}`]] : ['pnpm', args.split(' ')];
  const result = spawnSync(file, argv, { cwd: root, stdio: 'inherit', timeout: 300_000 });
  if (result.error || result.status !== 0) throw new Error(`pnpm ${args} failed: ${result.error?.message ?? result.status}`);
}
