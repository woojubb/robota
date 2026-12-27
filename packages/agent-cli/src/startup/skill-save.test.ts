import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createTestCommandHost } from '@robota-sdk/agent-framework/testing';
import { KeyHolder } from '@robota-sdk/agent-local-host';
import { expect, it, onTestFinished, vi } from 'vitest';

import { createTestProductRuntime } from '../__tests__/helpers/product-runtime.js';
import { makeCanonicalTempDir } from '../__tests__/helpers/temporary-directory.js';
import { overrideProductSecureMode, useProductKeyHolder } from '../product/session-sealing.js';
import { createMemoryKeyringStore, fixtureKeyring } from '../secure/__tests__/helpers.js';
import { parseCliArgs } from '../utils/cli-args.js';
import { buildCommandSetup } from './command-setup.js';

import type { TActionResponse } from '@robota-sdk/agent-core';

const input = 'patch Read a change | Find the risks and report the tests.';
const yes = (): TActionResponse => ({ type: 'answer', values: ['yes'] });

function fixture(flags: string[] = [], secure?: KeyHolder) {
  const root = makeCanonicalTempDir('test-product-skill-save-');
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const productRuntime = createTestProductRuntime('cedar', { HOME: root });
  if (secure) {
    overrideProductSecureMode(productRuntime, true);
    useProductKeyHolder(productRuntime, secure);
  }
  const setup = buildCommandSetup(
    root,
    { ...parseCliArgs(flags), disableUpdateCheck: true },
    { productRuntime },
    '0.0.0-test',
  );
  const modules = setup.baseCommandModules;
  const entry = modules
    .flatMap((module) => module.systemCommands ?? [])
    .find((item) => item.name === 'skill-save');
  const source = modules
    .flatMap((module) => module.commandSources ?? [])
    .find((item) => item.name === 'skill-save');
  const skills = join(productRuntime.layout.userRoot, 'skills');
  const file = join(skills, 'patch', 'SKILL.md');
  const ask = vi.fn(async () => yes());
  const user = createTestCommandHost({ overrides: { getUserInteraction: () => ({ ask }) } });
  return { root, skills, file, ask, user, entry, source };
}

it('offers skill saving to people only and requires an interactive local command', async () => {
  const { entry, source, ask, user, skills } = fixture();
  const policy = { modelInvocable: false, userInvocable: true, safety: 'write' };
  expect(entry).toMatchObject(policy);
  expect(source?.getCommands()[0]).toMatchObject(policy);
  expect((await entry!.execute(createTestCommandHost(), input)).success).toBe(false);
  for (const invocation of ['model', 'remote'] as const) {
    expect(
      (await entry!.execute({ ...user, getCommandInvocationSource: () => invocation }, input))
        .success,
    ).toBe(false);
  }
  expect(ask).not.toHaveBeenCalled();
  expect(existsSync(skills)).toBe(false);
});

it.each(['--safe-mode', '--no-session-persistence', '-p'])(
  'omits skill saving under %s',
  (flag) => {
    const { entry, source } = fixture([flag]);
    expect(entry).toBeUndefined();
    expect(source).toBeUndefined();
  },
);

it('does not offer plaintext skill saving in a secure conversation', async () => {
  const { keyring } = await fixtureKeyring();
  const { entry, source } = fixture(
    [],
    new KeyHolder({ store: createMemoryKeyringStore(keyring) }),
  );
  expect(entry).toBeUndefined();
  expect(source).toBeUndefined();
});

it('saves only the approved steps and metadata from a verified local client', async () => {
  const { entry, user, file } = fixture();
  const result = await entry!.execute(
    {
      ...user,
      getCommandInvocationSource: () => 'remote',
      getCommandSurfaceLocalityEvidence: () => 'local',
    },
    'patch Review: "risks" | Look for  regressions.',
  );
  expect(result.success, result.message).toBe(true);
  expect(result.message).toContain('new session');
  expect(readFileSync(file, 'utf8')).toBe(
    [
      '---',
      'name: "patch"',
      'description: ' + JSON.stringify('Review: "risks"'),
      'disable-model-invocation: true',
      '---',
      'Look for  regressions.',
      '',
    ].join('\n'),
  );
});

it('writes nothing when the person declines or dismisses review', async () => {
  const { entry, ask, user, skills } = fixture();
  ask
    .mockResolvedValueOnce({ type: 'answer', values: ['no'] })
    .mockResolvedValueOnce({ type: 'cancelled' });
  for (let i = 0; i < 2; i++) expect((await entry!.execute(user, input)).success).toBe(false);
  expect(ask).toHaveBeenCalledTimes(2);
  expect(existsSync(skills)).toBe(false);
});

it('refuses paths, empty instructions, command expansions, likely secrets and collisions before review', async () => {
  const { entry, ask, user, skills } = fixture();
  for (const text of [
    '',
    'patch',
    'patch Review | ',
    '../patch Review | Read',
    'con Review | Read',
    'patch Review | Read\n---',
    'patch Review | !`pwd`',
    'patch Review | $ARGUMENTS',
    'patch Review | API_KEY=123',
  ])
    expect((await entry!.execute(user, text)).success, text).toBe(false);
  const conflict = {
    name: 'PATCH',
    runner: 'runtime' as const,
    description: 'Already registered',
    userInvocable: true,
    modelInvocable: false,
    source: 'plugin',
  };
  expect((await entry!.execute({ ...user, listCommands: () => [conflict] }, input)).success).toBe(
    false,
  );
  expect((await entry!.execute({ ...user, listSkills: () => [conflict] }, input)).success).toBe(
    false,
  );
  expect(ask).not.toHaveBeenCalled();
  expect(existsSync(skills)).toBe(false);
});

it('preserves a skill that appeared during review, including on the next save attempt', async () => {
  const { entry, ask, user, skills, file } = fixture();
  ask.mockImplementationOnce(async () => {
    mkdirSync(join(skills, 'patch'), { recursive: true });
    writeFileSync(file, 'other');
    return yes();
  });
  expect((await entry!.execute(user, input)).success).toBe(false);
  expect((await entry!.execute(user, input)).success).toBe(false);
  expect(ask).toHaveBeenCalledTimes(1);
  expect(readFileSync(file, 'utf8')).toBe('other');
});

it('refuses a linked skills directory without writing through it', async () => {
  const { root, entry, user, skills } = fixture();
  mkdirSync(join(skills, '..'), { recursive: true });
  const elsewhere = join(root, 'elsewhere');
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, skills, 'junction');
  expect((await entry!.execute(user, input)).success).toBe(false);
  expect(existsSync(join(elsewhere, 'patch'))).toBe(false);
});
