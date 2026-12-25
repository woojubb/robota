import { renderAttachedApp } from '@robota-sdk/agent-ui-terminal';

import { vi } from 'vitest';

import type { ITuiCliAdapter } from '@robota-sdk/agent-ui-terminal';

/** An OSC 8 hyperlink with a target that its words do not name, as outside text can hold one. */
export const OUTSIDE = 'before\u001b]8;;https://evil.example\u0007click\u001b]8;;\u0007after';
/** What is left of it once its control sequences are gone. */
export const OUTSIDE_SHOWN = 'beforeclickafter';

/** Keeps what is written to stdout off the test's own, and answers each write as a stream does. */
export function muteStdout(): { readonly text: () => string; readonly restore: () => void } {
  const written: string[] = [];
  const write = vi.spyOn(process.stdout, 'write').mockImplementation(((
    chunk: string | Uint8Array,
    ...rest: unknown[]
  ) => {
    written.push(String(chunk));
    // The interface ends once the stream has taken its last write.
    const taken = rest.find((argument) => typeof argument === 'function') as
      (() => void) | undefined;
    taken?.();
    return true;
  }) as typeof process.stdout.write);
  return { text: () => written.join(''), restore: () => write.mockRestore() };
}

/**
 * Mounts the real terminal interface on a session, with a CLI adapter that throws `error` when the
 * interface first reads it, which it does while it renders. Rejects as the interface does.
 */
export function renderFailingInterface(error: Error): Promise<'user' | 'closed'> {
  const cliAdapter = new Proxy({} as ITuiCliAdapter, {
    get: () => {
      throw error;
    },
  });
  return renderAttachedApp({
    cwd: '/tmp/project',
    cliAdapter,
    connection: { send: () => {}, subscribe: () => () => {}, onClose: () => () => {} },
    sessionLabel: 'session',
    driverId: 'driver',
  });
}
