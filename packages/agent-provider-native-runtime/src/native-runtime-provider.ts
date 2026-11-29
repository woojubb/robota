import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  IManagedRunProvider,
  IManagedTurnHost,
  IManagedTurnInput,
  TManagedTurnResult,
  TUniversalMessage,
} from '@robota-sdk/agent-core';

import { createHostToolServer } from './host-tool-server.js';
import { PINNED_NATIVE_RUNTIME } from './native-executable.js';
import {
  checkedDestination,
  createNativeLauncher,
  nativeEnvironment,
  type INativeLaunch,
  type TNativeNetwork,
} from './native-process.js';
import { loadNativeRuntime, type INativeRuntime } from './native-root.js';
import { NativeTurn } from './native-turn.js';
import { refusal } from './refusal.js';
import { createToolNameMapping, HOST_TOOL_SERVER_NAME } from './tool-name-mapping.js';

import type { INativeQuery, INativeSpawnOptions, INativeSpawnedProcess } from './native-sdk.js';

/** What the provider needs from the outside world; replaced only by unit tests. */
export interface INativeRuntimeDependencies {
  /** Verify the install root and load the SDK slice and executable from it. */
  loadRuntime(provider: string, root: string | undefined): Promise<INativeRuntime>;
  createLauncher(launch: INativeLaunch): (options: INativeSpawnOptions) => INativeSpawnedProcess;
}

export interface INativeRuntimeProviderOptions {
  /** The provider name the host selected; managed turns refuse a mismatch. */
  readonly name: string;
  /** The subscription token, resolved by the host from a credential reference. */
  readonly credential: string | undefined;
  /** The owner-local directory the install script put the pinned native runtime in. */
  readonly nativeRoot: string | undefined;
  /** The model service base URL; the native default when absent. */
  readonly baseURL?: string;
  /** Where the native process may connect; `model-service` unless the caller confines it further. */
  readonly network?: TNativeNetwork;
  /** The directory each native process gets its own scratch directory under. */
  readonly scratchRoot?: string;
  /** Native diagnostics; never forwarded anywhere by this provider. */
  readonly onStderr?: (text: string) => void;
}

const DEFAULT_DEPENDENCIES: INativeRuntimeDependencies = {
  loadRuntime: loadNativeRuntime,
  createLauncher: createNativeLauncher,
};

/**
 * A fresh managed turn's input reduced to what the native runtime receives: the host's system
 * prompt and the one new user message. Anything else is earlier conversation, which this provider
 * cannot continue faithfully, so it is refused before a process starts.
 */
function freshTurn(
  provider: string,
  messages: readonly TUniversalMessage[],
): { system: string; prompt: string } {
  const last = messages.at(-1);
  if (last === undefined || last.role !== 'user')
    throw refusal(provider, 'a managed turn must end with the user message');
  const earlier = messages.slice(0, -1);
  if (earlier.some((message) => message.role !== 'system'))
    throw refusal(
      provider,
      'continuing an earlier conversation is not qualified for the native runtime',
    );
  if ([...messages].some((message) => (message.parts?.length ?? 0) > 0))
    throw refusal(provider, 'the native runtime receives text messages only');
  return { system: earlier.map((message) => message.content).join('\n\n'), prompt: last.content };
}

/**
 * The managed-run provider for the pinned native agent runtime. Each turn starts one sandboxed
 * native process with its built-in tools, settings, plugins, skills, subagents and session storage
 * off; the host's tools are its only tools, reached through an in-process server, and every call
 * goes through the host journal before any effect.
 */
export class NativeRuntimeProvider implements IManagedRunProvider {
  readonly kind = 'managed-run' as const;
  readonly name: string;
  readonly version = `${PINNED_NATIVE_RUNTIME.sdkVersion}+${PINNED_NATIVE_RUNTIME.executableVersion}`;
  /** The native process serves only managed turns; helper requests go to a separate provider. */
  readonly isolatesHelperRequests = true as const;
  readonly #options: INativeRuntimeProviderOptions;
  readonly #dependencies: INativeRuntimeDependencies;
  readonly #active = new Set<NativeTurn>();

