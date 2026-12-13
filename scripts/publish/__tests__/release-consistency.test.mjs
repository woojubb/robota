import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import {
  npmReleaseRegistry,
  readReleaseWorkspace,
  releaseConsistency,
} from '../release-consistency.mjs';

const scope = '@robota-sdk';
const candidate = { name: `${scope}/fixture`, version: '3.3.5' };
const dependent = `${scope}/consumer`;
const library = `${scope}/library`;
const remedy = 'add its changeset so it ships in this release';
const index = path.join('dist', 'index.js');
const fixtures = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

function scratch() {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'release-consistency-fixture-'));
  fixtures.push(directory);
  return directory;
}

function write(root, files) {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), content);
  }
  return root;
}

function tarball(manifest, files) {
  const directory = scratch();
  write(path.join(directory, 'package'), {
    'package.json': JSON.stringify({ type: 'module', ...manifest }),
    ...files,
  });
  const archive = path.join(directory, 'package.tgz');
  execFileSync('tar', ['-czf', archive, '-C', directory, 'package']);
  return archive;
}

const published = (manifest, files) => ({ manifest, archive: tarball(manifest, files) });

/** A registry serving `entries` by `name@selector`; an entry set to undefined answers E404. */
function fakeRegistry(entries) {
  const downloaded = [];
  return {
    downloaded,
    async manifest(name, selector) {
      const key = `${name}@${selector}`;
      if (!(key in entries)) throw new Error(`Unexpected registry read of ${key}.`);
      return entries[key]?.manifest;
    },
    async tarball({ name, version }) {
      downloaded.push(`${name}@${version}`);
      return Object.values(entries).find(
        (entry) => entry?.manifest.name === name && entry.manifest.version === version,
      ).archive;
    },
  };
}

/** The candidate kept Options and removed MODEL_PRICES. */
const candidateTarball = () =>
  tarball(
    { ...candidate, exports: { '.': { import: './dist/index.js' } } },
    { 'dist/index.js': 'export const Options = {};' },
  );
const usesRemoved = {
  'dist/index.js': `import { MODEL_PRICES, Options } from "${candidate.name}"; export const prices = MODEL_PRICES;`,
};
const dependentAt = (version, files = usesRemoved, dependencies = { [candidate.name]: '^3.3.1' }) =>
  published({ name: dependent, version, dependencies }, files);
const libraryWithPeer = (range) =>
  published(
    { name: library, version: '0.0.8', peerDependencies: { [candidate.name]: range } },
    usesRemoved,
  );
const siblings = (...publicPackages) => ({ publicPackages, pinnedArtifacts: [] });

it('excuses a dependent that ships in this release without downloading it', async () => {
  const registry = fakeRegistry({ [`${dependent}@latest`]: dependentAt('1.0.0') });
  const release = siblings(candidate, { name: dependent, version: '1.1.0' });
  expect(await releaseConsistency(candidateTarball(), candidate, registry, release)).toEqual({
    problems: [],
    shipsAfter: [{ name: dependent, version: '1.1.0', latest: '1.0.0' }],
    notAdmitting: [],
  });
  expect(registry.downloaded).toEqual([]);
});

it.each(['1.0.0', '0.9.0'])(
  'holds a dependent at %s, not ahead of registry latest 1.0.0, to the candidate',
  async (version) => {
    const registry = fakeRegistry({ [`${dependent}@latest`]: dependentAt('1.0.0') });
    const release = siblings({ name: dependent, version });
    expect(await releaseConsistency(candidateTarball(), candidate, registry, release)).toEqual({
      problems: [
        `${dependent}@1.0.0 needs Node ESM export 'MODEL_PRICES' from '${candidate.name}' in ${index}; ${remedy}`,
      ],
      shipsAfter: [],
      notAdmitting: [],
    });
    expect(registry.downloaded).toEqual([`${dependent}@1.0.0`]);
  },
);

