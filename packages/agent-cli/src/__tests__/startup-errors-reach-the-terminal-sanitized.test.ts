/**
 * An error of the startup quotes what a file of the project or a child process holds. The CLI starts
 * here with the real file and the real child, and what reaches the terminal is read from stderr.
 */
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { startCli } from '../cli.js';
import { OUTSIDE, OUTSIDE_SHOWN } from './helpers/failing-interface.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';
import { scriptedReplies } from './helpers/scripted-replies.js';
import { openTestHome } from './helpers/test-home.js';
import { createTrustedWorkspaceProjectAccess } from './helpers/trusted-workspace-project-access.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';

const DYING_CHILD = fileURLToPath(
  new URL(
    '../session-inventory/__tests__/fixtures/supervised-stderr-eight-bit.mjs',
    import.meta.url,
  ),
);

const provider: IProviderDefinition = {
  type: 'fake',
  defaults: { model: 'fake-model' },
  requiresApiKey: false,
  createProvider: () => scriptedReplies('done').provider,
};

/** Starts the CLI in a folder the person trusts; answers its exit code and what it wrote to stderr. */
async function start(argv: readonly string[], projectSettings: object = {}) {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'startup-errors-')));
  const [home, project] = [join(scratch, 'home'), join(scratch, 'project')];
  for (const [folder, settings] of [
    [home, { currentProvider: 'fake', providers: { fake: { type: 'fake', model: 'fake-model' } } }],
    [project, projectSettings],
  ] as const) {
    mkdirSync(join(folder, '.test-product'), { recursive: true });
    writeFileSync(join(folder, '.test-product', 'settings.json'), JSON.stringify(settings));
  }
  await openTestHome(home);

  const written: string[] = [];
  const before = { argv: process.argv, exitCode: process.exitCode };
  onTestFinished(() => {
    Object.assign(process, before);
    vi.restoreAllMocks();
  });
  process.argv = [process.execPath, ...argv];
  vi.spyOn(process, 'cwd').mockReturnValue(project);
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
  vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`exit ${String(code)}`);
  });

  const productRuntime = createTestProductRuntime('test-product', { HOME: home });
  const projectAccess = await createTrustedWorkspaceProjectAccess(project);
  const ended = await startCli({
    productRuntime,
    projectAccess,
    providerDefinitions: [provider],
  }).then(
    () => `exit ${String(process.exitCode)}`,
    (error: Error) => error.message,
  );
  return { ended, stderr: written.join('') };
}

describe('an error of the startup is printed without the control sequences of what it quotes', () => {
  it('a value in the settings of a trusted project', async () => {
    const { ended, stderr } = await start(['test-product', '-p', 'hello'], { effort: OUTSIDE });
    expect(ended).toBe('exit 1');
    expect(stderr).toContain(`Invalid settings.effort "${OUTSIDE_SHOWN}"`);
    expect(stderr).not.toContain('\u001b');
  });

  it('the last words of a background session that died, in their 8-bit spelling too', async () => {
    const { ended, stderr } = await start([DYING_CHILD, 'session', 'start', '--background']);
    expect(ended).toBe('exit 1');
    expect(stderr).toContain('No model here, see\n');
    // eslint-disable-next-line no-control-regex -- control characters are what is looked for
    expect(stderr).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u);
  });
});