  constructor(
    options: INativeRuntimeProviderOptions,
    dependencies: Partial<INativeRuntimeDependencies> = {},
  ) {
    this.name = options.name;
    this.#options = options;
    this.#dependencies = { ...DEFAULT_DEPENDENCIES, ...dependencies };
    checkedDestination(options.name, options.baseURL);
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

  async run(input: IManagedTurnInput, host: IManagedTurnHost): Promise<TManagedTurnResult> {
    const provider = this.name;
    const { binding } = input;
    if (binding.revision !== 0 || binding.actionFrontier.length > 0 || binding.frameIds.length > 0)
      throw refusal(provider, 'continuing a native connection is not qualified');
    const turnInput = freshTurn(provider, input.messages);
    const credential = this.#options.credential;
    if (credential === undefined || credential.length === 0)
      throw refusal(provider, 'no credential is configured');
    const destination = checkedDestination(provider, this.#options.baseURL);
    const mapping = createToolNameMapping(provider, input.tools);
    host.signal.throwIfAborted();
    const runtime = await this.#dependencies.loadRuntime(provider, this.#options.nativeRoot);
    const { executable } = runtime;
    host.signal.throwIfAborted();

    const scratch = mkdtempSync(
      join(realpathSync(this.#options.scratchRoot ?? tmpdir()), 'native-runtime-'),
    );
    const turn = new NativeTurn(provider, mapping, host);
    this.#active.add(turn);
    let native: INativeQuery | undefined;
    try {
      for (const directory of ['home', 'config', 'tmp'])
        mkdirSync(join(scratch, directory), { mode: 0o700 });
      const launcher = this.#dependencies.createLauncher({
        provider,
        executable,
        scratch,
        network: this.#options.network ?? 'model-service',
        credential,
        terminate: turn.abortController.signal,
        ...(this.#options.onStderr ? { onStderr: this.#options.onStderr } : {}),
      });
      const server = createHostToolServer(
        runtime.toolServer,
        mapping,
        this.version,
        turn.handleToolCall,
      );
      native = runtime.query({
        prompt: turn.prompt(turnInput.prompt),
        options: {
          abortController: turn.abortController,
          cwd: scratch,
          model: input.model,
          systemPrompt: turnInput.system,
          tools: [],
          agents: {},
          skills: [],
          plugins: [],
          settingSources: [],
          // The executable's own built-in plugins, off so they add no hooks, skills or commands.
          settings: {
            enabledPlugins: {
              'cc-plugin-agents-md@builtin': false,
              'cc-plugin-privacy@builtin': false,
              'cc-plugin-plugin-authoring@builtin': false,
            },
          },
          strictMcpConfig: true,
          mcpServers: {
            [HOST_TOOL_SERVER_NAME]: {
              type: 'sdk',
              name: HOST_TOOL_SERVER_NAME,
              instance: server,
              tools: mapping.entries.map((entry) => ({
                name: entry.server,
                permission_policy: 'always_ask',
              })),
            },
          },
          mcpServersDelivery: 'initialize',
          permissionMode: 'default',
          canUseTool: turn.canUseTool,
          hooks: { PreToolUse: [{ hooks: [turn.preToolUse], onFailure: 'block' }] },
          persistSession: false,
          enableFileCheckpointing: false,
          includePartialMessages: true,
          pathToClaudeCodeExecutable: executable.path,
          spawnClaudeCodeProcess: launcher,
          env: nativeEnvironment({ scratch, destination }),
        },
      });
      try {
        for await (const message of native) if (turn.observe(message) || turn.failed) break;
      } catch (error) {
        turn.latch(error);
      }
      return await turn.outcome();
    } catch (error) {
      // A failed turn kills the native process at once; only a completed one closes it cleanly.
      turn.latch(error);
      throw error;
    } finally {
      native?.close();
      this.#active.delete(turn);
      rmSync(scratch, { recursive: true, force: true });
    }
  }

  /** Stop every native process this provider still runs. */
  async close(): Promise<void> {
    for (const turn of this.#active) turn.latch(refusal(this.name, 'the provider was closed'));
  }

  async dispose(): Promise<void> {
    await this.close();
  }
}
