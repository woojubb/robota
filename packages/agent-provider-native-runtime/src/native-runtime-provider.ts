import { sha256Hex } from '@robota-sdk/agent-core';
import type {
  IManagedConnectionBinding,
  IManagedRunProvider,
  IManagedTurnHost,
  IManagedTurnInput,
  TManagedTurnResult,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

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
  prepareNativeTranscript,
  type INativeRestartInput,
  type INativeRestartPosition,
  type INativeRestartStorage,
} from './native-restart.js';
import { refusal } from './refusal.js';
import { createToolNameMapping } from './tool-name-mapping.js';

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
  /** The subscription token, resolved by the host from a credential reference. */
  readonly credential: string | undefined;
  /** The owner-local directory the install script put the pinned native runtime in. */
  readonly nativeRoot: string | undefined;
  /** The official model service root or an explicit local qualification endpoint. */
  readonly baseURL?: string;
  /** Where the native process may connect; `model-service` unless the caller confines it further. */
  readonly network?: TNativeNetwork;
  /** The directory each native process gets its own scratch directory under. */
  readonly scratchRoot?: string;
  readonly restartStorage?: INativeRestartStorage;
  /** The entry's words appended to the refusals for a missing or uninstalled root. */
  readonly refusalHints?: IRefusalHints;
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

/** At most this many native processes stay alive; another conversation evicts the least recently used idle one. */
const MAX_LIVE_CONNECTIONS = 4;

/**
 * The first turn of a conversation reduced to what the native runtime receives: the host's system
 * prompt and the one user message. Anything else is earlier conversation, which a new native
 * process cannot rebuild faithfully, so it is refused before a process starts.
 */
function freshTurn(
  provider: string,
  messages: readonly TUniversalMessage[],
): { system: string; prompt: string; index: number } {
  const last = messages.at(-1);
  if (last === undefined || last.role !== 'user')
    throw refusal(provider, 'a managed turn must end with the user message');
  const earlier = messages.slice(0, -1);
  if (earlier.some((message) => message.role !== 'system'))
    throw refusal(
      provider,
      'a new native conversation starts from the system prompt and one user message; earlier conversation cannot be rebuilt',
    );
  if (!sendsTextOnly(messages))
    throw refusal(provider, 'the native runtime receives text messages only');
  return {
    system: leadingSystem(messages).system,
    prompt: last.content,
    index: messages.length - 1,
  };
}

