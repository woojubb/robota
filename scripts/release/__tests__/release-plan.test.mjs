import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

import { releasePackages } from '../../harness/workspace-packages.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const fromChangesets = createRequire(
  createRequire(path.join(root, 'package.json')).resolve('@changesets/cli/package.json'),
);
const assemble = fromChangesets('@changesets/assemble-release-plan').default;
const packages = await fromChangesets('@manypkg/get-packages').getPackages(root);
const config = await fromChangesets('@changesets/config').read(root, packages);

function plan(name, type) {
  return Object.fromEntries(
    assemble(
      [{ id: 'probe', summary: 'A package change.', releases: [{ name, type }] }],
      packages,
      config,
      undefined,
    )
      .releases.filter((release) => release.type !== 'none')
      .map((release) => [release.name, release.type]),
  );
}

const sdk = releasePackages(root, 'sdk').map(({ name }) => name);
const manifests = new Map(
  packages.packages.map(({ packageJson }) => [packageJson.name, packageJson]),
);
const consumerSections = ['dependencies', 'peerDependencies', 'optionalDependencies'];

// Each sibling a published package names to its consumers, in whatever section and by whatever range.
const siblingEdges = sdk.flatMap((name) =>
  consumerSections.flatMap((section) =>
    Object.entries(manifests.get(name)[section] ?? {})
      .filter(([sibling]) => sdk.includes(sibling))
      .map(([sibling, range]) => ({ name, section, sibling, range })),
  ),
);

function dependents(name) {
  const found = new Set();
  const visit = (sibling) => {
    for (const edge of siblingEdges)
      if (edge.sibling === sibling && !found.has(edge.name)) {
        found.add(edge.name);
        visit(edge.name);
      }
  };
  visit(name);
  return [...found];
}

it('names each sibling of an SDK package as a regular dependency at exactly its version', () => {
  expect(siblingEdges).not.toEqual([]);
  expect(
    siblingEdges.filter(
      ({ section, range }) => section !== 'dependencies' || range !== 'workspace:*',
    ),
  ).toEqual([]);
});

it.each(sdk)(
  'versions a minor of %s as its own minor and a patch of its dependents, and nothing else',
  (name) => {
    expect(plan(name, 'minor')).toEqual({
      ...Object.fromEntries(dependents(name).map((dependent) => [dependent, 'patch'])),
      [name]: 'minor',
    });
  },
);

it('moves the packages that need agent-core with it, and not one that needs no sibling', () => {
  const releases = plan('@robota-sdk/agent-core', 'minor');
  // agent-provider names agent-core; agent-ui-terminal also reaches it through agent-framework.
  expect(releases).toMatchObject({
    '@robota-sdk/agent-core': 'minor',
    '@robota-sdk/agent-provider': 'patch',
    '@robota-sdk/agent-ui-terminal': 'patch',
  });
  expect(releases).not.toHaveProperty('@robota-sdk/product-config');
});

it('versions a CLI change without bumping the app or SDK', () => {
  expect(plan('@robota-sdk/agent-cli', 'patch')).toEqual({ '@robota-sdk/agent-cli': 'patch' });
});

it('leaves the products that pin the SDK alone when an SDK package takes a major', () => {
  const releases = plan('@robota-sdk/agent-core', 'major');
  expect(Object.keys(releases).filter((name) => releases[name] === 'major')).toEqual([
    '@robota-sdk/agent-core',
  ]);
  expect(releases).not.toHaveProperty('@robota-sdk/agent-cli');
  expect(releases).not.toHaveProperty('@robota-sdk/agent-app');
});
