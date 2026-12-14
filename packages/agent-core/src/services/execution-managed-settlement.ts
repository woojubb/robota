import { ManagedProtocolError } from '../interfaces/execution-capabilities';
import type { TManagedTurnOutcome } from '../interfaces/managed-provider';
import { isAbortFailure } from '../utils/abort-classification';
import { ExecutionRecoveryError } from '../utils/execution-recovery-error';
import { toProviderError } from '../utils/provider-failure';

type TRecord = Record<string, unknown>;

/**
 * The own enumerable data fields of a plain object, read from its property descriptors so no
 * accessor runs. Undefined when the value is not plain, holds a symbol key, an accessor, a
 * non-enumerable field or a key outside `allowed`.
 */
function ownData(value: unknown, allowed: readonly string[]): TRecord | undefined {
  try {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
    // A plain object of any realm: its prototype is a root object, or it has none.
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto !== null && Object.getPrototypeOf(proto) !== null) return undefined;
    const fields = Object.getOwnPropertyDescriptors(value);
    const data: TRecord = {};
    for (const key of Reflect.ownKeys(fields)) {
      if (typeof key !== 'string' || !allowed.includes(key)) return undefined;
      const field = fields[key];
      if (field === undefined || field.enumerable !== true || !('value' in field)) return undefined;
      if (field.value !== undefined) data[key] = field.value;
    }
    return data;
  } catch {
    // A provider object's inspection hooks can fail with arbitrary errors.
    return undefined;
  }
}

function messageText(value: unknown): { id: string; content: string } | undefined {
  const data = ownData(value, ['id', 'content']);
  return typeof data?.id === 'string' && data.id.length > 0 && typeof data.content === 'string'
    ? { id: data.id, content: data.content }
    : undefined;
}

const NATIVE_ID = /^[a-zA-Z0-9_-]{1,96}$/u;
const FAILURE_TYPE = /^[a-zA-Z0-9_.-]{1,64}$/u;
const MIN_STATUS = 100;
const MAX_STATUS = 599;

/**
 * What a provider's `run` resolved with, as plain data, or undefined when it is not an outcome. Only
 * own data fields are read; no accessor runs and no provider text is kept beyond identities.
 */
export function readManagedTurnOutcome(value: unknown): TManagedTurnOutcome | undefined {
  const data = ownData(value, ['kind', 'reply', 'partial', 'messageId', 'failure']);
  if (data === undefined) return undefined;
  const { reply, partial, messageId, failure } = data;
  const only = (...keys: string[]): boolean => Object.keys(data).every((key) => keys.includes(key));
  if (data.kind === 'completed' && only('kind', 'reply')) {
    const read = messageText(reply);
    return read && { kind: 'completed', reply: read };
  }
  if (data.kind === 'interrupted' && only('kind', 'partial')) {
    if (partial === undefined) return { kind: 'interrupted' };
    const read = messageText(partial);
    return read && { kind: 'interrupted', partial: read };
  }
  if (data.kind === 'rejected' && only('kind', 'messageId', 'failure')) {
    const facts = ownData(failure, ['status', 'type']);
    if (
      typeof messageId !== 'string' ||
      !NATIVE_ID.test(messageId) ||
      facts === undefined ||
      (facts.status !== undefined &&
        !(
          Number.isInteger(facts.status) &&
          (facts.status as number) >= MIN_STATUS &&
          (facts.status as number) <= MAX_STATUS
        )) ||
      (facts.type !== undefined &&
        !(typeof facts.type === 'string' && FAILURE_TYPE.test(facts.type)))
    )
      return undefined;
    return {
      kind: 'rejected',
      messageId,
      failure: {
        ...(facts.status === undefined ? {} : { status: facts.status as number }),
        ...(facts.type === undefined ? {} : { type: facts.type as string }),
      },
    };
  }
  return undefined;
}

