import { spawn } from 'node:child_process';
import { publishedDist } from './registry-versions.mjs';
import { concurrently, readRetainedRelease, uploadWaves } from './release-set.mjs';

const [directory] = process.argv.slice(2);
const registry = process.env.PROJECT_NPM_REGISTRY_URL;
const scope = process.env.PRODUCT_PACKAGE_SCOPE;
if (!directory || !registry?.startsWith('https://') || !scope?.startsWith('@'))
  throw new Error('The retained release, its registry and its package scope are required.');
const { packages, versions } = readRetainedRelease(directory, {
  component: process.env.RELEASE_COMPONENT,
  scope,
});
const retained = new Map(packages.map((pkg) => [pkg.name, pkg]));

// Check every member before the first write: a version already there has the retained bytes, and one that is not
// uploaded is there.
await concurrently([...versions], 6, async ([name, version]) => {
  const dist = await publishedDist(name, version, registry);
  const pkg = retained.get(name);
  if (!pkg) {
    if (!dist)
      throw new Error(`${name}@${version}: neither retained by this run nor on the registry.`);
    return;
  }
  if (dist && dist.integrity !== pkg.integrity)
    throw new Error(
      `${name}@${version}: existing bytes differ; refusing to replace or certify them.`,
    );
  pkg.exists = Boolean(dist);
});

// A package is uploaded only when everything it names is, so a run that stops leaves nothing uninstallable.
for (const wave of uploadWaves(packages))
  await concurrently(wave, 4, async (pkg) => {
    if (pkg.exists) {
      console.log(`${pkg.name}@${pkg.version}: already published with matching integrity`);
      return;
    }
    const args = ['publish', pkg.tarball, '--tag', 'latest', '--registry', registry];
    if (process.env.PROJECT_PACKAGE_ACCESS)
      args.push('--access', process.env.PROJECT_PACKAGE_ACCESS);
    await new Promise((resolve, reject) => {
      const child = spawn('npm', args, { stdio: 'inherit', timeout: 90_000 });
      child.once('error', reject);
      child.once('exit', (code, signal) =>
        code === 0
          ? resolve()
          : reject(new Error(`${pkg.name}: npm publish failed (${signal ?? code})`)),
      );
    });
  });
