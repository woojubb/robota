/**
 * What one publication run releases, read from the packed files: the rule those files keep and the order they are
 * uploaded in. The upload job runs this from a bare checkout, so it uses Node built-ins only.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { releasePackages } from '../harness/workspace-packages.mjs';

/** The names `component` publishes under the product's `scope`; the source checkout may carry another scope. */
export const releaseNames = (root, component, scope) =>
  releasePackages(root, component).map(({ name }) => `${scope}${name.slice(name.indexOf('/'))}`);

export function readReleaseTarballs(directory) {
  return readdirSync(directory)
    .filter((file) => file.endsWith('.tgz'))
    .sort()
    .map((file) => {
      const tarball = path.resolve(directory, file);
      const manifest = JSON.parse(
        execFileSync('tar', ['-xzOf', tarball, 'package/package.json'], { encoding: 'utf8' }),
      );
      const digest = createHash('sha512').update(readFileSync(tarball)).digest('base64');
      return { tarball, manifest, integrity: `sha512-${digest}` };
    });
}

/**
 * The release rule: the packed files are exactly the expected packages at one version, and each names a package of
 * the scope only as a regular dependency on a member at exactly that version. It covers one package's tree: an
 * application that installs several of them gets one set only when it asks for equal versions.
 */
export function releaseSetProblems(manifests, expectedNames, scope) {
  const names = manifests.map(({ name }) => name);
  const versions = [...new Set(manifests.map(({ version }) => version))];
  const problems = [
    ...expectedNames.filter((name) => !names.includes(name)).map((name) => `${name} is missing`),
    ...names
      .filter((name, index) => !expectedNames.includes(name) || names.indexOf(name) !== index)
      .map((name) => `${name} is not expected, or is packed twice`),
  ];
  if (versions.length !== 1)
    problems.push(`one version is required, not ${versions.join(', ') || 'none'}`);
  for (const { name, version, ...manifest } of manifests)
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'])
      for (const [key, specifier] of Object.entries(manifest[field] ?? {})) {
        if (!key.startsWith(`${scope}/`) && !specifier.includes(`${scope}/`)) continue;
        if (field !== 'dependencies' || !expectedNames.includes(key) || specifier !== version)
          problems.push(
            `${name}: ${field} names ${key} as ${specifier}, not a member at ${version} in dependencies`,
          );
      }
  return problems;
}

/** The retained tarballs of a release, or an error when they are not `component` at `version`. */
export function readRetainedRelease(directory, { component, scope, version }) {
  const packages = readReleaseTarballs(directory);
  const problems = releaseSetProblems(
    packages.map(({ manifest }) => manifest),
    releaseNames(path.join(import.meta.dirname, '..', '..'), component, scope),
    scope,
  );
  if (packages[0]?.manifest.version !== version)
    problems.push(`the tarballs are not version ${version}`);
  if (problems.length) throw new Error(`Not the reviewed release:\n${problems.join('\n')}`);
  return packages.map((entry) => ({ ...entry, name: entry.manifest.name, version }));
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
