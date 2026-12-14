import { ExecutionRecoveryError } from '@robota-sdk/agent-core';
import type { TManagedTurnOutcome, TToolParameters } from '@robota-sdk/agent-core';

import type { ISessionJournalPort } from './execution-journal-store.js';

/**
 * The order in which a restart position is written and retired. A journal answers each primitive
 * on its own; this is the rule between them.
 *
 * - The seal that carries the evidence is durable before the position names its execution, so the
 *   position never names an execution whose evidence is missing.
 * - A second position is refused while one is current: a position is retired, by the admission of
 *   the next turn or by a change to the saved prefix, before another is written.
 * - Retiring is durable before the work that would change the saved prefix begins.
 */

/** What the ledger needs of a checkpoint: how its turn ended. The rest is the journal's to keep unread. */
export interface IRestartEvidence {
  readonly outcome: TManagedTurnOutcome['kind'];
}

/** How the turn the checkpoint follows ended in the journal: `completed`, else `failed`. */
export function restartSealReason(checkpoint: IRestartEvidence): 'completed' | 'failed' {
  return checkpoint.outcome === 'completed' ? 'completed' : 'failed';
}

/** Seal the execution with the checkpoint as evidence, then make it the one restart position. */
export async function sealRestartPosition<TCheckpoint extends IRestartEvidence>(
  port: ISessionJournalPort,
  executionId: string,
  checkpoint: TCheckpoint,
  afterSeal?: () => void,
): Promise<void> {
  const { journal, assertWriter } = port;
  await journal.seal(executionId, {
    reason: restartSealReason(checkpoint),
    evidence: JSON.parse(JSON.stringify(checkpoint)) as TToolParameters,
  });
  afterSeal?.();
  if (journal.restartPosition.current() === executionId) return;
  if (!journal.restartPosition.advanceIfNone(executionId, assertWriter))
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_CONFLICT',
      'The prior managed restart position is still current',
    );
}

/**
 * Retire the saved position before later work can invalidate its prefix. With `expected`, the
 * position must still name that execution.
 */
export function retireRestartPosition(port: ISessionJournalPort, expected?: string): void {
  const retired = port.journal.restartPosition.retireIfCurrent(port.assertWriter, expected);
  if (!retired && expected !== undefined)
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_CONFLICT',
      'The managed restart position is no longer current',
    );
}
