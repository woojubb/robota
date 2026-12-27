import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { concurrently, releaseSetProblems, uploadWaves } from '../release-set.mjs';
import { loadProblems } from '../verify-tarballs.mjs';

const roots = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const manifest = (name, dependencies = {}, rest = {}) => ({
  name: `@amber/${name}`,
  version: '3.1.0',
  dependencies,
  ...rest,
});
const core = manifest('core', { zod: '^4.0.0' }, { version: '3.7.2' });
const tools = manifest('tools', { '@amber/core': '3.7.2' });
const expected = ['@amber/core', '@amber/tools'];

const rule = (manifests) =>
  releaseSetProblems(
    manifests.map((entry) => ({ manifest: entry })),
    expected,
    '@amber',
  );

describe('the release rule', () => {
  it('accepts members at their own versions that name each other exactly', () => {
    expect(rule([core, tools])).toEqual([]);
  });

  it.each([
    ['a missing package', [core], '@amber/tools is missing'],
    ['an extra package', [core, tools, manifest('stray')], '@amber/stray is not expected'],
    ['a package packed twice', [core, core, tools], 'or is packed twice'],
    [
      "a sibling at the naming package's version instead of its own",
      [core, manifest('tools', { '@amber/core': '3.1.0' })],
      'names @amber/core as 3.1.0, not a member in dependencies at exactly its version 3.7.2',
    ],
    ['a caret', [core, manifest('tools', { '@amber/core': '^3.7.2' })], 'as ^3.7.2'],
    [
      'a sibling outside the set',
      [core, manifest('tools', { '@amber/old': '3.1.0' })],
      'names @amber/old',
    ],
    [
      'a peer',
      [core, manifest('tools', {}, { peerDependencies: { '@amber/core': '3.7.2' } })],
      'peerDependencies',
    ],
    [
      'an optional sibling',
      [core, manifest('tools', {}, { optionalDependencies: { '@amber/core': '3.7.2' } })],
      'optionalDependencies',
    ],
    [
      'an alias under another key',
      [core, manifest('tools', { core: 'npm:@amber/core@3.7.2' })],
      'names core as npm:',
    ],
  ])('refuses %s', (_case, manifests, problem) => {
    expect(rule(manifests)).toEqual([expect.stringContaining(problem)]);
  });
});

describe('the upload order', () => {
  it('puts a package in the first wave after everything it depends on', () => {
    const packages = [
      manifest('app', { '@amber/tools': '3.1.0', '@amber/core': '3.7.2' }),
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

  it('waits only for what is uploaded, not for a sibling the registry has', () => {
    const app = manifest('app', { '@amber/tools': '3.1.0', '@amber/core': '3.7.2' });
    const waves = uploadWaves([app, tools].map((entry) => ({ manifest: entry })));
    expect(waves.map((wave) => wave.map((pkg) => pkg.manifest.name))).toEqual([
      ['@amber/tools'],
      ['@amber/app'],
    ]);
  });

  it('refuses packages that depend on each other', () => {
    const packages = [tools, manifest('core', { '@amber/tools': '3.1.0' })];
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

/**
 * Packs two packages, `tools` on top of `core`, and loads them; `change` edits the files that are packed.
 * With `fromRegistry` only `tools` is uploaded, and `core` is the registry's tarball.
 */
function load(change = () => {}, fromRegistry = false) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'release-load-'));
  roots.push(root);
  const both = { import: './dist/index.js', require: './dist/index.cjs' };
  const packages = {
    core: {
      manifest: {
        ...core,
        dependencies: { shared: '1.0.0' },
        type: 'module',
        exports: { '.': both },
      },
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
  const [corePacked, toolsPacked] = packed;
  const [uploads, siblings] = fromRegistry ? [[toolsPacked], [corePacked]] : [packed, []];
  return loadProblems(uploads, siblings, () => path.join(root, 'installed'));
}

describe('loading what is uploaded from the packed files', () => {
  it('loads each JavaScript entry with import and require, beside its packed siblings', () => {
    expect(load()).toEqual([]);
  });

  it('gives the loaded code no path of a file of the runner', () => {
    vi.stubEnv('GITHUB_ENV', '/runner/env');
    const reads = ({ core: files }) =>
      (files['dist/chunk.js'] += "if (process.env.GITHUB_ENV) throw new Error('has the path');");
    expect(load(reads)).toEqual([]);
  });

  it('prevents entry points from starting a detached child', () => {
    const problems = load(({ tools: files }) => {
      files['dist/index.js'] += `
        import { spawn } from 'node:child_process';
        spawn(process.execPath, ['-e', 'process.exit(0)'], { detached: true, stdio: 'ignore' }).unref();
      `;
    });
    expect(problems).toEqual([expect.stringContaining('import of @amber/tools fails: Error')]);
  });

  it('refuses a name that the packed sibling does not export', () => {
    const problems = load(
      ({ core: files }) => (files['dist/chunk.js'] = 'export const renamed = 1;'),
    );
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toMatch(/import of @amber\/core fails: SyntaxError/u);
    expect(problems.join('\n')).toMatch(/import of @amber\/tools fails: SyntaxError/u);
  });

  it('loads an uploaded package with the registry tarball of a sibling it names', () => {
    expect(load(undefined, true)).toEqual([]);
    const renamed = ({ core: files }) => (files['dist/chunk.js'] = 'export const renamed = 1;');
    expect(load(renamed, true)).toEqual([
      expect.stringMatching(/import of @amber\/tools fails: SyntaxError/u),
    ]);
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