/** What the host saw of one managed turn, gathered once its provider run and its port closed. */
export interface IManagedTurnFacts {
  provider: string;
  /** Resolved: `outcome` is undefined when the value is not an outcome. Rejected: the thrown value. */
  ran: { threw: true; error: unknown } | { threw: false; outcome: TManagedTurnOutcome | undefined };
  /** A journal write the turn depended on failed. */
  persistenceFailure?: { error: unknown };
  /** The first failure the host latched on the port. */
  hostFailure?: { error: unknown };
  closeFailure?: { error: unknown };
  /** The caller's signal aborted, with its reason. */
  cancel?: { reason: unknown };
  /** Any frame was handed to the host, whether or not it was admitted. */
  frameSubmitted: boolean;
  journalEmpty: boolean;
  /** The outcome's message identity already names a committed message or journaled frame. */
  identityUsed: boolean;
  /** Why the turn no longer holds its Session claim, when it does not. */
  inactive?: { error: unknown };
}

export type TManagedTurnVerdict =
  | { kind: 'completed'; reply: { id: string; content: string } }
  | { kind: 'interrupted'; partial?: { id: string; content: string } }
  | {
      kind: 'rejected';
      messageId: string;
      /** The sentence the history keeps: the host's own words, none of the vendor's. */
      sentence: string;
      error: Error;
    }
  | { kind: 'failed'; error: unknown };

const TURN_OPERATION = 'Managed turn';

const conflict = (message: string): ExecutionRecoveryError =>
  new ExecutionRecoveryError('EXECUTION_RECOVERY_CONFLICT', message);

function rejection(
  provider: string,
  failure: { status?: number; type?: string },
): { sentence: string; error: Error } {
  const sentence = `The model service rejected the request${
    failure.status === undefined ? '' : ` (HTTP ${failure.status})`
  }.`;
  return {
    sentence,
    error: toProviderError(Object.assign(new Error(sentence), failure), provider, TURN_OPERATION),
  };
}

/**
 * The one decision of how a managed turn ended. The order of the statements is the precedence: a
 * failed journal write, a failure the host latched, a failure closing the port, and last the
 * provider's own outcome, accepted only as far as what the host saw allows. A caller's cancel is
 * never a failure of the host's.
 */
export function settleManagedTurn(facts: IManagedTurnFacts): TManagedTurnVerdict {
  const failed = (error: unknown): TManagedTurnVerdict => ({ kind: 'failed', error });
  const cancelled = (error: unknown): boolean =>
    facts.cancel !== undefined && (error === facts.cancel.reason || isAbortFailure(error));
  const { provider, ran } = facts;

  if (facts.persistenceFailure) return failed(facts.persistenceFailure.error);
  if (facts.hostFailure && !cancelled(facts.hostFailure.error))
    return failed(facts.hostFailure.error);
  if (facts.closeFailure && !cancelled(facts.closeFailure.error))
    return failed(facts.closeFailure.error);

  if (ran.threw) return failed(toProviderError(ran.error, provider, TURN_OPERATION));
  const outcome = ran.outcome;
  if (outcome === undefined)
    return failed(new ManagedProtocolError(provider, 'resolved with a value that is no outcome'));

  if (outcome.kind === 'interrupted') {
    if (facts.cancel === undefined)
      return failed(
        new ManagedProtocolError(provider, 'reported an interruption nobody asked for'),
      );
    const partial = outcome.partial?.content.trim() ? outcome.partial : undefined;
    if (partial !== undefined && facts.identityUsed)
      return failed(conflict('Managed interrupted reply reused a committed message identity'));
    return { kind: 'interrupted', ...(partial === undefined ? {} : { partial }) };
  }

  if (facts.inactive) return failed(facts.inactive.error);
  if (outcome.kind === 'rejected') {
    if (facts.frameSubmitted)
      return failed(new ManagedProtocolError(provider, 'rejected the turn after a frame'));
    if (!facts.journalEmpty || facts.identityUsed)
      return failed(
        new ExecutionRecoveryError(
          'EXECUTION_RECOVERY_REQUIRED',
          'Managed rejection conflicts with the turn journal or history',
        ),
      );
    return {
      kind: 'rejected',
      messageId: outcome.messageId,
      ...rejection(provider, outcome.failure),
    };
  }
  if (outcome.reply.content.trim().length === 0)
    return failed(new ManagedProtocolError(provider, 'completed without a reply'));
  if (facts.identityUsed)
    return failed(conflict('Managed final frame reused a committed message identity'));
  return { kind: 'completed', reply: outcome.reply };
}
