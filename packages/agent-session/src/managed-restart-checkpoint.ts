import {
  ExecutionRecoveryError,
  assertSettledManagedExecution,
  encodeJournalValue,
  sha256Hex,
} from '@robota-sdk/agent-core';
import type {
  IAssistantMessage,
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IManagedRunProvider,
  IRecoverableExecutionJournal,
  IToolSchema,
  IUserMessage,
  TExecutionJournalRecord,
} from '@robota-sdk/agent-core';
import type { ISessionConversationSnapshot } from '@robota-sdk/agent-interface/session';

import { unresolvedExecutionMessage } from './execution-journal-store.js';
import type {
  IManagedRestartCheckpoint,
  ISessionExecutionJournal,
} from './execution-journal-store.js';
import { decodeMessage } from './session-record-codec/message-decoders.js';
import type { TDecodeIssues } from './session-record-codec/decode-outcome.js';

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nativeId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/u.test(value);
}

function digest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
}

type TManagedCheckpointOutcome = IManagedRestartCheckpoint['outcome'];

const INTERRUPTION_PROOF_FIELDS = new Set([
  'nativePromptId',
  'nativeAssistantId',
  'hostMessageId',
  'promptDigest',
  'replyDigest',
]);

function position(
  value: unknown,
  outcome: TManagedCheckpointOutcome,
): value is IManagedRestartPosition {
  if (
    !object(value) ||
    !nativeId(value.nativeSessionId) ||
    !nativeId(value.nativeMessageId) ||
    (outcome === undefined
      ? value.nativeTranscriptDigest !== undefined && !digest(value.nativeTranscriptDigest)
      : !digest(value.nativeTranscriptDigest))
  )
    return false;

  if (outcome !== 'interrupted')
    return value.interruption === undefined && !Object.hasOwn(value, 'interruption');

  const proof = value.interruption;
  if (!Object.hasOwn(value, 'interruption') || !object(proof)) return false;
  const fields = Object.keys(proof);
  return (
    Object.keys(value).length === 4 &&
    fields.length === INTERRUPTION_PROOF_FIELDS.size &&
    fields.every((field) => INTERRUPTION_PROOF_FIELDS.has(field)) &&
    nativeId(proof.nativePromptId) &&
    nativeId(proof.nativeAssistantId) &&
    new Set([value.nativeMessageId, proof.nativePromptId, proof.nativeAssistantId]).size === 3 &&
    typeof proof.hostMessageId === 'string' &&
    proof.hostMessageId.length > 0 &&
    digest(proof.promptDigest) &&
    digest(proof.replyDigest)
  );
}

function idList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((id: unknown) => typeof id === 'string' && id.length > 0) &&
    new Set(value).size === value.length
  );
}

export function isManagedRestartCheckpoint(
  value: unknown,
  executionId: string,
  sessionId: string,
): value is IManagedRestartCheckpoint {
  if (!object(value) || !object(value.binding)) return false;
  const binding = value.binding;
  const outcome = value.outcome;
  if (outcome !== undefined && outcome !== 'settled-failure' && outcome !== 'interrupted')
    return false;
  return (
    value.version === 2 &&
    (outcome === undefined
      ? Object.keys(value).length === 11 && !Object.hasOwn(value, 'outcome')
      : Object.keys(value).length === 12) &&
    value.executionId === executionId &&
    typeof value.cwd === 'string' &&
    typeof value.provider === 'string' &&
    typeof value.providerVersion === 'string' &&
    typeof value.model === 'string' &&
    Object.keys(binding).length === 6 &&
    binding.version === 1 &&
    binding.sessionId === sessionId &&
    nativeId(binding.connectionId) &&
    typeof binding.revision === 'number' &&
    Number.isSafeInteger(binding.revision) &&
    binding.revision > 0 &&
    idList(binding.frameIds) &&
    idList(binding.actionFrontier) &&
    position(value.position, outcome) &&
    (outcome === 'interrupted' ||
      Object.keys(value.position).length ===
        (value.position.nativeTranscriptDigest === undefined ? 2 : 3)) &&
    digest(value.conversationDigest) &&
    digest(value.toolDigest) &&
    digest(value.journalDigest)
  );
}

function fingerprint(value: unknown): string {
  return sha256Hex(JSON.stringify(encodeJournalValue(value)));
}

/** Hash the saved representation, which must survive the session store's JSON round-trip. */
export function managedConversationDigest(
  snapshot: ISessionConversationSnapshot,
): string | undefined {
  if (snapshot.pendingExecution !== undefined) return undefined;
  const raw: unknown[] = JSON.parse(JSON.stringify(snapshot.messages));
  const issues: TDecodeIssues = [];
  const messages = raw.map((message, index) => decodeMessage(message, String(index), issues));
  if (issues.length > 0 || messages.some((message) => message === undefined)) return undefined;
  return fingerprint({ id: snapshot.id, cwd: snapshot.cwd, messages });
}

