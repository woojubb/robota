import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { endSourceRuns, runSource } from './helpers/source-run.js';

/**
 * The CLI mints a workspace authority through `@robota-sdk/agent-framework/node`; the bundled
 * `@robota-sdk/workflows` (the published release, not rebuilt here) imports only the framework's main
 * entry and calls `assertWorkspaceProjectAuthority`, `getWorkspaceProjectReader`,
 * `getWorkspaceProjectIdentity` and `assertWorkspaceProjectMutationForAuthority` on it. The two
 * entries must therefore be one module instance in the built output, in ESM and in CJS. This runs
 * the real workflows dist over the framework's real dist in plain Node.
 *
 * Both packages are resolved from the CLI's pinned dependencies.
 */
const FIXTURE = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'workflows-dist-authority.mjs',
);

const roots: string[] = [];
afterEach(async () => {
  await endSourceRuns();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function projectRoot(): { root: string; store: string } {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'workflows-dist-authority-')));
  roots.push(base);
  const root = join(base, 'project');
  execFileSync('git', ['init', '--quiet', root]);
  writeFileSync(join(root, 'AGENTS.md'), '# project guidance\n');
  mkdirSync(join(root, '.workflows'));
  return { root, store: join(base, 'trust.json') };
}

describe(
  'the published workflows dist over the framework dist',
  () => {
    it.each(['esm', 'cjs'] as const)(
      'accepts an authority and a mutation minted through ./node (%s)',
      async (format) => {
        const { root, store } = projectRoot();
        const run = await runSource(process.execPath, [FIXTURE, format, root, store], {
          cwd: root,
          // The trust store is the temporary one above; nothing is read from or written to the real HOME.
          env: { ...process.env, HOME: dirname(store) },
        });
        expect(run.status, run.stderr).toBe(0);
        const result = JSON.parse(run.stdout.trim().split('\n').at(-1) ?? '{}') as Record<
          string,
          unknown
        >;

        expect(result).toMatchObject({
          trust: 'trusted',
          canMutate: true,
          executionRoot: realpathSync.native(root),
          read: '# project guidance\n',
          forged: 'WorkspaceAuthorityRequiredError',
        });
        expect(result['listing']).toEqual(expect.arrayContaining(['AGENTS.md', '.workflows']));
        if (process.platform === 'linux') expect(result['written']).toBe('{}');
      },
    );
  },
);
