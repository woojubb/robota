import type { ISubagentSpawnRequest } from './types.js';

/**
 * The directory a spawned subagent actually runs in.
 *
 * It is also the root the subagent's file tools are contained by. A runner that let a child fall
 * back to `process.cwd()` would run it in the PARENT's directory, whatever the request asked for.
 *
 * A worktree-isolated job runs in its WORKTREE. Isolating a subagent into a worktree and then running
 * it in the parent's checkout would defeat the isolation entirely, so the worktree wins when present.
 *
 * One implementation rather than the same expression at each runner, because two copies of a rule
 * about which root a subagent runs in can disagree, and a subagent would then run in a root nobody
 * intended.
 *
 * Reads the runner ENVELOPE, not the request. The worktree does not exist when a caller
 * builds a request — `ISubagentWorktreeAdapter.prepare()` creates it inside the runner — so the
 * worktree identity is runner-produced and belongs on `ISubagentJobStart`. Writing it back onto the
 * request would give this rule two carriers that could disagree.
 */
export function subagentExecutionRoot(job: ISubagentExecutionEnvelope): string {
  return job.worktree?.path ?? job.request.cwd;
}

/**
 * The structural minimum this rule needs. Deliberately not `ISubagentJobStart`: the child-process
 * worker answers the same question from its IPC payload, which is a different envelope carrying the
 * same two facts. One rule, both callers, no second copy of the expression.
 */
export interface ISubagentExecutionEnvelope {
  readonly request: Pick<ISubagentSpawnRequest, 'cwd'>;
  readonly worktree?: { readonly path: string };
}
