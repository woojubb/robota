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
  TExecutionProvider,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

interface ILiveContinuation {
  provider: TExecutionProvider;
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

/** The outcome of loading a saved restart position: verified, or the reason it was refused. */
export type TManagedRestartAdmission =
  | {
      status: 'verified';
      binding: IManagedConnectionBinding;
      position: IManagedRestartPosition;
    }
  | { status: 'refused'; reason: string };

/** What a managed turn was admitted against; used to fence the provider input and the commit. */
export interface IManagedTurnFence {
  binding: IManagedConnectionBinding;
  restartPosition?: IManagedRestartPosition;
  history: TUniversalMessage[];
  tools: IToolSchema[];
  model: string;
  epoch: number;
}

// A refused continuation says how the person can keep working.
const POISONED =
  'This conversation cannot continue: its last turn did not end in a state this session could ' +
  'record on its native process (for example, the turn failed, or a cancel could not stop it ' +
  'cleanly). Start a new conversation to keep working.';
const ENDED =
  'This conversation cannot continue: its native process is no longer running, and a new process ' +
  'cannot rebuild it from the saved history. Start a new conversation to keep working.';
function restartUnavailable(reason?: string): string {
  return (
    'No verified native restart position is available for this saved conversation' +
    (reason === undefined ? '. ' : `: ${reason}. `) +
    'Start a new conversation to keep working.'
  );
}
const HISTORY_CHANGED =
  'This conversation cannot continue: its history changed outside a turn, so it no longer matches ' +
  'what its native process holds. Start a new conversation to keep working.';
const TOOLS_CHANGED =
  'This conversation cannot continue: its tools changed since its native process started (for ' +
  'example, a tool server was added). Start a new conversation to keep working.';
const TOOL_CHANGE_REFUSED =
  'A live managed conversation keeps its original tools. Continue here with those tools or start a new conversation to use the new tools.';

function refuse(message: string): ExecutionRecoveryError {
  return new ExecutionRecoveryError('EXECUTION_RECOVERY_REQUIRED', message);
}

/**
 * Host-owned, in-memory record of the one live native connection a Session may continue.
 * A reconstructed Session can present a separately verified position only at its first admission.
 */
export class ManagedContinuation {
  private live: ILiveContinuation | undefined;
  private poisoned = false;
  private epoch = 0;
  private projectingTools = false;
  private restoredPrefix = false;
  private held: IHeldRestart | undefined;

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

  /** End continuation because history, provider, model or code state moved outside a turn. */
  end(): void {
    this.live = undefined;
    this.held = undefined;
    this.restoredPrefix = false;
    this.epoch += 1;
  }

  /**
   * The live connection's native process is gone before any input of the turn reached it. The saved
   * prefix is what a restart may attach to, so the next admission takes that path or is refused.
   */
  endConnection(): void {
    this.end();
    this.restoredPrefix = true;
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
    restart?: TManagedRestartAdmission;
  }): IManagedTurnFence {
    const { provider, model, history, tools } = input;
    const liveProvider = provider.continuation === 'live-process';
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
      binding,
      history,
      tools,
      model,
      epoch: this.epoch,
    });
    if (!history.some((entry) => entry.role !== 'system')) {
      this.live = undefined;
      this.held = undefined;
      this.poisoned = false;
      this.restoredPrefix = false;
      return fence(fresh);
    }
    if (!liveProvider) throw refuse('Managed provider cannot continue an existing conversation');
    if (this.poisoned) throw refuse(POISONED);
    const prior = this.live;
    if (!prior) {
      if (this.restoredPrefix && provider.restartFromCheckpoint === true)
        return this.admitRestart(fence, provider, model, history, tools, input.restart);
      throw refuse(ENDED);
    }
    if (prior.provider !== provider)
      throw refuse('Managed continuation belongs to a different provider');
    if (prior.model !== model) throw refuse('Managed continuation belongs to a different model');
    if (!isUniversalValueEqual(prior.history, history)) throw refuse(HISTORY_CHANGED);
    if (!isUniversalValueEqual(prior.tools, tools)) throw refuse(TOOLS_CHANGED);
    return fence(prior.binding);
  }

  /** Use the held restart position, or hold the one just verified; a held one is rechecked. */
  private admitRestart(
    fence: (binding: IManagedConnectionBinding) => IManagedTurnFence,
    provider: IManagedRunProvider,
    model: string,
    history: TUniversalMessage[],
    tools: IToolSchema[],
    restart: TManagedRestartAdmission | undefined,
  ): IManagedTurnFence {
    const held = this.held;
    if (held) {
      const changed =
        held.provider !== provider
          ? 'the native provider changed'
          : held.model !== model
            ? 'the model changed'
            : !isUniversalValueEqual(held.tools, tools)
              ? 'the tools changed'
              : !isUniversalValueEqual(held.history, history)
                ? 'the conversation changed'
                : undefined;
      if (changed !== undefined) {
        this.held = undefined;
        throw refuse(restartUnavailable(`${changed} since the position was verified`));
      }
      return { ...fence(structuredClone(held.binding)), restartPosition: held.position };
    }
    if (restart?.status === 'verified') {
      this.held = {
        provider,
        model,
        history: structuredClone(history),
        tools: structuredClone(tools),
        binding: structuredClone(restart.binding),
        position: structuredClone(restart.position),
      };
      return { ...fence(restart.binding), restartPosition: restart.position };
    }
    throw refuse(restartUnavailable(restart?.reason));
  }

  isCurrent(binding: IManagedConnectionBinding): boolean {
    return isUniversalValueEqual(this.live?.binding, binding);
  }

  /**
   * A live connection stays unusable until its turn commits; a failed turn leaves it so. Called in
   * the step that commits the turn's user message, so a turn refused before it changes nothing.
   */
  begin(provider: IManagedRunProvider, fence: IManagedTurnFence): void {
    if (provider.continuation !== 'live-process') return;
    if (fence.epoch !== this.epoch) throw refuse(HISTORY_CHANGED);
    this.live = undefined;
    this.held = undefined;
    this.restoredPrefix = false;
    this.poisoned = true;
  }

  /** Record the committed prefix. Never throws: the turn is already committed. */
  commit(
    fence: IManagedTurnFence,
    settlement: IManagedTurnSettlement,
    committed: {
      provider: TExecutionProvider;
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
    this.poisoned = false;
    return structuredClone(binding);
  }
}
