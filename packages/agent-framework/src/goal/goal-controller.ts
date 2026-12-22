/**
 * Autonomous objective-pursuit controller.
 *
 * Pure decision logic (no session/IO dependency) so it is unit-testable in isolation. It owns the
 * goal state machine: it reads the deterministic completion signal from a finished turn, advances
 * the goal, and decides whether to continue (with a continuation prompt) or stop (with a reason).
 *
 * Stop conditions, all mandatory: an explicit `satisfied` signal that also meets the goal's
 * requirements when it has any, max-iterations (turn budget), no-progress convergence guard
 * (consecutive idle turns), and user cancellation.
 */

import { buildGoalStartPrompt, buildGoalContinuationPrompt } from './goal-prompts.js';
import { GOAL_SIGNAL_TOOL_NAME } from './goal-status-tool.js';

import type {
  IExecutionResult,
  IGoalRequirements,
  IGoalSource,
  IGoalState,
  IGoalVerification,
  IToolSummary,
  TGoalStopReason,
} from '@robota-sdk/agent-interface/session';

export const DEFAULT_GOAL_MAX_ITERATIONS = 25;
export const DEFAULT_GOAL_NO_PROGRESS_LIMIT = 2;

/** Parsed structured completion signal emitted by the agent via the goal-status tool. */
export interface IGoalSignal {
  status: 'continue' | 'satisfied';
  reason: string;
}

/**
 * The controller's decision after a goal-driven turn completes. `verify` means the agent reported a
 * goal with requirements satisfied: the host checks them and answers with `onVerified`.
 */
export type TGoalDecision =
  | { action: 'continue'; prompt: string; goal: IGoalState }
  | { action: 'verify'; requirements: IGoalRequirements; goal: IGoalState }
  | { action: 'stop'; reason: TGoalStopReason; goal: IGoalState };

/** Options for {@link GoalController.start}. */
export interface IGoalStartOptions {
  maxIterations?: number;
  noProgressLimit?: number;
  /** What must hold, established by the host, before the goal ends `satisfied`. */
  requirements?: IGoalRequirements;
}

/** Injected seams so the controller stays deterministic and testable. */
export interface IGoalControllerDeps {
  now: () => string;
  createId: () => string;
}

