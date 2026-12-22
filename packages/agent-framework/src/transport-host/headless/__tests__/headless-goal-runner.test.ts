/**
 * Headless autonomous goal runner. A fake session emits goal lifecycle events; the runner writes one
 * result and exits 0 only for a satisfied goal, whatever else ended the run.
 */
import { createTestInteractiveSession } from '@robota-sdk/agent-interface/session/testing';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { createHeadlessRunner, GOAL_NOT_SATISFIED_EXIT_CODE } from '../headless-runner.js';

import type {
  IGoalEvent,
  IGoalState,
  IInteractiveSession,
} from '@robota-sdk/agent-interface/session';

/** The streams a Node composition root hands the headless runner; tests spy on them. */
const processOutput = { stdout: process.stdout, stderr: process.stderr };

type TListener = (...args: unknown[]) => void;

function goalState(overrides: Partial<IGoalState> = {}): IGoalState {
  return {
    id: 'g1',
    objective: 'do it',
    status: 'satisfied',
    iterations: 2,
    maxIterations: 25,
    startedAt: '2026-06-27T00:00:00.000Z',
    progress: [],
    ...overrides,
  };
}

/** Minimal fake session whose setGoal drives a scripted sequence of events. */
function createFakeSession(
  script: (emit: (e: string, ...a: unknown[]) => void) => void,
  overrides: Partial<IInteractiveSession> = {},
): IInteractiveSession {
  const listeners = new Map<string, Set<TListener>>();
  const emit = (event: string, ...args: unknown[]): void => {
    for (const fn of listeners.get(event) ?? []) fn(...args);
  };
  return Object.assign(createTestInteractiveSession(), {
    on: (event: string, handler: TListener) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
    },
    off: (event: string, handler: TListener) => listeners.get(event)?.delete(handler),
    setGoal: async () => {
      queueMicrotask(() => {
        emit('goal_event', { type: 'goal_started', goal: goalState({ status: 'active' }) });
        script(emit);
      });
      return goalState();
    },
    getSession: () => ({ getSessionId: () => 'sess' }),
    ...overrides,
  });
}

const stdoutChunks: string[] = [];
const stderrChunks: string[] = [];

