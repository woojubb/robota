import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const fixtures = [];
const scoped = (names) => names.map((name) => `@robota-sdk/${name}`);
// Each package depends on the one after it, so the file order is the reverse of the only correct upload order.
const SDK = { 'amber-top': '1.4.0', 'cedar-middle': '2.1.3', 'dune-base': '3.0.2' };
const SDK_NAMES = Object.keys(SDK);

afterAll(() => {
  for (const fixture of fixtures) rmSync(fixture, { recursive: true, force: true });
});

function lines(file) {
  return existsSync(file)
    ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
    : [];
}

// Serves the tarballs in FIXTURE_REGISTRY, one file for each `<name>@<version>`; a mode spoils one package's answer.
const REGISTRY = `
  import fs from 'node:fs';
  import path from 'node:path';
  import { createHash } from 'node:crypto';
  const mode = process.env.FIXTURE_REGISTRY_MODE;
  const directory = process.env.FIXTURE_REGISTRY;
  const integrity = (file) => 'sha512-' + createHash('sha512').update(fs.readFileSync(path.join(directory, file))).digest('base64');
  globalThis.fetch = async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname.startsWith('/tarballs/')) {
      if (mode === 'tarball-missing') return { ok: false, status: 404 };
      const bytes = fs.readFileSync(path.join(directory, path.basename(pathname)));
      return { ok: true, status: 200, arrayBuffer: async () => (mode === 'tarball-other' ? Buffer.concat([bytes, Buffer.from('x')]) : bytes) };
    }
    const name = decodeURIComponent(pathname).split('/').at(-1);
    const bad = name === 'cedar-middle';
    if (bad && ['missing', 'forbidden'].includes(mode)) return { ok: false, status: mode === 'missing' ? 404 : 403 };
    const old = '2025-01-01T00:00:00.000Z';
    const served = fs.readdirSync(directory).filter((file) => file.startsWith(name + '@'));
    const versionOf = (file) => file.slice(name.length + 1, -'.tgz'.length);
    const versionTime = bad && mode === 'invalid-time' ? 'not-a-date' : bad && mode === 'normalized-time' ? '2025-02-30T00:00:00.000Z' : old;
    const time = options?.headers?.accept !== 'application/json' || (bad && mode === 'no-history') ? undefined
      : bad && mode === 'empty-history' ? {}
      : { created: old, modified: old, '1.0.0': versionTime, ...(bad && mode === 'historic' ? { '${SDK['cedar-middle']}': old } : {}),
          ...Object.fromEntries(served.map((file) => [versionOf(file), old])) };
    const versions = bad && mode === 'malformed-versions' ? null
      : { '1.0.0': { dist: { integrity: 'sha512-old' } },
          ...Object.fromEntries(served.map((file) => [versionOf(file), { dist: { integrity: integrity(file), tarball: 'https://registry.example/tarballs/' + file } }])) };
    return { ok: true, status: 200, json: async () => ({ versions, time }) };
  };
`;

