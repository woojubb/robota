/** An immutable record of a case action the person approved, independent of feed rewrites. */
import type { IStateFiles } from '../base/host/host.js';
import type { IFeedItem } from '../goals/types.js';
import type { ICaseActionSnapshot } from './action.js';
import type { IApprovedConnectorCall } from '../goals/runner.js';

export function createCaseApprovalRecorder(files: IStateFiles) {
  return async (
    snapshot: ICaseActionSnapshot,
    executionId: string,
    call: IApprovedConnectorCall,
    item: IFeedItem,
  ): Promise<void> => {
    if (item.approval?.state !== 'approved') throw new Error('The approval was not recorded');
    // A successful handoff must not precede a durable directory entry for its approval.
    files.write(
      `${crypto.randomUUID()}.json`,
      `${JSON.stringify({
        caseId: snapshot.caseId,
        answerId: snapshot.feedItemId,
        bindingGeneration: snapshot.bindingGeneration,
        scopeGeneration: snapshot.scopeGeneration,
        executionId,
        call,
        approval: {
          id: item.id,
          goalId: item.goalId,
          runId: item.runId,
          detail: item.approval.detail,
          state: item.approval.state,
        },
        recordedAt: new Date().toISOString(),
      })}\n`,
    );
  };
}
