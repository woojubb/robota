import {
  ExecutionRecoveryError,
  encodeJournalValue,
  isUniversalValueEqual,
  managedFailureRecord,
  readManagedExecution,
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
  TManagedTurnOutcome,
  TToolParameters,
} from '@robota-sdk/agent-core';
import type { ISessionConversationSnapshot } from '@robota-sdk/agent-interface/session';

import {
  ExecutionJournalStoreError,
  unresolvedExecutionMessage,
} from './execution-journal-store.js';
import type { ISessionJournalPort } from './execution-journal-store.js';
import type { TRestartRefusal } from './managed-continuation-ended.js';
import { restartSealReason } from './managed-restart-ledger.js';
import { decodeMessage } from './session-record-codec/message-decoders.js';
import { addIssue, atIndex, atKey } from './session-record-codec/decode-outcome.js';
import type { TDecodeIssues } from './session-record-codec/decode-outcome.js';
import {
  decodeDeclaredObject,
  decodeInteger,
  decodeLiteral,
  decodeOpenMap,
  decodeString,
  decodeUniversalValue,
} from './session-record-codec/scalars.js';
import { framesAreOwnedBySession } from './session-owner.js';

/** What a host seals with a restartable turn: the provider's position and what it was proved against. */
export interface IManagedRestartCheckpoint {
  readonly outcome: TManagedTurnOutcome['kind'];
  readonly executionId: string;
  readonly cwd: string;
  readonly provider: string;
  readonly providerVersion: string;
  readonly model: string;
  readonly binding: IManagedConnectionBinding;
  readonly position: IManagedRestartPosition;
  /** Digest of the stored position, so a state changed on disk is refused before the provider sees it. */
  readonly positionDigest: string;
  readonly conversationDigest: string;
  readonly toolDigest: string;
  readonly journalDigest: string;
}

/** A checkpoint the saved conversation and journal vouch for, or the reason none can be used. */
export type TRestartVerification =
  | { readonly ok: true; readonly checkpoint: IManagedRestartCheckpoint }
  | { readonly ok: false; readonly reason: TRestartRefusal };

const OUTCOMES: readonly TManagedTurnOutcome['kind'][] = ['completed', 'interrupted', 'rejected'];
const CHECKPOINT_KEYS = [
  'outcome',
  'executionId',
  'cwd',
  'provider',
  'providerVersion',
  'model',
  'binding',
  'position',
  'positionDigest',
  'conversationDigest',
  'toolDigest',
  'journalDigest',
];
const BINDING_KEYS = [
  'version',
  'sessionId',
  'connectionId',
  'revision',
  'actionFrontier',
  'frameIds',
];
const CONNECTION_ID = /^[a-zA-Z0-9_-]{1,96}$/u;
const DIGEST = /^[a-f0-9]{64}$/u;

function nonEmpty(value: unknown, path: string, issues: TDecodeIssues): string | undefined {
  const text = decodeString(value, path, issues);
  if (text === '') addIssue(issues, path, 'expected a non-empty string');
  return text === '' ? undefined : text;
}

function digestOf(value: unknown, path: string, issues: TDecodeIssues): string | undefined {
  const text = decodeString(value, path, issues);
  if (text !== undefined && !DIGEST.test(text))
    addIssue(issues, path, 'expected a lowercase hex SHA-256 digest');
  return text !== undefined && DIGEST.test(text) ? text : undefined;
}

function identities(value: unknown, path: string, issues: TDecodeIssues): string[] | undefined {
  if (!Array.isArray(value)) {
    addIssue(issues, path, 'expected an array');
    return undefined;
  }
  const decoded = value.map((id, index) => nonEmpty(id, atIndex(path, index), issues));
  if (new Set(value).size !== value.length) addIssue(issues, path, 'identities repeat');
  return decoded.every((id) => id !== undefined) ? (decoded as string[]) : undefined;
}