it('reads a scope package pinned from outside the workspace at its pinned version', async () => {
  const product = path.join('packages', 'product', 'package.json');
  const site = path.join('apps', 'site', 'package.json');
  const root = write(scratch(), {
    [path.join('packages', 'fixture', 'package.json')]: JSON.stringify(candidate),
    [product]: JSON.stringify({
      name: `${scope}/product`,
      version: '1.0.0',
      private: true,
      dependencies: { [candidate.name]: 'workspace:*', ranged: `npm:${scope}/ranged@^1.0.0` },
      devDependencies: { [library]: '0.0.8', core: `npm:${candidate.name}@3.3.4`, other: '1.0.0' },
    }),
    [site]: JSON.stringify({
      name: 'site',
      private: true,
      dependencies: { tools: `npm:${scope}/tools@2.0.0` },
    }),
  });
  const release = readReleaseWorkspace(root, scope);
  expect(release).toEqual({
    publicPackages: [candidate],
    pinnedArtifacts: [
      { name: library, version: '0.0.8', pinnedBy: [product] },
      { name: `${scope}/tools`, version: '2.0.0', pinnedBy: [site] },
    ],
  });
  const registry = fakeRegistry({
    [`${library}@0.0.8`]: libraryWithPeer('~3.3.0'),
    [`${scope}/tools@2.0.0`]: undefined,
  });
  expect(
    (await releaseConsistency(candidateTarball(), candidate, registry, release)).problems,
  ).toEqual([
    `${library}@0.0.8 needs Node ESM export 'MODEL_PRICES' from '${candidate.name}' in ${index}; pinned by ${product}`,
  ]);
});

it('reads a member taken directly from a dynamic import as a named import', async () => {
  const registry = fakeRegistry({
    [`${dependent}@latest`]: dependentAt('1.0.0', {
      'dist/index.js': `export const prices = async () => (await import("${candidate.name}")).MODEL_PRICES;`,
    }),
  });
  const release = siblings({ name: dependent, version: '1.0.0' });
  expect(
    (await releaseConsistency(candidateTarball(), candidate, registry, release)).problems,
  ).toEqual([
    `${dependent}@1.0.0 needs Node ESM export 'MODEL_PRICES' from '${candidate.name}' in ${index}; ${remedy}`,
  ]);
});

it('notes a pinned artifact whose declared range excludes the candidate without refusing it', async () => {
  const pinnedBy = [path.join('packages', 'product', 'package.json')];
  const registry = fakeRegistry({ [`${library}@0.0.8`]: libraryWithPeer('~3.2.0') });
  const release = {
    publicPackages: [],
    pinnedArtifacts: [{ name: library, version: '0.0.8', pinnedBy }],
  };
  expect(await releaseConsistency(candidateTarball(), candidate, registry, release)).toEqual({
    problems: [],
    shipsAfter: [],
    notAdmitting: [{ name: library, version: '0.0.8', pinnedBy }],
  });
  expect(registry.downloaded).toEqual([]);
});

it('keeps a bare re-export opaque and reports a dangling one through an alias, renamed bindings and import types', async () => {
  const each = (stem, text) =>
    Object.fromEntries(
      ['js', 'd.ts', 'd.cts'].map((extension) => [`dist/${stem}.${extension}`, text]),
    );
  const surface = tarball(
    {
      ...candidate,
      exports: {
        '.': {
          import: { types: './dist/index.d.ts', default: './dist/index.js' },
          require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
        },
      },
    },
    {
      ...each('index', 'export { MODEL_PRICES, External } from "./barrel.js";'),
      ...each(
        'barrel',
        'export { MODEL_PRICES } from "./leaf.js"; export { External } from "fixture-dependency";',
      ),
      ...each('leaf', 'export {};'),
    },
  );
  const files = {
    'dist/index.js': 'import{MODEL_PRICES as e,External as x}from"sdk";export{e,x};',
    'dist/index.d.ts': 'import { MODEL_PRICES, External } from "sdk";',
    'dist/index.d.cts': 'export type T = import("sdk").MODEL_PRICES | import("sdk").External;',
    'dist/index.cjs': 'module.exports = require("sdk/runtime");',
  };
  const alias = { sdk: `npm:${candidate.name}@^3.3.1` };
  const registry = fakeRegistry({ [`${dependent}@latest`]: dependentAt('1.0.0', files, alias) });
  const needs = (mode, file) =>
    `${dependent}@1.0.0 needs ${mode} export 'MODEL_PRICES' from 'sdk' in ${path.join('dist', file)}; ${remedy}`;
  const release = siblings({ name: dependent, version: '1.0.0' });
  expect((await releaseConsistency(surface, candidate, registry, release)).problems).toEqual([
    needs('Node ESM', 'index.js'),
    `${dependent}@1.0.0 uses unavailable Node require entry 'sdk/runtime' in ${path.join('dist', 'index.cjs')}; ${remedy}`,
    needs('TypeScript import', 'index.d.ts'),
    needs('TypeScript require', 'index.d.cts'),
  ]);
});

