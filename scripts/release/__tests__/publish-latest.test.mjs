import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const fixtures = [];
const version = '3.0.0-beta.93';
const scoped = (names) => names.map((name) => `@robota-sdk/${name}`);
// Each package depends on the one after it, so the file order is the reverse of the only correct upload order.
const SDK = ['amber-top', 'cedar-middle', 'dune-base'];

afterAll(() => {
  for (const fixture of fixtures) rmSync(fixture, { recursive: true, force: true });
});

function lines(file) {
  return existsSync(file)
    ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];
}

const REGISTRY = `
  import fs from 'node:fs';
  const mode = process.env.FIXTURE_REGISTRY_MODE;
  const packed = () => fs.readFileSync(process.env.PACK_RECORD, 'utf8').trim().split('\\n').map(JSON.parse);
  globalThis.fetch = async (url, options) => {
    const name = decodeURIComponent(String(url)).split('/').slice(-2).join('/');
    const bad = name.endsWith('cedar-middle');
    if (bad && ['missing', 'forbidden'].includes(mode)) return { ok: false, status: mode === 'missing' ? 404 : 403 };
    const integrity = bad && mode === 'conflict' ? 'sha512-other' : 'sha512-' + packed().find((entry) => entry.name === name).sha512;
    const served = ['matching', 'conflict'].includes(mode) || (mode === 'partial' && name.endsWith('dune-base'));
    const old = '2025-01-01T00:00:00.000Z';
    const versionTime = bad && mode === 'invalid-time' ? 'not-a-date' : bad && mode === 'normalized-time' ? '2025-02-30T00:00:00.000Z' : old;
    const time = options?.headers?.accept !== 'application/json' || (bad && mode === 'no-history') ? undefined
      : bad && mode === 'empty-history' ? {}
      : { created: old, modified: old, '1.0.0': versionTime, ...(served || (bad && mode === 'historic') ? { '${version}': old } : {}) };
    const versions = bad && mode === 'malformed-versions' ? null
      : { '1.0.0': { dist: { integrity: 'sha512-old' } }, ...(served ? { '${version}': { dist: { integrity } } } : {}) };
    return { ok: true, status: 200, json: async () => ({ versions, time }) };
  };
`;

const NPM = `#!/usr/bin/env node
const fs = require('node:fs');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] !== 'publish') { process.stderr.write('Unexpected npm fixture command: ' + args.join(' ')); process.exit(98); }
const manifest = JSON.parse(execFileSync('tar', ['-xzOf', args[1], 'package/package.json'], { encoding: 'utf8' }));
const sha512 = crypto.createHash('sha512').update(fs.readFileSync(args[1])).digest('base64');
const accepted = manifest.name !== '@robota-sdk/' + process.env.FIXTURE_REFUSED;
fs.appendFileSync(process.env.PUBLISH_RECORD, JSON.stringify({ name: manifest.name, sha512, args, accepted }) + '\\n');
process.exit(accepted ? 0 : 1);
`;