const NPM = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] !== 'publish') { process.stderr.write('Unexpected npm fixture command: ' + args.join(' ')); process.exit(98); }
const manifest = JSON.parse(execFileSync('tar', ['-xzOf', args[1], 'package/package.json'], { encoding: 'utf8' }));
const sha512 = crypto.createHash('sha512').update(fs.readFileSync(args[1])).digest('base64');
const accepted = manifest.name !== '@robota-sdk/' + process.env.FIXTURE_REFUSED;
fs.appendFileSync(process.env.PUBLISH_RECORD, JSON.stringify({ name: manifest.name, sha512, args, accepted }) + '\\n');
if (!accepted) process.exit(1);
fs.copyFileSync(args[1], path.join(process.env.FIXTURE_REGISTRY, path.basename(manifest.name) + '@' + manifest.version + '.tgz'), fs.constants.COPYFILE_EXCL);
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
fs.cpSync(process.cwd(), path.join(stage, 'package'), { recursive: true });
const tarball = path.join(args[args.indexOf('--pack-destination') + 1], path.basename(process.cwd()) + '.tgz');
execFileSync('tar', ['-czf', tarball, '-C', stage, 'package']);
const sha512 = crypto.createHash('sha512').update(fs.readFileSync(tarball)).digest('base64');
fs.appendFileSync(process.env.PACK_RECORD, JSON.stringify({ name: manifest.name, sha512 }) + '\\n');
`;

function write(file, content, mode) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, content);
  if (mode) chmodSync(file, mode);
}

const siblingsOf = (name) => {
  const sibling = SDK_NAMES[SDK_NAMES.indexOf(name) + 1];
  return sibling && name in SDK ? { [`@robota-sdk/${sibling}`]: SDK[sibling] } : {};
};

/** The files of one package, which takes `value` from the sibling it depends on and passes it on. */
function writePackage(
  directory,
  name,
  version,
  { dependencies = siblingsOf(name), value = 'value', code = '' } = {},
) {
  const [sibling] = Object.keys(dependencies);
  write(
    path.join(directory, 'package.json'),
    JSON.stringify({
      name: `@robota-sdk/${name}`,
      version,
      type: 'module',
      engines: { node: '>=22' },
      exports: { '.': { import: './index.js' }, './package.json': './package.json' },
      dependencies,
    }),
  );
  write(
    path.join(directory, 'index.js'),
    code + (sibling ? `export { value } from '${sibling}';` : `export const ${value} = 1;`),
  );
  write(path.join(directory, 'README.md'), name);
  write(path.join(directory, 'CHANGELOG.md'), name);
}

function makeFixture() {
  const directory = mkdtempSync(path.join(tmpdir(), 'robota-publish-latest-'));
  fixtures.push(directory);
  const at = (relative) => path.join(directory, relative);
  write(
    at('packages/agent-core/package.json'),
    JSON.stringify({ name: '@robota-sdk/agent-core', private: true, engines: { node: '>=22' } }),
  );
  for (const [name, version] of Object.entries({ 'agent-cli': '9.0.0', ...SDK }))
    writePackage(at(`packages/${name}`), name, version);
  for (const relative of [
    'scripts/publish/publish-packages.sh',
    'scripts/publish/publish-tarballs.mjs',
    'scripts/publish/registry-versions.mjs',
    'scripts/publish/release-set.mjs',
    'scripts/publish/verify-tarballs.mjs',
    'scripts/harness/workspace-packages.mjs',
  ])
    cpSync(path.join(root, relative), at(relative));
  write(at('scripts/harness/check-publish-safety.mjs'), '');
  write(
    at('scripts/publish/generate-integrity-manifest.mjs'),
    "console.log('receipt for ' + process.argv[2]);",
  );
  for (const tool of ['publint', 'attw'])
    write(at(`node_modules/.bin/${tool}`), '#!/bin/sh\n', 0o755);
  write(at('registry-fixture.mjs'), REGISTRY);
  write(at('bin/npm'), NPM, 0o755);
  write(at('bin/pnpm'), PNPM, 0o755);
  mkdirSync(at('registry'));
  return { directory, packDirectory: at('retained') };
}

/** Puts a version on the registry that an earlier release built, so its bytes are not those of this workspace. */
function publishedEarlier(fixture, name, version = SDK[name], files) {
  const stage = mkdtempSync(path.join(fixture.directory, 'earlier-'));
  writePackage(path.join(stage, 'package'), name, version, files);
  write(path.join(stage, 'package/earlier.txt'), 'built by an earlier release');
  const tarball = path.join(fixture.directory, 'registry', `${name}@${version}.tgz`);
  execFileSync('tar', ['-czf', tarball, '-C', stage, 'package']);
}

function run(fixture, args, { component = 'sdk', registryMode = '', refused = '' } = {}) {
  const record = (name) => path.join(fixture.directory, `${name}-record.jsonl`);
  const before = lines(record('publish')).length;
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
        PROJECT_NPM_REGISTRY_URL: 'https://registry.example/',
        PROJECT_PACKAGE_ACCESS: 'public',
        RELEASE_COMPONENT: component,
        RELEASE_INTEGRITY_MANIFEST: path.join(fixture.directory, 'receipt.json'),
        PUBLISH_RECORD: record('publish'),
        PACK_RECORD: record('pack'),
        PNPM_RECORD: record('pnpm'),
        FIXTURE_REFUSED: refused,
        FIXTURE_REGISTRY: path.join(fixture.directory, 'registry'),
        FIXTURE_REGISTRY_MODE: registryMode,
        NODE_OPTIONS: `--import=${pathToFileURL(path.join(fixture.directory, 'registry-fixture.mjs')).href}`,
      },
    },
  );
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    packed: lines(record('pack')),
    published: lines(record('publish')).slice(before),
    pnpm: lines(record('pnpm')),
  };
}

const prepare = (fixture, options) => run(fixture, ['--pack-dir', fixture.packDirectory], options);
const upload = (fixture, options) =>
  run(fixture, ['--trusted', '--pack-dir', fixture.packDirectory], options);

/** Prepares a component, as the workflow's first job does. */
function prepared(options, fixture = makeFixture()) {
  const result = prepare(fixture, options);
  expect(result.status, result.output).toBe(0);
  return { fixture, result };
}

const publishedNames = (result) => result.published.map(({ name }) => name);
const retained = (fixture) =>
  readdirSync(fixture.packDirectory).filter((file) => file.endsWith('.tgz'));

it('installs, builds, packs and checks the SDK packages and publishes nothing', () => {
  const { fixture, result } = prepared();
  const filters = SDK_NAMES.flatMap((name) => ['--filter', `{packages/${name}}...`]);
  expect(result.pnpm.slice(0, 2)).toEqual([
    ['install', '--frozen-lockfile', '--filter', 'robota-monorepo', ...filters],
    ['-r', ...filters, 'run', 'build'],
  ]);
  expect(result.packed.map(({ name }) => name)).toEqual(scoped(SDK_NAMES));
  expect(result.output).toContain('3 to upload');
  for (const [name, version] of Object.entries(SDK))
    expect(result.output).toContain(`  @robota-sdk/${name}@${version}\n`);
  expect(retained(fixture)).toEqual(SDK_NAMES.map((name) => `${name}.tgz`));
  expect(result.published).toEqual([]);
});

it('uploads the prepared tarballs under latest, dependencies first, and then writes the receipt', () => {
  const { fixture } = prepared();
  const result = upload(fixture);
  expect(result.status, result.output).toBe(0);
  expect(publishedNames(result)).toEqual(scoped(SDK_NAMES).reverse());
  const packed = Object.fromEntries(result.packed.map(({ name, sha512 }) => [name, sha512]));
  for (const { name, sha512, args } of result.published) {
    expect(sha512).toBe(packed[name]);
    expect(args.slice(2, 4)).toEqual(['--tag', 'latest']);
  }
  expect(result.output).toContain('receipt for ');
});

it('uploads only the versions the registry does not have, checked with its tarballs of the others', () => {
  const fixture = makeFixture();
  publishedEarlier(fixture, 'dune-base');
  publishedEarlier(fixture, 'cedar-middle', '2.1.2');
  const { result } = prepared({}, fixture);
  expect(result.output).toContain('2 to upload');
  expect(result.output).toMatch(
    /registry's own tarballs of 1 siblings they name:\n {2}@robota-sdk\/dune-base@3\.0\.2\n/u,
  );
  expect(retained(fixture)).toEqual(['amber-top.tgz', 'cedar-middle.tgz']);
  const uploaded = upload(fixture);
  expect(uploaded.status, uploaded.output).toBe(0);
  expect(publishedNames(uploaded)).toEqual(scoped(['cedar-middle', 'amber-top']));
});

it('checks a published sibling that is named only through another published one', () => {
  const fixture = makeFixture();
  publishedEarlier(fixture, 'dune-base');
  publishedEarlier(fixture, 'cedar-middle');
  const { result } = prepared({}, fixture);
  expect(result.output).toContain('1 to upload');
  expect(result.output).toContain("registry's own tarballs of 2 siblings");
});

it('ends well with nothing to upload when the registry has every version', () => {
  const fixture = makeFixture();
  for (const name of SDK_NAMES) publishedEarlier(fixture, name);
  const { result } = prepared({}, fixture);
  expect(result.output).toContain('nothing to upload: the registry has every version');
  expect(retained(fixture)).toEqual([]);
});

it.each([
  [
    'does not export what an uploaded package takes from it',
    { value: 'renamed' },
    '',
    'import of @robota-sdk/amber-top fails: SyntaxError',
  ],
  [
    'tries to write its entry file during import',
    { code: "import fs from 'node:fs'; fs.appendFileSync(new URL(import.meta.url), 'x');\n" },
    '',
    '--allow-fs-write',
  ],
  [
    'does not have the integrity the registry gives',
    {},
    'tarball-other',
    "the registry's integrity",
  ],
  ['cannot be fetched', {}, 'tarball-missing', "the registry's tarball returned 404"],
])('refuses a published sibling that %s', (_case, files, registryMode, reason) => {
  const fixture = makeFixture();
  publishedEarlier(fixture, 'dune-base', undefined, files);
  const result = prepare(fixture, { registryMode });
  expect(result.status).not.toBe(0);
  expect(result.output).toContain(reason);
  expect(retained(fixture)).toEqual([]);
});

it('refuses to retain a tarball that a layout checker changed after its check', () => {
  const fixture = makeFixture();
  // Zero padding changes the bytes while keeping the gzip stream readable for the import check.
  write(
    path.join(fixture.directory, 'node_modules/.bin/attw'),
    '#!/bin/sh\nprintf "\\000" >> "$1"\n',
    0o755,
  );
  const result = prepare(fixture);
  expect(result.status).not.toBe(0);
  expect(result.output).toContain('amber-top.tgz changed after it was checked');
  expect(retained(fixture)).toEqual([]);
});

it('refuses a published sibling that names its own sibling by a range', () => {
  const fixture = makeFixture();
  publishedEarlier(fixture, 'dune-base');
  publishedEarlier(fixture, 'cedar-middle', undefined, {
    dependencies: { '@robota-sdk/dune-base': '^3.0.2' },
  });
  const result = prepare(fixture);
  expect(result.status).not.toBe(0);
  expect(result.output).toContain(
    'already published: @robota-sdk/cedar-middle@2.1.3: dependencies names @robota-sdk/dune-base as ^3.0.2',
  );
});

it('publishes only the CLI for a CLI release, and never replaces its version', () => {
  const { fixture, result } = prepared({ component: 'cli' });
  expect(result.packed.map(({ name }) => name)).toEqual(scoped(['agent-cli']));
  const uploaded = upload(fixture, { component: 'cli' });
  expect(uploaded.status, uploaded.output).toBe(0);
  expect(publishedNames(uploaded)).toEqual(scoped(['agent-cli']));

  const again = makeFixture();
  publishedEarlier(again, 'agent-cli', '9.0.0');
  prepared({ component: 'cli' }, again);
  const refused = upload(again, { component: 'cli' });
  expect(refused.status).not.toBe(0);
  expect(refused.output).toContain('agent-cli@9.0.0: existing bytes differ');
  expect(refused.published).toEqual([]);
});

it('stops at the first failed upload and resumes with what is still missing', () => {
  const { fixture } = prepared();
  const stopped = upload(fixture, { refused: 'cedar-middle' });
  expect(stopped.status).not.toBe(0);
  expect(stopped.output).toContain('cedar-middle: npm publish failed');
  expect(publishedNames(stopped)).toEqual(scoped(['dune-base', 'cedar-middle']));
  expect(stopped.output).not.toContain('receipt for ');

  const resumed = upload(fixture);
  expect(resumed.status, resumed.output).toBe(0);
  expect(resumed.output).toContain('dune-base@3.0.2: already published with matching integrity');
  expect(publishedNames(resumed)).toEqual(scoped(['cedar-middle', 'amber-top']));
  expect(resumed.output).toContain('receipt for ');
});

it('refuses a version that reached the registry with other bytes than the retained tarball', () => {
  const { fixture } = prepared();
  publishedEarlier(fixture, 'cedar-middle');
  const result = upload(fixture);
  expect(result.status).not.toBe(0);
  expect(result.output).toContain('cedar-middle@2.1.3: existing bytes differ');
  expect(result.published).toEqual([]);
});

it.each([
  ['missing', 'first publication requires owner setup'],
  ['forbidden', 'the registry returned 403'],
  ['historic', 'already used'],
  ...['no-history', 'empty-history', 'malformed-versions', 'invalid-time', 'normalized-time'].map(
    (mode) => [mode, 'registry version history is incomplete or invalid'],
  ),
])('refuses %s registry evidence of one package, prepared or not', (registryMode, reason) => {
  const { fixture } = prepared();
  for (const result of [run(fixture, [], { registryMode }), upload(fixture, { registryMode })]) {
    expect(result.status).not.toBe(0);
    expect(result.output).toContain('cedar-middle');
    expect(result.output).toContain(reason);
    expect(result.published).toEqual([]);
  }
});

it.each([
  [
    'lack a package the registry does not have either',
    (fixture) => rmSync(path.join(fixture.packDirectory, 'dune-base.tgz')),
    {},
    'dune-base@3.0.2: neither retained by this run nor on the registry',
  ],
  [
    'are not the prepared versions',
    (fixture) => {
      const file = path.join(fixture.packDirectory, 'release.json');
      const list = JSON.parse(readFileSync(file, 'utf8'));
      list.versions['@robota-sdk/amber-top'] = '1.4.1';
      writeFileSync(file, JSON.stringify(list));
    },
    {},
    'amber-top@1.4.0 is not the version of a member',
  ],
  [
    'are not the checked bytes',
    (fixture) => {
      publishedEarlier(fixture, 'amber-top');
      renameSync(
        path.join(fixture.directory, 'registry/amber-top@1.4.0.tgz'),
        path.join(fixture.packDirectory, 'amber-top.tgz'),
      );
    },
    {},
    '@robota-sdk/amber-top does not have the bytes that were checked',
  ],
  [
    'belong to another component',
    () => {},
    { component: 'cli' },
    'its members are not the packages of the cli component',
  ],
])('refuses retained tarballs that %s before any upload', (_case, change, options, reason) => {
  const { fixture } = prepared();
  change(fixture);
  const result = upload(fixture, options);
  expect(result.status).not.toBe(0);
  expect(result.output).toContain(reason);
  expect(result.published).toEqual([]);
});
