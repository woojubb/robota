import { describe, it, expect } from 'vitest';

import {
  GoalController,
  extractGoalSignal,
  DEFAULT_GOAL_MAX_ITERATIONS,
  GOAL_SIGNAL_TOOL_NAME,
} from '../index.js';

import type {
  IExecutionResult,
  IToolSummary,
  IGoalState,
  IGoalVerification,
} from '@robota-sdk/agent-interface/session';

const deps = { now: () => '2026-06-27T00:00:00.000Z', createId: () => 'goal_test' };

function turn(toolSummaries: IToolSummary[]): IExecutionResult {
  return {
    response: '',
    history: [],
    toolSummaries,
    contextState: {
      maxTokens: 0,
      usedTokens: 0,
      usedPercentage: 0,
      remainingPercentage: 0,
    },
  };
}

/** Executed signal — outcome is 'executed' so it carries a valid completion receipt. */
function signal(status: 'continue' | 'satisfied', reason = ''): IToolSummary {
  return {
    name: GOAL_SIGNAL_TOOL_NAME,
    args: JSON.stringify({ status, reason }),
    outcome: 'executed',
  };
}

/** Non-signal work tool — outcome is 'executed'; used as a work-present indicator. */
const work: IToolSummary = { name: 'Write', args: '{}', outcome: 'executed' };

describe('extractGoalSignal', () => {
  it('reads the last report_goal_status call', () => {
    expect(extractGoalSignal([signal('continue', 'a'), work, signal('satisfied', 'done')])).toEqual(
      { status: 'satisfied', reason: 'done' },
    );
  });

  it('returns null when no signal tool was called', () => {
    expect(extractGoalSignal([work])).toBeNull();
  });

  it('returns null for malformed args (no fragile fallback to prose)', () => {
    expect(extractGoalSignal([{ name: GOAL_SIGNAL_TOOL_NAME, args: 'not json' }])).toBeNull();
  });
});

describe('GoalController.start', () => {
  it('seeds an active goal and returns a prompt mentioning the objective', () => {
    const c = new GoalController(deps);
    const { goal, prompt } = c.start('build a thing', { maxIterations: 5 });
    expect(goal.status).toBe('active');
    expect(goal.objective).toBe('build a thing');
    expect(goal.maxIterations).toBe(5);
    expect(prompt).toContain('build a thing');
    expect(c.isActive()).toBe(true);
  });

  it('defaults maxIterations when not provided', () => {
    const c = new GoalController(deps);
    expect(c.start('x').goal.maxIterations).toBe(DEFAULT_GOAL_MAX_ITERATIONS);
  });

  it('throws on an empty objective', () => {
    const c = new GoalController(deps);
    expect(() => c.start('   ')).toThrow(/non-empty/);
  });
});

describe('GoalController.onTurnComplete', () => {
  it('stops when the agent signals satisfied', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 10 });
    const decision = c.onTurnComplete(turn([work, signal('satisfied', 'all done')]));
    expect(decision).toEqual({
      action: 'stop',
      reason: 'satisfied',
      goal: expect.objectContaining({ status: 'satisfied', stopReason: 'satisfied' }),
    });
  });

  it('continues with a continuation prompt while work is happening and signal is continue', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 10 });
    const decision = c.onTurnComplete(turn([work, signal('continue', 'more to do')]));
    expect(decision?.action).toBe('continue');
    if (decision?.action === 'continue') {
      expect(decision.prompt).toContain('goal');
      expect(decision.goal.iterations).toBe(1);
    }
  });

  it('stops at max-iterations (turn budget)', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 2, noProgressLimit: 99 });
    expect(c.onTurnComplete(turn([work, signal('continue')]))?.action).toBe('continue');
    const second = c.onTurnComplete(turn([work, signal('continue')]));
    expect(second).toMatchObject({ action: 'stop', reason: 'max-iterations' });
  });

  it('stops on no-progress after consecutive idle turns (convergence guard)', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 99, noProgressLimit: 2 });
    // idle turn 1: no work, no satisfied → continue
    expect(c.onTurnComplete(turn([]))?.action).toBe('continue');
    // idle turn 2: still no work → stop no-progress
    expect(c.onTurnComplete(turn([]))).toMatchObject({ action: 'stop', reason: 'no-progress' });
  });

  it('resets the idle counter when the agent does work', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 99, noProgressLimit: 2 });
    expect(c.onTurnComplete(turn([]))?.action).toBe('continue'); // idle 1
    expect(c.onTurnComplete(turn([work]))?.action).toBe('continue'); // work → reset
    expect(c.onTurnComplete(turn([]))?.action).toBe('continue'); // idle 1 again
    expect(c.onTurnComplete(turn([]))).toMatchObject({ action: 'stop', reason: 'no-progress' }); // idle 2 → stop
  });

  it('returns null for turns when no goal is active', () => {
    const c = new GoalController(deps);
    expect(c.onTurnComplete(turn([work]))).toBeNull();
  });
});

