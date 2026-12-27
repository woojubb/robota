import { getIncompatibleCredentialMessage } from '@robota-sdk/agent-core';
import type {
  IManagedRunProvider,
  IManagedTurnHost,
  IManagedTurnInput,
  TManagedContinuation,
  TManagedPreparation,
  TManagedTurnOutcome,
  TUniversalMessage,
} from '@robota-sdk/agent-core';
import { ANTHROPIC_API_KEY_REQUIREMENT } from '@robota-sdk/agent-provider/anthropic/credentials';

import { PINNED_NATIVE_RUNTIME } from './native-executable.js';
import { leadingSystem, NativeConnection, sendsTextOnly } from './native-connection.js';
import {
  checkedDestination,
  createNativeLauncher,
  type INativeLaunch,
  type TNativeNetwork,
} from './native-process.js';
import { loadNativeRuntime, type INativeRuntime, type IRefusalHints } from './native-root.js';
import {
  decodeRestartPosition,
  prepareNativeTranscript,
  type INativeRestartPosition,
  type TNativeRestartStorage,
} from './native-restart.js';
import { causedBySetup, refusal } from './refusal.js';
import { createToolNameMapping, type IToolNameMapping } from './tool-name-mapping.js';

import type { INativeSpawnOptions, INativeSpawnedProcess } from './native-sdk.js';

/** What the provider needs from the outside world; replaced only by unit tests. */
export interface INativeRuntimeDependencies {
  /** Verify the install root and load the SDK slice and executable from it. */
  loadRuntime(
    provider: string,
    root: string | undefined,
    hints?: IRefusalHints,
  ): Promise<INativeRuntime>;
  createLauncher(launch: INativeLaunch): (options: INativeSpawnOptions) => INativeSpawnedProcess;
  /** How long a cancelled turn has to stop before the host checks for outstanding work. */
  interruptGraceMs?: number;
  /** Additional time to confirm an exact stop when no tools or host work remain. */
  lateInterruptGraceMs?: number;
}

export interface INativeRuntimeProviderOptions {
  /** The provider name the host selected; managed turns refuse a mismatch. */
  readonly name: string;
  /** The user-owned model API key, resolved by the host from a credential reference. */
  readonly credential: string | undefined;
  /** The owner-local directory the install script put the pinned native runtime in. */
  readonly nativeRoot: string | undefined;
  /** The official model service root or an explicit local qualification endpoint. */
  readonly baseURL?: string;
  /** Where the native process may connect; `model-service` unless the caller confines it further. */
  readonly network?: TNativeNetwork;
  /** The directory each native process gets its own scratch directory under. */
  readonly scratchRoot?: string;
  /** How many conversations may hold a native process at once; a further one is refused, nobody is evicted. */
  readonly maxLiveConnections: number;
  /** The private directory of one connection. Absent: continuation is live only, never restartable. */
  readonly restartStorage?: TNativeRestartStorage;
  /** The entry's words appended to the refusals for a missing or uninstalled root. */
  readonly hints?: IRefusalHints;
  /** The stable host reference, as distinct from the resolved credential. */
  readonly credentialReference?: readonly string[];
  /** Native diagnostics; never forwarded anywhere by this provider. */
  readonly onStderr?: (text: string) => void;
}

const DEFAULT_DEPENDENCIES: INativeRuntimeDependencies = {
  loadRuntime: loadNativeRuntime,
  createLauncher: createNativeLauncher,
};

const DEFAULT_INTERRUPT_GRACE_MS = 10_000;
const DEFAULT_LATE_INTERRUPT_GRACE_MS = 20_000;
/** What a cancelled turn may take beyond both stop graces: the host settling the calls it held. */
const SETTLE_MARGIN_MS = 5_000;
/** A saved subscription-authenticated transcript must never resume under API-key billing. */
const AUTHENTICATION_ROUTE = 'model-api-key-v1';

/** What a turn that starts a process, or restarts one, shares before it runs. */
interface ILaunchPlan {
  readonly system: string;
  readonly prompt: string;
  readonly index: number;
  readonly mapping: IToolNameMapping;
  readonly runtime: INativeRuntime;
  readonly position?: INativeRestartPosition;
}

/**
 * The first turn of a conversation reduced to what the native runtime receives: the host's system
 * prompt and the prompt. Anything else is earlier conversation, which a new native process cannot
 * rebuild faithfully, so it is refused before a process starts.
 */
function freshTurn(
  provider: string,
  history: readonly TUniversalMessage[],
): { system: string; index: number } {
  if (history.some((message) => message.role !== 'system'))
    throw refusal(
      provider,
      'a new native conversation starts from the system prompt and one user message; earlier conversation cannot be rebuilt',
    );
  if (!sendsTextOnly(history))
    throw refusal(provider, 'the native runtime receives text messages only');
  return { system: leadingSystem(history).system, index: history.length };
}

