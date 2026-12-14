import type {
  IExecutionJournal,
  IRecoverableExecutionJournal,
  IExecutionRoundCheckpoint,
  IModelJournalContext,
  TExecutionJournalRecord,
  TJournalModelOptions,
} from '../interfaces/execution-journal';
import type { TUniversalMessage } from '../interfaces/messages';
import type { TManagedToolBatch } from '../interfaces/managed-provider';
import type { IToolSchema } from '../interfaces/tool-schema';
import type { IChatOptions } from '../interfaces/provider';
import { ExecutionJournalError } from '../utils/execution-journal-error';
import { ExecutionRefusedError } from '../utils/execution-refused-error';
import { ExecutionRecoveryError } from '../utils/execution-recovery-error';
import { isUniversalValueEqual } from '../utils/universal-value-equal';
import { assertRawJournalPolicyRecords } from './execution-batch-policy';
import { recoverToolBatch } from './execution-recovery-state';
import { assertManagedFrameHistory } from './execution-recovery-history';
import {
  captureProviderCallSettlement,
  type IProviderCallSettlement,
} from './provider-call-usage';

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
  const seen = new Set<string>();
  const nativeCallIds = new Set<string>();
  const frameIds = new Set<string>();
  let preceding: Extract<TExecutionJournalRecord, { kind: 'managed-frame' }> | undefined;
  let segment: TExecutionJournalRecord[] = [];
  const requireSettlement = (nextMessages: readonly TUniversalMessage[]): void => {
    if (!preceding) return;
    const batch = recoverToolBatch(segment, identity.executionId, preceding.callId);
    if (batch.response.toolCalls?.some((call) => !batch.actions.get(call.id)?.result))
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_REQUIRED',
        'Previous managed assistant frame has unsettled tool calls',
      );
    assertManagedFrameHistory(batch, nextMessages);
  };
  for (const saved of source) {
    if (seen.has(saved.recordId)) continue;
    seen.add(saved.recordId);
    if (saved.kind === 'managed-frame') {
      recoverToolBatch([saved], identity.executionId, saved.callId);
      requireSettlement(saved.checkpoint.messages);
      if (saved.providerId !== record.providerId || saved.modelId !== record.modelId)
        throw new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_CONFLICT',
          'Managed assistant frames belong to different provider routes',
        );
      if (!isUniversalValueEqual(saved.tools, record.tools))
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
      segment.push(saved);
    }
  }
  if (preceding?.callId !== record.callId) {
    requireSettlement(record.checkpoint.messages);
    if (frameIds.has(record.response.id))
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_CONFLICT',
        'Managed assistant frame identity was reused',
      );
    if (record.response.toolCalls.some((call) => nativeCallIds.has(call.id)))
      throw new ExecutionRecoveryError(
        'EXECUTION_RECOVERY_CONFLICT',
        'Managed native call identity was reused',
      );
  }
  await appendExecutionRecord(journal, record);
  return structuredClone(record.response);
}

