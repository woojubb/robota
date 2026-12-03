import { describe, expect, it } from 'vitest';
import { CaseBook, GoalBook, createMemoryCaseStore, createMemoryGoalStore } from '../index.js';

describe('case maintenance admission', () => {
  it('holds admission through close cleanup and refuses new case mutations while sealed', async () => {
    let active = 0;
    let sealed = false;
    let finish!: () => void;
    let started!: () => void;
    const callbackStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const callbackDone = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const book = new CaseBook({
      store: createMemoryCaseStore(),
      feed: new GoalBook({ store: createMemoryGoalStore() }),
      admitMutation: () => {
        if (sealed) return undefined;
        active += 1;
        return () => {
          active -= 1;
        };
      },
      onClosed: async () => {
        started();
        await callbackDone;
      },
    });
    const opened = await book.open({ title: 'Test', noticed: 'A notice', source: 'source-1' });
    const closing = book.close(opened.case.id, 'Done');
    await callbackStarted;
    expect(active).toBe(1);
    sealed = true;
    await expect(
      book.open({ title: 'Next', noticed: 'A notice', source: 'source-2' }),
    ).rejects.toThrow('temporarily unavailable');
    finish();
    await closing;
    expect(active).toBe(0);
  });
});