/**
 * The turn that follows a restart: the host has checked the saved conversation against the position,
 * so what remains is that the native runtime is sent text only and told the system text again.
 */
function resumedTurn(
  provider: string,
  history: readonly TUniversalMessage[],
): { system: string; index: number } {
  if (!sendsTextOnly(history))
    throw refusal(provider, 'the native runtime receives text messages only');
  return { system: leadingSystem(history).system, index: history.length };
}

/**
 * The managed-run provider for the pinned native agent runtime. A conversation owns one sandboxed
 * native process with its built-in tools, settings, plugins, skills and subagents off; the host's tools are its only tools, reached through an in-process server, and every call
 * goes through the host journal before any effect. Committed turns continue on the same live
 * process, and so does a turn the host cancelled once the native runtime stopped it cleanly; a
 * durable host may resume an exact, acknowledged private transcript after restart.
 */
export class NativeRuntimeProvider implements IManagedRunProvider {
  readonly kind = 'managed-run' as const;
  readonly continuation: TManagedContinuation;
  readonly name: string;
  readonly version = `${PINNED_NATIVE_RUNTIME.sdkVersion}+${PINNED_NATIVE_RUNTIME.executableVersion}`;
  /** The native process serves only managed turns; helper requests go to a separate provider. */
  readonly isolatesHelperRequests = true;
  readonly stopWithinMs: number;
  readonly #options: INativeRuntimeProviderOptions;
  readonly #network: TNativeNetwork;
  readonly #destination: URL | undefined;
  readonly #dependencies: INativeRuntimeDependencies;
  readonly #connections = new Map<string, NativeConnection>();

  constructor(
    options: INativeRuntimeProviderOptions,
    dependencies: Partial<INativeRuntimeDependencies> = {},
  ) {
    const reference = options.credentialReference;
    const mismatch = getIncompatibleCredentialMessage(
      ANTHROPIC_API_KEY_REQUIREMENT,
      options.credential,
      reference?.[0] === 'environment-reference' ? reference[1] : undefined,
    );
    if (mismatch) throw refusal(options.name, mismatch);
    this.name = options.name;
    this.#options = options;
    this.#dependencies = { ...DEFAULT_DEPENDENCIES, ...dependencies };
    this.#network = options.network ?? 'model-service';
    this.#destination = checkedDestination(options.name, options.baseURL, this.#network);
    this.stopWithinMs =
      (this.#dependencies.interruptGraceMs ?? DEFAULT_INTERRUPT_GRACE_MS) +
      (this.#dependencies.lateInterruptGraceMs ?? DEFAULT_LATE_INTERRUPT_GRACE_MS) +
      SETTLE_MARGIN_MS;
    const release = (connectionId: string): void => this.#release(connectionId);
    this.continuation =
      options.restartStorage !== undefined && options.credentialReference !== undefined
        ? {
            mode: 'restartable',
            release,
            position: (committed) =>
              this.#connections.get(committed.connectionId)?.capturePosition(committed),
            sealed: (committed) => this.#connections.get(committed.connectionId)?.sealed(committed),
          }
        : { mode: 'live', release };
  }

  validateConfig(): boolean {
    const { credential, nativeRoot } = this.#options;
    return (
      typeof credential === 'string' &&
      credential.length > 0 &&
      typeof nativeRoot === 'string' &&
      nativeRoot.length > 0
    );
  }

  /**
   * Decide everything a turn can be refused for before the native process receives any input, and
   * change nothing: nothing starts, nothing is written, no connection is touched. An ended
   * connection is answered, not thrown, so the host can offer the restart path.
   */
  async prepare(input: IManagedTurnInput, signal: AbortSignal): Promise<TManagedPreparation> {
    signal.throwIfAborted();
    const { binding, restart } = input;
    if (restart !== undefined) return this.#prepareRestart(input, restart, signal);
    if (binding.revision > 0) return this.#prepareContinuation(input);
    if (binding.actionFrontier.length > 0 || binding.frameIds.length > 0)
      throw refusal(this.name, 'a first turn cannot carry committed frames or actions');
    return this.#prepareFirst(input, signal);
  }

  #prepareContinuation(input: IManagedTurnInput): TManagedPreparation {
    const { binding } = input;
    const connection = this.#connections.get(binding.connectionId);
    if (connection === undefined || connection.closed)
      return { kind: 'refused', reason: 'connection-ended' };
    // The running turn owns the connection; a second caller is turned away without touching it.
    if (connection.active)
      throw refusal(this.name, 'a turn is already running on this native connection');
    const index = connection.checkContinuation(input);
    return {
      kind: 'ready',
      turn: {
        run: async (host) => {
          host.signal.throwIfAborted();
          return connection.runTurn(host, { index, content: input.prompt }, binding);
        },
      },
    };
  }

  async #prepareFirst(input: IManagedTurnInput, signal: AbortSignal): Promise<TManagedPreparation> {
    const turn = freshTurn(this.name, input.history);
    return this.#readyToStart(input, signal, { ...turn, prompt: input.prompt });
  }