const PNPM = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.PNPM_RECORD, JSON.stringify(args) + '\\n');
if (args[0] !== 'pack') process.exit(0);
const manifest = require(path.join(process.cwd(), 'package.json'));
const stage = fs.mkdtempSync(path.join(process.env.TMPDIR, 'pack-stage-'));
fs.mkdirSync(path.join(stage, 'package'));
fs.copyFileSync('package.json', path.join(stage, 'package/package.json'));
const tarball = path.join(args[args.indexOf('--pack-destination') + 1], path.basename(process.cwd()) + '.tgz');
execFileSync('tar', ['-czf', tarball, '-C', stage, 'package']);
const sha512 = crypto.createHash('sha512').update(fs.readFileSync(tarball)).digest('base64');
fs.appendFileSync(process.env.PACK_RECORD, JSON.stringify({ name: manifest.name, sha512 }) + '\\n');
`;

function makeFixture() {
  const directory = mkdtempSync(path.join(tmpdir(), 'robota-publish-latest-'));
  fixtures.push(directory);
  const write = (relative, content, mode) => {
    const file = path.join(directory, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    if (mode) chmodSync(file, mode);
  };
  for (const [name, rest] of [
    ['agent-core', { private: true }],
    ['agent-cli', {}],
    ...SDK.map((name, index) => [
      name,
      {
        dependencies: Object.fromEntries(
          scoped(SDK.slice(index + 1, index + 2)).map((key) => [key, version]),
        ),
      },
    ]),
  ])
    write(
      `packages/${name}/package.json`,
      JSON.stringify({ name: `@robota-sdk/${name}`, version, ...rest }),
    );
  for (const relative of [
    'scripts/publish/publish-packages.sh',
    'scripts/publish/publish-tarballs.mjs',
    'scripts/publish/release-set.mjs',
    'scripts/harness/workspace-packages.mjs',
  ])
    cpSync(path.join(root, relative), path.join(directory, relative));
  write('scripts/harness/check-publish-safety.mjs', '');
  write('scripts/publish/verify-tarballs.mjs', "console.log('checked ' + process.argv[2]);");
  write(
    'scripts/publish/generate-integrity-manifest.mjs',
    "console.log('receipt for ' + process.argv[2]);",
  );
  write('registry-fixture.mjs', REGISTRY);
  write('bin/npm', NPM, 0o755);
  write('bin/pnpm', PNPM, 0o755);
  return { directory, packDirectory: path.join(directory, 'packed') };
}

function run(
  fixture,
  args,
  { component = 'sdk', registryMode = '', refused = '', releaseVersion = version } = {},
) {
  const record = (name) => path.join(fixture.directory, `${name}-record.jsonl`);
  const result = spawnSync(
    'bash',
    [path.join(fixture.directory, 'scripts/publish/publish-packages.sh'), ...args],
    {
      encoding: 'utf8',
      env: {
        PATH: [
          path.join(fixture.directory, 'bin'),
          path.dirname(process.execPath),
          '/usr/bin',
          '/bin',
        ].join(':'),
        TMPDIR: fixture.directory,
        PRODUCT_PACKAGE_SCOPE: '@robota-sdk',
        PROJECT_REPOSITORY_URL: 'https://github.com/robota/fixture',
        PROJECT_NPM_REGISTRY_URL: 'https://registry.npmjs.org/',
        PROJECT_PACKAGE_ACCESS: 'public',
        RELEASE_COMPONENT: component,
        RELEASE_VERSION: releaseVersion,
        RELEASE_INTEGRITY_MANIFEST: path.join(fixture.directory, 'receipt.json'),
        PUBLISH_RECORD: record('publish'),
        PACK_RECORD: record('pack'),
        PNPM_RECORD: record('pnpm'),
        FIXTURE_REFUSED: refused,
        FIXTURE_REGISTRY_MODE: registryMode,
        NODE_OPTIONS: `--import=${pathToFileURL(path.join(fixture.directory, 'registry-fixture.mjs')).href}`,
      },
    },
  );
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    packed: lines(record('pack')),
    published: lines(record('publish')),
    pnpm: lines(record('pnpm')),
  };
}

/** Prepares a component, as the workflow's first job does, and then uploads the retained tarballs. */
function release(options) {
  const fixture = makeFixture();
  const prepared = run(fixture, ['--pack-dir', fixture.packDirectory], options);
  expect(prepared.status, prepared.output).toBe(0);
  return run(fixture, ['--trusted', '--pack-dir', fixture.packDirectory], options);
}

const publishedNames = (result) => result.published.map(({ name }) => name);

it('installs, builds, packs and checks the whole SDK set and publishes nothing', () => {
  const result = run(makeFixture(), []);
  expect(result.status, result.output).toBe(0);
  const filters = SDK.flatMap((name) => ['--filter', `{packages/${name}}...`]);
  expect(result.pnpm.slice(0, 2)).toEqual([
    ['install', '--frozen-lockfile', '--filter', 'robota-monorepo', ...filters],
    ['-r', ...filters, 'run', 'build'],
  ]);
  expect(result.packed.map(({ name }) => name)).toEqual(scoped(SDK));
  expect(result.output).toContain('checked ');
  expect(result.output).toContain('nothing was published');
  expect(result.published).toEqual([]);
});

it('uploads the reviewed SDK tarballs under latest, dependencies first, and then writes the receipt', () => {
  const result = release();
  expect(result.status, result.output).toBe(0);
  expect(publishedNames(result)).toEqual(scoped(SDK).reverse());
  const packed = Object.fromEntries(result.packed.map(({ name, sha512 }) => [name, sha512]));
  for (const { name, sha512, args } of result.published) {
    expect(sha512).toBe(packed[name]);
    expect(args.slice(2, 4)).toEqual(['--tag', 'latest']);
  }
  expect(result.output).toContain('receipt for ');
});

it('publishes only the CLI for a CLI release', () => {
  const result = release({ component: 'cli' });
  expect(result.status, result.output).toBe(0);
  expect(result.packed.map(({ name }) => name)).toEqual(scoped(['agent-cli']));
  expect(publishedNames(result)).toEqual(scoped(['agent-cli']));
});

it('stops at the first failed upload, before anything that depends on it, and writes no receipt', () => {
  const result = release({ refused: 'cedar-middle' });
  expect(result.status).not.toBe(0);
  expect(result.output).toContain('cedar-middle: npm publish failed');
  expect(publishedNames(result)).toEqual(scoped(['dune-base', 'cedar-middle']));
  expect(result.output).not.toContain('receipt for ');
});

it('resumes a stopped run by skipping what the registry has with the same bytes', () => {
  const result = release({ registryMode: 'partial' });
  expect(result.status, result.output).toBe(0);
  expect(result.output).toContain(
    'dune-base@3.0.0-beta.93: already published with matching integrity',
  );
  expect(publishedNames(result)).toEqual(scoped(['cedar-middle', 'amber-top']));
});

it('uploads nothing when every version is on the registry with the same bytes', () => {
  const result = release({ registryMode: 'matching' });
  expect(result.status, result.output).toBe(0);
  expect(result.published).toEqual([]);
});

it.each([
  ['missing', 'first publication requires owner setup'],
  ['forbidden', 'registry preflight returned 403'],
  ['conflict', 'existing bytes differ'],
  ['historic', 'already used'],
  ...['no-history', 'empty-history', 'malformed-versions', 'invalid-time', 'normalized-time'].map(
    (mode) => [mode, 'registry version history is incomplete or invalid'],
  ),
])('refuses %s registry evidence of one package before any upload', (registryMode, reason) => {
  const result = release({ registryMode });
  expect(result.status).not.toBe(0);
  expect(result.output).toContain(`cedar-middle`);
  expect(result.output).toContain(reason);
  expect(result.published).toEqual([]);
});

it.each([
  [
    'lack a package',
    (fixture) => rmSync(path.join(fixture.packDirectory, 'dune-base.tgz')),
    {},
    'dune-base is missing',
  ],
  [
    'are another version',
    () => {},
    { releaseVersion: '3.0.0' },
    'the tarballs are not version 3.0.0',
  ],
  ['belong to another component', () => {}, { component: 'cli' }, 'agent-cli is missing'],
])('refuses retained tarballs that %s before any upload', (_case, change, options, reason) => {
  const fixture = makeFixture();
  run(fixture, ['--pack-dir', fixture.packDirectory]);
  change(fixture);
  const result = run(fixture, ['--trusted', '--pack-dir', fixture.packDirectory], options);
  expect(result.status).not.toBe(0);
  expect(result.output).toContain(reason);
  expect(result.published).toEqual([]);
});
