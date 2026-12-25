/**
 * A session fires its informational hooks without awaiting them, and one owner knows when they have
 * ended: `whenBackgroundHooksSettled()` follows every one of them and `shutdown()` settles after
 * them, while the call that fired them has already returned. `SessionEnd` does not wait for them.
 *
 * A hook here ends only when the test releases it. That something still waits for it is shown by
 * order: the same call on a session that holds nothing is made later and goes all the way first.
 */
import { FunctionTool } from '@robota-sdk/agent-core';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { describe, expect, it, vi } from 'vitest';

import { BackgroundHooks } from '../background-hooks.js';
import { Session } from '../session.js';

import type { IHookTypeExecutor, THookEvent } from '@robota-sdk/agent-core';
import type { TScriptedTurn } from '@robota-sdk/agent-core/testing';

interface IGate {
  readonly opened: Promise<void>;
  open(): void;
}

function gate(): IGate {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { opened, open: () => open() };
}

/** What a session does to fire each hook nobody awaits; every one of these returns with it running. */
const FIRES: ReadonlyArray<{
  event: THookEvent;
  script: readonly TScriptedTurn[];
  act: (session: Session) => Promise<unknown>;
}> = [
  { event: 'SessionStart', script: [], act: async () => undefined },
  { event: 'PreModelCall', script: [{ text: 'done' }], act: (session) => session.run('go') },
  { event: 'PostModelCall', script: [{ text: 'done' }], act: (session) => session.run('go') },
  { event: 'Stop', script: [{ text: 'done' }], act: (session) => session.run('go') },
  {
    event: 'StopFailure',
    script: [],
    act: (session) => expect(session.run('go')).rejects.toThrow('script exhausted'),
  },
  {
    event: 'PermissionDecision',
    script: [{ toolCalls: [{ name: 'Probe', args: {} }] }, { text: 'done' }],
    act: (session) => session.run('go'),
  },
  {
    event: 'PostToolUse',
    script: [{ toolCalls: [{ name: 'Probe', args: {} }] }, { text: 'done' }],
    act: (session) => session.run('go'),
  },
  {
    event: 'PostCompact',
    script: [{ text: 'done' }, { text: 'a summary of the conversation' }],
    act: async (session) => {
      await session.run('go');
      await session.compact();
    },
  },
];

/**
 * A session with an `event` hook, which ends once `hold` opens, and with a `SessionEnd` hook, which
 * opens `sessionEnded`, when that is given.
 */
function sessionWith(
  event: THookEvent,
  script: readonly TScriptedTurn[],
  order: string[],
  hold?: IGate,
  sessionEnded?: IGate,
): Session {
  const executor: IHookTypeExecutor = {
    type: 'command',
    execute: async (_definition, input) => {
      if (input.hook_event_name === event) await hold?.opened;
      order.push(`${input.hook_event_name} ended`);
      if (input.hook_event_name === 'SessionEnd') sessionEnded?.open();
      return { outcome: 'allow', source: 'command', stdout: '' };
    },
  };
  const group = { matcher: '', hooks: [{ type: 'command', command: 'noop' }] };
  return new Session({
    hookTypeExecutors: [executor],
    hooks: { [event]: [group], ...(sessionEnded && { SessionEnd: [group] }) },
    cwd: '/tmp',
    systemMessage: 'Fixture',
    model: 'test-model',
    provider: createScriptedProvider(script).provider,
    autoCompactThreshold: false,
    permissions: { allow: ['Probe'], deny: [] },
    terminal: {
      write: vi.fn(),
      writeLine: vi.fn(),
      writeMarkdown: vi.fn(),
      writeError: vi.fn(),
      prompt: vi.fn(async () => ''),
      select: vi.fn(async () => 0),
      spinner: vi.fn(() => ({ stop: vi.fn(), update: vi.fn() })),
    },
    tools: [
      new FunctionTool(
        {
          name: 'Probe',
          description: 'Does nothing',
          parameters: { type: 'object', properties: {} },
        },
        async () => 'ok',
      ),
    ],
  });
}

describe.each(FIRES)('a $event hook still running', ({ event, script, act }) => {
  it('has let its call return and is followed by whenBackgroundHooksSettled()', async () => {
    const order: string[] = [];
    const hold = gate();
    const session = sessionWith(event, script, order, hold);
    const unheld = sessionWith(event, script, []);
    await act(session);
    await act(unheld);
    order.push('call returned');

    const settled = session.whenBackgroundHooksSettled().then(() => order.push('settled'));
    await unheld.whenBackgroundHooksSettled();
    order.push('released');
    hold.open();
    await settled;

    expect(order).toEqual(['call returned', 'released', `${event} ended`, 'settled']);
    await Promise.all([session.shutdown(), unheld.shutdown()]);
  });

  it('ends before shutdown() settles', async () => {
    const order: string[] = [];
    const hold = gate();
    const session = sessionWith(event, script, order, hold);
    const unheld = sessionWith(event, script, []);
    await act(session);
    await act(unheld);
    order.push('call returned');

    const closed = session.shutdown().then(() => order.push('shut down'));
    await unheld.shutdown();
    order.push('released');
    hold.open();
    await closed;

    expect(order).toEqual(['call returned', 'released', `${event} ended`, 'shut down']);
  });
});

describe('SessionEnd', () => {
  it('has run while a slow Stop hook still holds back the end of shutdown()', async () => {
    const order: string[] = [];
    const hold = gate();
    const sessionEnded = gate();
    const session = sessionWith('Stop', [{ text: 'done' }], order, hold, sessionEnded);
    const unheld = sessionWith('Stop', [{ text: 'done' }], [], undefined, gate());
    await session.run('go');
    await unheld.run('go');

    const closed = session.shutdown().then(() => order.push('shut down'));
    await sessionEnded.opened;
    await unheld.shutdown();
    order.push('released');
    hold.open();
    await closed;

    expect(order).toEqual(['SessionEnd ended', 'released', 'Stop ended', 'shut down']);
  });
});

describe('BackgroundHooks', () => {
  it('waits for a hook handed over during the wait', async () => {
    const order: string[] = [];
    const first = gate();
    const second = gate();
    const hooks = new BackgroundHooks();
    const alone = new BackgroundHooks();
    hooks.track(
      first.opened.then(() => {
        order.push('first ended');
        hooks.track(second.opened.then(() => order.push('second ended')));
      }),
    );
    alone.track(first.opened.then(() => undefined));

    const settled = hooks.whenSettled().then(() => order.push('settled'));
    const aloneSettled = alone.whenSettled();
    first.open();
    await aloneSettled;
    order.push('second released');
    second.open();
    await settled;

    expect(order).toEqual(['first ended', 'second released', 'second ended', 'settled']);
  });

  it('settles, and never rejects, when a hook fails', async () => {
    const hooks = new BackgroundHooks();
    hooks.track(Promise.reject(new Error('hook boom')));
    await expect(hooks.whenSettled()).resolves.toBeUndefined();
  });
});
