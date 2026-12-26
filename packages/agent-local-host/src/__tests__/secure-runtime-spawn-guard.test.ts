// @runs-on win32 (and Linux): process start, pipes and ownership differ by platform.
import { withChildSession } from '@robota-sdk/agent-core/node';
import { resetChildSessionsForTesting } from '@robota-sdk/agent-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

const pair = vi.hoisted(() => ({
  answer: vi.fn<typeof import('@robota-sdk/agent-transport/link').answerSpawnerPair>(),
  write: vi.fn<(fd: number, line: string) => number>(),
}));
vi.mock('@robota-sdk/agent-transport/link', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('@robota-sdk/agent-transport/link')>()),
  answerSpawnerPair: pair.answer,
}));
vi.mock('node:fs', async (loadOriginal) => ({
  ...(await loadOriginal<typeof import('node:fs')>()),
  writeSync: pair.write,
}));

import { answerSpawnerPairOrExit } from '../secure-runtime-startup.js';
import { SUPERVISED_SPAWNER_PAIR_FLAG } from '../supervised-spawner-pair.js';

afterEach(() => {
  vi.restoreAllMocks();
  pair.answer.mockReset();
  pair.write.mockReset();
  resetChildSessionsForTesting();
});

const start = () => answerSpawnerPairOrExit(['node', 'cli', SUPERVISED_SPAWNER_PAIR_FLAG]);

function expectRefusal(): void {
  const exit = vi.spyOn(process, 'exit').mockImplementation(() => { throw new Error('exit'); });
  expect(start).toThrow('exit');
  expect(exit).toHaveBeenCalledExactlyOnceWith(1);
  expect(pair.write).toHaveBeenCalledExactlyOnceWith(2, 'pair failed\n');
  expect(withChildSession({})).toEqual({});
}

describe('spawner descriptor handover', () => {
  it('holds child spawn paths while reading the handed-over pair and releases afterward', () => {
    pair.answer.mockImplementation(() => {
      expect(() => withChildSession({})).toThrow(/spawn.*handover/iu);
    });

    expect(start()).toBe(pair.answer.mock.calls[0]![0]);
    expect(withChildSession({})).toEqual({});
  });

  it('writes the reason once, before closing the pair', () => {
    const close = vi.fn();
    pair.answer.mockImplementation((_identity, options) => {
      const failure = new Error('pair failed');
      options?.onFailure?.(failure);
      close();
      throw failure;
    });

    expectRefusal();
    expect(pair.write).toHaveBeenCalledBefore(close);
  });

  it('reports a failure before the exchange has a chance to report it', () => {
    pair.answer.mockImplementation(() => { throw new Error('pair failed'); });
    expectRefusal();
  });

  it('still exits and releases the hold if stderr is closed', () => {
    pair.write.mockImplementation(() => { throw new Error('closed'); });
    pair.answer.mockImplementation((_identity, options) => {
      const failure = new Error('pair failed');
      options?.onFailure?.(failure);
      throw failure;
    });
    expectRefusal();
  });
});
