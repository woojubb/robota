import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { releasePackages } from '../../harness/workspace-packages.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const fromChangesets = createRequire(
  createRequire(path.join(root, 'package.json')).resolve('@changesets/cli/package.json'),
);

async function plan(name, type) {
  const assemble = fromChangesets('@changesets/assemble-release-plan').default;
  const packages = await fromChangesets('@manypkg/get-packages').getPackages(root);
  const config = await fromChangesets('@changesets/config').read(root, packages);
  return assemble(
    [{ id: 'probe', summary: 'A package change.', releases: [{ name, type }] }],
    packages,
    config,
    undefined,
  ).releases.filter((release) => release.type !== 'none');
}

const sdk = releasePackages(root, 'sdk').map(({ name }) => name);

it.each(['@robota-sdk/agent-core', '@robota-sdk/product-config'])(
  'versions a minor of %s as a minor of the whole SDK set and of nothing else',
  async (name) => {
    const releases = await plan(name, 'minor');
    expect(Object.fromEntries(releases.map((release) => [release.name, release.type]))).toEqual(
      Object.fromEntries(sdk.map((member) => [member, 'minor'])),
    );
    expect(new Set(releases.map((release) => release.newVersion)).size).toBe(1);
  },
);

it('versions a CLI change without bumping the app or SDK', async () => {
  expect(await plan('@robota-sdk/agent-cli', 'patch')).toMatchObject([
    { name: '@robota-sdk/agent-cli', type: 'patch' },
  ]);
});

it('leaves the products that pin the SDK alone when the set takes a major', async () => {
  const releases = await plan('@robota-sdk/agent-core', 'major');
  expect(
    releases
      .filter((release) => release.type === 'major')
      .map((release) => release.name)
      .sort(),
  ).toEqual([...sdk].sort());
  expect(
    releases.some((release) =>
      ['@robota-sdk/agent-cli', '@robota-sdk/agent-app'].includes(release.name),
    ),
  ).toBe(false);
});
