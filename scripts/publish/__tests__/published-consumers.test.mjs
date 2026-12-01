import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, it, vi } from 'vitest';

import {
  compareConsumerArchives,
  compatibleDonorAliases,
  publishedConsumerProblems,
} from '../published-consumers.mjs';

const npmClient = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal();
  const { promisify } = await import('node:util');
  const execFile = Object.assign(() => {}, { [promisify.custom]: npmClient });
  return { ...actual, execFile };
});

const donor = { name: '@robota-sdk/fixture', version: '3.3.5' };
const consumer = { name: '@robota-sdk/consumer', version: '1.0.0' };
const fixtures = [];

afterEach(() => {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
  vi.unstubAllEnvs();
  npmClient.mockReset();
});

function tarball(manifest, files) {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'sdk-consumer-fixture-'));
  fixtures.push(directory);
  for (const [file, content] of Object.entries({
    'package.json': JSON.stringify({ type: 'module', ...manifest }),
    ...files,
  })) {
    const target = path.join(directory, 'package', file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  const archive = path.join(directory, 'package.tgz');
  execFileSync('tar', ['-czf', archive, '-C', directory, 'package']);
  return archive;
}

const entry = (stem) => ({
  import: { types: `./dist/${stem}.d.ts`, default: `./dist/${stem}.js` },
  require: { types: `./dist/${stem}.d.cts`, default: `./dist/${stem}.cjs` },
});

it('checks compatible published direct dependencies, peers and npm aliases', () => {
  expect(
    compatibleDonorAliases(
      {
        dependencies: {
          [donor.name]: '3.3.4',
          'fixture-current': `npm:${donor.name}@^3.3.1`,
          'fixture-other': 'npm:@robota-sdk/other@^3.3.1',
          'fixture-optional': `npm:${donor.name}@^3.3.1`,
        },
        optionalDependencies: { 'fixture-optional': `npm:${donor.name}@~3.2` },
        peerDependencies: { 'fixture-peer': `npm:${donor.name}@>=3.3.0 <4` },
      },
      donor,
    ),
  ).toEqual(['fixture-peer', 'fixture-current']);
  expect(compatibleDonorAliases({ dependencies: { [donor.name]: '^3.3.1' } }, donor)).toEqual([
    donor.name,
  ]);
});

it('checks the imports a compatible published dependent actually uses', () => {
  const oldConsumer = tarball(
    {
      ...consumer,
      dependencies: { [donor.name]: '^3.3.1' },
    },
    {
      'dist/index.js': `import{MODEL_PRICES as e}from"${donor.name}";export const prices = e;`,
      'dist/index.d.ts': `import type { Options } from "${donor.name}"; export declare function app(o: Options): void;`,
      'dist/index.d.cts': `export type ConsumerOptions = import("${donor.name}").Options;`,
      'dist/index.cjs': `module.exports = require("${donor.name}/runtime");`,
    },
  );
  const files = {
    'dist/index.js': 'export const MODEL_PRICES = {};',
    'dist/index.d.ts': 'export interface Options {}',
    'dist/index.d.cts': 'export interface Options {}',
    'dist/runtime.cjs': 'module.exports = {};',
  };
  const compatible = tarball(
    {
      ...donor,
      exports: { '.': entry('index'), './runtime': { require: './dist/runtime.cjs' } },
    },
    files,
  );
  const broken = tarball(
    { ...donor, exports: { '.': entry('index') } },
    {
      ...files,
      'dist/index.js': 'export {};',
      'dist/index.d.cts': 'export {};',
    },
  );
  const consumers = [{ name: consumer.name, tarball: oldConsumer }];

  expect(compareConsumerArchives(compatible, donor, consumers)).toEqual([]);
  expect(compareConsumerArchives(broken, donor, consumers)).toEqual([
    `${consumer.name}@${consumer.version} needs Node ESM export 'MODEL_PRICES' from '${donor.name}' in ${path.join('dist', 'index.js')}`,
    `${consumer.name}@${consumer.version} uses unavailable Node require entry '${donor.name}/runtime' in ${path.join('dist', 'index.cjs')}`,
    `${consumer.name}@${consumer.version} needs TypeScript require export 'Options' from '${donor.name}' in ${path.join('dist', 'index.d.cts')}`,
  ]);
});

const registry = 'https://registry.fixture.invalid/';
const workspace = path.resolve(import.meta.dirname, '../../..');
const recordedConsumer = { ...consumer, name: '@robota-sdk/agent-session-analytics' };

function registryError(stdout) {
  return Object.assign(new Error('npm included a synthetic credential in its output'), {
    code: 1,
    stdout,
    stderr: 'synthetic registry credential',
  });
}

function configureRegistry() {
  vi.stubEnv('PROJECT_NPM_REGISTRY_URL', registry);
  vi.stubEnv('PRODUCT_PACKAGE_SCOPE', '@robota-sdk');
}

it('uses the generated workspace npm configuration for lookup and tarball acquisition', async () => {
  configureRegistry();
  const published = { ...recordedConsumer, dependencies: { [donor.name]: '^3.3.1' } };
  const upstream = tarball(published, { 'dist/index.js': `import "${donor.name}";` });
  const candidate = tarball(
    { ...donor, exports: { '.': { import: './dist/index.js' } } },
    {
      'dist/index.js': 'export {};',
    },
  );
  npmClient.mockImplementation(async (_program, args) => {
    if (args[0] === 'view' && args[1] === `${recordedConsumer.name}@latest`)
      return { stdout: JSON.stringify(published) };
    if (args[0] === 'view') throw registryError('{"error":{"code":"E404"}}');
    const filename = 'consumer.tgz';
    copyFileSync(upstream, path.join(args[args.indexOf('--pack-destination') + 1], filename));
    return { stdout: JSON.stringify([{ ...recordedConsumer, filename }]) };
  });

  expect(await publishedConsumerProblems(candidate, donor)).toEqual([]);
  const calls = npmClient.mock.calls;
  const signal = calls[0][2].signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  for (const [command, args, options] of calls) {
    expect(command).toBe('npm');
    expect(options).toMatchObject({ cwd: workspace, signal });
    expect(args).toContain('--json');
    expect(args[args.indexOf('--registry') + 1]).toBe(registry);
  }
  const pack = calls.filter(([, args]) => args[0] === 'pack');
  expect(pack).toHaveLength(1);
  expect(pack[0][1]).toEqual(
    expect.arrayContaining([
      `${recordedConsumer.name}@${recordedConsumer.version}`,
      '--ignore-scripts',
    ]),
  );
});

it.each([
  '{"error":{"code":"E401","summary":"synthetic registry credential"}}',
  '{"error":{"code":"E407","summary":"synthetic registry credential"}}',
  'Proxy response claiming E404 with a synthetic registry credential',
])('fails closed on registry output other than a structured npm E404', async (stdout) => {
  configureRegistry();
  npmClient.mockRejectedValue(registryError(stdout));
  await expect(publishedConsumerProblems('unused.tgz', donor)).rejects.toThrow(
    /^Could not read the published manifest for @robota-sdk\/[a-z-]+\.$/u,
  );
  expect(npmClient.mock.calls.every(([, args]) => args[0] === 'view')).toBe(true);
});
