/**
 * What the registry already serves of a release, read without a credential. The metadata is read by name and holds
 * the package's whole history; the version is selected from it, and its tarball fetched, by exact version.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';

import { integrityOf, readTarball } from './release-set.mjs';

const REQUEST_TIMEOUT_MS = 15_000;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const validTime = (value) =>
  typeof value === 'string' &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;

/** The registry's `dist` of a version, or undefined when that version was never used. */
export async function publishedDist(name, version, registry) {
  const response = await fetch(
    new URL(encodeURIComponent(name), `${registry.replace(/\/$/, '')}/`),
    {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  );
  if (!response.ok)
    throw new Error(
      `${name}: the registry returned ${response.status}; first publication requires owner setup.`,
    );
  const metadata = await response.json();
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
      `${name}: registry version history is incomplete or invalid; refusing publication.`,
    );
  const published = metadata.versions[version];
  if (!published && Object.hasOwn(metadata.time, version))
    throw new Error(
      `${name}@${version}: registry version history shows this unavailable version was already used.`,
    );
  if (published && !published.dist?.integrity)
    throw new Error(`${name}@${version}: the registry gives no integrity for it.`);
  return published?.dist;
}

async function fetchTarball(name, version, dist, directory) {
  const response = await fetch(dist.tarball, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  if (!response.ok)
    throw new Error(`${name}@${version}: the registry's tarball returned ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (integrityOf(bytes) !== dist.integrity)
    throw new Error(
      `${name}@${version}: the registry's tarball does not have the registry's integrity.`,
    );
  const file = path.join(directory, `${name.replace('/', '-')}-${version}.tgz`);
  writeFileSync(file, bytes);
  return readTarball(file);
}

/**
 * The registry's own tarballs of the siblings that `uploads` name and that are not uploaded with them, also those
 * named only through another published sibling.
 * @param {Map<string, object | undefined>} dists The registry's `dist` of each member's version, where it has one.
 */
export async function publishedSiblings(uploads, versions, dists, directory) {
  const found = new Map(uploads.map((pkg) => [pkg.manifest.name, pkg]));
  // A tarball added here is visited by this same loop.
  for (const { manifest } of found.values())
    for (const name of Object.keys(manifest.dependencies ?? {}))
      if (dists.get(name) && !found.has(name))
        found.set(name, await fetchTarball(name, versions.get(name), dists.get(name), directory));
  return [...found.values()].slice(uploads.length);
}