export interface IManagedRestartHost {
  readonly journal: ISessionExecutionJournal;
  readonly assertWriter: (sessionId: string) => void;
}

export function managedRestartSealReason(
  checkpoint: IManagedRestartCheckpoint,
): 'completed' | 'failed' {
  return checkpoint.outcome === undefined ? 'completed' : 'failed';
}

function finalManagedExecution(snapshot: ISessionConversationSnapshot) {
  const final = snapshot.messages.at(-1);
  const executionId = final?.metadata?.executionId;
  if (final?.role !== 'assistant' || typeof executionId !== 'string') return undefined;
  if (final.state === 'interrupted') {
    const user = snapshot.messages.at(-2);
    if (
      user?.role !== 'user' ||
      user.metadata?.executionId !== executionId ||
      final.metadata?.managedTurnOutcome !== undefined
    )
      return undefined;
    return { executionId, message: final, user, outcome: 'interrupted' as const };
  }

  const user = snapshot.messages.findLast((message) => message.role === 'user');
  if (final.state !== 'complete' || user?.metadata?.executionId !== executionId) return undefined;
  return {
    executionId,
    message: final,
    outcome:
      final.metadata?.managedTurnOutcome === 'settled-failure'
        ? ('settled-failure' as const)
        : undefined,
  };
}

function interruptionMatches(
  position: IManagedRestartPosition,
  user: IUserMessage,
  reply: IAssistantMessage,
): boolean {
  const proof = position.interruption;
  return (
    proof !== undefined &&
    user.state === 'complete' &&
    user.parts === undefined &&
    reply.parts === undefined &&
    reply.toolCalls === undefined &&
    typeof reply.content === 'string' &&
    reply.content.trim().length > 0 &&
    proof.hostMessageId === reply.id &&
    proof.promptDigest === sha256Hex(user.content) &&
    proof.replyDigest === sha256Hex(reply.content)
  );
}

function failureIsJournaled(
  records: readonly TExecutionJournalRecord[],
  executionId: string,
  messageId: string,
  provider: string,
  model: string,
): boolean {
  const [record] = records;
  const recordId = `${executionId}:managed-failure`;
  return (
    records.length === 1 &&
    record?.kind === 'managed-failure' &&
    Object.keys(record).length === 7 &&
    record.executionId === executionId &&
    record.recordId === recordId &&
    record.callId === recordId &&
    record.messageId === messageId &&
    record.providerId === provider &&
    record.modelId === model
  );
}

/** A verified restart position, or the short reason the saved one cannot be used. */
export type TManagedRestartLoad =
  | { readonly status: 'verified'; readonly checkpoint: IManagedRestartCheckpoint }
  | { readonly status: 'refused'; readonly reason: string };

function refused(reason: string): TManagedRestartLoad {
  return { status: 'refused', reason };
}

/** Select the checkpoint of the restored final assistant, verified against its sealed journal. */
export async function loadManagedRestartCheckpoint(input: {
  readonly host: IManagedRestartHost;
  readonly snapshot: ISessionConversationSnapshot;
  readonly provider: IManagedRunProvider;
  readonly model: string;
  readonly tools: readonly IToolSchema[];
}): Promise<TManagedRestartLoad> {
  const { host, snapshot, provider, model, tools } = input;
  const settled = finalManagedExecution(snapshot);
  if (!host.journal.managedRestart) return refused('this host keeps no restart positions');
  if (settled === undefined || snapshot.pendingExecution)
    return refused('its last turn did not end in a settled state');
  const { executionId, message, outcome } = settled;
  host.assertWriter(snapshot.id);
  const unresolved = await host.journal.unresolved();
  if (unresolved.length > 0)
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_REQUIRED',
      unresolvedExecutionMessage(unresolved),
    );
  const seal = host.journal.managedRestart.checkpointOf(executionId);
  const checkpoint = seal?.managedCheckpoint;
  if (!seal || checkpoint === undefined) return refused('no restart position was saved');
  if (!isManagedRestartCheckpoint(checkpoint, executionId, snapshot.id))
    return refused('the saved restart position is not valid');
  if (seal.reason !== managedRestartSealReason(checkpoint))
    return refused('its last turn was sealed with a different reason than its restart position');
  if (checkpoint.outcome !== outcome)
    return refused('the saved restart position does not match how its last turn ended');
  if (checkpoint.cwd !== snapshot.cwd) return refused('the working directory changed');
  if (checkpoint.provider !== provider.name)
    return refused('the native provider changed since the position was saved');
  if (checkpoint.providerVersion !== provider.version)
    return refused('the native provider version changed since the position was saved');
  if (checkpoint.model !== model) return refused('the model changed since the position was saved');
  if (message.metadata?.providerId !== provider.name || message.metadata?.modelId !== model)
    return refused('its last reply came from a different provider or model');
  if (checkpoint.conversationDigest !== managedConversationDigest(snapshot))
    return refused('the conversation changed since the position was saved');
  if (checkpoint.toolDigest !== fingerprint(tools))
    return refused('the tools changed since the position was saved');
  const records = await host.journal.read(executionId);
  host.assertWriter(snapshot.id);
  if (seal.records !== records.length || checkpoint.journalDigest !== fingerprint(records))
    return refused('the execution journal does not match the saved restart position');
  if (
    outcome === 'settled-failure' &&
    (checkpoint.position.nativeMessageId !== message.id ||
      !failureIsJournaled(records, executionId, message.id, provider.name, model))
  )
    return refused('the saved failure is not backed by its execution journal');
  if (
    settled.outcome === 'interrupted' &&
    (records.length !== 0 || !interruptionMatches(checkpoint.position, settled.user, message))
  )
    return refused('the saved interruption is not backed by matching evidence');
  return { status: 'verified', checkpoint: structuredClone(checkpoint) };
}

