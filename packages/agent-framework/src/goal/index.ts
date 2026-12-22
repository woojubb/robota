/**
 * Autonomous objective-pursuit loop.
 *
 * Public surface of the goal module: the completion-signal tool, the pure decision controller,
 * and the prompt builders. Goal state contract types (`IGoalState`, `IGoalEvent`, …) live in
 * `@robota-sdk/agent-interface/session` (the session-state SSOT).
 */

export {
  GoalController,
  extractGoalSignal,
  isGoalCancelVerb,
  DEFAULT_GOAL_MAX_ITERATIONS,
  DEFAULT_GOAL_NO_PROGRESS_LIMIT,
  type IGoalSignal,
  type TGoalDecision,
  type IGoalStartOptions,
  type IGoalControllerDeps,
} from './goal-controller.js';

export { createGoalStatusTool, GOAL_SIGNAL_TOOL_NAME } from './goal-status-tool.js';

export { buildGoalStartPrompt, buildGoalContinuationPrompt } from './goal-prompts.js';

export {
  GOAL_CHECK_OUTPUT_LIMIT,
  commitStartProblem,
  formatGoalVerification,
  verifyGoal,
  type IVerifyGoalInput,
} from './goal-verification.js';
export type {
  IGoalCheckPort,
  IGoalCheckPortContext,
  IGoalSourceReading,
} from './goal-check-port.js';
