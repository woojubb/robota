/**
 * A program that ends on a session whose shutdown it gave up waiting for says so on stderr, once Ink
 * has let go of the screen: no transcript is left to say it in, and a line written earlier would be
 * drawn over a live frame.
 */

import { describe, expect, it, vi } from 'vitest';

import { renderApp } from '../render.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { ITuiCliAdapter } from '../tui-cli-adapter.js';
import type { IAIProvider } from '@robota-sdk/agent-core';
import type { TSessionShutdownOutcome } from '@robota-sdk/agent-framework';
import type { ReactElement } from 'react';

const program = vi.hoisted(() => ({
  steps: [] as string[],
  end: { outcome: 'finished' } as TSessionShutdownOutcome,
}));

vi.mock('../App.js', () => ({ default: function App() {} }));

vi.mock('../TuiInteractionChannel.js', () => ({
  TuiInteractionChannel: class {
    async stop(): Promise<TSessionShutdownOutcome> {
      program.steps.push('the channel stops');
      return program.end;
    }
  },
}));

interface IAppProps {
  readonly children?: ReactElement<IAppProps>;
  readonly createChannel?: () => unknown;
}

// Stands for Ink and for what the App does first: it builds its channel, and the person leaves.
vi.mock('ink', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ink')>()),
  render: (root: ReactElement<IAppProps>) => {
    let node: ReactElement<IAppProps> | undefined = root;
    while (node !== undefined && node.props.createChannel === undefined) node = node.props.children;
    node?.props.createChannel?.();
    return {
      waitUntilExit: async () => {
        program.steps.push('Ink lets go');
      },
    };
  },
}));

async function runUntilExit(end: TSessionShutdownOutcome): Promise<string[]> {
  program.steps = [];
  program.end = end;
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    program.steps.push(String(chunk));
    return true;
  });
  try {
    await renderApp({
      host: createTestFrameworkHost(),
      cwd: '/work',
      provider: {} as IAIProvider,
      cliAdapter: {} as ITuiCliAdapter,
    });
  } finally {
    stderr.mockRestore();
  }
  return program.steps;
}

describe('the session a program ends on', () => {
  it('is named as left on stderr, after the last frame, when its shutdown outlasted the bound', async () => {
    expect(await runUntilExit({ outcome: 'left', afterMs: 5000 })).toEqual([
      'Ink lets go',
      'the channel stops',
      'The session you left had not finished shutting down after 5 seconds. A hook or turn of it ' +
        'may still be running, and the end of that turn may not be saved.\n',
    ]);
  });

  it('is told with the reason, without its control characters, when its shutdown failed', async () => {
    const error = new Error('a module\u001b[2J would not end');
    const said = (await runUntilExit({ outcome: 'failed', error })).at(-1);
    expect(said).toBe('The session you left did not shut down properly: a module would not end\n');
  });

  it('is not mentioned when it shut down in time', async () => {
    expect(await runUntilExit({ outcome: 'finished' })).toEqual([
      'Ink lets go',
      'the channel stops',
    ]);
  });
});
