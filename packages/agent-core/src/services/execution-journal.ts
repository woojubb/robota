import type {
  IExecutionJournal,
  IRecoverableExecutionJournal,
  IExecutionRoundCheckpoint,
  TExecutionJournalRecord,
} from '../interfaces/execution-journal';
import type { TUniversalMessage } from '../interfaces/messages';
import type { TManagedToolBatch } from '../interfaces/managed-provider';
import type { IToolSchema } from '../interfaces/tool-schema';
import { ExecutionJournalError } from '../utils/execution-journal-error';
import { ExecutionRefusedError } from '../utils/execution-refused-error';
import { ExecutionRecoveryError } from '../utils/execution-recovery-error';
import { isUniversalValueEqual } from '../utils/universal-value-equal';
import { assertRawJournalPolicyRecords } from './execution-batch-policy';
import { recoverToolBatch } from './execution-recovery-state';
import { assertManagedFrameHistory } from './execution-recovery-history';

export async function appendExecutionRecord(
  journal: IExecutionJournal,
  record: TExecutionJournalRecord,
): Promise<void> {
  try {
    await journal.append(structuredClone(record));
  } catch (error) {
    // Only the records that announce a boundary can be refused; elsewhere a refusal is a failed write.
    if (
      error instanceof ExecutionRefusedError &&
      (record.kind === 'model-request' || record.kind === 'tool-effect-start')
    )
      throw error;
    throw new ExecutionJournalError(record, error);
  }
}

/** The one record a rejected managed turn leaves in its journal, built here so readers compare to it. */
export function managedFailureRecord(identity: {
  executionId: string;
  providerId: string;
  modelId: string;
  messageId: string;
}): Extract<TExecutionJournalRecord, { kind: 'managed-failure' }> {
  const recordId = `${identity.executionId}:managed-failure`;
  return {
    kind: 'managed-failure',
    recordId,
    callId: recordId,
    executionId: identity.executionId,
    providerId: identity.providerId,
    modelId: identity.modelId,
    messageId: identity.messageId,
  };
}

/** Commit a complete managed assistant frame before any of its tool actions can be journaled. */
export async function commitManagedToolFrame(
  journal: IRecoverableExecutionJournal,
  identity: {
    executionId: string;
    callId: string;
    providerId: string;
    modelId: string;
    checkpoint: IExecutionRoundCheckpoint;
    tools: readonly IToolSchema[];
  },
  frame: TManagedToolBatch,
): Promise<TManagedToolBatch> {
  let record: Extract<TExecutionJournalRecord, { kind: 'managed-frame' }>;
  try {
    record = structuredClone({
      kind: 'managed-frame',
      recordId: `${identity.callId}:frame`,
      executionId: identity.executionId,
      callId: identity.callId,
      providerId: identity.providerId,
      modelId: identity.modelId,
      checkpoint: identity.checkpoint,
      tools: identity.tools,
      response: frame,
    });
  } catch {
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_INVALID',
      'Managed assistant frame cannot be recorded',
    );
  }
  const observed = await journal.read(identity.executionId);
  assertRawJournalPolicyRecords(observed);
  let source: readonly TExecutionJournalRecord[];
  try {
    source = structuredClone(observed);
  } catch {
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_INVALID',
      'Managed assistant frame has an invalid journal prefix',
    );
  }
  recoverToolBatch([...source, record], identity.executionId, identity.callId);
  const walked = walkManagedExecution(source, identity.executionId);
  const { route } = walked.read;
  if (route && (route.providerId !== record.providerId || route.modelId !== record.modelId))
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_CONFLICT',
      'Managed assistant frames belong to different provider routes',
    );
  if (route && !isUniversalValueEqual(route.tools, record.tools))
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_CONFLICT',
      'Managed tool projection changed between assistant frames',
    );
  if (walked.preceding?.callId !== record.callId) {
    walked.requireSettlement(record.checkpoint.messages);
    if (walked.frameIds.has(record.response.id))
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_CONFLICT',
        'Managed assistant frame identity was reused',
      );
    if (record.response.toolCalls.some((call) => walked.nativeCallIds.has(call.id)))
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_CONFLICT',
        'Managed native call identity was reused',
      );
  }
  await appendExecutionRecord(journal, record);
  return structuredClone(record.response);
}

type TManagedFrameRecord = Extract<TExecutionJournalRecord, { kind: 'managed-frame' }>;

