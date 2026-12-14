import { ExecutionRecoveryError, assertManagedOptions } from '@robota-sdk/agent-core';

import type { ISessionRunOptions } from './session-types.js';
import type {
  IManagedRunOptions,
  IRecoverableExecutionJournal,
  IRunOptions,
  TExecutionProvider,
  TManagedOptionRule,
} from '@robota-sdk/agent-core';

/**
 * What a turn's own options need from the provider, by the option's name. Every key of the
 * session's run options appears, so a key added without a rule is a type error. The Session refuses
 * here, naming the option the caller set, before the core's own table could name a derived one.
 */
export const SESSION_RUN_OPTIONS = {
  executionJournal: 'honoured',
  signal: 'honoured',
  driverId: 'honoured',
  turnSource: 'honoured',
  // The per-turn memory context and any other transient system block ride the model request.
  ephemeralSystemContext: { needs: 'requestOptions' },
  toolChoice: { needs: 'requestOptions', neutral: (value) => value === 'auto' },
  // A peer turn withholds the provider's hosted tools, which only a shaped request can do.
  peerTurn: { needs: 'requestOptions', neutral: (value) => value === false },
  traceContext: { needs: 'requestOptions' },
} satisfies Record<keyof ISessionRunOptions, TManagedOptionRule>;

/** Refuse a per-turn option the session's provider cannot honour, before anything runs. */
export function assertSessionRunOptions(
  provider: TExecutionProvider,
  options: ISessionRunOptions | undefined,
): void {
  if (options !== undefined) assertManagedOptions(provider, SESSION_RUN_OPTIONS, options);
}

/** The subset actually present, ready to spread into the agent-core run options. */
export function perTurnRunOptions(
  options?: ISessionRunOptions,
): Pick<
  IRunOptions,
  | 'ephemeralSystemContext'
  | 'driverId'
  | 'turnSource'
  | 'toolChoice'
  | 'traceContext'
  | 'withholdHostedTools'
  | 'executionJournal'
> {
  return {
    ...(options?.executionJournal !== undefined && { executionJournal: options.executionJournal }),
    ...(options?.ephemeralSystemContext !== undefined && {
      ephemeralSystemContext: options.ephemeralSystemContext,
    }),
    ...(options?.driverId !== undefined && { driverId: options.driverId }),
    ...(options?.turnSource !== undefined && { turnSource: options.turnSource }),
    ...(options?.toolChoice !== undefined && { toolChoice: options.toolChoice }),
    ...(options?.traceContext !== undefined && { traceContext: options.traceContext }),
    // What a message-triggered turn does is decided by the ordinary permissions, and a provider's
    // hosted tools run at the vendor without reaching them — so such a turn has none.
    ...(options?.peerTurn === true && { withholdHostedTools: true }),
  };
}

/**
 * The options one managed turn honours, mapped from the session's own through its table: only the
 * entries the table marks honoured cross, and the rest were refused by name before this point.
 */
export function managedRunOptions(
  options: ISessionRunOptions | undefined,
  turn: Pick<IManagedRunOptions, 'signal' | 'sessionId' | 'onThinkingDelta' | 'onExecutionEvent'>,
): IManagedRunOptions {
  const journal = options?.executionJournal;
  if (!journal || !('read' in journal) || typeof journal.read !== 'function')
    throw new ExecutionRecoveryError(
      'EXECUTION_RECOVERY_REQUIRED',
      'Managed execution requires a readable host journal',
    );
  return {
    ...turn,
    executionJournal: journal as IRecoverableExecutionJournal,
    ...(options.driverId !== undefined && { driverId: options.driverId }),
    ...(options.turnSource !== undefined && { turnSource: options.turnSource }),
  };
}