/** Retire the last saved position before later work can invalidate its prefix. */
export function revokeManagedRestartCheckpoint(
  host: IManagedRestartHost,
  sessionId: string,
  expectedExecutionId?: string,
): void {
  const revoked = host.journal.managedRestart?.revoke(
    () => host.assertWriter(sessionId),
    expectedExecutionId,
  );
  if (!revoked && expectedExecutionId !== undefined)
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_CONFLICT',
      'The managed restart position is no longer current',
    );
}

/** Bind a confirmed native position to the host's acknowledged conversation and tool settlements. */
export async function createManagedRestartCheckpoint(input: {
  readonly snapshot: ISessionConversationSnapshot;
  readonly provider: IManagedRunProvider;
  readonly model: string;
  readonly binding: IManagedConnectionBinding;
  readonly tools: readonly IToolSchema[];
  readonly readJournal: IRecoverableExecutionJournal['read'];
  readonly settledActions: readonly string[];
  readonly frameIds: readonly string[];
}): Promise<IManagedRestartCheckpoint | undefined> {
  const { snapshot, provider, model, binding, tools, readJournal, settledActions, frameIds } =
    input;
  const settled = finalManagedExecution(snapshot);
  if (
    binding.sessionId !== snapshot.id ||
    snapshot.pendingExecution !== undefined ||
    settled === undefined ||
    settled.message.metadata?.providerId !== provider.name ||
    settled.message.metadata.modelId !== model
  )
    return undefined;
  const { executionId, message, outcome } = settled;
  if (outcome === 'interrupted' && (settledActions.length !== 0 || frameIds.length !== 0))
    return undefined;
  const captured = provider.captureRestartPosition?.(structuredClone(binding));
  if (
    !position(captured, outcome) ||
    (outcome === 'settled-failure' && captured.nativeMessageId !== message.id) ||
    (settled.outcome === 'interrupted' && !interruptionMatches(captured, settled.user, message))
  )
    return undefined;
  const nativePosition: IManagedRestartPosition = {
    nativeSessionId: captured.nativeSessionId,
    nativeMessageId: captured.nativeMessageId,
    ...(captured.nativeTranscriptDigest === undefined
      ? {}
      : { nativeTranscriptDigest: captured.nativeTranscriptDigest }),
    ...(captured.interruption === undefined ? {} : { interruption: { ...captured.interruption } }),
  };
  const records = await readJournal(executionId);
  if (outcome === 'interrupted') {
    if (records.length !== 0) return undefined;
  } else if (outcome === 'settled-failure') {
    if (
      settledActions.length !== 0 ||
      frameIds.length !== 0 ||
      !failureIsJournaled(records, executionId, message.id, provider.name, model)
    )
      return undefined;
  } else {
    assertSettledManagedExecution(records, {
      executionId,
      sessionId: snapshot.id,
      cwd: snapshot.cwd,
      provider: provider.name,
      model,
      history: snapshot.messages,
      tools,
      settledActions,
      frameIds,
    });
  }
  const conversationDigest = managedConversationDigest(snapshot);
  if (conversationDigest === undefined) return undefined;
  return {
    version: 2,
    ...(outcome === undefined ? {} : { outcome }),
    executionId,
    cwd: snapshot.cwd,
    provider: provider.name,
    providerVersion: provider.version,
    model,
    binding,
    position: nativePosition,
    conversationDigest,
    toolDigest: fingerprint(tools),
    journalDigest: fingerprint(records),
  };
}
