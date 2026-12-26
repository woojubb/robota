import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it, onTestFinished } from 'vitest';

import { listWorkspacePackageDirs } from '../../harness/workspace-packages.mjs';
import { adoptWorkspaceVersions, planAdoption, splitSdkResolutions } from '../adopt-sdk-pins.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const versions = new Map([
  ['@robota-sdk/agent-core', '3.1.1'],
  ['@robota-sdk/agent-provider', '3.0.0'],
]);

it('moves only exact aliases of workspace packages that sit behind their package', () => {
  const manifest = {
    dependencies: {
      core: 'npm:@robota-sdk/agent-core@3.1.0',
      range: 'npm:@robota-sdk/agent-core@^3.0.0',
      workspace: 'workspace:^',
      provider: 'npm:@robota-sdk/agent-provider@3.0.0',
      outside: 'npm:left-pad@1.0.0',
    },
    peerDependencies: { corePeer: 'npm:@robota-sdk/agent-core@3.0.0' },
  };
  const moves = adoptWorkspaceVersions(manifest, versions);
  expect(moves.map((move) => [move.alias, move.to])).toEqual([
    ['core', 'npm:@robota-sdk/agent-core@3.1.1'],
    ['corePeer', 'npm:@robota-sdk/agent-core@3.1.1'],
  ]);
  expect(manifest.dependencies.range).toBe('npm:@robota-sdk/agent-core@^3.0.0');
  expect(manifest.dependencies.workspace).toBe('workspace:^');
  expect(manifest.dependencies.outside).toBe('npm:left-pad@1.0.0');
});

it('refuses a pin ahead of its workspace package', () => {
  const ahead = { dependencies: { core: 'npm:@robota-sdk/agent-core@3.2.0' } };
  expect(() => adoptWorkspaceVersions(ahead, versions)).toThrow(/ahead/u);
});

it('moves the pins of products and examples alike', () => {
  const fixture = mkdtempSync(path.join(tmpdir(), 'adopt-sdk-pins-'));
  onTestFinished(() => rmSync(fixture, { recursive: true, force: true }));
  const pinned = { dependencies: { '@robota-sdk/agent-core': 'npm:@robota-sdk/agent-core@3.1.0' } };
  for (const [dir, manifest] of Object.entries({
    'packages/agent-core': { name: '@robota-sdk/agent-core', version: '3.1.1' },
    'apps/product': { name: 'product', version: '1.0.0', ...pinned },
    'examples/bot': { name: 'bot', ...pinned },
    'examples/capabilities/streaming': { name: 'streaming', ...pinned },
  })) {
    mkdirSync(path.join(fixture, dir), { recursive: true });
    writeFileSync(path.join(fixture, dir, 'package.json'), JSON.stringify(manifest));
  }
  const { changed, names: workspaceNames } = planAdoption(fixture);
  expect(
    changed.map(({ file, manifest }) => [
      path.relative(fixture, path.dirname(file)).split(path.sep).join('/'),
      manifest.dependencies['@robota-sdk/agent-core'],
    ]),
  ).toEqual(
    ['apps/product', 'examples/bot', 'examples/capabilities/streaming'].map((dir) => [
      dir,
      'npm:@robota-sdk/agent-core@3.1.1',
    ]),
  );
  expect(workspaceNames).toEqual(['@robota-sdk/agent-core', 'product']);
});

const names = ['@robota-sdk/agent-core', '@robota-sdk/agent-transport'];
const fixtureLock = `
importers:
  packages/app:
    dependencies:
      '@robota-sdk/agent-core':
        specifier: npm:@robota-sdk/agent-core@3.3.6
        version: 3.3.6
      '@robota-sdk/agent-transport':
        specifier: npm:@robota-sdk/agent-transport@4.1.0
        version: 4.1.0
  packages/other:
    dependencies:
      left-pad:
        specifier: 1.0.0
        version: 1.0.0
snapshots:
  '@robota-sdk/agent-core@3.3.6': {}
  '@robota-sdk/agent-core@3.3.4': {}
  '@robota-sdk/agent-transport@4.1.0':
    dependencies:
      '@robota-sdk/agent-core': 3.3.4
  left-pad@1.0.0: {}
`;

it('reports a pinned package that pulls a second version of a workspace package', () => {
  expect(splitSdkResolutions(fixtureLock, names)).toEqual([
    'packages/app: @robota-sdk/agent-core at 3.3.4, 3.3.6',
  ]);
  expect(
    splitSdkResolutions(fixtureLock.replace("agent-core': 3.3.4", "agent-core': 3.3.6"), names),
  ).toEqual([]);
});

it('resolves one version of each workspace package in the committed lockfile', () => {
  const workspaceNames = listWorkspacePackageDirs(root).map(
    (dir) => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).name,
  );
  expect(
    splitSdkResolutions(readFileSync(path.join(root, 'pnpm-lock.yaml'), 'utf8'), workspaceNames),
  ).toEqual([]);
});