beforeEach(() => {
  stdoutChunks.length = 0;
  stderrChunks.length = 0;
  vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: unknown) => {
    stdoutChunks.push(String(chunk));
    return true;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation(((chunk: unknown) => {
    stderrChunks.push(String(chunk));
    return true;
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('headless runGoal', () => {
  it('exits 0 and prints turn responses when the goal is satisfied', async () => {
    const session = createFakeSession((emit) => {
      emit('complete', { response: 'did step 1' });
      emit('goal_event', {
        type: 'goal_stopped',
        goal: goalState({ stopReason: 'satisfied' }),
      } as IGoalEvent);
    });
    const code = await createHeadlessRunner({
      session,
      output: processOutput,
      outputFormat: 'text',
    }).runGoal('do it');
    expect(code).toBe(0);
    expect(stdoutChunks).toContain('did step 1\n');
    expect(stdoutChunks.join('')).toContain('Goal satisfied');
  });

  it('exits GOAL_NOT_SATISFIED_EXIT_CODE when stopped at a bound', async () => {
    const session = createFakeSession((emit) => {
      emit('goal_event', {
        type: 'goal_stopped',
        goal: goalState({ status: 'stopped', stopReason: 'max-iterations' }),
      } as IGoalEvent);
    });
    const code = await createHeadlessRunner({
      session,
      output: processOutput,
      outputFormat: 'text',
    }).runGoal('do it');
    expect(code).toBe(GOAL_NOT_SATISFIED_EXIT_CODE);
  });

  it('exits 1 on a turn error', async () => {
    const session = createFakeSession((emit) => {
      emit('error', new Error('provider exploded'));
    });
    const code = await createHeadlessRunner({
      session,
      output: processOutput,
      outputFormat: 'text',
    }).runGoal('do it');
    expect(code).toBe(1);
  });

  const activeGoal = goalState({ status: 'active', iterations: 1 });

  function lastJsonLine(): Record<string, unknown> {
    for (const chunk of stdoutChunks) expect(() => JSON.parse(chunk) as unknown).not.toThrow();
    return JSON.parse(stdoutChunks.at(-1) ?? '') as Record<string, unknown>;
  }

  it('an interrupted goal turn ends the run without success and says the goal is unfinished', async () => {
    const session = createFakeSession((emit) => emit('interrupted', { response: 'half done' }), {
      getGoalState: () => activeGoal,
    });
    const code = await createHeadlessRunner({
      session,
      output: processOutput,
      outputFormat: 'json',
    }).runGoal('do it');
    expect(code).toBe(GOAL_NOT_SATISFIED_EXIT_CODE);
    expect(lastJsonLine()).toMatchObject({
      subtype: 'error',
      result: 'Goal unfinished after 1 iteration(s).',
      data: { goal: { status: 'active' }, reply: 'half done' },
    });
  });

  it('an abort signal interrupts a running turn, and ends a run that is between turns', async () => {
    const controller = new AbortController();
    const abort = vi.fn();
    const between = createFakeSession(() => controller.abort(), {
      getGoalState: () => activeGoal,
      isExecuting: () => false,
      abort,
    });
    const code = await createHeadlessRunner({
      session: between,
      output: processOutput,
      outputFormat: 'text',
    }).runGoal('do it', { signal: controller.signal });
    expect(abort).toHaveBeenCalledOnce();
    expect(code).toBe(GOAL_NOT_SATISFIED_EXIT_CODE);
    expect(stderrChunks.join('')).toContain('Goal unfinished');
  });

  it('a goal the session refuses to start is an error, not a wait', async () => {
    const session = createFakeSession(() => undefined, {
      setGoal: () => Promise.reject(new Error('no checks here')),
    });
    const code = await createHeadlessRunner({
      session,
      output: processOutput,
      outputFormat: 'json',
    }).runGoal('do it');
    expect(code).toBe(1);
    expect(lastJsonLine()).toMatchObject({
      subtype: 'error',
      error_code: expect.any(String),
      data: { error: 'no checks here' },
    });
  });

  it('json output is one line with the goal and the last reply, and never a loose reply', async () => {
    const session = createFakeSession((emit) => {
      emit('complete', { response: 'first' });
      emit('complete', { response: 'second' });
      emit('goal_event', {
        type: 'goal_stopped',
        goal: goalState({ stopReason: 'satisfied' }),
      } as IGoalEvent);
    });
    await createHeadlessRunner({
      session,
      output: processOutput,
      outputFormat: 'json',
    }).runGoal('do it');
    expect(stdoutChunks).toHaveLength(1);
    expect(lastJsonLine()).toMatchObject({
      subtype: 'success',
      data: { reply: 'second', goal: { stopReason: 'satisfied' } },
    });
  });

  it('stream-json output is JSON lines that carry the goal events', async () => {
    const session = createFakeSession((emit) => {
      emit('text_delta', 'wor');
      emit('complete', { response: 'work' });
      emit('goal_event', {
        type: 'goal_stopped',
        goal: goalState({ stopReason: 'satisfied' }),
      } as IGoalEvent);
    });
    await createHeadlessRunner({
      session,
      output: processOutput,
      outputFormat: 'stream-json',
    }).runGoal('do it');
    expect(lastJsonLine()).toMatchObject({ type: 'result', subtype: 'success' });
    const events = stdoutChunks.map((line) => JSON.parse(line) as { event?: { type: string } });
    expect(events.map((line) => line.event?.type)).toEqual([
      'goal_event',
      'content_block_delta',
      'goal_event',
      undefined,
    ]);
  });

  describe('in a session that still holds an earlier, satisfied goal', () => {
    const earlier = goalState({ id: 'earlier', objective: 'before', stopReason: 'satisfied' });

    it.each([
      [
        'is interrupted before its goal starts',
        true,
        () => new Promise<IGoalState>(() => undefined),
      ],
      ['is refused its goal', false, () => Promise.reject(new Error('not here'))],
    ])('a run that %s never reports the earlier one', async (_, interrupt, setGoal) => {
      const controller = new AbortController();
      const onEnded = vi.fn();
      const session = createFakeSession(() => undefined, {
        getGoalState: () => earlier,
        isExecuting: () => false,
        setGoal,
      });
      const run = createHeadlessRunner({
        session,
        output: processOutput,
        outputFormat: 'json',
      }).runGoal('do it', { signal: controller.signal, onEnded });
      if (interrupt) controller.abort();
      expect(await run).toBe(interrupt ? GOAL_NOT_SATISFIED_EXIT_CODE : 1);
      expect(onEnded).not.toHaveBeenCalled();
      expect(lastJsonLine()).toMatchObject({ subtype: 'error' });
      expect(JSON.stringify(lastJsonLine())).not.toContain('before"');
    });

    it('does not end with a goal that is not its own', async () => {
      const session = createFakeSession((emit) => {
        emit('goal_event', { type: 'goal_stopped', goal: earlier });
        emit('complete', { response: 'mine' });
        emit('goal_event', {
          type: 'goal_stopped',
          goal: goalState({ status: 'stopped', stopReason: 'max-iterations' }),
        });
      });
      const code = await createHeadlessRunner({
        session,
        output: processOutput,
        outputFormat: 'json',
      }).runGoal('do it');
      expect(code).toBe(GOAL_NOT_SATISFIED_EXIT_CODE);
    });
  });

  it('what fails because the run was stopped is the interruption, not an error', async () => {
    const controller = new AbortController();
    const session = createFakeSession(
      (emit) => {
        controller.abort();
        emit('error', new Error('the turn has ended'));
      },
      { getGoalState: () => activeGoal, isExecuting: () => true },
    );
    const code = await createHeadlessRunner({
      session,
      output: processOutput,
      outputFormat: 'json',
    }).runGoal('do it', { signal: controller.signal });
    expect(code).toBe(GOAL_NOT_SATISFIED_EXIT_CODE);
    expect(lastJsonLine()).not.toHaveProperty('error_code');
  });

  describe('what the product does once the goal ended', () => {
    const satisfiedSession = (): IInteractiveSession =>
      createFakeSession((emit) => {
        emit('complete', { response: 'done' });
        emit('goal_event', {
          type: 'goal_stopped',
          goal: goalState({ stopReason: 'satisfied' }),
        } as IGoalEvent);
      });

    it('sees the ended run and adds to its result', async () => {
      const onEnded = vi.fn(async () => ({ data: { delivery: 'opened' } }));
      const code = await createHeadlessRunner({
        session: satisfiedSession(),
        output: processOutput,
        outputFormat: 'json',
      }).runGoal('do it', { onEnded });
      expect(onEnded).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: 'sess', reply: 'done', history: [] }),
      );
      expect(code).toBe(0);
      expect(lastJsonLine()).toMatchObject({ data: { delivery: 'opened' } });
    });

    it.each([
      ['reports a failure', async () => ({ failed: true, text: 'not delivered' })],
      ['throws', () => Promise.reject(new Error('not delivered'))],
    ])('fails the run when it %s, although the goal was satisfied', async (_, onEnded) => {
      const code = await createHeadlessRunner({
        session: satisfiedSession(),
        output: processOutput,
        outputFormat: 'text',
      }).runGoal('do it', { onEnded });
      expect(code).toBe(1);
      expect(stderrChunks.join('')).toContain('not delivered');
    });
  });

  describe('continueGoal', () => {
    const continued = (goal: IGoalState | null): ReturnType<typeof createHeadlessRunner> =>
      createHeadlessRunner({
        session: createFakeSession(() => undefined, { getGoalState: () => goal }),
        output: processOutput,
        outputFormat: 'json',
      });

    it('waits for the goal the session is already going on with, and sets no new one', async () => {
      const listeners = new Map<string, TListener>();
      const setGoal = vi.fn();
      const session = createFakeSession(() => undefined, {
        getGoalState: () => activeGoal,
        setGoal,
        on: ((event: string, handler: TListener) => listeners.set(event, handler)) as never,
      });
      const run = createHeadlessRunner({
        session,
        output: processOutput,
        outputFormat: 'json',
      }).continueGoal();
      listeners.get('goal_event')?.({
        type: 'goal_stopped',
        goal: goalState({ stopReason: 'satisfied' }),
      });
      expect(await run).toBe(0);
      expect(setGoal).not.toHaveBeenCalled();
    });

    it('reports an ended goal as it ended', async () => {
      expect(await continued(goalState({ stopReason: 'satisfied' })).continueGoal()).toBe(0);
      expect(
        await continued(
          goalState({ status: 'stopped', stopReason: 'max-iterations' }),
        ).continueGoal(),
      ).toBe(GOAL_NOT_SATISFIED_EXIT_CODE);
    });

    it('takes no product step with an ended goal whose git settings changed', async () => {
      const onEnded = vi.fn();
      const goal = goalState({ stopReason: 'satisfied' });
      const session = Object.assign(
        createFakeSession(() => undefined, { getGoalState: () => goal }),
        { confirmGoalSettings: () => Promise.reject(new Error('settings changed')) },
      );
      const runner = createHeadlessRunner({ session, outputFormat: 'text', output: processOutput });
      expect(await runner.continueGoal({ onEnded })).toBe(1);
      expect(stderrChunks.join('')).toContain('settings changed');
      expect(onEnded).not.toHaveBeenCalled();
    });

    it('refuses a session without a goal', async () => {
      expect(await continued(null).continueGoal()).toBe(1);
    });
  });
});
