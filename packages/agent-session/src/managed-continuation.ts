import {
  ExecutionRecoveryError,
  advanceManagedBinding,
  isUniversalValueEqual,
  randomId,
} from '@robota-sdk/agent-core';
import type {
  IManagedConnectionBinding,
  IManagedRestartPosition,
  IManagedRunProvider,
  IManagedTurnSettlement,
  IToolSchema,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

import type { ISessionJournalPort } from './execution-journal-store.js';
import { ManagedContinuationEndedError } from './managed-continuation-ended.js';
import { retireRestartPosition } from './managed-restart-ledger.js';
import { SessionBusyError } from './turn-claim.js';
import type { TContinuationEnded, TRestartRefusal } from './managed-continuation-ended.js';
import type { TRestartVerification } from './managed-restart-checkpoint.js';

interface ILiveContinuation {
  provider: IManagedRunProvider;
  model: string;
  history: TUniversalMessage[];
  tools: IToolSchema[];
  binding: IManagedConnectionBinding;
}

/** A verified restart position held until a native input consumes it, with what it was verified against. */
interface IHeldRestart {
  provider: IManagedRunProvider;
  model: string;
  history: TUniversalMessage[];
  tools: IToolSchema[];
  binding: IManagedConnectionBinding;
  position: IManagedRestartPosition;
}

/** What a managed turn was admitted against; used to fence the provider input and the commit. */
export interface IManagedTurnFence {
  provider: IManagedRunProvider;
  binding: IManagedConnectionBinding;
  restartPosition?: IManagedRestartPosition;
  /** The execution a freshly verified position came from, which `begin` retires with the prefix it names. */
  restartExecutionId?: string;
  history: TUniversalMessage[];
  tools: IToolSchema[];
  model: string;
  epoch: number;
}

const TOOL_CHANGE_REFUSED =
  'A live managed conversation keeps its original tools. Continue here with those tools or start a new conversation to use the new tools.';

function refuse(message: string): ExecutionRecoveryError {
  return new ExecutionRecoveryError('EXECUTION_RECOVERY_REQUIRED', message);
}

/** A native connection the continuation holds provider state for: live between turns, in use during one. */
interface IOpenConnection {
  provider: IManagedRunProvider;
  connectionId: string;
}

/**
 * Host-owned, in-memory record of the one live native connection a Session may continue.
 * A reconstructed Session can present a separately verified position only at its first admission.
 */
export class ManagedContinuation {
  private live: ILiveContinuation | undefined;
  private inUse: IOpenConnection | undefined;
  private ended: TContinuationEnded | undefined;
  private epoch = 0;
  private projectingTools = false;
  private restoredPrefix = false;
  private held: IHeldRestart | undefined;

  /**
   * `port` is the conversation's durable journal: the saved restart position lives there, so the
   * changes that outdate it retire it. `isRunning` tells whether a turn holds the Session, which a
   * change from outside a turn must never overlap.
   */
  constructor(
    private readonly port: ISessionJournalPort | undefined,
    private readonly isRunning: () => boolean,
  ) {}

  /** Retire the saved position before work outside a turn changes the prefix it names. */
  private retireStoredPosition(): void {
    const { port } = this;
    if (port === undefined) return;
    retireRestartPosition({
      journal: port.journal,
      assertWriter: () => {
        if (this.isRunning())
          throw new SessionBusyError('Cannot invalidate a managed restart position during a turn');
        port.assertWriter();
      },
    });
  }

  /** Keep the tools fixed from live-turn admission until the Session releases the turn. */
  claimToolProjection(): () => void {
    this.projectingTools = true;
    return () => {
      this.projectingTools = false;
    };
  }

  assertToolChangeAllowed(): void {
    if (this.projectingTools || this.live !== undefined) throw refuse(TOOL_CHANGE_REFUSED);
  }

  /** Tell the provider once that the connection the continuation holds is over, and forget it. */
  private releaseOpen(): void {
    const open =
      this.inUse ??
      (this.live === undefined
        ? undefined
        : { provider: this.live.provider, connectionId: this.live.binding.connectionId });
    this.inUse = undefined;
    this.forget();
    if (open === undefined || open.provider.continuation.mode === 'fresh') return;
    try {
      open.provider.continuation.release(open.connectionId);
    } catch {
      // allow-fallback: the continuation is over whether or not the provider's cleanup succeeded, and
      // a clear, a rewind or a shutdown must not fail on it.
    }
  }

  private forget(): void {
    this.live = undefined;
    this.held = undefined;
    this.restoredPrefix = false;
    this.epoch += 1;
  }

  /**
   * Forget what this process held with no connection to release: a conversation installed from a
   * save. Memory only, because the saved position is what that conversation restarts from.
   */
  reset(): void {
    this.forget();
    this.ended = undefined;
  }

  /** The conversation was emptied: the saved position goes first, then its connection, and a new one may start. */
  clear(): void {
    this.retireStoredPosition();
    this.releaseOpen();
    this.ended = undefined;
  }

  /**
   * End continuation because history, provider, model or code state moved outside a turn: the saved
   * position is retired under the writer assertion, then memory and the provider's connection.
   */
  invalidate(ended: TContinuationEnded): void {
    this.retireStoredPosition();
    this.releaseOpen();
    this.ended = ended;
  }

  /** The session ends: release whatever connection it still holds. */
  release(): void {
    this.releaseOpen();
  }

  /**
   * The live connection's native process is gone before any input of the turn reached it. The saved
   * prefix is what a restart may attach to, so the next admission takes that path or is refused.
   */
  endConnection(): void {
    this.releaseOpen();
    this.ended = 'provider-state-gone';
    this.restoredPrefix = true;
  }

  /** A turn that began and was never attested ends continuation; its connection is released once. */
  endUnattested(): void {
    if (this.inUse === undefined) return;
    this.releaseOpen();
    this.ended = 'turn-unattested';
  }

  /** Whether a verified restart position is waiting for a native input to consume it. */
  hasHeldRestart(): boolean {
    return this.held !== undefined;
  }

  markRestored(): void {
    this.restoredPrefix = true;
  }

  hasRestoredPrefix(): boolean {
    return this.restoredPrefix;
  }

  /** Decide whether a turn may start, and bind it to the committed host prefix. */
  admit(input: {
    sessionId: string;
    provider: IManagedRunProvider;
    model: string;
    history: TUniversalMessage[];
    tools: IToolSchema[];
    hasStore: boolean;
    restart?: TRestartVerification;
  }): IManagedTurnFence {
    const { provider, model, history, tools } = input;
    const liveProvider = provider.continuation.mode !== 'fresh';
    if (liveProvider && !input.hasStore)
      throw refuse('Managed live continuation requires a committed conversation store');
    const fresh: IManagedConnectionBinding = {
      version: 1,
      sessionId: input.sessionId,
      connectionId: randomId(),
      revision: 0,
      actionFrontier: [],
      frameIds: [],
    };
    const fence = (binding: IManagedConnectionBinding): IManagedTurnFence => ({
      provider,
      binding,
      history,
      tools,
      model,
      epoch: this.epoch,
    });
    if (!history.some((entry) => entry.role !== 'system')) {
      this.releaseOpen();
      this.ended = undefined;
      return fence(fresh);
    }
    if (!liveProvider) throw refuse('Managed provider cannot continue an existing conversation');
    const prior = this.live;
    if (!prior) {
      if (this.restoredPrefix && provider.continuation.mode === 'restartable')
        return this.admitRestart(fence, provider, model, history, tools, input.restart);
      throw new ManagedContinuationEndedError(this.ended ?? 'provider-state-gone');
    }
    if (prior.provider !== provider)
      throw refuse('Managed continuation belongs to a different provider');
    if (prior.model !== model) throw refuse('Managed continuation belongs to a different model');
    if (!isUniversalValueEqual(prior.history, history))
      throw new ManagedContinuationEndedError('history-changed');
    if (!isUniversalValueEqual(prior.tools, tools))
      throw new ManagedContinuationEndedError('tools-changed');
    return fence(prior.binding);
  }

  /** Use the held restart position, or hold the one just verified; a held one is rechecked. */
  private admitRestart(
    fence: (binding: IManagedConnectionBinding) => IManagedTurnFence,
    provider: IManagedRunProvider,
    model: string,
    history: TUniversalMessage[],
    tools: IToolSchema[],
    restart: TRestartVerification | undefined,
  ): IManagedTurnFence {
    const held = this.held;
    if (held) {
      const changed: TRestartRefusal | undefined =
        held.provider !== provider
          ? 'provider'
          : held.model !== model
            ? 'model'
            : !isUniversalValueEqual(held.tools, tools)
              ? 'tools'
              : !isUniversalValueEqual(held.history, history)
                ? 'conversation'
                : undefined;
      if (changed !== undefined) {
        this.held = undefined;
        throw new ManagedContinuationEndedError('restart-unavailable', changed);
      }
      return { ...fence(structuredClone(held.binding)), restartPosition: held.position };
    }
    if (restart?.ok) {
      const { binding, position, executionId } = restart.checkpoint;
      this.held = {
        provider,
        model,
        history: structuredClone(history),
        tools: structuredClone(tools),
        binding: structuredClone(binding),
        position: structuredClone(position),
      };
      return { ...fence(binding), restartPosition: position, restartExecutionId: executionId };
    }
    throw new ManagedContinuationEndedError('restart-unavailable', restart?.reason);
  }

  isCurrent(binding: IManagedConnectionBinding): boolean {
    return isUniversalValueEqual(this.live?.binding, binding);
  }

  /**
   * A live connection stays unusable until its turn commits; a failed turn leaves it so. Called in
   * the step that commits the turn's user message, so a turn refused before it changes nothing.
   */
  begin(fence: IManagedTurnFence): void {
    const { provider } = fence;
    if (fence.epoch !== this.epoch) throw new ManagedContinuationEndedError('history-changed');
    // The saved position goes with the prefix it names, durable before the user message commits.
    if (this.port !== undefined) retireRestartPosition(this.port, fence.restartExecutionId);
    if (provider.continuation.mode === 'fresh') return;
    this.live = undefined;
    this.held = undefined;
    this.restoredPrefix = false;
    this.ended = 'turn-unattested';
    this.inUse = { provider, connectionId: fence.binding.connectionId };
  }

  /** Record the committed prefix. Never throws: the turn is already committed. */
  commit(
    fence: IManagedTurnFence,
    settlement: IManagedTurnSettlement,
    committed: {
      provider: IManagedRunProvider;
      model: string;
      history: TUniversalMessage[];
      tools: IToolSchema[];
    },
  ): IManagedConnectionBinding | undefined {
    if (fence.epoch !== this.epoch) return;
    const binding = advanceManagedBinding(fence.binding, settlement);
    if (binding === undefined) return;
    this.live = {
      provider: committed.provider,
      model: committed.model,
      history: structuredClone(committed.history),
      tools: structuredClone(committed.tools),
      binding,
    };
    this.inUse = undefined;
    this.ended = undefined;
    return structuredClone(binding);
  }
}