function decodeBinding(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
  sessionId: string,
): IManagedConnectionBinding | undefined {
  const raw = decodeDeclaredObject(value, path, issues, BINDING_KEYS);
  if (!raw) return undefined;
  if (raw.version !== 1) addIssue(issues, atKey(path, 'version'), 'expected 1');
  if (raw.sessionId !== sessionId)
    addIssue(issues, atKey(path, 'sessionId'), 'names another session');
  const connectionId = decodeString(raw.connectionId, atKey(path, 'connectionId'), issues);
  if (connectionId !== undefined && !CONNECTION_ID.test(connectionId))
    addIssue(issues, atKey(path, 'connectionId'), 'not a usable connection id');
  const revision = decodeInteger(raw.revision, atKey(path, 'revision'), issues);
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1))
    addIssue(issues, atKey(path, 'revision'), 'expected a positive integer');
  const actionFrontier = identities(raw.actionFrontier, atKey(path, 'actionFrontier'), issues);
  const frameIds = identities(raw.frameIds, atKey(path, 'frameIds'), issues);
  if (
    connectionId === undefined ||
    revision === undefined ||
    actionFrontier === undefined ||
    frameIds === undefined
  )
    return undefined;
  return { version: 1, sessionId, connectionId, revision, actionFrontier, frameIds };
}

function decodePosition(
  value: unknown,
  path: string,
  issues: TDecodeIssues,
): IManagedRestartPosition | undefined {
  const raw = decodeDeclaredObject(value, path, issues, ['claims', 'state']);
  if (!raw) return undefined;
  const claimsPath = atKey(path, 'claims');
  const after = (raw.claims as { after?: unknown } | null | undefined)?.after;
  const interrupted = after === 'interrupted';
  const claims = decodeDeclaredObject(
    raw.claims,
    claimsPath,
    issues,
    interrupted ? ['after', 'messageId', 'promptDigest', 'replyDigest'] : ['after', 'messageId'],
  );
  const statePath = atKey(path, 'state');
  const state = decodeDeclaredObject(raw.state, statePath, issues, ['kind', 'version', 'value']);
  if (!claims || !state) return undefined;
  const claimed = decodeLiteral(
    claims.after,
    ['completed', 'rejected', 'interrupted'] as const,
    atKey(claimsPath, 'after'),
    issues,
  );
  const messageId = nonEmpty(claims.messageId, atKey(claimsPath, 'messageId'), issues);
  const proof = interrupted
    ? {
        promptDigest: digestOf(claims.promptDigest, atKey(claimsPath, 'promptDigest'), issues),
        replyDigest: digestOf(claims.replyDigest, atKey(claimsPath, 'replyDigest'), issues),
      }
    : undefined;
  const kind = nonEmpty(state.kind, atKey(statePath, 'kind'), issues);
  const version = decodeInteger(state.version, atKey(statePath, 'version'), issues);
  const content = decodeOpenMap(
    state.value,
    atKey(statePath, 'value'),
    issues,
    decodeUniversalValue,
  ) as TToolParameters | undefined;
  if (
    claimed === undefined ||
    messageId === undefined ||
    kind === undefined ||
    version === undefined ||
    content === undefined ||
    (proof !== undefined && (proof.promptDigest === undefined || proof.replyDigest === undefined))
  )
    return undefined;
  return {
    claims:
      proof === undefined
        ? { after: claimed as 'completed' | 'rejected', messageId }
        : {
            after: 'interrupted',
            messageId,
            promptDigest: proof.promptDigest!,
            replyDigest: proof.replyDigest!,
          },
    state: { kind, version, value: content },
  };
}

/** Sorted-key JSON, so a digest does not depend on the order a file happened to list its keys in. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object' && value !== null)
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  return JSON.stringify(value);
}

/** The digest a checkpoint states for its position. */
export function managedPositionDigest(position: IManagedRestartPosition): string {
  return sha256Hex(canonicalJson(position));
}

