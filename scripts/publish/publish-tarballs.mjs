import { spawn } from 'node:child_process';
import { concurrently, readRetainedRelease, uploadWaves } from './release-set.mjs';

const [directory, version] = process.argv.slice(2);
const registry = process.env.PROJECT_NPM_REGISTRY_URL;
const scope = process.env.PRODUCT_PACKAGE_SCOPE;
if (!directory || !version || !registry?.startsWith('https://') || !scope?.startsWith('@'))
  throw new Error('Exact release tarballs, version, registry and package scope are required.');
const packages = readRetainedRelease(directory, {
  component: process.env.RELEASE_COMPONENT,
  scope,
  version,
});

// Check every package before the first write. Existing immutable versions must match these bytes.
await concurrently(packages, 6, async (pkg) => {
  const response = await fetch(
    new URL(encodeURIComponent(pkg.name), `${registry.replace(/\/$/, '')}/`),
    {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (!response.ok)
    throw new Error(
      `${pkg.name}: registry preflight returned ${response.status}; first publication requires owner setup.`,
    );
  const metadata = await response.json();
  const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const validTime = (value) =>
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value;
  if (
    !isRecord(metadata) ||
    !isRecord(metadata.time) ||
    !isRecord(metadata.versions) ||
    !validTime(metadata.time.created) ||
    !validTime(metadata.time.modified) ||
    Object.keys(metadata.versions).length === 0 ||
    Object.keys(metadata.versions).some((item) => !validTime(metadata.time[item]))
  )
    throw new Error(
      `${pkg.name}: registry version history is incomplete or invalid; refusing publication.`,
    );
  const published = metadata.versions[version];
  if (!published && Object.hasOwn(metadata.time, version))
    throw new Error(
      `${pkg.name}@${version}: registry version history shows this unavailable version was already used.`,
    );
  if (published && published.dist?.integrity !== pkg.integrity)
    throw new Error(
      `${pkg.name}@${version}: existing bytes differ; refusing to replace or certify them.`,
    );
  pkg.exists = Boolean(published);
});

// A package is uploaded only when everything it names is, so a run that stops leaves nothing uninstallable.
for (const wave of uploadWaves(packages))
  await concurrently(wave, 4, async (pkg) => {
    if (pkg.exists) {
      console.log(`${pkg.name}@${version}: already published with matching integrity`);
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