/** Verify a managed turn's acknowledged actions against the saved final conversation. */
export function assertSettledManagedExecution(
  records: readonly TExecutionJournalRecord[],
  input: {
    executionId: string;
    sessionId: string;
    cwd: string;
    provider: string;
    model: string;
    history: readonly TUniversalMessage[];
    tools: readonly IToolSchema[];
    settledActions: readonly string[];
    frameIds: readonly string[];
  },
): void {
  assertRawJournalPolicyRecords(records);
  let segment: TExecutionJournalRecord[] = [];
  const actions: string[] = [];
  const frames: string[] = [];
  const conflict = () =>
    new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_CONFLICT',
      'Managed restart checkpoint does not match the settled execution',
    );
  const checkSettlement = (history: readonly TUniversalMessage[]): void => {
    const first = segment[0];
    if (first?.kind !== 'managed-frame') return;
    const batch = recoverToolBatch(segment, input.executionId, first.callId);
    if (first.response.toolCalls.some((call) => !batch.actions.get(call.id)?.result))
      throw conflict();
    assertManagedFrameHistory(batch, history);
  };
  for (const record of records) {
    if (record.executionId !== input.executionId) throw conflict();
    if (record.kind === 'managed-frame') {
      checkSettlement(record.checkpoint.messages);
      const owner = record.checkpoint.owner;
      if (
        owner?.kind !== 'agent-session' ||
        owner.version !== 1 ||
        owner.state.sessionId !== input.sessionId ||
        owner.state.cwd !== input.cwd ||
        owner.state.executionId !== input.executionId ||
        record.providerId !== input.provider ||
        record.modelId !== input.model ||
        !isUniversalValueEqual(record.tools, input.tools)
      )
        throw conflict();
      frames.push(record.response.id);
      segment = [record];
    } else {
      const first = segment[0];
      if (
        first?.kind !== 'managed-frame' ||
        !('parentCallId' in record) ||
        record.parentCallId !== first.callId
      )
        throw conflict();
      if (record.kind === 'tool-result') actions.push(record.actionId);
      segment.push(record);
    }
  }
  checkSettlement(input.history.slice(0, -1));
  if (
    !isUniversalValueEqual(actions, input.settledActions) ||
    !isUniversalValueEqual(frames, input.frameIds)
  )
    throw conflict();
}

/** Deliberately projects data fields so local callbacks and transport secrets cannot enter the journal. */
function modelOptions(options: IChatOptions): TJournalModelOptions {
  return {
    ...(options.model !== undefined && { model: options.model }),
    ...(options.tools !== undefined && { tools: options.tools }),
    ...(options.maxTokens !== undefined && { maxTokens: options.maxTokens }),
    ...(options.temperature !== undefined && { temperature: options.temperature }),
    ...(options.effort !== undefined && { effort: options.effort }),
    ...(options.toolChoice !== undefined && { toolChoice: options.toolChoice }),
    ...(options.nativeWebTools !== undefined && { nativeWebTools: options.nativeWebTools }),
    ...(options.responseFormat !== undefined && { responseFormat: options.responseFormat }),
  };
}

export async function callJournaledProvider(
  chat: (messages: TUniversalMessage[], options: IChatOptions) => Promise<TUniversalMessage>,
  messages: TUniversalMessage[],
  options: IChatOptions,
  context?: IModelJournalContext,
  onSettled?: (settlement: IProviderCallSettlement) => void,
): Promise<TUniversalMessage> {
  const settle = (response: TUniversalMessage): TUniversalMessage => {
    // The adapter settled before the journal and caller guards determine the turn's outcome.
    onSettled?.(captureProviderCallSettlement(response));
    return response;
  };
  if (!context) return chat(messages, options).then(settle);
  const { journal, executionId, callId } = context;
  await appendExecutionRecord(journal, {
    kind: 'model-request',
    recordId: `${callId}:request`,
    executionId,
    callId,
    ...context.route(),
    messages,
    options: modelOptions(options),
    ...(context.checkpoint && { checkpoint: context.checkpoint }),
  });
  options.signal?.throwIfAborted();
  let response: TUniversalMessage;
  try {
    response = await chat(messages, options);
  } catch (error) {
    await appendExecutionRecord(journal, {
      kind: 'model-failure',
      recordId: `${callId}:failure`,
      executionId,
      callId,
      ...context.route(),
      error: {
        name: error instanceof Error ? error.name : 'Error',
        message: error instanceof Error ? error.message : String(error),
      },
    });
    throw error;
  }
  settle(response);
  // This records a settled response even if cancellation arrived while the provider was running.
  await appendExecutionRecord(journal, {
    kind: 'model-response',
    recordId: `${callId}:response`,
    executionId,
    callId,
    ...context.route(),
    response,
  });
  return response;
}
