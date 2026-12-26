/**
 * What one publication run releases, read from the packed files: the rule those files keep, what is retained of them
 * for the upload job, and the order they are uploaded in. The upload job runs this from a bare checkout, so it uses Node built-ins only.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { releasePackages } from '../harness/workspace-packages.mjs';

/** The names `component` publishes under the product's `scope`; the source checkout may carry another scope. */
export const releaseNames = (root, component, scope) =>
  releasePackages(root, component).map(({ name }) => `${scope}${name.slice(name.indexOf('/'))}`);

export const integrityOf = (bytes) =>
  `sha512-${createHash('sha512').update(bytes).digest('base64')}`;

export const readTarball = (tarball) => ({
  tarball,
  manifest: JSON.parse(
    execFileSync('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' }),
  ),
  integrity: integrityOf(readFileSync(tarball)),
});

export const readReleaseTarballs = (directory) =>
  readdirSync(directory)
    .filter((file) => file.endsWith('.tgz'))
    .sort()
    .map((file) => readTarball(path.resolve(directory, file)));

export const versionsOf = (packages) =>
  new Map(packages.map(({ manifest }) => [manifest.name, manifest.version]));

/**
 * The sibling rule: each manifest is a member at its version in `versions`, and names a package of the scope only as
 * a regular dependency on a member at exactly that member's version. It covers one package's tree: an application
 * that installs several of them gets one copy of each only when it takes their versions from one release.
 */
export function siblingProblems(manifests, versions, scope) {
  const problems = [];
  for (const { name, version, ...manifest } of manifests) {
    if (versions.get(name) !== version)
      problems.push(`${name}@${version} is not the version of a member of this release`);
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'])
      for (const [key, specifier] of Object.entries(manifest[field] ?? {})) {
        if (!key.startsWith(`${scope}/`) && !specifier.includes(`${scope}/`)) continue;
        if (field !== 'dependencies' || !versions.has(key) || specifier !== versions.get(key))
          problems.push(
            `${name}@${version}: ${field} names ${key} as ${specifier}, not a member in dependencies at exactly its version${versions.has(key) ? ` ${versions.get(key)}` : ''}`,
          );
      }
  }
  return problems;
}

/** The release rule: the packed files are exactly the expected packages, and they keep the sibling rule. */
export function releaseSetProblems(packages, expectedNames, scope) {
  const manifests = packages.map(({ manifest }) => manifest);
  const names = manifests.map(({ name }) => name);
  return [
    ...expectedNames.filter((name) => !names.includes(name)).map((name) => `${name} is missing`),
    ...names
      .filter((name, index) => !expectedNames.includes(name) || names.indexOf(name) !== index)
      .map((name) => `${name} is not expected, or is packed twice`),
    ...siblingProblems(manifests, versionsOf(packages), scope),
  ];
}

const RETAINED_LIST = 'release.json';

/**
 * Keeps for the upload job the tarballs to upload, their integrity and the version of every member of the component.
 * Package code ran since a tarball was read and checked, so only the bytes that were read then are kept.
 */
export function retainRelease(directory, uploads, versions) {
  for (const { tarball, integrity } of uploads) {
    const bytes = readFileSync(tarball);
    if (integrityOf(bytes) !== integrity)
      throw new Error(`${path.basename(tarball)} changed after it was checked.`);
    writeFileSync(path.join(directory, path.basename(tarball)), bytes);
  }
  const integrities = uploads.map(({ manifest, integrity }) => [manifest.name, integrity]);
  writeFileSync(
    path.join(directory, RETAINED_LIST),
    `${JSON.stringify({ versions: Object.fromEntries(versions), integrities: Object.fromEntries(integrities) }, null, 2)}\n`,
  );
}

/** The retained tarballs and member versions, or an error when they are not a prepared release of `component`. */
export function readRetainedRelease(directory, { component, scope }) {
  const packages = readReleaseTarballs(directory);
  const listed = JSON.parse(readFileSync(path.join(directory, RETAINED_LIST), 'utf8'));
  const versions = new Map(Object.entries(listed.versions));
  const expected = releaseNames(path.join(import.meta.dirname, '..', '..'), component, scope);
  const problems = siblingProblems(
    packages.map(({ manifest }) => manifest),
    versions,
    scope,
  );
  for (const { manifest, integrity } of packages)
    if (listed.integrities[manifest.name] !== integrity)
      problems.push(`${manifest.name} does not have the bytes that were checked`);
  if ([...versions.keys()].sort().join() !== expected.sort().join())
    problems.push(`its members are not the packages of the ${component} component`);
  if (!packages.length) problems.push('it has no tarball to upload');
  if (problems.length) throw new Error(`Not the prepared release:\n${problems.join('\n')}`);
  return {
    packages: packages.map((entry) => ({
      ...entry,
      name: entry.manifest.name,
      version: entry.manifest.version,
    })),
    versions,
  };
}

/** The packages in upload order: each wave depends only on packages of the waves before it. */
export function uploadWaves(packages) {
  const waves = [];
  let waiting = packages;
  while (waiting.length) {
    const names = new Set(waiting.map(({ manifest }) => manifest.name));
    const ready = waiting.filter(
      ({ manifest }) => !Object.keys(manifest.dependencies ?? {}).some((name) => names.has(name)),
    );
    if (!ready.length) throw new Error(`Packages depend on each other: ${[...names].join(', ')}`);
    waves.push(ready);
    waiting = waiting.filter((pkg) => !ready.includes(pkg));
  }
  return waves;
}

/** Runs `work` on at most `count` items at a time; after a failure nothing new starts, and what runs is awaited. */
export async function concurrently(items, count, work) {
  let cursor = 0;
  const failures = [];
  await Promise.all(
    Array.from({ length: Math.min(count, items.length) }, async () => {
      while (!failures.length && cursor < items.length) {
        try {
          await work(items[cursor++]);
        } catch (error) {
          failures.push(error);
        }
      }
    }),
  );
  if (failures.length) throw failures[0];
}
