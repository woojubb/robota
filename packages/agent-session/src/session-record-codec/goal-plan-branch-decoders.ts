/**
 * Decoders for the three in-flight artifacts a session record persists so they
 * survive a resume: the autonomous goal, the plan artifact, and the active-branch pointer.
 *
 * The branch pointer is pure data by design — it names a `branchId`/`checkpointId` that live in a
 * separate manifest store, and a pointer into a manifest that no longer holds them is a RESUME
 * concern, not a decode one. This decoder therefore validates the pointer's shape and says nothing
 * about whether it resolves. A `null` `checkpointId` is a head cleared on purpose.
 */

import { atKey, setOptional } from './decode-outcome.js';
import {
  decodeArray,
  decodeBoolean,
  decodeDeclaredObject,
  decodeInteger,
  decodeLiteral,
  decodeNumber,
  decodeOpenMap,
  decodeOptional,
  decodeString,
  decodeStringArray,
  decodeTimestampString,
  decodeTrue,
} from './scalars.js';

import type { TDecodeIssues } from './decode-outcome.js';
import type {
  IActiveBranchPointer,
  IGoalCheckResult,
  IGoalProgressEntry,
  IGoalRequirements,
  IGoalSource,
  IGoalState,
  IGoalVerification,
  IPlanArtifact,
  IPlanStep,
  TGoalStatus,
  TGoalStopReason,
  TPlanPhase,
  TPlanStepStatus,
} from '@robota-sdk/agent-interface/session';

const GOAL_STATUSES = ['active', 'satisfied', 'stopped'] as const satisfies readonly TGoalStatus[];

const GOAL_STOP_REASONS = [
  'satisfied',
  'max-iterations',
  'cancelled',
  'no-progress',
] as const satisfies readonly TGoalStopReason[];

const GOAL_SIGNALS = [
  'continue',
  'satisfied',
] as const satisfies readonly IGoalProgressEntry['signal'][];

const PLAN_STEP_STATUSES = [
  'pending',
  'in-progress',
  'done',
] as const satisfies readonly TPlanStepStatus[];

const PLAN_PHASES = [
  'planning',
  'awaiting-approval',
  'executing',
  'completed',
] as const satisfies readonly TPlanPhase[];