describe('extractGoalSignal — outcome-aware (issue: denied/invalid call must not satisfy goal)', () => {
  it('returns null when the signal call outcome is not-executed (denied by permission)', () => {
    const denied: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'done' }),
      outcome: 'not-executed',
    };
    expect(extractGoalSignal([denied])).toBeNull();
  });

  it('returns null when signal call has invalid args AND was not executed', () => {
    const invalid: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: 'not-valid-json',
      outcome: 'not-executed',
    };
    expect(extractGoalSignal([invalid])).toBeNull();
  });

  it('returns the signal when the call was actually executed', () => {
    const executed: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'task complete' }),
      outcome: 'executed',
    };
    expect(extractGoalSignal([executed])).toEqual({ status: 'satisfied', reason: 'task complete' });
  });

  it('returns null for invalid args even when the call was executed (malformed tool body)', () => {
    const badArgs: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: 'not-valid-json',
      outcome: 'executed',
    };
    // parseSignalArgs returns null on bad JSON — this was already the existing behaviour
    expect(extractGoalSignal([badArgs])).toBeNull();
  });

  it('returns null for a signal with absent outcome — no execution receipt, cannot satisfy goal', () => {
    const noReceipt: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'no-receipt' }),
      // outcome absent: extractToolSummaries could not find a matching tool-result message
    };
    expect(extractGoalSignal([noReceipt])).toBeNull();
  });

  it('returns null when the last signal call was denied, even if an earlier one was executed', () => {
    const executed: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'continue', reason: 'keep going' }),
      outcome: 'executed',
    };
    const denied: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'done' }),
      outcome: 'not-executed',
    };
    // The scan reads from the end; the last call was denied — no valid signal for this turn.
    expect(extractGoalSignal([executed, denied])).toBeNull();
  });
});

describe('GoalController.onTurnComplete — denied completion report does not satisfy goal', () => {
  it('continues when the only signal call was denied (not-executed)', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 10, noProgressLimit: 99 });
    const deniedSignal: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'done' }),
      outcome: 'not-executed',
    };
    // Work is present so no-progress guard does not trip
    const decision = c.onTurnComplete(turn([work, deniedSignal]));
    expect(decision?.action).toBe('continue');
  });

  it('continues when the signal call had invalid args and was not executed', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 10, noProgressLimit: 99 });
    const invalidSignal: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: 'not-valid-json',
      outcome: 'not-executed',
    };
    const decision = c.onTurnComplete(turn([work, invalidSignal]));
    expect(decision?.action).toBe('continue');
  });

  it('stops as satisfied when an executed signal reports satisfied', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 10 });
    const executedSignal: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'done' }),
      outcome: 'executed',
    };
    const decision = c.onTurnComplete(turn([work, executedSignal]));
    expect(decision).toMatchObject({ action: 'stop', reason: 'satisfied' });
  });

  it('preserves the iteration bound when denied signals prevent early satisfaction', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 2, noProgressLimit: 99 });
    const deniedSignal: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'done' }),
      outcome: 'not-executed',
    };
    // iteration 1: denied signal + work → continue
    expect(c.onTurnComplete(turn([work, deniedSignal]))?.action).toBe('continue');
    // iteration 2: denied signal + work → max-iterations (not satisfied)
    const second = c.onTurnComplete(turn([work, deniedSignal]));
    expect(second).toMatchObject({ action: 'stop', reason: 'max-iterations' });
  });
});