  async #prepareRestart(
    input: IManagedTurnInput,
    restart: NonNullable<IManagedTurnInput['restart']>,
    signal: AbortSignal,
  ): Promise<TManagedPreparation> {
    const { binding } = input;
    if (
      this.continuation.mode !== 'restartable' ||
      binding.revision === 0 ||
      this.#connections.has(binding.connectionId)
    )
      throw refusal(this.name, 'the host cannot attach this native restart position');
    const position = decodeRestartPosition(this.name, restart);
    const turn = resumedTurn(this.name, input.history);
    return this.#readyToStart(input, signal, { ...turn, prompt: input.prompt }, position);
  }

  /** The checks a turn that starts a process shares, then the turn that starts it. */
  async #readyToStart(
    input: IManagedTurnInput,
    signal: AbortSignal,
    turn: { system: string; prompt: string; index: number },
    position?: INativeRestartPosition,
  ): Promise<TManagedPreparation> {
    const provider = this.name;
    const { binding } = input;
    const credential = this.#options.credential;
    if (credential === undefined || credential.length === 0)
      throw causedBySetup(refusal(provider, 'no credential is configured'));
    const mapping = createToolNameMapping(provider, input.tools);
    this.#assertRoom(binding.connectionId);
    const runtime = await this.#dependencies
      .loadRuntime(provider, this.#options.nativeRoot, this.#options.hints)
      .catch((error: unknown) => {
        throw causedBySetup(error);
      });
    signal.throwIfAborted();
    // The same checks stand again when the turn runs: another conversation may have taken the room.
    this.#assertRoom(binding.connectionId);
    // A restart is verified against its private transcript now, so a turn the transcript cannot
    // carry is refused before the host commits the prompt.
    if (position !== undefined) this.#transcript(input, runtime, position);
    const plan: ILaunchPlan = { ...turn, mapping, runtime, ...(position && { position }) };
    return {
      kind: 'ready',
      turn: { run: (host) => this.#start(input, plan, credential, host) },
    };
  }

  /** The route a private transcript is bound to: nothing else may resume it. */
  #transcript(
    input: IManagedTurnInput,
    runtime: INativeRuntime,
    position?: INativeRestartPosition,
  ) {
    const storage = this.#options.restartStorage;
    if (storage === undefined || this.continuation.mode !== 'restartable') return undefined;
    return prepareNativeTranscript({
      provider: this.name,
      storage,
      binding: input.binding,
      route: [
        this.name,
        this.version,
        runtime.root,
        input.model,
        this.#destination?.href ?? null,
        AUTHENTICATION_ROUTE,
        this.#options.credentialReference,
      ],
      ...(position === undefined ? {} : { position }),
    });
  }

  async #start(
    input: IManagedTurnInput,
    plan: ILaunchPlan,
    credential: string,
    host: IManagedTurnHost,
  ): Promise<TManagedTurnOutcome> {
    const { binding } = input;
    host.signal.throwIfAborted();
    this.#assertRoom(binding.connectionId);
    const transcript = this.#transcript(input, plan.runtime, plan.position);
    const connection = NativeConnection.start({
      provider: this.name,
      id: binding.connectionId,
      sessionId: binding.sessionId,
      model: input.model,
      system: plan.system,
      tools: structuredClone([...input.tools]),
      mapping: plan.mapping,
      version: this.version,
      runtime: plan.runtime,
      createLauncher: this.#dependencies.createLauncher,
      credential,
      network: this.#network,
      destination: this.#destination,
      scratchRoot: this.#options.scratchRoot,
      ...(transcript === undefined ? {} : { transcript }),
      interruptGraceMs: this.#dependencies.interruptGraceMs ?? DEFAULT_INTERRUPT_GRACE_MS,
      lateInterruptGraceMs:
        this.#dependencies.lateInterruptGraceMs ?? DEFAULT_LATE_INTERRUPT_GRACE_MS,
      onStderr: this.#options.onStderr,
      onClose: () => {
        if (this.#connections.get(binding.connectionId) === connection)
          this.#connections.delete(binding.connectionId);
      },
    });
    this.#connections.set(binding.connectionId, connection);
    return connection.runTurn(host, { index: plan.index, content: plan.prompt }, binding);
  }

  /** A conversation that would exceed the limit is refused; no other one is closed to make room. */
  #assertRoom(connectionId: string): void {
    if (this.#connections.has(connectionId))
      throw refusal(this.name, 'a native connection already exists for this conversation');
    if (this.#connections.size >= this.#options.maxLiveConnections)
      throw refusal(this.name, 'too many native conversations are running at once');
  }

  #release(connectionId: string): void {
    this.#connections.get(connectionId)?.close('the host released the native connection');
  }

  /** Stop every native process this provider still runs. */
  async close(): Promise<void> {
    for (const connection of [...this.#connections.values()])
      connection.close('the provider was closed');
  }
}