function decodeGoalProgressEntry(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IGoalProgressEntry | undefined {
  const raw = decodeDeclaredObject(value, path, issues, ['iteration', 'signal', 'reason']);
  if (raw === undefined) return undefined;
  const iteration = decodeInteger(raw['iteration'], atKey(path, 'iteration'), issues);
  const signal = decodeLiteral(raw['signal'], GOAL_SIGNALS, atKey(path, 'signal'), issues);
  const reason = decodeString(raw['reason'], atKey(path, 'reason'), issues);
  if (iteration === undefined || signal === undefined || reason === undefined) return undefined;
  return { iteration, signal, reason };
}

function decodeGoalSource(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IGoalSource | undefined {
  const raw = decodeDeclaredObject(value, path, issues, ['commit', 'tree', 'committed', 'branch']);
  if (raw === undefined) return undefined;
  const commit = decodeString(raw['commit'], atKey(path, 'commit'), issues);
  const tree = decodeString(raw['tree'], atKey(path, 'tree'), issues);
  const committed = decodeBoolean(raw['committed'], atKey(path, 'committed'), issues);
  if (commit === undefined || tree === undefined || committed === undefined) return undefined;
  const source: IGoalSource = { commit, tree, committed };
  setOptional(
    source,
    'branch',
    decodeOptional(raw['branch'], atKey(path, 'branch'), issues, decodeString),
  );
  return source;
}

function decodeGoalCheckResult(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IGoalCheckResult | undefined {
  const raw = decodeDeclaredObject(value, path, issues, [
    'command',
    'exitCode',
    'durationMs',
    'output',
  ]);
  if (raw === undefined) return undefined;
  const command = decodeString(raw['command'], atKey(path, 'command'), issues);
  const exitCode =
    raw['exitCode'] === null
      ? null
      : decodeInteger(raw['exitCode'], atKey(path, 'exitCode'), issues);
  const durationMs = decodeNumber(raw['durationMs'], atKey(path, 'durationMs'), issues);
  const output = decodeString(raw['output'], atKey(path, 'output'), issues);
  if (
    command === undefined ||
    exitCode === undefined ||
    durationMs === undefined ||
    output === undefined
  ) {
    return undefined;
  }
  return { command, exitCode, durationMs, output };
}

function decodeGoalVerification(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IGoalVerification | undefined {
  const raw = decodeDeclaredObject(value, path, issues, [
    'iteration',
    'passed',
    'problem',
    'source',
    'checks',
  ]);
  if (raw === undefined) return undefined;
  const iteration = decodeInteger(raw['iteration'], atKey(path, 'iteration'), issues);
  const passed = decodeBoolean(raw['passed'], atKey(path, 'passed'), issues);
  const checks = decodeArray(raw['checks'], atKey(path, 'checks'), issues, decodeGoalCheckResult);
  if (iteration === undefined || passed === undefined || checks === undefined) return undefined;
  const verification: IGoalVerification = { iteration, passed, checks };
  setOptional(
    verification,
    'problem',
    decodeOptional(raw['problem'], atKey(path, 'problem'), issues, decodeString),
  );
  setOptional(
    verification,
    'source',
    decodeOptional(raw['source'], atKey(path, 'source'), issues, decodeGoalSource),
  );
  return verification;
}

function decodeGoalRequirements(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IGoalRequirements | undefined {
  const raw = decodeDeclaredObject(value, path, issues, ['checks', 'commit']);
  if (raw === undefined) return undefined;
  const checks = decodeStringArray(raw['checks'], atKey(path, 'checks'), issues);
  if (checks === undefined) return undefined;
  const requirements: IGoalRequirements = { checks };
  setOptional(
    requirements,
    'commit',
    decodeOptional(raw['commit'], atKey(path, 'commit'), issues, decodeTrue),
  );
  return requirements;
}

export function decodeGoalState(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IGoalState | undefined {
  const raw = decodeDeclaredObject(value, path, issues, [
    'id',
    'objective',
    'status',
    'stopReason',
    'iterations',
    'maxIterations',
    'startedAt',
    'endedAt',
    'progress',
    'requirements',
    'startedFrom',
    'startedSettings',
    'verification',
  ]);
  if (raw === undefined) return undefined;
  const id = decodeString(raw['id'], atKey(path, 'id'), issues);
  const objective = decodeString(raw['objective'], atKey(path, 'objective'), issues);
  const status = decodeLiteral(raw['status'], GOAL_STATUSES, atKey(path, 'status'), issues);
  const iterations = decodeInteger(raw['iterations'], atKey(path, 'iterations'), issues);
  const maxIterations = decodeInteger(raw['maxIterations'], atKey(path, 'maxIterations'), issues);
  const startedAt = decodeTimestampString(raw['startedAt'], atKey(path, 'startedAt'), issues);
  const progress = decodeArray(
    raw['progress'],
    atKey(path, 'progress'),
    issues,
    decodeGoalProgressEntry,
  );
  if (
    id === undefined ||
    objective === undefined ||
    status === undefined ||
    iterations === undefined ||
    maxIterations === undefined ||
    startedAt === undefined ||
    progress === undefined
  ) {
    return undefined;
  }
  const goal: IGoalState = {
    id,
    objective,
    status,
    iterations,
    maxIterations,
    startedAt,
    progress,
  };
  setOptional(
    goal,
    'stopReason',
    decodeOptional(
      raw['stopReason'],
      atKey(path, 'stopReason'),
      issues,
      (member, memberPath, sink) => decodeLiteral(member, GOAL_STOP_REASONS, memberPath, sink),
    ),
  );
  setOptional(
    goal,
    'endedAt',
    decodeOptional(raw['endedAt'], atKey(path, 'endedAt'), issues, decodeTimestampString),
  );
  setOptional(
    goal,
    'requirements',
    decodeOptional(
      raw['requirements'],
      atKey(path, 'requirements'),
      issues,
      decodeGoalRequirements,
    ),
  );
  setOptional(
    goal,
    'startedFrom',
    decodeOptional(raw['startedFrom'], atKey(path, 'startedFrom'), issues, decodeGoalSource),
  );
  setOptional(
    goal,
    'startedSettings',
    decodeOptional(
      raw['startedSettings'],
      atKey(path, 'startedSettings'),
      issues,
      (repositories, repositoriesPath, repositoriesSink) =>
        decodeOpenMap(
          repositories,
          repositoriesPath,
          repositoriesSink,
          (settings, settingsPath, sink) =>
            decodeOpenMap(settings, settingsPath, sink, decodeString),
        ),
    ),
  );
  setOptional(
    goal,
    'verification',
    decodeOptional(
      raw['verification'],
      atKey(path, 'verification'),
      issues,
      decodeGoalVerification,
    ),
  );
  return goal;
}

function decodePlanStep(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IPlanStep | undefined {
  const raw = decodeDeclaredObject(value, path, issues, ['id', 'description', 'status']);
  if (raw === undefined) return undefined;
  const id = decodeString(raw['id'], atKey(path, 'id'), issues);
  const description = decodeString(raw['description'], atKey(path, 'description'), issues);
  const status = decodeLiteral(raw['status'], PLAN_STEP_STATUSES, atKey(path, 'status'), issues);
  if (id === undefined || description === undefined || status === undefined) return undefined;
  return { id, description, status };
}

export function decodePlanArtifact(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IPlanArtifact | undefined {
  const raw = decodeDeclaredObject(value, path, issues, [
    'id',
    'objective',
    'steps',
    'phase',
    'createdAt',
    'approvedAt',
  ]);
  if (raw === undefined) return undefined;
  const id = decodeString(raw['id'], atKey(path, 'id'), issues);
  const objective = decodeString(raw['objective'], atKey(path, 'objective'), issues);
  const steps = decodeArray(raw['steps'], atKey(path, 'steps'), issues, decodePlanStep);
  const phase = decodeLiteral(raw['phase'], PLAN_PHASES, atKey(path, 'phase'), issues);
  const createdAt = decodeTimestampString(raw['createdAt'], atKey(path, 'createdAt'), issues);
  if (
    id === undefined ||
    objective === undefined ||
    steps === undefined ||
    phase === undefined ||
    createdAt === undefined
  ) {
    return undefined;
  }
  const plan: IPlanArtifact = { id, objective, steps, phase, createdAt };
  setOptional(
    plan,
    'approvedAt',
    decodeOptional(raw['approvedAt'], atKey(path, 'approvedAt'), issues, decodeTimestampString),
  );
  return plan;
}

export function decodeActiveBranchPointer(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IActiveBranchPointer | undefined {
  const raw = decodeDeclaredObject(value, path, issues, ['branchId', 'checkpointId']);
  if (raw === undefined) return undefined;
  const branchId = decodeString(raw['branchId'], atKey(path, 'branchId'), issues);
  // `null` is a head cleared on purpose (a rollback through the first checkpoint), not an absence.
  const checkpointId =
    raw['checkpointId'] === null
      ? null
      : decodeString(raw['checkpointId'], atKey(path, 'checkpointId'), issues);
  if (branchId === undefined || checkpointId === undefined) return undefined;
  return { branchId, checkpointId };
}
