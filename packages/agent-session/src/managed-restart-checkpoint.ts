import {
  ExecutionRecoveryError,
  assertSettledManagedExecution,
  encodeJournalValue,
  sha256Hex,
} from '@robota-sdk/agent-core';
import type {
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IManagedRunProvider,
  IRecoverableExecutionJournal,
  IToolSchema,
} from '@robota-sdk/agent-core';
import type { ISessionConversationSnapshot } from '@robota-sdk/agent-interface/session';

import { unresolvedExecutionMessage } from './execution-journal-store.js';
import type { ISessionExecutionJournal } from './execution-journal-store.js';
import { decodeMessage } from './session-record-codec/message-decoders.js';
import type { TDecodeIssues } from './session-record-codec/decode-outcome.js';

export interface IManagedRestartCheckpoint {
  readonly version: 1 | 2;
  readonly executionId: string;
  readonly cwd: string;
  readonly provider: string;
  readonly providerVersion: string;
  readonly model: string;
  readonly binding: IManagedConnectionBinding;
  readonly position: IManagedRestartPosition;
  readonly conversationDigest: string;
  readonly toolDigest: string;
  readonly journalDigest: string;
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nativeId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,96}$/u.test(value);
}

function position(value: unknown): value is IManagedRestartPosition {
  return (
    object(value) &&
    nativeId(value.nativeSessionId) &&
    nativeId(value.nativeMessageId) &&
    (value.nativeTranscriptDigest === undefined || digest(value.nativeTranscriptDigest))
  );
}

function digest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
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
  return (
    Object.keys(value).length === 11 &&
    (value.version === 1 || value.version === 2) &&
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
    position(value.position) &&
    Object.keys(value.position).length === (value.position.nativeTranscriptDigest === undefined ? 2 : 3) &&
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

function completedExecutionId(snapshot: ISessionConversationSnapshot): string | undefined {
  const final = snapshot.messages.at(-1);
  const user = snapshot.messages.findLast((message) => message.role === 'user');
  const executionId = final?.metadata?.executionId;
  return final?.role === 'assistant' &&
    final.state === 'complete' &&
    typeof executionId === 'string' &&
    user?.metadata?.executionId === executionId
    ? executionId
    : undefined;
}

/** Select the checkpoint of the restored final assistant, verified against its sealed journal. */
export async function loadManagedRestartCheckpoint(input: {
  readonly host: IManagedRestartHost;
  readonly snapshot: ISessionConversationSnapshot;
  readonly provider: IManagedRunProvider;
  readonly model: string;
  readonly tools: readonly IToolSchema[];
}): Promise<IManagedRestartCheckpoint | undefined> {
  const { host, snapshot, provider, model, tools } = input;
  const executionId = completedExecutionId(snapshot);
  if (!host.journal.managedRestart || executionId === undefined || snapshot.pendingExecution)
    return undefined;
  host.assertWriter(snapshot.id);
  const unresolved = await host.journal.unresolved();
  if (unresolved.length > 0)
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_REQUIRED',
      unresolvedExecutionMessage(unresolved),
    );
  const seal = host.journal.managedRestart.checkpointOf(executionId);
  const checkpoint = seal?.managedCheckpoint;
  if (
    seal?.reason !== 'completed' ||
    !isManagedRestartCheckpoint(checkpoint, executionId, snapshot.id) ||
    checkpoint.version !== 2 ||
    checkpoint.cwd !== snapshot.cwd ||
    checkpoint.provider !== provider.name ||
    checkpoint.providerVersion !== provider.version ||
    checkpoint.model !== model ||
    snapshot.messages.at(-1)?.metadata?.providerId !== provider.name ||
    snapshot.messages.at(-1)?.metadata?.modelId !== model ||
    checkpoint.conversationDigest !== managedConversationDigest(snapshot) ||
    checkpoint.toolDigest !== fingerprint(tools)
  )
    return undefined;
  const records = await host.journal.read(executionId);
  host.assertWriter(snapshot.id);
  if (seal.records !== records.length || checkpoint.journalDigest !== fingerprint(records))
    return undefined;
  return structuredClone(checkpoint);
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
  const final = snapshot.messages.at(-1);
  const executionId = completedExecutionId(snapshot);
  if (
    binding.sessionId !== snapshot.id ||
    snapshot.pendingExecution !== undefined ||
    executionId === undefined ||
    final?.metadata?.providerId !== provider.name ||
    final.metadata.modelId !== model
  )
    return undefined;
  const captured = provider.captureRestartPosition?.(structuredClone(binding));
  if (!position(captured)) return undefined;
  const records = await readJournal(executionId);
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
  const conversationDigest = managedConversationDigest(snapshot);
  if (conversationDigest === undefined) return undefined;
  return {
    version: 2,
    executionId,
    cwd: snapshot.cwd,
    provider: provider.name,
    providerVersion: provider.version,
    model,
    binding,
    position: {
      nativeSessionId: captured.nativeSessionId,
      nativeMessageId: captured.nativeMessageId,
      ...(captured.nativeTranscriptDigest === undefined
        ? {}
        : { nativeTranscriptDigest: captured.nativeTranscriptDigest }),
    },
    conversationDigest,
    toolDigest: fingerprint(tools),
    journalDigest: fingerprint(records),
  };
}
