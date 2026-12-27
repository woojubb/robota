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

import type { IActionRequest, TActionResponse, TUniversalMessage } from '@robota-sdk/agent-core';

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
  const history: TUniversalMessage[] = [];
  const ask = vi.fn<(request: IActionRequest) => Promise<TActionResponse>>(async () => yes());
  const user = createTestCommandHost({
    overrides: { getUserInteraction: () => ({ ask }) },
    session: { getHistory: () => history },
  });
  return { root, skills, file, ask, user, history, entry, source };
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
      'metadata:',
      '  personal-procedure: 1',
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

const last = '--last patch Review a patch';
const reply = {
  id: 'last',
  timestamp: new Date(0),
  state: 'complete',
  role: 'assistant',
  content: '1. Read the diff.\n2. Report risks.',
} as const;
const replace: TActionResponse = { type: 'answer', values: ['replace'] };

it('only shows the final procedure to a verified local client and saves it unchanged', async () => {
  const { entry, user, ask, history, file } = fixture();
  history.push(
    { ...reply, role: 'user', content: 'Prior request', id: 'request' },
    { ...reply, role: 'tool', content: 'Private tool output', id: 'tool', toolCallId: 'tool' },
    reply,
  );
  const result = await entry!.execute(
    {
      ...user,
      getCommandInvocationSource: () => 'remote',
      getCommandSurfaceLocalityEvidence: () => 'local',
    },
    last,
  );
  expect(result.success, result.message).toBe(true);
  expect(ask).toHaveBeenCalledTimes(1);
  const preview = ask.mock.calls[0]?.[0];
  expect(preview?.description).toContain(reply.content);
  expect(preview?.description).not.toMatch(/Prior request|Private tool output/u);
  expect(preview?.default?.values).toEqual(['no']);
  expect(preview?.options).toContainEqual(expect.objectContaining({ value: 'replace' }));
  const saved = readFileSync(file, 'utf8');
  expect(saved).toContain(reply.content);
  expect(saved).not.toMatch(/Prior request|Private tool output/u);
});

it('never inspects history for a model or an unverified or distant client', async () => {
  const { entry, user, ask, skills } = fixture();
  const getSession = vi.spyOn(user, 'getSession');
  for (const source of ['model', 'remote'] as const) {
    const result = await entry!.execute(
      { ...user, getCommandInvocationSource: () => source },
      last,
    );
    expect(result.success).toBe(false);
  }
  expect(getSession).not.toHaveBeenCalled();
  expect(ask).not.toHaveBeenCalled();
  expect(existsSync(skills)).toBe(false);
});

it('refuses missing or incomplete replies without reaching back to a previous procedure', async () => {
  const { entry, user, ask, history, skills } = fixture();
  expect((await entry!.execute(user, last)).success).toBe(false);
  const invalid: TUniversalMessage[] = [
    { ...reply, role: 'user', content: 'Newer request' },
    { ...reply, role: 'tool', toolCallId: 'tool' },
    { ...reply, state: 'interrupted' },
    { ...reply, metadata: { providerError: true } },
    { ...reply, content: null },
    { ...reply, content: '   ' },
    { ...reply, parts: [{ type: 'image_uri', uri: 'file:///image', mimeType: 'image/png' }] },
    {
      ...reply,
      toolCalls: [{ id: 'call', type: 'function', function: { name: 'read', arguments: '{}' } }],
    },
  ];
  for (const message of invalid) {
    history.push(reply, { ...message, id: 'newer' });
    expect((await entry!.execute(user, last)).success).toBe(false);
  }
  expect(ask).not.toHaveBeenCalled();
  expect(existsSync(skills)).toBe(false);
});

it('rejects unsafe or oversized replies before showing a preview and refuses mixed forms', async () => {
  const { entry, user, ask, history, skills } = fixture();
  history.push(reply);
  for (const args of ['--last', '--last patch', last + ' | steps', last + ' $ARGUMENTS']) {
    expect((await entry!.execute(user, args)).success).toBe(false);
  }
  for (const content of [
    'Run !`pwd`',
    'Use $1',
    'Read\nAPI_KEY=123',
    'Steps\u202e',
    '</skill>',
    'x'.repeat(1201),
    'Read\n'.repeat(17),
  ]) {
    history.push({ ...reply, content });
    const result = await entry!.execute(user, last);
    expect(result.success).toBe(false);
    expect(result.message).not.toContain(content);
  }
  expect(ask).not.toHaveBeenCalled();
  expect(existsSync(skills)).toBe(false);
});

it('replaces the proposed steps only after a second default-no review', async () => {
  const { entry, user, ask, history, file } = fixture();
  history.push(reply);
  const text = 'Report verified risks only.';
  ask.mockResolvedValueOnce(replace).mockResolvedValueOnce({ type: 'answer', values: [], text });
  expect((await entry!.execute(user, last)).success).toBe(true);
  expect(ask.mock.calls[1]?.[0].allowFreeText).toBe(true);
  const review = ask.mock.calls[2]?.[0];
  expect(review?.description).toContain(text);
  expect(review?.default?.values).toEqual(['no']);
  const saved = readFileSync(file, 'utf8');
  expect(saved).toContain(text);
  expect(saved).not.toContain(reply.content);
});

it.each([
  { when: 'the initial review is dismissed', answers: [{ type: 'cancelled' }] },
  { when: 'replacement is cancelled', answers: [replace, { type: 'cancelled' }] },
  {
    when: 'the replacement is unsafe',
    answers: [replace, { type: 'answer', values: [], text: 'Use $1' }],
  },
  {
    when: 'the new steps are declined',
    answers: [
      replace,
      { type: 'answer', values: [], text: 'Review it.' },
      { type: 'answer', values: ['no'] },
    ],
  },
] satisfies { when: string; answers: TActionResponse[] }[])(
  'saves nothing when $when',
  async ({ answers }) => {
    const { entry, user, ask, history, skills } = fixture();
    history.push(reply);
    for (const answer of answers) ask.mockResolvedValueOnce(answer);
    expect((await entry!.execute(user, last)).success).toBe(false);
    expect(ask).toHaveBeenCalledTimes(answers.length);
    expect(existsSync(skills)).toBe(false);
  },
);

it('rejects a draft if the session advances during review', async () => {
  const { entry, user, ask, history, skills } = fixture();
  history.push(reply);
  ask.mockImplementationOnce(async () => {
    history.push({ ...reply, id: 'other' });
    return yes();
  });
  const result = await entry!.execute(user, last);
  expect(result.success).toBe(false);
  expect(result.message).toContain('changed during review');
  expect(existsSync(skills)).toBe(false);
});
