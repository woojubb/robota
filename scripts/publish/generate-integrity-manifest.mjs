import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  confirmRegistryPublication,
  installLockThroughRegistryLag,
} from './confirm-registry-publication.mjs';
import { readRetainedRelease } from './release-set.mjs';

const [packDirectory, output] = process.argv.slice(2);
if (!packDirectory || !output) {
  throw new Error('usage: generate-integrity-manifest.mjs <pack-directory> <output>');
}
const registry = process.env.PROJECT_NPM_REGISTRY_URL;
const tag = process.env.RELEASE_TAG;
const sourceCommit = process.env.RELEASE_SOURCE_COMMIT;
const productConfigSha256 = process.env.PRODUCT_CONFIG_SHA256;
const packageScope = process.env.PRODUCT_PACKAGE_SCOPE;
const installLockOutput = process.env.RELEASE_INSTALL_LOCK;
const component = process.env.RELEASE_COMPONENT ?? 'cli';
if (!registry?.startsWith('https://') || !tag || !/^[0-9A-Za-z._+-]+$/u.test(tag)) {
  throw new Error('release registry and a safe release tag are required');
}
if (!/^[0-9a-f]{40}$/u.test(sourceCommit ?? '')) {
  throw new Error('RELEASE_SOURCE_COMMIT must be an exact commit SHA');
}
if (!/^[0-9a-f]{64}$/u.test(productConfigSha256 ?? '')) {
  throw new Error('PRODUCT_CONFIG_SHA256 must bind the canonical product configuration');
}
if (!/^@[a-z0-9][a-z0-9._-]*$/u.test(packageScope ?? '') || !installLockOutput) {
  throw new Error('package scope and release install lock output are required');
}

const { packages: retained, versions } = readRetainedRelease(packDirectory, {
  component,
  scope: packageScope,
});
const packages = retained.map(({ name, version, integrity }) => ({ name, version, integrity }));
// Wait, within one bound shared with the lock generation below, for the registry to serve the uploaded
// versions; a failed receipt can still resume from the retained artifact without rebuilding.
const waitStarted = Date.now();
await Promise.all(packages.map((pkg) => confirmRegistryPublication(pkg, registry)));

const lockRoot = mkdtempSync(join(tmpdir(), 'robota-release-lock-'));
let lockBytes;
try {
  writeFileSync(
    join(lockRoot, 'package.json'),
    `${JSON.stringify({ name: component === 'cli' ? 'robota-release-image' : 'robota-sdk-release', private: true, dependencies: Object.fromEntries(packages.map((pkg) => [pkg.name, pkg.version])) }, null, 2)}\n`,
  );
  await installLockThroughRegistryLag(
    packages,
    registry,
    (args) => {
      const result = spawnSync('npm', args, {
        cwd: lockRoot,
        stdio: ['inherit', 'inherit', 'pipe'],
        encoding: 'utf8',
        // Every SDK package at once, the most a release uploads, took 34 s to resolve from an empty cache.
        timeout: 120_000,
      });
      // The captured stderr stays in the job log: it is what the failure kind is recognised from.
      if (result.stderr) process.stderr.write(result.stderr);
      if (result.error) throw result.error;
      return { status: result.status, stderr: result.stderr };
    },
    { started: waitStarted },
  );
  lockBytes = readFileSync(join(lockRoot, 'package-lock.json'));
  const lock = JSON.parse(lockBytes.toString('utf8'));
  for (const pkg of packages) {
    const selected = lock.packages?.[`node_modules/${pkg.name}`];
    if (selected?.version !== pkg.version || selected?.integrity !== pkg.integrity)
      throw new Error(`the release install graph does not select the reviewed ${pkg.name} tarball`);
  }
  writeFileSync(installLockOutput, lockBytes, { mode: 0o600 });
} finally {
  rmSync(lockRoot, { recursive: true, force: true });
}
const installLockSha256 = createHash('sha256').update(lockBytes).digest('hex');
writeFileSync(
  output,
  `${JSON.stringify({ version: 1, tag, sourceCommit, productConfigSha256, packageScope, registry, installLockSha256, versions: Object.fromEntries(versions), packages }, null, 2)}\n`,
  { mode: 0o600 },
);
