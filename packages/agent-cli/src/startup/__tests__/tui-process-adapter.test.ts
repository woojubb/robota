import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createTuiProcessAdapter } from '../host-action-adapters.js';

let others: NodeJS.SignalsListener[];

beforeEach(() => {
  others = process.listeners('SIGTERM') as NodeJS.SignalsListener[];
  process.removeAllListeners('SIGTERM');
  vi.useFakeTimers();
  vi.spyOn(process, 'kill').mockReturnValue(true);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  process.removeAllListeners('SIGTERM');
  for (const listener of others) process.on('SIGTERM', listener);
});

it.each(['requestExit', 'requestRestart'] as const)(
  '%s reaches the shutdown handler of this process, which no signal of the system does on Windows',
  (request) => {
    const shutDown = vi.fn();
    process.on('SIGTERM', shutDown);

    createTuiProcessAdapter()[request]('other', 'done');
    expect(shutDown).not.toHaveBeenCalled();
    vi.runAllTimers();

    expect(shutDown).toHaveBeenCalledTimes(1);
    expect(process.kill).not.toHaveBeenCalled();
  },
);

it('ends a process that has no shutdown handler', () => {
  createTuiProcessAdapter().requestExit('other');
  vi.runAllTimers();

  expect(process.kill).toHaveBeenCalledExactlyOnceWith(process.pid, 'SIGTERM');
});
