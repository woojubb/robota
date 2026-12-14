import {
  ExecutionCapabilityError,
  ManagedProtocolError,
  ManagedTurnRefusedError,
} from '../interfaces/execution-capabilities';
import { ExecutionJournalError } from './execution-journal-error';
import { ExecutionRefusedError } from './execution-refused-error';
import { ExecutionRecoveryError } from './execution-recovery-error';
import { ExecutionSuspendedError } from './execution-suspended-error';

/** An error that ends a run and never becomes a tool failure the model can read. */
export type TExecutionControlError =
  | ExecutionJournalError
  | ExecutionRefusedError
  | ExecutionRecoveryError
  | ManagedProtocolError
  | ManagedTurnRefusedError
  | ExecutionCapabilityError
  | ExecutionSuspendedError;

export function isExecutionControlError(error: unknown): error is TExecutionControlError {
  return (
    error instanceof ExecutionJournalError ||
    error instanceof ExecutionRefusedError ||
    error instanceof ExecutionRecoveryError ||
    error instanceof ManagedProtocolError ||
    error instanceof ManagedTurnRefusedError ||
    error instanceof ExecutionCapabilityError ||
    error instanceof ExecutionSuspendedError
  );
}

/**
 * Persistence/unknown-effect failures outrank a host refusal, then a recovery requirement, then a
 * provider's protocol violation, then a managed turn the provider refused, then a refused
 * capability, which outranks waiting; all settled waits remain observable.
 */
export function prioritizeExecutionError(first: unknown, next: unknown): unknown {
  if (first instanceof ExecutionJournalError) return first;
  if (next instanceof ExecutionJournalError) return next;
  if (first instanceof ExecutionRefusedError) return first;
  if (next instanceof ExecutionRefusedError) return next;
  if (first instanceof ExecutionRecoveryError) return first;
  if (next instanceof ExecutionRecoveryError) return next;
  if (first instanceof ManagedProtocolError) return first;
  if (next instanceof ManagedProtocolError) return next;
  if (first instanceof ManagedTurnRefusedError) return first;
  if (next instanceof ManagedTurnRefusedError) return next;
  if (first instanceof ExecutionCapabilityError) return first;
  if (next instanceof ExecutionCapabilityError) return next;
  if (first instanceof ExecutionSuspendedError && next instanceof ExecutionSuspendedError) {
    const requests = new Map(
      [...first.requests, ...next.requests].map((request) => [request.requestId, request]),
    );
    return new ExecutionSuspendedError([...requests.values()]);
  }
  if (first instanceof ExecutionSuspendedError) return first;
  return next;
}
