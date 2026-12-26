import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { concurrently, releaseSetProblems, uploadWaves } from '../release-set.mjs';
import { loadProblems } from '../verify-tarballs.mjs';

const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const manifest = (name, dependencies = {}, rest = {}) => ({
  name: `@amber/${name}`,
  version: '5.0.0',
  dependencies,
  ...rest,
});
const core = manifest('core', { zod: '^4.0.0' });
const tools = manifest('tools', { '@amber/core': '5.0.0' });
const expected = ['@amber/core', '@amber/tools'];

describe('the release rule', () => {
  it('accepts the whole set at one version with exact siblings', () => {
    expect(releaseSetProblems([core, tools], expected, '@amber')).toEqual([]);
  });

  it('refuses a release of nothing', () => {
    expect(releaseSetProblems([], [], '@amber')).toEqual(['one version is required, not none']);
  });

  it.each([
    ['a missing package', [core], '@amber/tools is missing'],
    ['an extra package', [core, tools, manifest('stray')], '@amber/stray is not expected'],
    ['a package packed twice', [core, core, tools], 'or is packed twice'],
    [
      'a second version',
      [core, { ...tools, version: '5.0.1', dependencies: {} }],
      'not 5.0.0, 5.0.1',
    ],
    ['a caret', [core, manifest('tools', { '@amber/core': '^5.0.0' })], 'as ^5.0.0'],
    [
      'a sibling outside the set',
      [core, manifest('tools', { '@amber/old': '5.0.0' })],
      'names @amber/old',
    ],
    [
      'a peer',
      [core, manifest('tools', {}, { peerDependencies: { '@amber/core': '5.0.0' } })],
      'peerDependencies',
    ],
    [
      'an optional sibling',
      [core, manifest('tools', {}, { optionalDependencies: { '@amber/core': '5.0.0' } })],
      'optionalDependencies',
    ],
    [
      'an alias under another key',
      [core, manifest('tools', { core: 'npm:@amber/core@5.0.0' })],
      'names core as npm:',
    ],
  ])('refuses %s', (_case, manifests, problem) => {
    const problems = releaseSetProblems(manifests, expected, '@amber');
    expect(problems).toEqual([expect.stringContaining(problem)]);
  });
});

describe('the upload order', () => {
  it('puts a package in the first wave after everything it depends on', () => {
    const packages = [
      manifest('app', { '@amber/tools': '5.0.0', '@amber/core': '5.0.0' }),
      core,
      manifest('keyring'),
      tools,
    ].map((entry) => ({ manifest: entry }));
    expect(uploadWaves(packages).map((wave) => wave.map((pkg) => pkg.manifest.name))).toEqual([
      ['@amber/core', '@amber/keyring'],
      ['@amber/tools'],
      ['@amber/app'],
    ]);
  });

  it('refuses packages that depend on each other', () => {
    const packages = [tools, manifest('core', { '@amber/tools': '5.0.0' })];
    expect(() => uploadWaves(packages.map((entry) => ({ manifest: entry })))).toThrow(
      'depend on each other',
    );
  });

  it('runs a wave within its limit, starts nothing after a failure and waits for what runs', async () => {
    const running = new Map();
    const started = [];
    const result = concurrently(['a', 'b', 'c', 'd'], 2, (item) => {
      started.push(item);
      return new Promise((resolve, reject) => running.set(item, { resolve, reject }));
    }).then(
      () => 'completed',
      (error) => error.message,
    );
    const settled = () =>
      Promise.race([result, new Promise((resolve) => setImmediate(resolve, 'pending'))]);
    expect(started).toEqual(['a', 'b']);
    running.get('a').resolve();
    expect(await settled()).toBe('pending');
    expect(started).toEqual(['a', 'b', 'c']);
    running.get('b').reject(new Error('b failed'));
    expect(await settled()).toBe('pending');
    expect(started).toEqual(['a', 'b', 'c']);
    running.get('c').resolve();
    expect(await result).toBe('b failed');
  });
});

/** Packs two packages, `tools` on top of `core`, and loads them; `change` edits the files that are packed. */
function load(change = () => {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'release-load-'));
  roots.push(root);
  const both = { import: './dist/index.js', require: './dist/index.cjs' };
  const packages = {
    core: {
      manifest: manifest('core', { shared: '1.0.0' }, { type: 'module', exports: { '.': both } }),
      'dist/index.js': "export { value } from './chunk.js'; export { shared } from 'shared';",
      'dist/chunk.js': 'export const value = 1;',
      'dist/index.cjs': 'exports.value = 1;',
    },
    tools: {
      manifest: manifest('tools', tools.dependencies, {
        type: 'module',
        exports: { '.': { import: './dist/index.js' }, './theme.css': './theme.css' },
      }),
      'dist/index.js': "import { value } from '@amber/core'; export const doubled = value * 2;",
      'theme.css': 'body {}',
    },
  };
  change(packages);
  const write = (file, content) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  };
  write(path.join(root, 'installed/shared/index.js'), 'export const shared = 1;');
  write(
    path.join(root, 'installed/shared/package.json'),
    '{"name":"shared","type":"module","exports":"./index.js"}',
  );
  const packed = Object.entries(packages).map(([name, { manifest: own, ...files }]) => {
    write(path.join(root, name, 'package/package.json'), JSON.stringify(own));
    for (const [file, content] of Object.entries(files))
      write(path.join(root, name, 'package', file), content);
    const tarball = path.join(root, `${name}.tgz`);
    execFileSync('tar', ['-czf', tarball, '-C', path.join(root, name), 'package']);
    return { tarball, manifest: own };
  });
  return loadProblems(packed, () => path.join(root, 'installed'));
}

describe('loading the set from its own packed files', () => {
  it('loads each JavaScript entry with import and require, beside its packed siblings', () => {
    expect(load()).toEqual([]);
  });

  it('refuses a name that the packed sibling does not export', () => {
    const problems = load(
      ({ core: files }) => (files['dist/chunk.js'] = 'export const renamed = 1;'),
    );
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toMatch(/import of @amber\/core fails: SyntaxError/u);
    expect(problems.join('\n')).toMatch(/import of @amber\/tools fails: SyntaxError/u);
  });

  it('refuses a lost ESM file, which the CommonJS entry does not need', () => {
    const problems = load(({ core: files }) => delete files['dist/chunk.js']);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/import of @amber\/core fails: Error \[ERR_MODULE_NOT_FOUND\]/u);
  });

  it('refuses a CommonJS entry that does not load', () => {
    const problems = load(
      ({ core: files }) => (files['dist/index.cjs'] = "require('./lost.cjs');"),
    );
    expect(problems).toEqual([expect.stringContaining('require of @amber/core fails')]);
  });

  it('refuses a sibling or a third party that the manifest does not declare', () => {
    expect(load(({ tools: files }) => (files.manifest.dependencies = {}))).toEqual([
      expect.stringContaining('import of @amber/tools fails'),
    ]);
    expect(load(({ core: files }) => (files.manifest.dependencies = {}))).toContainEqual(
      expect.stringContaining('import of @amber/core fails'),
    );
  });
});
