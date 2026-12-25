/**
 * A forked skill a command runs works in a session of its own, so a stop of this session has to be
 * carried to it. It is stopped like a turn, by an abort and by a shutdown, and the shutdown is over
 * only once the fork is.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { FunctionTool } from '@robota-sdk/agent-core';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { createNodeHostContributionSourcesFixture } from '../../testing/contribution-source-fixture.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';
import { createTrustedProjectAccessFixture } from '../../testing/trusted-project-state-fixture.js';
import { InteractiveSession } from '../interactive-session.js';
import { cleanUpSealedSessionFixtures, directory } from './helpers/sealed-session-fixtures.js';

import type { ICommandModule } from '../../command-api/index.js';

/** A fork runs on the agent runtime, which a session builds only when a module asks for it. */
const agentRuntimeModule: ICommandModule = {
  name: 'fork-stop-fixture',
  sessionRequirements: ['runtime'],
  systemCommands: [],
};

const sessions: InteractiveSession[] = [];

afterEach(async () => {
  for (const session of sessions.splice(0)) await session.shutdown();
  await cleanUpSealedSessionFixtures();
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const RUN_AUDIT = [
  'audit',
  '',
  { invocationSource: 'user', displayInput: '/audit', rawInput: '/audit' },
] as const;

/** A session with a forked skill whose tool call ends when the test lets it go. */
async function sessionWithForkSkill() {
  const cwd = directory('framework-fork-stop-');
  const skill = join(cwd, '.agents', 'skills', 'audit');
  mkdirSync(skill, { recursive: true });
  writeFileSync(
    join(skill, 'SKILL.md'),
    ['---', 'name: audit', 'description: Audit', 'context: fork', '---', 'Audit it.'].join('\n'),
  );
  const running = deferred();
  const told = deferred();
  const release = deferred();
  const order: string[] = [];
  const held = new FunctionTool(
    { name: 'Held', description: 'Held', parameters: { type: 'object', properties: {} } },
    async (_parameters, context) => {
      context?.signal?.addEventListener('abort', told.resolve, { once: true });
      running.resolve();
      await release.promise;
      order.push('tool call ended');
      return 'held';
    },
  );
  const session = new InteractiveSession({
    host: createTestFrameworkHost(),
    cwd,
    provider: createScriptedProvider([
      { toolCalls: [{ name: 'Held', args: {} }] },
      { text: 'the next answer' },
    ]).provider,
    additionalTools: [held],
    model: 'test-model',
    contextMaxTokens: 200_000,
    permissionMode: 'bypassPermissions',
    bare: true,
    contributionSources: createNodeHostContributionSourcesFixture(cwd),
    skillRoots: [{ root: join('.agents', 'skills'), kind: 'skills' }],
    projectAccess: await createTrustedProjectAccessFixture(cwd),
    commandModules: [agentRuntimeModule],
  });
  sessions.push(session);
  await session.whenInitialized();
  const errors: Error[] = [];
  session.on('error', (error) => errors.push(error));
  session.on('complete', () => order.push('complete'));
  session.on('interrupted', () => order.push('interrupted'));
  return { session, running, told, release, order, errors };
}

async function startWithForkSkill() {
  const { running, ...started } = await sessionWithForkSkill();
  const command = started.session.executeSkillCommandByName(...RUN_AUDIT);
  await running.promise;
  return { ...started, command };
}

describe('a forked skill a command runs', () => {
  it('is stopped by an abort and ends as interrupted, and the session takes the next prompt', async () => {
    const { session, command, told, release, order, errors } = await startWithForkSkill();

    session.abort();
    await told.promise;
    release.resolve();
    await command;

    expect(order).toEqual(['tool call ended', 'interrupted']);
    expect(errors).toEqual([]);
    expect(session.getMessages().map((message) => message.content)).toEqual([
      '/audit',
      'Interrupted by user.',
    ]);
    const next = await (await session.submit('go on')).completed;
    expect(next.response).toBe('the next answer');
  });

  it('is stopped by a shutdown, which is over only after it', async () => {
    const { session, command, told, release, order } = await startWithForkSkill();

    const down = session.shutdown().then(() => order.push('shut down'));
    await told.promise;
    // A session with nothing to wait for, asked later, is done first.
    const idle = new InteractiveSession({
      host: createTestFrameworkHost(),
      cwd: directory(),
      provider: createScriptedProvider([]).provider,
      model: 'test-model',
      contextMaxTokens: 200_000,
      bare: true,
    });
    await idle.shutdown();
    order.push('another session shut down');
    release.resolve();
    await down;
    await command;

    expect(order).toEqual([
      'another session shut down',
      'tool call ended',
      'interrupted',
      'shut down',
    ]);
  });

  it('does not start once a shutdown has begun', async () => {
    const { session, order } = await sessionWithForkSkill();

    const down = session.shutdown();
    await expect(session.executeSkillCommandByName(...RUN_AUDIT)).rejects.toThrow('shutting down');
    await down;

    expect(order).toEqual([]);
  });
});