function resumedTurn(
  provider: string,
  messages: readonly TUniversalMessage[],
  position: INativeRestartPosition,
): ReturnType<typeof freshTurn> {
  const last = messages.at(-1);
  const prior = messages.at(-2);
  const interruption = position.interruption;
  if (
    last?.role !== 'user' ||
    prior?.role !== 'assistant' ||
    prior.state !== (interruption === undefined ? 'complete' : 'interrupted')
  )
    throw refusal(
      provider,
      'the native restart needs the acknowledged final assistant and a new prompt',
    );
  if (interruption !== undefined) {
    const priorPrompt = messages.at(-3);
    if (
      priorPrompt?.role !== 'user' ||
      prior.id !== interruption.hostMessageId ||
      typeof prior.content !== 'string' ||
      sha256Hex(priorPrompt.content) !== interruption.promptDigest ||
      sha256Hex(prior.content) !== interruption.replyDigest
    )
      throw refusal(
        provider,
        'the saved interrupted reply differs from the native restart position',
      );
  }
  if (!sendsTextOnly(messages))
    throw refusal(provider, 'the native runtime receives text messages only');
  return {
    system: leadingSystem(messages).system,
    prompt: last.content,
    index: messages.length - 1,
  };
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
  readonly continuation = 'live-process' as const;
  readonly name: string;
  readonly version = `${PINNED_NATIVE_RUNTIME.sdkVersion}+${PINNED_NATIVE_RUNTIME.executableVersion}`;
  /** The native process serves only managed turns; helper requests go to a separate provider. */
  readonly isolatesHelperRequests = true as const;
  readonly #options: INativeRuntimeProviderOptions;
  readonly #network: TNativeNetwork;
  readonly #destination: URL | undefined;
  readonly #dependencies: INativeRuntimeDependencies;
  readonly #connections = new Map<string, NativeConnection>();
  #clock = 0;
  /** While any native process is alive, the host process's exit kills it: nothing outlives the host. */
  readonly #onExit = (): void => {
    for (const connection of [...this.#connections.values()])
      connection.close('the host process exited');
  };

  constructor(
    options: INativeRuntimeProviderOptions,
    dependencies: Partial<INativeRuntimeDependencies> = {},
  ) {
    this.name = options.name;
    this.#options = options;
    this.#dependencies = { ...DEFAULT_DEPENDENCIES, ...dependencies };
    this.#network = options.network ?? 'model-service';
    this.#destination = checkedDestination(options.name, options.baseURL, this.#network);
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

  get restartFromCheckpoint(): true | undefined {
    if (this.#options.restartStorage && this.#options.credentialReference) return true;
    return undefined;
  }

  captureRestartPosition(binding: IManagedConnectionBinding): INativeRestartPosition | undefined {
    return this.#connections.get(binding.connectionId)?.captureRestartPosition(binding);
  }

  async run(input: INativeRestartInput, host: IManagedTurnHost): Promise<TManagedTurnResult> {
    const { binding, restartPosition } = input;
    if (restartPosition !== undefined) {
      if (
        this.restartFromCheckpoint !== true ||
        input.checkpointNativeRestart !== true ||
        binding.revision === 0 ||
        this.#connections.has(binding.connectionId)
      )
        throw refusal(this.name, 'the host cannot attach this native restart position');
      return this.#begin(input, host);
    }
    if (binding.revision > 0) return this.#continue(input, host);
    if (binding.actionFrontier.length > 0 || binding.frameIds.length > 0)
      throw refusal(this.name, 'a first turn cannot carry committed frames or actions');
    return this.#begin(input, host);
  }

  async #continue(input: IManagedTurnInput, host: IManagedTurnHost): Promise<TManagedTurnResult> {
    const { binding } = input;
    const connection = this.#connections.get(binding.connectionId);
    if (connection === undefined || connection.closed)
      throw refusal(
        this.name,
        'the native connection for this conversation has ended; start a new conversation',
      );
    // The running turn owns the connection; a second caller is turned away without touching it.
    if (connection.active)
      throw refusal(this.name, 'a turn is already running on this native connection');
    let prompt: ReturnType<NativeConnection['continuationPrompt']>;
    try {
      prompt = connection.continuationPrompt(input);
      host.signal.throwIfAborted();
    } catch (error) {
      // The session cannot continue this connection after a refused or aborted turn either.
      connection.close('the continuation was refused');
      throw error;
    }
    if (prompt.kind === 'tools-changed')
      throw refusal(
        this.name,
        'the offered tools differ from the ones the native connection started with; restore the original tools to continue',
      );
    connection.lastUsed = ++this.#clock;
    return connection.runTurn(host, prompt, binding);
  }

  async #begin(input: INativeRestartInput, host: IManagedTurnHost): Promise<TManagedTurnResult> {
    const provider = this.name;
    const { binding } = input;
    // A fresh turn means the host holds no earlier conversation: whatever this session had is over.
    for (const connection of [...this.#connections.values()])
      if (connection.sessionId === binding.sessionId && !connection.active)
        connection.close('the session started a new conversation');
    const turnInput =
      input.restartPosition === undefined
        ? freshTurn(provider, input.messages)
        : resumedTurn(provider, input.messages, input.restartPosition);
    const credential = this.#options.credential;
    if (credential === undefined || credential.length === 0)
      throw refusal(provider, 'no credential is configured');
    const destination = this.#destination;
    const mapping = createToolNameMapping(provider, input.tools);
    host.signal.throwIfAborted();
    const runtime = await this.#dependencies.loadRuntime(
      provider,
      this.#options.nativeRoot,
      this.#options.refusalHints,
    );
    host.signal.throwIfAborted();
    this.#makeRoom();
    const storage = this.#options.restartStorage;
    const transcript =
      input.checkpointNativeRestart === true &&
      storage !== undefined &&
      this.restartFromCheckpoint === true
        ? prepareNativeTranscript({
            provider,
            storage,
            binding,
            route: [
              provider,
              this.version,
              runtime.root,
              input.model,
              destination?.href ?? null,
              this.#options.credentialReference,
            ],
            position: input.restartPosition,
          })
        : undefined;

    const connection = NativeConnection.start({
      provider,
      id: binding.connectionId,
      sessionId: binding.sessionId,
      model: input.model,
      system: turnInput.system,
      tools: structuredClone([...input.tools]),
      mapping,
      version: this.version,
      runtime,
      createLauncher: this.#dependencies.createLauncher,
      credential,
      network: this.#network,
      destination,
      scratchRoot: this.#options.scratchRoot,
      ...(transcript === undefined ? {} : { transcript }),
      interruptGraceMs: this.#dependencies.interruptGraceMs ?? DEFAULT_INTERRUPT_GRACE_MS,
      lateInterruptGraceMs:
        this.#dependencies.lateInterruptGraceMs ?? DEFAULT_LATE_INTERRUPT_GRACE_MS,
      onStderr: this.#options.onStderr,
      onClose: () => {
        if (this.#connections.get(binding.connectionId) === connection)
          this.#connections.delete(binding.connectionId);
        if (this.#connections.size === 0) process.removeListener('exit', this.#onExit);
      },
    });
    connection.lastUsed = ++this.#clock;
    if (this.#connections.size === 0) process.on('exit', this.#onExit);
    this.#connections.set(binding.connectionId, connection);
    return connection.runTurn(host, { index: turnInput.index, content: turnInput.prompt }, binding);
  }

  /** Keep the number of live processes bounded: the least recently used idle one makes room. */
  #makeRoom(): void {
    while (this.#connections.size >= MAX_LIVE_CONNECTIONS) {
      let oldest: NativeConnection | undefined;
      for (const connection of this.#connections.values())
        if (!connection.active && (oldest === undefined || connection.lastUsed < oldest.lastUsed))
          oldest = connection;
      if (oldest === undefined)
        throw refusal(this.name, 'too many native conversations are running at once');
      oldest.close('the native connection was evicted for a newer conversation');
    }
  }

  /** Stop every native process this provider still runs. */
  async close(): Promise<void> {
    for (const connection of [...this.#connections.values()])
      connection.close('the provider was closed');
  }

  async dispose(): Promise<void> {
    await this.close();
  }
}
