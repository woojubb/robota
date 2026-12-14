import { describe, expectTypeOf, it } from 'vitest';

import type {
  IAgentBackgroundTaskRequest,
  IBackgroundTaskResult,
  IBackgroundTaskState,
  IBackgroundTaskUsage,
  ISubagentJobResult,
  ISubagentJobState,
  ISubagentSpawnRequest,
  TBackgroundTaskMode,
  TBackgroundTaskStatus,
  TSubagentJobMode,
  TSubagentJobStatus,
} from '../index.js';
import type { IModelCallTotals, ISessionUsageTotals, ITokenUsage } from '@robota-sdk/agent-core';

/**
 * Type-SSOT parity floor. This package's tsconfig typechecks `__tests__`, so every
 * assertion below is enforced by `pnpm typecheck` — if a derived type is ever re-declared by hand
 * and drifts from its SSOT (the failure mode seen when `paused` was added to the task union but
 * not to the manual subagent copy), this file stops
 * compiling.
 */
describe('type-SSOT parity', () => {
  it('usage triples are the agent-core ITokenUsage SSOT', () => {
    // Named variants converged to aliases — identical types, not lookalike copies.
    expectTypeOf<IBackgroundTaskUsage>().toEqualTypeOf<ITokenUsage>();
    expectTypeOf<ISessionUsageTotals>().toEqualTypeOf<ITokenUsage>();
  });

  it('the spend a subagent job reports by model is the agent-core fold type', () => {
    expectTypeOf<ISubagentJobResult['spendByModel']>().toEqualTypeOf<
      readonly IModelCallTotals[] | undefined
    >();
  });

  it('subagent job status/mode are derived from the background-task SSOT', () => {
    // The subagent union is exactly the task union minus the scheduled-only 'paused'.
    expectTypeOf<TSubagentJobStatus | 'paused'>().toEqualTypeOf<TBackgroundTaskStatus>();
    expectTypeOf<TSubagentJobMode>().toEqualTypeOf<TBackgroundTaskMode>();
  });

  it('ISubagentJobState shared fields are Pick-derived from IBackgroundTaskState', () => {
    // Every shared field must keep the SSOT's exact type — drift in any one breaks equality.
    // Deliberately-diverging fields are excluded: status (paused-free union), result/error
    // (flattened strings vs structured objects), promptPreview (required here, optional there).
    type TSharedKeys = Extract<
      keyof ISubagentJobState,
      Exclude<keyof IBackgroundTaskState, 'status' | 'result' | 'error' | 'promptPreview'>
    >;
    expectTypeOf<Pick<ISubagentJobState, TSharedKeys>>().toEqualTypeOf<
      Pick<IBackgroundTaskState, TSharedKeys>
    >();
  });

  /**
   * The request and result hops derive from the same SSOT as the STATE hop. Manual mirrors there
   * once dropped a field at a skipped hop (the permission policy, and `usage` in the very change
   * that added it).
   * These assertions are tautologies while the types are defined as `Omit<…>`, and that is exactly what
   * makes them worth writing: they fail the moment either type is re-declared by hand, which is the
   * only way the drift can come back.
   */
  it('ISubagentSpawnRequest is the agent task request minus the seam-fixed discriminant', () => {
    expectTypeOf<ISubagentSpawnRequest>().toEqualTypeOf<
      Omit<IAgentBackgroundTaskRequest, 'kind'>
    >();
    // Every key of the source except `kind` is present — a field added there reaches the runner.
    expectTypeOf<keyof ISubagentSpawnRequest>().toEqualTypeOf<
      Exclude<keyof IAgentBackgroundTaskRequest, 'kind'>
    >();
  });

  it('ISubagentJobResult is the agent-kind background-task result minus the discriminant', () => {
    // `IBackgroundTaskResult` is discriminated by kind; `exitCode`/`signalCode` (process-only) are
    // structurally absent from the agent member rather than omitted by a hand-written key list.
    expectTypeOf<ISubagentJobResult>().toEqualTypeOf<
      Omit<IBackgroundTaskResult<'agent'>, 'kind'>
    >();
    expectTypeOf<keyof ISubagentJobResult>().toEqualTypeOf<
      Exclude<keyof IBackgroundTaskResult<'agent'>, 'kind'>
    >();
  });
});