/** What a managed execution's journal shows, read by the one walker every check goes through. */
export interface IManagedExecutionRead {
  /** The identities of the assistant frames, in journal order. */
  readonly frameIds: readonly string[];
  /** The actions that have a recorded result, in journal order. */
  readonly actionIds: readonly string[];
  /** What every frame was requested under; undefined when the execution holds no frame. */
  readonly route?: {
    readonly providerId: string;
    readonly modelId: string;
    readonly tools: readonly IToolSchema[];
  };
  /** The owner each frame's checkpoint carries, in frame order. Core records it and never reads it. */
  readonly owners: readonly IExecutionRoundCheckpoint['owner'][];
}

interface IWalkedManagedExecution {
  readonly read: IManagedExecutionRead;
  readonly frameIds: ReadonlySet<string>;
  readonly nativeCallIds: ReadonlySet<string>;
  readonly preceding: TManagedFrameRecord | undefined;
  /** The last frame's calls all have results and the conversation `nextMessages` carries them. */
  requireSettlement(nextMessages: readonly TUniversalMessage[]): void;
}

/**
 * Walk one execution's records: every record names the execution and sits under the frame that
 * precedes it, every frame is requested under one provider route and tool projection, the frames
 * and native calls are not reused, and each frame follows a fully settled predecessor.
 */
function walkManagedExecution(
  source: readonly TExecutionJournalRecord[],
  executionId: string,
): IWalkedManagedExecution {
  const seen = new Set<string>();
  const nativeCallIds = new Set<string>();
  const frameIds = new Set<string>();
  const frameOrder: string[] = [];
  const actionIds: string[] = [];
  const owners: IExecutionRoundCheckpoint['owner'][] = [];
  let preceding: TManagedFrameRecord | undefined;
  let first: TManagedFrameRecord | undefined;
  let segment: TExecutionJournalRecord[] = [];
  const requireSettlement = (nextMessages: readonly TUniversalMessage[]): void => {
    if (!preceding) return;
    const batch = recoverToolBatch(segment, executionId, preceding.callId);
    if (batch.response.toolCalls?.some((call) => !batch.actions.get(call.id)?.result))
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_REQUIRED',
        'Previous managed assistant frame has unsettled tool calls',
      );
    assertManagedFrameHistory(batch, nextMessages);
  };
  for (const saved of source) {
    if (saved.executionId !== executionId)
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_INVALID',
        'Managed execution records name another execution',
      );
    if (seen.has(saved.recordId)) continue;
    seen.add(saved.recordId);
    if (saved.kind === 'managed-frame') {
      recoverToolBatch([saved], executionId, saved.callId);
      requireSettlement(saved.checkpoint.messages);
      first ??= saved;
      if (saved.providerId !== first.providerId || saved.modelId !== first.modelId)
        throw new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_CONFLICT',
          'Managed assistant frames belong to different provider routes',
        );
      if (!isUniversalValueEqual(saved.tools, first.tools))
        throw new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_CONFLICT',
          'Managed tool projection changed between assistant frames',
        );
      if (frameIds.has(saved.response.id))
        throw new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_INVALID',
          'Managed assistant frame identity was reused',
        );
      frameIds.add(saved.response.id);
      frameOrder.push(saved.response.id);
      owners.push(saved.checkpoint.owner);
      for (const call of saved.response.toolCalls) {
        if (nativeCallIds.has(call.id))
          throw new ExecutionRecoveryError(
            'EXECUTION_RECOVERY_INVALID',
            'Managed native call identity was reused',
          );
        nativeCallIds.add(call.id);
      }
      preceding = saved;
      segment = [saved];
    } else {
      if (!preceding || !('parentCallId' in saved) || saved.parentCallId !== preceding.callId)
        throw new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_INVALID',
          'Managed assistant frame crossed another invocation',
        );
      if (saved.kind === 'tool-result') actionIds.push(saved.actionId);
      segment.push(saved);
    }
  }
  return {
    read: {
      frameIds: frameOrder,
      actionIds,
      ...(first === undefined
        ? {}
        : { route: { providerId: first.providerId, modelId: first.modelId, tools: first.tools } }),
      owners,
    },
    frameIds,
    nativeCallIds,
    preceding,
    requireSettlement,
  };
}

/**
 * What a managed turn's journal shows. With `settledBy`, the conversation up to but not including
 * the turn's reply, every call of the last frame must also have its result and the conversation must
 * carry them exactly. Which owner stamps and which route are acceptable is the caller's to judge from
 * what is returned.
 */
export function readManagedExecution(
  records: readonly TExecutionJournalRecord[],
  input: { readonly executionId: string; readonly settledBy?: readonly TUniversalMessage[] },
): IManagedExecutionRead {
  assertRawJournalPolicyRecords(records);
  const walked = walkManagedExecution(records, input.executionId);
  if (input.settledBy) walked.requireSettlement(input.settledBy);
  return structuredClone(walked.read);
}