const defaultDeps: IGoalControllerDeps = {
  now: () => new Date().toISOString(),
  createId: () => `goal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
};

function parseSignalArgs(args: string): IGoalSignal | null {
  let parsed: { status?: unknown; reason?: unknown };
  try {
    parsed = JSON.parse(args) as { status?: unknown; reason?: unknown };
  } catch {
    // allow-fallback: malformed args → treat as "no signal" so the loop falls through to its progress/iteration guards
    return null;
  }
  const status = parsed.status === 'satisfied' ? 'satisfied' : 'continue';
  const reason = typeof parsed.reason === 'string' ? parsed.reason : '';
  return { status, reason };
}

/**
 * Read the structured completion signal from a finished turn's tool summaries. Returns the LAST
 * `report_goal_status` call's validated payload, or `null` when the agent did not signal. The
 * payload is schema-validated at the tool layer, so this is deterministic — never prose parsing.
 *
 * Requires positive proof of success: only a summary whose `outcome` is explicitly `'executed'`
 * constitutes a valid completion report. A call that was refused (`'not-executed'`) or failed
 * (`'failed'`) cannot satisfy a goal, and neither can a call with `outcome` absent, which lacks a
 * receipt — no unverified call can mark a goal satisfied.
 */
export function extractGoalSignal(toolSummaries: readonly IToolSummary[]): IGoalSignal | null {
  for (let i = toolSummaries.length - 1; i >= 0; i--) {
    const summary = toolSummaries[i];
    if (!summary || summary.name !== GOAL_SIGNAL_TOOL_NAME) continue;
    // Only a confirmed-executed call can carry a valid completion report.
    if (summary.outcome !== 'executed') return null;
    return parseSignalArgs(summary.args);
  }
  return null;
}

/** The requirements to keep, or undefined when they ask for nothing. Throws on a blank command. */
function requirementsOf(options: IGoalStartOptions): IGoalRequirements | undefined {
  if (options.requirements === undefined) return undefined;
  const checks = options.requirements.checks.map((command) => command.trim());
  if (checks.includes('')) throw new Error('A goal check must be a non-empty command.');
  const commit = options.requirements.commit === true;
  if (checks.length === 0 && !commit) return undefined;
  return { checks, ...(commit ? { commit } : {}) };
}

/**
 * Work is a non-signal tool call that started: it ran, or ran and then failed (a timeout, a
 * signal, an error it reported or threw), and so may have had effects. A call refused by a
 * permission rule or a hook, an unknown tool, invalid arguments or a skipped call is
 * `'not-executed'`, and a call with no receipt at all is unknown; neither counts.
 */
function countStartedWorkCalls(toolSummaries: readonly IToolSummary[]): number {
  return toolSummaries.filter(
    (s) => s.name !== GOAL_SIGNAL_TOOL_NAME && (s.outcome === 'executed' || s.outcome === 'failed'),
  ).length;
}

/**
 * True when `args` (the `/goal` command's raw argument string) asks to cancel the current goal —
 * the single vocabulary both the command (`goal-command.ts`, agent-command) and the mid-turn CONTROL
 * path (`InteractiveSession.executeCommand`, this package) match against, so the two never drift.
 */
export function isGoalCancelVerb(args: string): boolean {
  const verb = args.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  return verb === 'cancel' || verb === 'stop';
}

export class GoalController {
  private goal: IGoalState | null = null;
  private consecutiveIdleTurns = 0;
  private noProgressLimit = DEFAULT_GOAL_NO_PROGRESS_LIMIT;

  constructor(private readonly deps: IGoalControllerDeps = defaultDeps) {}

  getState(): IGoalState | null {
    return this.goal;
  }

  isActive(): boolean {
    return this.goal?.status === 'active';
  }

  /**
   * Begin pursuing a new goal. Throws on an empty objective. Returns the seeded state and the
   * first-turn prompt the caller should submit.
   */
  start(objective: string, options: IGoalStartOptions = {}): { goal: IGoalState; prompt: string } {
    const trimmed = objective.trim();
    if (trimmed.length === 0) {
      throw new Error('A goal objective must be a non-empty string.');
    }
    const maxIterations =
      options.maxIterations && options.maxIterations > 0
        ? Math.floor(options.maxIterations)
        : DEFAULT_GOAL_MAX_ITERATIONS;
    this.noProgressLimit =
      options.noProgressLimit && options.noProgressLimit > 0
        ? Math.floor(options.noProgressLimit)
        : DEFAULT_GOAL_NO_PROGRESS_LIMIT;
    const requirements = requirementsOf(options);
    this.consecutiveIdleTurns = 0;
    this.goal = {
      id: this.deps.createId(),
      objective: trimmed,
      status: 'active',
      iterations: 0,
      maxIterations,
      startedAt: this.deps.now(),
      progress: [],
      ...(requirements !== undefined ? { requirements } : {}),
      // An earlier goal's agent worked in the same repository: what it changed is not the person's
      // setting now, so the new goal is held to the settings that one started with.
      ...(this.goal?.startedSettings !== undefined
        ? { startedSettings: this.goal.startedSettings }
        : {}),
    };
    return { goal: this.goal, prompt: buildGoalStartPrompt(this.goal) };
  }

  /** Restore a persisted goal on resume. Only an `active` goal resumes pursuit; an ended one is kept as the record of how it ended. */
  restore(goal: IGoalState | null, noProgressLimit = DEFAULT_GOAL_NO_PROGRESS_LIMIT): void {
    this.goal = goal;
    this.noProgressLimit = noProgressLimit;
    this.consecutiveIdleTurns = 0;
  }

  /** Records what a goal starts from; `null` when it was cancelled or replaced meanwhile. */
  recordStart(
    goalId: string,
    startedFrom: IGoalSource | undefined,
    startedSettings?: Readonly<Record<string, string>>,
  ): IGoalState | null {
    if (this.goal?.id !== goalId || this.goal.status !== 'active') return null;
    this.goal = {
      ...this.goal,
      ...(startedFrom !== undefined ? { startedFrom } : {}),
      ...(startedSettings !== undefined ? { startedSettings } : {}),
    };
    return this.goal;
  }

  /** User-requested cancellation. Returns the stopped state, or `null` when no goal is active. */
  cancel(): IGoalState | null {
    if (!this.goal || this.goal.status !== 'active') return null;
    this.goal = {
      ...this.goal,
      status: 'stopped',
      stopReason: 'cancelled',
      endedAt: this.deps.now(),
    };
    return this.goal;
  }

  /**
   * Advance the goal after a goal-driven turn completes. Returns the next decision, or `null`
   * when no goal is active (the caller should ignore non-goal turns).
   */
  onTurnComplete(result: IExecutionResult): TGoalDecision | null {
    if (!this.goal || this.goal.status !== 'active') return null;

    const signal = extractGoalSignal(result.toolSummaries);
    const iteration = this.goal.iterations + 1;
    this.goal = {
      ...this.goal,
      iterations: iteration,
      progress: [
        ...this.goal.progress,
        { iteration, signal: signal?.status ?? 'continue', reason: signal?.reason ?? '' },
      ],
    };

    const { requirements } = this.goal;
    if (signal?.status === 'satisfied' && requirements === undefined) {
      return this.stop('satisfied');
    }

    const didWork = countStartedWorkCalls(result.toolSummaries) > 0;
    this.consecutiveIdleTurns = didWork ? 0 : this.consecutiveIdleTurns + 1;
    if (signal?.status === 'satisfied' && requirements !== undefined) {
      return { action: 'verify', requirements, goal: this.goal };
    }
    return this.stopAtBoundOrContinue(this.goal);
  }

  /**
   * What the host found when it verified the goal. Only a pass ends it `satisfied`; anything else is
   * one more iteration of remaining work, inside the same bounds. `null` when the goal was cancelled
   * or replaced meanwhile.
   */
  onVerified(goalId: string, verification: IGoalVerification): TGoalDecision | null {
    if (this.goal?.id !== goalId || this.goal.status !== 'active') return null;
    this.goal = { ...this.goal, verification };
    return verification.passed ? this.stop('satisfied') : this.stopAtBoundOrContinue(this.goal);
  }

  private stopAtBoundOrContinue(goal: IGoalState): TGoalDecision {
    if (this.consecutiveIdleTurns >= this.noProgressLimit) return this.stop('no-progress');
    if (goal.iterations >= goal.maxIterations) return this.stop('max-iterations');
    return { action: 'continue', prompt: buildGoalContinuationPrompt(goal), goal };
  }

  private stop(reason: TGoalStopReason): TGoalDecision {
    const status = reason === 'satisfied' ? 'satisfied' : 'stopped';
    this.goal = { ...this.goal!, status, stopReason: reason, endedAt: this.deps.now() };
    return { action: 'stop', reason, goal: this.goal };
  }
}