const registryUrl = 'https://registry.fixture.invalid/';
const NPM = `#!/usr/bin/env node
const call = { cwd: process.cwd(), command: process.argv.slice(2).join(' ') };
require('node:fs').appendFileSync(process.env.FAKE_NPM_LOG, JSON.stringify(call) + '\\n');
process.stdout.write(process.env.FAKE_NPM_STDOUT);
process.exitCode = Number(process.env.FAKE_NPM_STATUS);
`;

/** Put an npm client on PATH that prints `stdout`, exits with `status` and records its calls. */
function fakeNpm(stdout, status = 0) {
  const bin = scratch();
  writeFileSync(path.join(bin, 'npm'), NPM, { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
  vi.stubEnv('FAKE_NPM_STDOUT', stdout);
  vi.stubEnv('FAKE_NPM_STATUS', String(status));
  vi.stubEnv('FAKE_NPM_LOG', path.join(bin, 'calls'));
  return () =>
    readFileSync(path.join(bin, 'calls'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
}

it('reads manifests and tarballs with the npm client run from the workspace', async () => {
  const cwd = realpathSync(path.resolve(import.meta.dirname, '../../..'));
  const registry = npmReleaseRegistry(registryUrl);
  const manifest = { name: dependent, version: '1.0.0' };
  let calls = fakeNpm(JSON.stringify(manifest));
  expect(await registry.manifest(dependent, 'latest')).toEqual(manifest);
  const fields = 'name version dependencies optionalDependencies peerDependencies';
  expect(calls()).toEqual([
    {
      cwd,
      command: `view ${dependent}@latest ${fields} --registry ${registryUrl} --prefer-online --json`,
    },
  ]);
  const directory = scratch();
  calls = fakeNpm(JSON.stringify([{ ...manifest, filename: 'consumer-1.0.0.tgz' }]));
  expect(await registry.tarball(manifest, directory)).toBe(
    path.join(directory, 'consumer-1.0.0.tgz'),
  );
  const pack = `pack ${dependent}@1.0.0 --ignore-scripts --registry ${registryUrl}`;
  expect(calls()).toEqual([{ cwd, command: `${pack} --pack-destination ${directory} --json` }]);
});

it('reads a structured npm E404 as a package the registry has never served', async () => {
  fakeNpm('{"error":{"code":"E404"}}', 1);
  expect(await npmReleaseRegistry(registryUrl).manifest(dependent, 'latest')).toBeUndefined();
});

it.each([
  '{"error":{"code":"E401","summary":"synthetic registry credential"}}',
  '{"error":{"code":"E407","summary":"synthetic registry credential"}}',
  'Proxy response claiming E404 with a synthetic registry credential',
])('fails closed on registry output other than a structured npm E404', async (stdout) => {
  fakeNpm(stdout, 1);
  await expect(npmReleaseRegistry(registryUrl).manifest(dependent, 'latest')).rejects.toThrow(
    /^Could not read the published manifest for @robota-sdk\/consumer\.$/u,
  );
});