/**
 * Read a checkpoint from a seal's evidence by its declared keys. Anything else, including a
 * checkpoint an earlier build wrote in another shape and a position whose digest no longer matches,
 * does not decode.
 */
export function decodeManagedRestartCheckpoint(
  evidence: unknown,
  expected: { readonly executionId: string; readonly sessionId: string },
): IManagedRestartCheckpoint | undefined {
  const issues: TDecodeIssues = [];
  const raw = decodeDeclaredObject(evidence, '', issues, CHECKPOINT_KEYS);
  if (!raw) return undefined;
  const outcome = decodeLiteral(raw.outcome, OUTCOMES, 'outcome', issues);
  const executionId = nonEmpty(raw.executionId, 'executionId', issues);
  if (executionId !== undefined && executionId !== expected.executionId)
    addIssue(issues, 'executionId', 'names another execution');
  const cwd = decodeString(raw.cwd, 'cwd', issues);
  const provider = decodeString(raw.provider, 'provider', issues);
  const providerVersion = decodeString(raw.providerVersion, 'providerVersion', issues);
  const model = decodeString(raw.model, 'model', issues);
  const binding = decodeBinding(raw.binding, 'binding', issues, expected.sessionId);
  const position = decodePosition(raw.position, 'position', issues);
  const stated = digestOf(raw.positionDigest, 'positionDigest', issues);
  if (position !== undefined && stated !== undefined && managedPositionDigest(position) !== stated)
    addIssue(issues, 'positionDigest', 'the position changed since it was sealed');
  const conversationDigest = digestOf(raw.conversationDigest, 'conversationDigest', issues);
  const toolDigest = digestOf(raw.toolDigest, 'toolDigest', issues);
  const journalDigest = digestOf(raw.journalDigest, 'journalDigest', issues);
  if (
    issues.length > 0 ||
    outcome === undefined ||
    executionId === undefined ||
    cwd === undefined ||
    provider === undefined ||
    providerVersion === undefined ||
    model === undefined ||
    binding === undefined ||
    position === undefined ||
    stated === undefined ||
    conversationDigest === undefined ||
    toolDigest === undefined ||
    journalDigest === undefined
  )
    return undefined;
  return {
    outcome,
    executionId,
    cwd,
    provider,
    providerVersion,
    model,
    binding,
    position,
    positionDigest: stated,
    conversationDigest,
    toolDigest,
    journalDigest,
  };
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

type TSettledExecution =
  | {
      readonly executionId: string;
      readonly message: IAssistantMessage;
      readonly outcome: 'completed' | 'rejected';
    }
  | {
      readonly executionId: string;
      readonly message: IAssistantMessage;
      readonly user: IUserMessage;
      readonly outcome: 'interrupted';
    };

function finalManagedExecution(
  snapshot: ISessionConversationSnapshot,
): TSettledExecution | undefined {
  const final = snapshot.messages.at(-1);
  const executionId = final?.metadata?.executionId;
  if (final?.role !== 'assistant' || typeof executionId !== 'string') return undefined;
  if (final.state === 'interrupted') {
    const user = snapshot.messages.at(-2);
    if (
      user?.role !== 'user' ||
      user.metadata?.executionId !== executionId ||
      final.metadata?.providerError === true
    )
      return undefined;
    return { executionId, message: final, user, outcome: 'interrupted' };
  }

  const user = snapshot.messages.findLast((message) => message.role === 'user');
  if (final.state !== 'complete' || user?.metadata?.executionId !== executionId) return undefined;
  return {
    executionId,
    message: final,
    outcome: final.metadata?.providerError === true ? 'rejected' : 'completed',
  };
}

/** What the host can check of a provider's claims against its own saved conversation. */
function claimsMatch(
  claims: IManagedRestartPosition['claims'],
  settled: TSettledExecution,
): boolean {
  if (claims.after !== settled.outcome || claims.messageId !== settled.message.id) return false;
  if (claims.after !== 'interrupted' || settled.outcome !== 'interrupted') return true;
  const { user, message: reply } = settled;
  return (
    user.state === 'complete' &&
    user.parts === undefined &&
    reply.parts === undefined &&
    reply.toolCalls === undefined &&
    typeof reply.content === 'string' &&
    reply.content.trim().length > 0 &&
    claims.promptDigest === sha256Hex(user.content) &&
    claims.replyDigest === sha256Hex(reply.content)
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
  return (
    records.length === 1 &&
    isUniversalValueEqual(
      record,
      managedFailureRecord({ executionId, providerId: provider, modelId: model, messageId }),
    )
  );
}

function conflict(): ExecutionRecoveryError {
  return new ExecutionRecoveryError(
    'EXECUTION_RECOVERY_CONFLICT',
    'Managed restart checkpoint does not match the settled execution',
  );
}

/**
 * Throws when the journal of a settled execution does not show what the checkpoint binds: for a
 * completed turn the frames and actions it settled, under this Session's stamp, route and tools; for
 * a rejection its one failure record; for an interruption no records.
 */
function assertJournalAgrees(
  records: readonly TExecutionJournalRecord[],
  settled: TSettledExecution,
  context: {
    readonly snapshot: ISessionConversationSnapshot;
    readonly provider: string;
    readonly model: string;
    readonly tools: readonly IToolSchema[];
    readonly binding: IManagedConnectionBinding;
    readonly settledActions?: readonly string[];
    readonly frameIds?: readonly string[];
  },
): void {
  const { executionId, message } = settled;
  const { snapshot, provider, model, tools, binding } = context;
  if (settled.outcome === 'interrupted') {
    if (records.length !== 0) throw conflict();
    return;
  }
  if (settled.outcome === 'rejected') {
    if (!failureIsJournaled(records, executionId, message.id, provider, model)) throw conflict();
    return;
  }
  const read = readManagedExecution(records, {
    executionId,
    settledBy: snapshot.messages.slice(0, -1),
  });
  const tail = (all: readonly string[], own: readonly string[]) =>
    own.length === 0 || isUniversalValueEqual(all.slice(-own.length), own);
  if (
    !framesAreOwnedBySession(read, { sessionId: snapshot.id, cwd: snapshot.cwd, executionId }) ||
    (read.route !== undefined &&
      (read.route.providerId !== provider ||
        read.route.modelId !== model ||
        !isUniversalValueEqual(read.route.tools, tools))) ||
    !tail(binding.frameIds, read.frameIds) ||
    !tail(binding.actionFrontier, read.actionIds) ||
    (context.settledActions !== undefined &&
      !isUniversalValueEqual(read.actionIds, context.settledActions)) ||
    (context.frameIds !== undefined && !isUniversalValueEqual(read.frameIds, context.frameIds))
  )
    throw conflict();
}

/**
 * Decide whether the seal of the saved conversation's last turn can restart the native
 * conversation: the position must be current, readable and unchanged, and the saved conversation,
 * tools, provider, model and journal must be those it was sealed against. The first thing that does
 * not match names the refusal. Throws only for what is not a refusal: an unresolved execution or a
 * writer claim that was lost.
 */
export async function verifyManagedRestart(input: {
  readonly port: ISessionJournalPort;
  readonly snapshot: ISessionConversationSnapshot;
  readonly provider: IManagedRunProvider;
  readonly model: string;
  readonly tools: readonly IToolSchema[];
}): Promise<TRestartVerification> {
  const { port, snapshot, provider, model, tools } = input;
  const refuse = (reason: TRestartRefusal): TRestartVerification => ({ ok: false, reason });
  const settled = finalManagedExecution(snapshot);
  if (settled === undefined || snapshot.pendingExecution) return refuse('no-position');
  const { executionId, message } = settled;
  port.assertWriter();
  const unresolved = await port.journal.unresolved();
  if (unresolved.length > 0)
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_REQUIRED',
      unresolvedExecutionMessage(unresolved),
    );
  let seal: Awaited<ReturnType<typeof port.journal.sealOf>>;
  try {
    if (port.journal.restartPosition.current() !== executionId) return refuse('no-position');
    seal = await port.journal.sealOf(executionId);
  } catch (error) {
    if (error instanceof ExecutionJournalStoreError && error.code === 'corrupt-record')
      return refuse('unreadable');
    throw error;
  }
  if (seal?.evidence === undefined) return refuse('no-position');
  const checkpoint = decodeManagedRestartCheckpoint(seal.evidence, {
    executionId,
    sessionId: snapshot.id,
  });
  if (checkpoint === undefined) return refuse('unreadable');
  if (seal.reason !== restartSealReason(checkpoint) || checkpoint.outcome !== settled.outcome)
    return refuse('outcome');
  if (!claimsMatch(checkpoint.position.claims, settled)) return refuse('claims');
  if (checkpoint.cwd !== snapshot.cwd) return refuse('workspace');
  if (checkpoint.provider !== provider.name || message.metadata?.providerId !== provider.name)
    return refuse('provider');
  if (checkpoint.providerVersion !== provider.version) return refuse('provider-version');
  if (checkpoint.model !== model || message.metadata?.modelId !== model) return refuse('model');
  if (checkpoint.conversationDigest !== managedConversationDigest(snapshot))
    return refuse('conversation');
  if (checkpoint.toolDigest !== fingerprint(tools)) return refuse('tools');
  const records = await port.journal.read(executionId);
  port.assertWriter();
  if (seal.records !== records.length || checkpoint.journalDigest !== fingerprint(records))
    return refuse('journal');
  try {
    assertJournalAgrees(records, settled, {
      snapshot,
      provider: provider.name,
      model,
      tools,
      binding: checkpoint.binding,
    });
  } catch (error) {
    if (error instanceof ExecutionRecoveryError) return refuse('journal');
    throw error;
  }
  return { ok: true, checkpoint: structuredClone(checkpoint) };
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
  const { executionId } = settled;
  if (settled.outcome !== 'completed' && (settledActions.length !== 0 || frameIds.length !== 0))
    return undefined;
  const captured =
    provider.continuation.mode === 'restartable'
      ? provider.continuation.position(structuredClone(binding))
      : undefined;
  if (captured === undefined) return undefined;
  // What the provider hands over is stored as JSON, so only a value that is the same after that
  // round trip is one the provider will get back.
  let position: IManagedRestartPosition | undefined;
  const issues: TDecodeIssues = [];
  try {
    position = decodePosition(JSON.parse(JSON.stringify(captured)), 'position', issues);
  } catch {
    position = undefined;
  }
  if (
    position === undefined ||
    issues.length > 0 ||
    !isUniversalValueEqual(position, captured) ||
    !claimsMatch(position.claims, settled)
  )
    return undefined;
  const records = await readJournal(executionId);
  try {
    assertJournalAgrees(records, settled, {
      snapshot,
      provider: provider.name,
      model,
      tools,
      binding,
      settledActions,
      frameIds,
    });
  } catch (error) {
    // A completed turn that its journal does not account for is reported; a failure or an
    // interruption with no matching record simply has no position to save.
    if (settled.outcome === 'completed' || !(error instanceof ExecutionRecoveryError)) throw error;
    return undefined;
  }
  const conversationDigest = managedConversationDigest(snapshot);
  if (conversationDigest === undefined) return undefined;
  return {
    outcome: settled.outcome,
    executionId,
    cwd: snapshot.cwd,
    provider: provider.name,
    providerVersion: provider.version,
    model,
    binding,
    position,
    positionDigest: managedPositionDigest(position),
    conversationDigest,
    toolDigest: fingerprint(tools),
    journalDigest: fingerprint(records),
  };
}
