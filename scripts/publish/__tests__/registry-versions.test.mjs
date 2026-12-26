import { afterEach, expect, it, vi } from 'vitest';

import { publishedDist } from '../registry-versions.mjs';

afterEach(() => vi.unstubAllGlobals());

const dist = { integrity: 'sha512-fixture', tarball: 'https://registry.example/core.tgz' };
/** Asks for `@amber/core@3.7.2` of a registry that gives `entry` for that version. */
const ask = (entry) => {
  const time = '2025-01-01T00:00:00.000Z';
  vi.stubGlobal('fetch', async () =>
    Response.json({
      versions: { '3.7.1': { dist }, '3.7.2': entry },
      time: { created: time, modified: time, '3.7.1': time, '3.7.2': time },
    }),
  );
  return publishedDist('@amber/core', '3.7.2', 'https://registry.example/');
};

it('takes a published version with its integrity', async () => {
  expect(await ask({ dist })).toEqual(dist);
});

// Without the refusal, a version with no `dist` would read as one that was never published.
it.each([
  ['no dist', {}],
  ['a dist without an integrity', { dist: { tarball: dist.tarball } }],
])('refuses a published version for which the registry gives %s', async (_case, entry) => {
  await expect(ask(entry)).rejects.toThrow(
    '@amber/core@3.7.2: the registry gives no integrity for it.',
  );
});
