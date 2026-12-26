/**
 * Leaf type module for {@link IToolCallHandoffProvenance} and {@link IToolCallHandoffPolicy}.
 *
 * Split out of `create-session-types.ts` so `tool-call-handoff.ts` can depend on
 * {@link IToolCallHandoffProvenance} without importing back from `create-session-types.ts`
 * (which imports `TSubagentRunnerFactory` from `in-process-subagent-runner.ts`, which imports
 * `createSubagentSession` from `create-subagent-session.ts`, which imports
 * `unwrapToolCallHandoff` from `tool-call-handoff.ts`) — that would create an import cycle.
 */

/**
 * Provenance the wrapper attaches to a spawned `tool-invocation` background task —
 * flattened onto `IToolInvocationBackgroundTaskRequest`'s own fields, which `agent-executor`'s
 * helpers project into the task state's `metadata` (`serverId`, `sourceName`, `securityIdentity`,
 * `permissionMode`, `provenanceOwner`) for `/tasks` and the notification to read.
 */
export interface IToolCallHandoffProvenance {
  readonly serverId: string;
  readonly sourceName: string;
  readonly securityIdentity: string;
  readonly permissionMode: string;
}

/**
 * The host's policy for handing a main-turn tool call to a background task once it
 * outruns `thresholdMs`. `budgetMs` is informational only — it sizes the spawned task's
 * `maxRuntimeMs` (`budgetMs - elapsed`) for `/tasks`; the supervisor's own `toolCallMs` (in
 * `agent-mcp`) is the one enforcer of the call's actual budget.
 */
export interface IToolCallHandoffPolicy {
  /**
   * Milliseconds a call may hold its turn before it is handed off, a whole number from 1 to 2147483647.
   * Building the session refuses any other number. A host that wants no handoff gives no policy.
   */
  readonly thresholdMs: number;
  readonly budgetMs: number;
  readonly toolNames: readonly string[];
  /** Keyed by tool name — every name in `toolNames` must have an entry (refuse at build time otherwise). */
  readonly provenance: Readonly<Record<string, IToolCallHandoffProvenance>>;
}