describe('extractToolSummaries — ID-reuse regression via extractGoalSignal', () => {
  // This group tests the OUTCOME produced by extractToolSummaries when a provider reuses the same
  // tool-call ID across rounds. The function is private, so we drive it through buildResult
  // (interactive-session-execution.ts) in the companion test file
  // `interactive-session-tool-summary-outcome.test.ts`. Here we verify that
  // extractGoalSignal correctly rejects the outcome that would be produced in the bad case.

  it('a signal whose outcome is not-executed is rejected even if a prior call with the same ID succeeded', () => {
    // Simulates what extractToolSummaries must produce when:
    //   round A: Read(id="x")  → tool message id="x", success=true
    //   round B: report_goal_status(id="x") → tool message id="x", success=false (denied)
    // The Nth-occurrence matching assigns outcome='executed' to Read and 'not-executed' to signal.
    const readSummary: IToolSummary = { name: 'Read', args: '{}', outcome: 'executed' };
    const signalSummary: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'done' }),
      outcome: 'not-executed', // correctly assigned by per-ID queue matching
    };
    expect(extractGoalSignal([readSummary, signalSummary])).toBeNull();
  });

  it('a signal is accepted when it has outcome executed even if another call shares the ID', () => {
    // round A: Read(id="x")  → success=false
    // round B: report_goal_status(id="x") → success=true (actually executed)
    const readSummary: IToolSummary = { name: 'Read', args: '{}', outcome: 'not-executed' };
    const signalSummary: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'done' }),
      outcome: 'executed',
    };
    expect(extractGoalSignal([readSummary, signalSummary])).toEqual({
      status: 'satisfied',
      reason: 'done',
    });
  });
});

describe('GoalController.cancel and restore', () => {
  it('cancel stops an active goal', () => {
    const c = new GoalController(deps);
    c.start('goal');
    const cancelled = c.cancel();
    expect(cancelled).toMatchObject({ status: 'stopped', stopReason: 'cancelled' });
    expect(c.isActive()).toBe(false);
    expect(c.cancel()).toBeNull();
  });

  it('restore resumes only an active goal', () => {
    const active: IGoalState = {
      id: 'g',
      objective: 'o',
      status: 'active',
      iterations: 3,
      maxIterations: 10,
      startedAt: deps.now(),
      progress: [],
    };
    const c = new GoalController(deps);
    c.restore(active);
    expect(c.isActive()).toBe(true);
    expect(c.onTurnComplete(turn([work, signal('satisfied')]))).toMatchObject({
      action: 'stop',
      reason: 'satisfied',
    });

    const done: IGoalState = { ...active, status: 'satisfied' };
    const c2 = new GoalController(deps);
    c2.restore(done);
    expect(c2.isActive()).toBe(false);
    // How it ended stays on record through the next save of the resumed session.
    expect(c2.getState()).toEqual(done);
    expect(c2.onTurnComplete(turn([work, signal('satisfied')]))).toBeNull();
  });
});

describe('a goal with requirements', () => {
  const requirements = { checks: [' pnpm test '], commit: true as const };
  const verification = (passed: boolean): IGoalVerification => ({
    iteration: 1,
    passed,
    checks: [{ command: 'pnpm test', exitCode: passed ? 0 : 1, durationMs: 1, output: 'E: boom' }],
  });

  it('tells the agent up front what the host will verify', () => {
    const { goal, prompt } = new GoalController(deps).start('x', { requirements });
    expect(goal.requirements).toEqual({ checks: ['pnpm test'], commit: true });
    expect(prompt).toContain('- pnpm test');
    expect(prompt).toContain('Commit the finished work');
  });

  it('asks for nothing when the requirements are empty, and refuses a blank check', () => {
    const c = new GoalController(deps);
    expect(c.start('x', { requirements: { checks: [] } }).goal.requirements).toBeUndefined();
    expect(() => c.start('x', { requirements: { checks: ['  '] } })).toThrow(/non-empty/);
  });

  it('a satisfied report only asks for the verification; a pass ends the goal', () => {
    const c = new GoalController(deps);
    const { goal } = c.start('x', { requirements });
    expect(c.onTurnComplete(turn([work, signal('satisfied')]))).toMatchObject({
      action: 'verify',
      requirements: { checks: ['pnpm test'] },
    });
    expect(c.isActive()).toBe(true);
    expect(c.onVerified(goal.id, verification(true))).toMatchObject({
      action: 'stop',
      reason: 'satisfied',
      goal: { verification: { passed: true } },
    });
  });

  it('a failure is the next iteration, told what failed', () => {
    const c = new GoalController(deps);
    const { goal } = c.start('x', { requirements });
    c.onTurnComplete(turn([work, signal('satisfied', 'all done')]));
    const decision = c.onVerified(goal.id, verification(false));
    expect(decision).toMatchObject({ action: 'continue' });
    const prompt = decision?.action === 'continue' ? decision.prompt : '';
    expect(prompt).toContain('exited 1: pnpm test');
    expect(prompt).toContain('E: boom');

    // A later report of remaining work is not blamed on the old failure.
    const next = c.onTurnComplete(turn([work, signal('continue', 'fixing')]));
    expect(next?.action === 'continue' ? next.prompt : '').not.toContain('E: boom');
  });

  it('a failure at the iteration bound stops the goal unsatisfied', () => {
    const c = new GoalController(deps);
    const { goal } = c.start('x', { requirements, maxIterations: 1 });
    c.onTurnComplete(turn([work, signal('satisfied')]));
    expect(c.onVerified(goal.id, verification(false))).toMatchObject({
      action: 'stop',
      reason: 'max-iterations',
      goal: { status: 'stopped' },
    });
  });

  it('claiming success again without working runs into the no-progress guard', () => {
    const c = new GoalController(deps);
    const { goal } = c.start('x', { requirements, noProgressLimit: 2 });
    c.onTurnComplete(turn([signal('satisfied')]));
    expect(c.onVerified(goal.id, verification(false))).toMatchObject({ action: 'continue' });
    c.onTurnComplete(turn([signal('satisfied')]));
    expect(c.onVerified(goal.id, verification(false))).toMatchObject({ reason: 'no-progress' });
  });

  it('a verdict for a goal cancelled or replaced meanwhile decides nothing', () => {
    let ids = 0;
    const c = new GoalController({ ...deps, createId: () => `goal_${++ids}` });
    const { goal } = c.start('x', { requirements });
    c.start('y');
    expect(c.onVerified(goal.id, verification(true))).toBeNull();
    c.cancel();
    expect(c.onVerified('goal_2', verification(true))).toBeNull();
  });
});

describe('GoalController.onTurnComplete — refused tool calls are not progress', () => {
  const failed: IToolSummary = { name: 'Bash', args: '{}', outcome: 'failed' };
  const refused: IToolSummary = { name: 'Write', args: '{}', outcome: 'not-executed' };
  const noReceipt: IToolSummary = { name: 'Write', args: '{}' };

  it('stops with no-progress when every turn only had refused calls', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 99, noProgressLimit: 2 });
    expect(c.onTurnComplete(turn([refused, signal('continue')]))?.action).toBe('continue');
    expect(c.onTurnComplete(turn([refused, signal('continue')]))).toMatchObject({
      action: 'stop',
      reason: 'no-progress',
    });
  });

  it('treats a call that failed without an execution receipt as no progress', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 99, noProgressLimit: 2 });
    expect(c.onTurnComplete(turn([noReceipt]))?.action).toBe('continue');
    expect(c.onTurnComplete(turn([noReceipt]))).toMatchObject({
      action: 'stop',
      reason: 'no-progress',
    });
  });

  it('counts a turn as progress when at least one call executed, though others were refused', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 99, noProgressLimit: 2 });
    expect(c.onTurnComplete(turn([refused, work]))?.action).toBe('continue');
    expect(c.onTurnComplete(turn([refused]))?.action).toBe('continue');
    expect(c.onTurnComplete(turn([refused]))).toMatchObject({
      action: 'stop',
      reason: 'no-progress',
    });
  });

  it('counts a call that started and then failed as progress', () => {
    const c = new GoalController(deps);
    c.start('goal', { maxIterations: 99, noProgressLimit: 2 });
    for (let i = 0; i < 5; i++) {
      expect(c.onTurnComplete(turn([failed, signal('continue')]))?.action).toBe('continue');
    }
  });

  it('does not let a failed report satisfy the goal', () => {
    const failedReport: IToolSummary = {
      name: GOAL_SIGNAL_TOOL_NAME,
      args: JSON.stringify({ status: 'satisfied', reason: 'done' }),
      outcome: 'failed',
    };
    expect(extractGoalSignal([failedReport])).toBeNull();
  });
});
