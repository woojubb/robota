import {
  armUncertifiedStop,
  canonicalDirectory,
  RuntimeCustody,
  SECURE_SURFACES,
  secureWorkspaceRoot,
  SecureWorkspaceRootFence,
  startListener,
  SupervisedControlPathTooLongError,
  type ISecureServeRuntime,
} from '@robota-sdk/agent-local-host';
import type { ICliRuntimeContext } from '../product/runtime-context.js';
/**
 * The headless `the product --serve` runtime host entry.
 *
 * Runs the shared `startRuntimeHost` (builds the session + serves the transports) and keeps the process alive
 * until signaled, then shuts the runtime down cleanly. Renders NO ink — this is the backend `apps/agent-app`
 * spawns (the GUI drives this shared runtime; it does not control the CLI's terminal UI). Kept ink-free: it
 * imports only the runtime host + framework/interface types, never a presentation package.
 */

import {
  openInBrowser,
  resolveProductWebRoot,
  servedAtMessage,
  startMonitorUiServer,
  type IMonitorUiServer,
} from './serve-monitor-ui.js';
import { settleOnServeTransportFailure } from './serve-transport-failure.js';
import { webSocketListeningLine } from './websocket-listening-line.js';
import { createExternalEventAuditRing } from '../external-events/external-event-audit-ring.js';
import {
  createExternalEventHttpHost,
  type IExternalEventHttpHost,
} from '../external-events/external-event-http-host.js';
import {
  ensureSupervisedAuditDirectory,
  resolveSupervisedDirectory,
  startSupervisedControl,
  takeSupervisedGrantHandoff,
  type ISupervisedControl,
  type ISupervisedPr,
} from '../session-inventory/supervised-session-control.js';
import { createExternalEventVerifier } from '../external-events/external-event-verifier.js';
import { createExternalEventReplayStore } from '../external-events/external-event-replay-store.js';
import { ExternalEventGrantRefusedError } from '../external-events/external-event-grant-host.js';
import {
  createRebindableExternalEventGrants,
  type ITuiExternalEventGrants,
} from '../external-events/tui-external-event-grants.js';
import {
  SESSION_POOL_MAX_LIVE,
  SessionPool,
  buildRuntimeSession,
  createExternalEventGrantHistory,
  startRuntimeHost,
} from '@robota-sdk/agent-framework';
import { startServeHttpHost, type IServeHttpHost } from './serve-http-host.js';
import { PRODUCT_MODEL_ALIASES } from '../product/model-aliases.js';
import { productSecureMode } from '../product/session-sealing.js';
import { ensureWorkspaceRootBroker } from '../startup/workspace-root-broker-composition.js';
import { secureServeRefusal } from './secure-serve-refusal.js';
import { leaveSession } from './session-shutdown.js';
import type { IServeHttpOptions } from '../utils/serve-http-args.js';
import { presetSessionFields } from '../startup/preset-session-fields.js';
import type { IPresetSurfaceOptions } from '../startup/preset-surface-options.js';
import type {
  ExternalEventGrantHistory,
  InteractiveSession,
  IOrgPolicy,
  IServeSessionDirectory,
  SessionSlot,
  TSessionShutdownTimer,
} from '@robota-sdk/agent-framework';

import type { IParsedCliArgs } from '../utils/cli-args.js';
import type { IMemorySessionOptions } from '../startup/memory-enablement.js';
import {
  areSessionLoopsDisabled,
  createLoopDefaultPromptResolver,
} from '../startup/loop-options.js';
import { writeErrorLine, writeErrorText, writeText } from '../terminal-output/for-person.js';
import { writeForProgram } from '../terminal-output/for-program.js';
import type {
  IAgentConfig,
  TProviderDefinition,
  IToolWithEventService,
  TProviderCredentialResolver,
} from '@robota-sdk/agent-core';
import type { ISandboxClient } from '@robota-sdk/agent-tools';
import type {
  IEditCheckpointStore,
  IAgentDefinition,
  IBackgroundTaskRunner,
  ICommandHostAdapters,
  ICommandModule,
  ICommandProcessAdapter,
  IFrameworkHost,
  IRemoteCommandPolicy,
  IProviderErrorGuidance,
  IProjectSettingsPath,
  IHostSettingsSource,
  IContributionSource,
  ISkillRootDescriptor,
  IToolCallHandoffPolicy,
  TInteractiveSessionOptions,
  TSessionProviderOptions,
  TWorkspaceProjectAccess,
  ILivePromptTracePort,
} from '@robota-sdk/agent-framework';
import type { createProjectSessionStore } from '@robota-sdk/agent-framework/node';
import type { createChildProcessSubagentRunnerFactory } from '@robota-sdk/agent-subagent-runner';
import type { ITransportLifecycleRegistryView } from '@robota-sdk/agent-interface/transport';
import type { IInteractiveSession, ISessionLoopState } from '@robota-sdk/agent-interface/session';

/** Preset-resolved identity/posture the thin-shell CLI forwards into the headless runtime session. */
/**
 * ONE declaration — see the note on `IPrintModePresetOptions`.
 */
export type IServeModePresetOptions = Partial<IPresetSurfaceOptions>;

export interface IServeModeOptions {
  /** The provider and its execution, from `composeManagedRun`; handed on as one value. */
  providerOptions: TSessionProviderOptions;
  productRuntime: ICliRuntimeContext;
  /**
   * Present exactly for a secure runtime, which answered its spawner's pair: the identity that
   * exchange gave it and the key holder its stores seal with. Such a runtime serves no WebSocket,
   * and its control socket admits by owner link.
   */
  secureRuntime?: ISecureServeRuntime;
  /** The platform the served sessions run on. */
  host: IFrameworkHost;
  cwd: string;
  livePromptTrace?: ILivePromptTracePort;
  /** Explicit host-owned control root for isolated embedded runtimes and tests. */
  supervisedRoot?: string;
  args: IParsedCliArgs;
  /**
   * Forwarded to the session so `/provider switch` can construct the provider it switches TO.
   *
   * Not optional-by-accident: without it the session holds an empty list, and the hot-swap fails with
   * "Unknown provider: <name>. Currently supported: " — an empty supported-list, which is both wrong
   * and unactionable. The TUI carries this (see the comment on `providerDefinitions`
   * in `packages/agent-ui-terminal/src/tui-channel-options.ts`); a served session never had it.
   */
  providerDefinitions?: readonly TProviderDefinition[];
  resolveProviderCredential?: TProviderCredentialResolver;
  providerErrorGuidance?: IProviderErrorGuidance;
  promptFileReferenceTag?: string;
  modelCommandToolPrefix?: string;
  subagentHookEnvironmentNames?: TInteractiveSessionOptions['subagentHookEnvironmentNames'];
  observerFailureWarningCode?: TInteractiveSessionOptions['observerFailureWarningCode'];
  commandHookShell?: string;
  /** Skip instruction files and plugin discovery (`--safe-mode`). */
  bare?: boolean;
  /** Run no hook the settings layers declare (`--safe-mode`). */
  skipConfiguredHooks?: boolean;
  sessionStore: ReturnType<typeof createProjectSessionStore>;
  projectAccess?: TWorkspaceProjectAccess;
  /**
   * Builds a session's edit checkpoint store. Called once per session, the pool's included: a store
   * holds its session's turn in progress, and pooled sessions run turns at the same time.
   */
  createEditCheckpointStore?: () => IEditCheckpointStore;
  projectSettingsPaths?: readonly IProjectSettingsPath[];
  userSettingsSources?: readonly IHostSettingsSource[];
  contributionSources?: readonly IContributionSource[];
  skillRoots?: readonly ISkillRootDescriptor[];
  taskContext?: { readonly enabled?: boolean; readonly dir?: string };
  /**
   * The org policy, forwarded so the session's `blockedCommands` and
   * `allowedProviders` enforcement is reachable in a served session. Declared on this projection
   * for the reason stated above `buildServeSessionOptions`: a field carried by one shell and
   * dropped by another is invisible, so each projection is tested for it separately.
   */
  orgPolicy?: IOrgPolicy | undefined;
  backgroundTaskRunners: IBackgroundTaskRunner[];
  subagentRunnerFactory: ReturnType<typeof createChildProcessSubagentRunnerFactory>;
  /** Composition-root-contributed subagent definitions (the profile's merged pack subagents). */
  agentDefinitions?: readonly IAgentDefinition[];
  agentDefinitionRoots?: readonly string[];
  pluginDirectories?: { readonly user?: string; readonly project?: string };
  /**
   * The profile's merged pack TOOLS, laid on by the kernel overlay. Forwarded to the
   * session's `additionalTools` seam, where the framework dedupes them by name against its own default
   * tier (first occurrence wins — see `agent-framework/docs/SPEC.md` § "Session-level tool composition").
   */
  additionalTools?: IToolWithEventService[];
  toolExecutionPolicy?: IAgentConfig['toolExecutionPolicy'];
  /**
   * REPLACES `agent-framework`'s `createDefaultTools()` tier. `the product` passes an empty array so
   * its capability packs are the SOLE source of the session's tools.
   */
  defaultTools?: readonly IToolWithEventService[];
  /** The sandbox the shell tools run under, so the session can let a confined command skip the prompt. */
  sandboxClient?: ISandboxClient;
  /**
   * The wrapper policy for MCP tool calls that outlive the threshold. Serve is one of
   * the two runtimes that adopts it (spec § Modes); absent ⇒ no MCP tool is wrapped. Built by
   * `mcp.buildToolCallHandoff(permissionMode)` AFTER `mcp.connect()`.
   */
  toolCallHandoff?: IToolCallHandoffPolicy;
  commandModules: readonly ICommandModule[];
  commandHostAdapters: ICommandHostAdapters;
  transportRegistry: ITransportLifecycleRegistryView;
  bindTransports?: (session: IInteractiveSession) => void;
  remoteCommandPolicy?: IRemoteCommandPolicy;
  resumeSessionId?: string;
  /**
   * The resolved model id. Forwarded to the runtime session so an explicit `--model` override
   * reaches the provider chat call instead of being silently replaced by the session's default model.
   */
  model?: string;
  preset: IServeModePresetOptions;
  /** Surface-resolved memory fields (empty ⇒ memory OFF). */
  memorySessionOptions?: IMemorySessionOptions;
  /**
   * Resolve the live WS URL for the served monitor (`ws://127.0.0.1:<boundPort>`), read AFTER the
   * host has started (the port is only known once the WS transport binds). Absent ⇒ the monitor UI is not
   * served. The CLI composition root builds this from the registered `WsTransport.boundPort`.
   */
  getMonitorWsUrl?: () => string | undefined;
  /**
   * Binds each client connection to the sessions this runtime keeps live, for listing,
   * starting and switching them. Serve mode attaches it to its session pool before the transports
   * start; absent ⇒ one session, and clients are told sessions are not available.
   */
  sessionDirectory?: IServeSessionDirectory<InteractiveSession, SessionSlot<InteractiveSession>>;
  /**
   * `provider` is a placeholder (never calls a model) because no provider was configured.
   * The session refuses a submitted turn and reports it in `session_status`, instead of the process
   * exiting.
   */
  setupRequired?: boolean;
  /** Also serve the agent HTTP API on this loopback port, admitted by this bearer. */
  http?: IServeHttpOptions;
  /**
   * The read-only observer listener `--serve --observer-port` opens beside the driver listener:
   * the port it was asked for, and the port it is bound to once the host has started.
   */
  observer?: { readonly configuredPort: number; boundPort(): number | undefined };
  /** Host-persistent one-time token claims shared by every session in this served runtime. */
  externalEventGrantHistory?: ExternalEventGrantHistory;
  /** The timer that bounds the shutdown of each session the runtime leaves; the system's without it. */
  shutdownTimer?: TSessionShutdownTimer;
}

/**
 * Build the runtime session options (mirroring the interactive mapping — NOT print-mode's autonomous
 * `bypassPermissions` default) and run the host until SIGTERM/SIGINT, then shut down and exit 0.
 */
/**
 * The session options a served runtime starts with.
 *
 * Extracted so a case can assert what serve mode forwards WITHOUT starting a server. The reason:
 * a field can be declared on the projection, forwarded by two shells and dropped by the third, and
 * nothing says so. A test of the helper is green in that state; a test of this is not.
 */
export function buildServeSessionOptions(opts: IServeModeOptions): TInteractiveSessionOptions {
  const { args, preset } = opts;
  return {
    host: opts.host,
    cwd: opts.cwd,
    ...(opts.livePromptTrace ? { livePromptTrace: opts.livePromptTrace } : {}),
    // `TInteractiveSessionOptions` is the framework's flat shape: the one place the value is spread.
    ...opts.providerOptions,
    modelAliases: PRODUCT_MODEL_ALIASES,
    // The session reads these when `/provider switch` hot-swaps. Absent, the switch throws
    // "Unknown provider: <name>. Currently supported: " with an EMPTY list — measured, not inferred.
    ...(opts.providerDefinitions ? { providerDefinitions: opts.providerDefinitions } : {}),
    ...(opts.resolveProviderCredential === undefined
      ? {}
      : { resolveProviderCredential: opts.resolveProviderCredential }),
    ...(opts.providerErrorGuidance !== undefined
      ? { providerErrorGuidance: opts.providerErrorGuidance }
      : {}),
    ...(opts.promptFileReferenceTag !== undefined
      ? { promptFileReferenceTag: opts.promptFileReferenceTag }
      : {}),
    ...(opts.modelCommandToolPrefix !== undefined
      ? { modelCommandToolPrefix: opts.modelCommandToolPrefix }
      : {}),
    ...(opts.subagentHookEnvironmentNames !== undefined
      ? { subagentHookEnvironmentNames: opts.subagentHookEnvironmentNames }
      : {}),
    ...(opts.observerFailureWarningCode !== undefined
      ? { observerFailureWarningCode: opts.observerFailureWarningCode }
      : {}),
    ...(opts.commandHookShell !== undefined ? { commandHookShell: opts.commandHookShell } : {}),
    ...(opts.bare === true ? { bare: true } : {}),
    ...(opts.skipConfiguredHooks === true ? { skipConfiguredHooks: true } : {}),
    ...(opts.projectAccess !== undefined ? { projectAccess: opts.projectAccess } : {}),
    ...ownEditCheckpointStore(opts),
    ...(opts.projectSettingsPaths !== undefined
      ? { projectSettingsPaths: opts.projectSettingsPaths }
      : {}),
    ...(opts.userSettingsSources !== undefined
      ? { userSettingsSources: opts.userSettingsSources }
      : {}),
    environment: opts.productRuntime.environment,
    ...(opts.contributionSources !== undefined
      ? { contributionSources: opts.contributionSources }
      : {}),
    ...(opts.skillRoots !== undefined ? { skillRoots: opts.skillRoots } : {}),
    ...(opts.taskContext !== undefined ? { taskContext: opts.taskContext } : {}),
    ...(opts.orgPolicy !== undefined ? { orgPolicy: opts.orgPolicy } : {}),
    // Forward the resolved model so `--model` takes effect in the served runtime session.
    ...(opts.model !== undefined ? { model: opts.model } : {}),
    ...(preset.outputStyle !== undefined ? { outputStyle: preset.outputStyle } : {}),
    permissionMode: args.permissionMode ?? preset.permissionMode,
    // A supervised session opens the grants its launcher handed over; each is checked this way.
    // One grant history for the run: every session it switches to shares it.
    ...(args.supervisedExternalEventGrants === true
      ? {
          externalEventVerifierFactory: createExternalEventVerifier,
          externalEventGrantHistory:
            opts.externalEventGrantHistory ?? createExternalEventGrantHistory(),
        }
      : {}),
    baselinePermissionAllow: opts.productRuntime.layout.baselinePermissionAllow,
    maxTurns: args.maxTurns,
    sessionStore: args.noSessionPersistence ? undefined : opts.sessionStore,
    disableSessionLoops: areSessionLoopsDisabled(opts.productRuntime.environment),
    resolveDefaultLoopPrompt: createLoopDefaultPromptResolver({
      productRuntime: opts.productRuntime,
      projectAccess: opts.projectAccess,
      userHome: opts.productRuntime.userHome ?? opts.productRuntime.layout.userRoot,
    }),
    resumeSessionId: opts.resumeSessionId,
    forkSession: args.forkSession,
    sessionName: args.sessionName,
    // A served session names itself after its first real turn; every session the pool builds from
    // these options does too. Print mode leaves it off.
    autoName: true,
    backgroundTaskRunners: opts.backgroundTaskRunners,
    subagentRunnerFactory: opts.subagentRunnerFactory,
    ...(opts.agentDefinitions !== undefined ? { agentDefinitions: opts.agentDefinitions } : {}),
    ...(opts.agentDefinitionRoots !== undefined
      ? { agentDefinitionRoots: opts.agentDefinitionRoots }
      : {}),
    ...(opts.pluginDirectories !== undefined ? { pluginDirectories: opts.pluginDirectories } : {}),
    ...(opts.additionalTools !== undefined ? { additionalTools: opts.additionalTools } : {}),
    ...(opts.defaultTools !== undefined ? { defaultTools: opts.defaultTools } : {}),
    ...(opts.toolExecutionPolicy !== undefined
      ? { toolExecutionPolicy: opts.toolExecutionPolicy }
      : {}),
    ...(opts.sandboxClient !== undefined ? { sandboxClient: opts.sandboxClient } : {}),
    ...(opts.toolCallHandoff !== undefined ? { toolCallHandoff: opts.toolCallHandoff } : {}),
    commandModules: opts.commandModules,
    commandHostAdapters: opts.commandHostAdapters,
    ...(opts.remoteCommandPolicy ? { remoteCommandPolicy: opts.remoteCommandPolicy } : {}),
    language: args.language,
    ...presetSessionFields(preset),
    ...(args.systemPrompt ? { systemPrompt: args.systemPrompt } : {}),
    ...(preset.agentName !== undefined ? { agentName: preset.agentName } : {}),
    ...(preset.activePresetId !== undefined ? { activePresetId: preset.activePresetId } : {}),
    ...(preset.persona !== undefined ? { persona: preset.persona } : {}),
    ...(preset.enableParallelSubagents !== undefined
      ? { enableParallelSubagents: preset.enableParallelSubagents }
      : {}),
    ...(preset.selfVerification !== undefined ? { selfVerification: preset.selfVerification } : {}),
    ...(preset.effort !== undefined ? { effort: preset.effort } : {}),
    ...(preset.temperature !== undefined ? { temperature: preset.temperature } : {}),
    ...(preset.maxOutputTokens !== undefined ? { maxOutputTokens: preset.maxOutputTokens } : {}),
    ...(preset.responseFormat !== undefined ? { responseFormat: preset.responseFormat } : {}),
    ...(preset.language !== undefined ? { language: preset.language } : {}),
    // Onto the SEED key, never onto `systemPrompt` — that one replaces the composed prompt.
    ...(preset.systemPrompt !== undefined ? { presetSystemPrompt: preset.systemPrompt } : {}),
    ...(preset.productSections !== undefined ? { productSections: preset.productSections } : {}),
    // Surface-resolved memory fields (empty ⇒ memory OFF).
    ...(opts.memorySessionOptions ?? {}),
    ...(opts.setupRequired === true ? { setupRequired: true } : {}),
  };
}

function ownEditCheckpointStore(
  opts: Pick<IServeModeOptions, 'createEditCheckpointStore'>,
): Pick<TInteractiveSessionOptions, 'editCheckpointStore'> {
  return opts.createEditCheckpointStore === undefined
    ? {}
    : { editCheckpointStore: opts.createEditCheckpointStore() };
}

/**
 * The options a pooled session is built with: the served session's, opening exactly the session
 * asked for — the launch's fork and name do not carry over — with its own checkpoint store.
 */
export function buildPooledSessionOptions(
  sessionOptions: TInteractiveSessionOptions,
  opts: Pick<IServeModeOptions, 'createEditCheckpointStore'>,
  resumeSessionId: string | undefined,
): TInteractiveSessionOptions {
  return {
    ...sessionOptions,
    ...ownEditCheckpointStore(opts),
    resumeSessionId,
    forkSession: undefined,
    sessionName: undefined,
    // What the owner accepted at launch was one record's bytes; a pooled session is another record.
    acceptedDigest: undefined,
    resumeAdmissionSignal: undefined,
  };
}

type TLocalActivity = ReturnType<InteractiveSession['getLocalActivityStatus']>;

/**
 * The activity of a runtime that keeps several sessions live: the most pressing of theirs. A prompt
 * waiting anywhere outranks work anywhere, which outranks idle; `undefined` (a session that cannot
 * say) outranks idle, so the runtime never reads idle while one of its sessions is unaccounted for.
 */
export function poolActivity(
  sessions: readonly Pick<InteractiveSession, 'getLocalActivityStatus'>[],
): TLocalActivity {
  const statuses = sessions.map((session) => session.getLocalActivityStatus());
  if (statuses.includes('needs-input')) return 'needs-input';
  if (statuses.includes('working')) return 'working';
  if (statuses.includes(undefined)) return undefined;
  return statuses.length > 0 ? 'idle' : undefined;
}

export function nextWaitingLoopAt(
  loops: readonly ISessionLoopState[],
  nowMs: number,
): string | undefined {
  let earliest: { at: string; millis: number } | undefined;
  for (const loop of loops) {
    if (loop.phase !== 'waiting' || loop.nextAllowedAt === undefined) continue;
    const millis = Date.parse(loop.nextAllowedAt);
    const expiry = Date.parse(loop.expiresAt);
    if (
      !Number.isFinite(millis) ||
      !Number.isFinite(expiry) ||
      new Date(millis).toISOString() !== loop.nextAllowedAt ||
      expiry <= nowMs ||
      millis >= expiry
    )
      continue;
    if (earliest === undefined || millis < earliest.millis)
      earliest = { at: loop.nextAllowedAt, millis };
  }
  return earliest?.at;
}

/**
 * A supervised session, a daemon included, is stopped by its own stop command, never by a client's
 * command: it serves every client attached to it, and nothing starts it again. Refusing here turns
 * the command's result into the refusal, so the client that ran it shows why. A command asks for a
 * restart only after saving its change (a language, a provider profile, a settings reset), so the
 * next start applies it.
 */
function daemonCommandProcess(productRuntime: ICliRuntimeContext): ICommandProcessAdapter {
  return {
    requestExit: () => {
      throw new Error(
        'A command does not stop the workspace daemon, which serves every client attached to it. ' +
          `Detach this client to leave. To stop the daemon, run ${productRuntime.config.identity.cliName} daemon stop; anything this ` +
          `command changed applies when you next run ${productRuntime.config.identity.cliName} daemon start.`,
      );
    },
    requestRestart: () => {
      throw new Error(
        'A command does not restart the workspace daemon, which serves every client attached to it. ' +
          `The change is saved and applies once you restart the daemon: run ${productRuntime.config.identity.cliName} daemon stop, ` +
          `then ${productRuntime.config.identity.cliName} daemon start.`,
      );
    },
  };
}

/** The same refusal for a supervised session that is not a daemon, naming the commands that stop and start one. */
function supervisedSessionCommandProcess(
  id: string,
  productRuntime: ICliRuntimeContext,
): ICommandProcessAdapter {
  return {
    requestExit: () => {
      throw new Error(
        'A command does not stop this supervised session, which serves every client attached to it. ' +
          `Detach this client to leave. To stop the session, run ${productRuntime.config.identity.cliName} session stop ${id}; anything ` +
          `this command changed applies to the next session you start with ${productRuntime.config.identity.cliName} session start --background.`,
      );
    },
    requestRestart: () => {
      throw new Error(
        'A command does not restart this supervised session, which serves every client attached to it. ' +
          `The change is saved and applies to a new session started with ${productRuntime.config.identity.cliName} session start --background; ` +
          `to end this one, run ${productRuntime.config.identity.cliName} session stop ${id}.`,
      );
    },
  };
}

/** The events after which a session's activity may have changed: a turn ending, a prompt settled. */
const ACTIVITY_EVENTS = ['complete', 'interrupted', 'error', 'prompt_resolved'] as const;

/** Calls `listener` whenever the activity of any of `sessions` may have changed; returns the way to stop. */
function watchSessionActivity(
  sessions: readonly InteractiveSession[],
  listener: () => void,
): () => void {
  for (const session of sessions) {
    for (const event of ACTIVITY_EVENTS) session.on(event, listener);
  }
  return () => {
    for (const session of sessions) {
      for (const event of ACTIVITY_EVENTS) session.off(event, listener);
    }
  };
}

/**
 * The failure an operator of `--observer-port` meets is a port that is already taken, and the
 * registry's startup error keeps its cause out of the message. Names the port and the cause for that
 * listener only, as the HTTP API's start does; any other failure passes through unchanged.
 */
export function observerStartFailure(
  error: unknown,
  observer: IServeModeOptions['observer'],
): Error | undefined {
  if (observer === undefined || !(error instanceof Error)) return undefined;
  if (error.name !== 'TransportStartupError') return undefined;
  if ((error as { transportName?: unknown }).transportName !== 'ws-observer') return undefined;
  const cause = (error as { cause?: unknown }).cause;
  return new Error(
    `Observer listener could not be served on 127.0.0.1:${observer.configuredPort}: ${
      cause instanceof Error ? cause.message : String(cause)
    }`,
  );
}

export async function runServeMode(opts: IServeModeOptions): Promise<void> {
  const { args } = opts;
  // The exchange with the spawner ran exactly when the start asked for it: the two cannot disagree here.
  if ((args.supervisedSpawnerPair === true) !== (opts.secureRuntime !== undefined)) {
    throw new Error('A runtime serves securely exactly when it answered its spawner pair.');
  }
  const secureRuntime = opts.secureRuntime;
  if (secureRuntime !== undefined) {
    const refusal = secureServeRefusal({
      http: opts.http !== undefined,
      observer: opts.observer !== undefined,
      open: args.open === true,
      externalEventGrants: args.supervisedExternalEventGrants === true,
      daemon: args.daemon === true,
    });
    // Before the host starts, so nothing was bound for a start that is refused.
    if (refusal !== undefined) throw new Error(refusal);
  }
  if (args.open && !process.stdout.isTTY) {
    throw new Error('Opening the monitor requires an interactive terminal for its access code.');
  }
  let pendingSignal: NodeJS.Signals | undefined;
  let settleFromSignal: ((reason: string) => void) | undefined;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (settleFromSignal) settleFromSignal(`received ${signal}`);
    else pendingSignal ??= signal;
  };
  // Transports can expose the session before startRuntimeHost settles; its owner already owns stop.
  // The native window owns this private runtime. Losing its pipe also covers an app crash.
  const ownerGone = () => onSignal('SIGTERM');
  if (args.computerUse) process.stdin.once('end', ownerGone).resume();
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  // A detached launcher's stderr pipe eventually closes when its short-lived parent exits.
  // That must not turn a later provider diagnostic into a fatal unhandled stream error.
  const onStderrError = (error: NodeJS.ErrnoException): void => {
    if (error.code !== 'EPIPE') throw error;
  };
  if (args.supervisedSessionId !== undefined) process.stderr.on('error', onStderrError);
  let secureWorkspaceFence: SecureWorkspaceRootFence | undefined;
  try {
    const runtimeOptions =
      args.supervisedExternalEventGrants === true && opts.externalEventGrantHistory === undefined
        ? {
            ...opts,
            externalEventGrantHistory: createExternalEventGrantHistory(
              createExternalEventReplayStore(opts.productRuntime.layout.userRoot),
            ),
          }
        : opts;
    const sessionOptions = buildServeSessionOptions(runtimeOptions);

    // Declared before the host starts: the directory is attached in `bindTransports`, ahead of the
    // first connection, and asks this whether the runtime is stopping.
    let settling = false;
    let externalEvents: ITuiExternalEventGrants | undefined;
    let pool: SessionPool<InteractiveSession> | undefined;
    const sessionDirectory = opts.sessionDirectory;
    const shutdown = (session: InteractiveSession, message: string): Promise<void> =>
      leaveSession(session, message, 'Serve', opts.shutdownTimer);
    const host = await startRuntimeHost({
      session: sessionOptions,
      transportRegistry: opts.transportRegistry,
      // When the pool owns the primary, it closes that session together with the rest.
      shutdown: (session, message) =>
        pool === undefined ? shutdown(session, message) : pool.shutdownAll(message),
      bindTransports: (slot) => {
        if (sessionDirectory !== undefined && sessionOptions.sessionStore !== undefined) {
          // The host's session is the pool's primary: every client starts on it, and what belongs to
          // the run — external-event grants, the supervised name — stays on it whichever session a
          // client moves to.
          const primary = slot.current;
          const live = new SessionPool<InteractiveSession>({
            primary,
            build: (resumeSessionId) =>
              buildRuntimeSession(buildPooledSessionOptions(sessionOptions, opts, resumeSessionId)),
            buildAccepted: (resumeSessionId, acceptedDigest, resumeAdmissionSignal) =>
              buildRuntimeSession({
                ...buildPooledSessionOptions(sessionOptions, opts, resumeSessionId),
                acceptedDigest,
                resumeAdmissionSignal,
                checkRestoredRecord: (record) => {
                  if (record.cwd !== opts.cwd) throw new Error('The session is no longer in this workspace.');
                  sessionOptions.checkRestoredRecord?.(record);
                },
              }),
            maxLive: SESSION_POOL_MAX_LIVE,
            shutdown,
          });
          pool = live;
          sessionDirectory.attach({
            pool: live,
            primary,
            store: sessionOptions.sessionStore,
            cwd: opts.cwd,
            ownerReviewHasUncancellableSandbox:
              'workspaceManifest' in sessionOptions && sessionOptions.workspaceManifest !== undefined,
            isStopping: () => settling,
          });
        }
        // A secure runtime serves no WebSocket: nothing is registered, so nothing can be started that
        // would admit whoever holds a token.
        if (secureRuntime === undefined) opts.bindTransports?.(slot);
      },
    }).catch((error: unknown) => {
      throw observerStartFailure(error, opts.observer) ?? error;
    });
    // The listeners are bound once the host has started. A token is never printed: of the URL that
    // carries it only the port is taken. A supervised runtime says it is ready on its own channel, and
    // its launcher shows whatever it wrote to stderr as the reason of a start that failed.
    const webSocketPort = /^ws:\/\/127\.0\.0\.1:(\d+)/u.exec(opts.getMonitorWsUrl?.() ?? '')?.[1];
    if (webSocketPort !== undefined && args.supervisedSessionId === undefined) {
      // An older CLI's ordinary listening line cannot attest desktop tool discovery.
      const line = args.computerUse
        ? `Computer Use ready on port ${webSocketPort}`
        : webSocketListeningLine(Number(webSocketPort));
      writeForProgram('launcher-log', `${line}\n`);
    }
    const observerPort = opts.observer?.boundPort();
    if (observerPort !== undefined) {
      writeErrorText(`Observer listening on ws://127.0.0.1:${observerPort} (read-only)\n`);
    }
    // Started before anything waits on the host, so a port that cannot be served fails the start
    // instead of leaving a runtime its HTTP clients cannot reach.
    let httpEndpoint: IServeHttpHost | undefined;
    if (opts.http !== undefined) {
      const http = opts.http;
      try {
        httpEndpoint = await startListener(SECURE_SURFACES['serve-http'], productSecureMode(opts.productRuntime), () =>
          startServeHttpHost({
            port: http.port,
            ...(http.remote !== undefined ? { remote: http.remote } : { token: http.token }),
            session: () => host.session.current,
            onStreamFailure: (error) => {
              writeErrorLine(`HTTP API stream failed: ${error.message}`);
            },
            onRefusal: (record) => {
              writeErrorText(
                `HTTP API refused: ${record.refusal} (${record.remote}${record.throttled ? ', throttled' : ''})\n`,
              );
            },
          }),
        );
      } catch (error) {
        await host.shutdown('HTTP API could not be served').catch(() => undefined);
        throw new Error(
          `HTTP API could not be served on ${opts.http.remote?.host ?? '127.0.0.1'}:${opts.http.port}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      writeErrorText(
        opts.http.remote !== undefined
          ? `HTTP API listening on ${httpEndpoint.listening} for ${httpEndpoint.url}; authorization server: ${opts.http.remote.issuer}\n`
          : `HTTP API served at ${httpEndpoint.url}\n`,
      );
    }
    /** Every session this runtime keeps live, the primary first. */
    const liveSessions = (): InteractiveSession[] => {
      const primary = host.session.current;
      const others = (pool?.listLive() ?? [])
        .map((entry) => entry.session)
        .filter((session) => session !== primary);
      return [primary, ...others];
    };

    // With `--serve --open`, the CLI serves its OWN monitor SPA over localhost HTTP (a localhost-origin
    // surface) and opens it — gated on `--open` so the GUI sidecar's plain `--serve` path is unaffected. The WS
    // URL is resolved AFTER the host started (the bound port is only known then).
    let monitorUi: IMonitorUiServer | null = null;
    try {
      if (args.open) {
        const wsUrl = opts.getMonitorWsUrl?.();
        const webRoot = resolveProductWebRoot(opts.productRuntime);
        if (wsUrl && webRoot) {
          monitorUi = await startListener(SECURE_SURFACES['serve-monitor'], productSecureMode(opts.productRuntime), () =>
            startMonitorUiServer(webRoot, wsUrl, opts.productRuntime),
          );
          writeText(servedAtMessage(monitorUi.url, opts.productRuntime));
          writeText(`Monitor access code: ${monitorUi.accessCode}\n`);
          openInBrowser(monitorUi.url);
        } else if (!webRoot) {
          writeErrorText(
            `${opts.productRuntime.config.identity.displayName} web assets not found (dist/web) — run a full CLI build.\n`,
          );
        }
      }
    } catch (error) {
      await monitorUi?.close().catch(() => undefined);
      await httpEndpoint?.stop().catch(() => undefined);
      await host.shutdown('Monitor could not be served').catch(() => undefined);
      throw error;
    }

    // Stay alive until the supervisor (e.g. apps/agent-app on window close) signals — or a
    // host-executed session-exit/-restart action fires — then tear down cleanly.
    let supervisedControl: ISupervisedControl | undefined;
    let disarmUncertifiedStop: (() => void) | undefined;
    let eventEndpoint: IExternalEventHttpHost | undefined;
    let eventPort: number | undefined;
    let requestSettle: (reason: string) => void = () => undefined;
    const readinessAbort = new AbortController();
    const lifetime = new Promise<void>((resolve) => {
      const settle = (reason: string): void => {
        if (settling) return;
        settling = true;
        readinessAbort.abort();
        disarmUncertifiedStop?.();
        void Promise.resolve(monitorUi?.close())
          .catch(() => {})
          .then(() => httpEndpoint?.stop())
          .catch(() => undefined)
          .then(() => eventEndpoint?.stop())
          .catch(() => undefined)
          .then(() => externalEvents?.close())
          .catch(() => undefined)
          .then(() => host.shutdown(reason))
          .catch(() => undefined)
          .then(() => supervisedControl?.close())
          .finally(() => resolve());
      };
      requestSettle = settle;
      settleFromSignal = settle;
      // A nonzero runner result is a normal typed outcome, not an exception. The failure wait resolves
      // immediately for the first such record and does not wait for an unrelated runner that remains
      // alive. No runners/all-success/stop abandonment resolve `undefined` and leave serve mode alive.
      void settleOnServeTransportFailure(
        host,
        {
          setExitCode: (code) => {
            process.exitCode = code;
          },
          writeError: (message) => {
            writeErrorText(message);
          },
        },
        settle,
      );
      // Late-bound serve-mode process adapter. A host-executed exit or
      // restart terminates the SHARED host serving ALL attached surfaces — the deliberate
      // local == remote decision: a remote driver is a full driver; a surface that only
      // wants to detach disconnects. The teardown is deferred one flush window so the in-flight
      // `command_result` reaches the requesting surface before the transports close. Restart ==
      // graceful exit here (the supervisor — e.g. the GUI sidecar — owns relaunching). A supervised
      // session, a daemon included, is the exception: nothing relaunches it, and it serves every
      // client attached to it.
      const COMMAND_TEARDOWN_FLUSH_MS = 500;
      const scheduleSettle = (reason: string): void => {
        const timer = setTimeout(() => settle(reason), COMMAND_TEARDOWN_FLUSH_MS);
        timer.unref?.();
      };
      opts.commandHostAdapters.process =
        args.daemon === true
          ? daemonCommandProcess(opts.productRuntime)
          : args.supervisedSessionId !== undefined
            ? supervisedSessionCommandProcess(args.supervisedSessionId, opts.productRuntime)
            : {
                requestExit: (reason) =>
                  scheduleSettle(`command exit${reason ? ` (${reason})` : ''}`),
                requestRestart: (_reason, message) => scheduleSettle(`command restart: ${message}`),
              };
    });
    if (pendingSignal !== undefined) requestSettle(`received ${pendingSignal}`);
    if (args.supervisedSessionId !== undefined && !settling) {
      try {
        // A daemon exists to hand its owner a WebSocket URL; one without an endpoint would only block
        // every later start in its workspace, so it does not become ready.
        if (args.daemon === true && opts.getMonitorWsUrl?.() === undefined)
          throw new DaemonNoEndpointError();
        const supervisedCwd = canonicalDirectory(opts.cwd);
        if (secureRuntime !== undefined) {
          const endpoint = await ensureWorkspaceRootBroker(opts.productRuntime);
          secureWorkspaceFence = new SecureWorkspaceRootFence(
            secureWorkspaceRoot(supervisedCwd, opts.projectAccess?.identity),
            endpoint, opts.projectAccess?.status === 'trusted', undefined,
            { timeoutMs: opts.productRuntime.brokerTimeoutMs },
          );
        }
        let linkedPr: ISupervisedPr | undefined;
        let custody: RuntimeCustody | undefined;
        // Every grant the launcher handed over is open before readiness, or the start fails.
        if (args.supervisedExternalEventGrants === true) {
          const root = opts.supervisedRoot ?? resolveSupervisedDirectory(opts.productRuntime);
          const grants = takeSupervisedGrantHandoff(root, args.supervisedSessionId);
          // Refusals are recorded by the endpoint that answered them, settlements by the session.
          const audit = createExternalEventAuditRing(
            ensureSupervisedAuditDirectory(root),
            args.supervisedSessionId,
          );
          const opened = createRebindableExternalEventGrants(grants, (record) => {
            if ('settlement' in record) audit(record);
          });
          await opened.bind(host.session.current);
          externalEvents = opened;
          try {
            const endpoint = createExternalEventHttpHost({
              grants,
              receive: (grantId, delivery) => opened.receive(grantId, delivery),
              countRefusal: (grantId, refusal) => opened.countRefusal(grantId, refusal),
              port: args.externalEventPort ?? 0,
              ...(args.externalEventTrustedProxies !== undefined
                ? { trustedProxies: args.externalEventTrustedProxies }
                : {}),
              audit,
            });
            ({ port: eventPort } = await startListener(SECURE_SURFACES['external-events'], productSecureMode(opts.productRuntime), () =>
              endpoint.start(),
            ));
            eventEndpoint = endpoint;
          } catch {
            throw new ExternalEventEndpointError();
          }
        }
        const grantHost = externalEvents;
        if (grantHost !== undefined) {
          opts.commandHostAdapters.externalEvents = {
            list: () => grantHost.adapter.list(),
            revoke: (grantId) => grantHost.adapter.revoke(grantId),
          };
        }
        const supervisedSessionId = args.supervisedSessionId;
        // A terminal on this host may attach over the guarded control socket. It never becomes an
        // operator approver: this process has no terminal, so mesh admissions stay refused. Each
        // attached terminal binds to the sessions as a WebSocket client does, so a switch it makes
        // moves that terminal alone.
        const attachTarget =
          pool !== undefined && sessionDirectory !== undefined
            ? { binder: sessionDirectory }
            : { session: host.session };
        // A secure runtime's custody decides who is admitted on its control socket and whether its
        // keys are open; it needs what a bound link reaches, which is known only here.
        custody =
          secureRuntime === undefined
            ? undefined
            : new RuntimeCustody({
                identity: secureRuntime.identity,
                holder: secureRuntime.holder,
                attachTarget,
                ...(secureWorkspaceFence ? { workspaceFence: secureWorkspaceFence } : {}),
                restricted: opts.projectAccess?.status === 'restricted',
                ...(opts.productRuntime.linkHandshakeTimeoutMs === undefined
                  ? {}
                  : { handshakeTimeoutMs: opts.productRuntime.linkHandshakeTimeoutMs }),
              });
        supervisedControl = await startListener(SECURE_SURFACES['control-socket'], productSecureMode(opts.productRuntime), () =>
          startSupervisedControl({
            id: supervisedSessionId,
            onStop: () => requestSettle('supervised session stopped'),
            root: opts.supervisedRoot ?? resolveSupervisedDirectory(opts.productRuntime),
            observe: {
              // Activity and the next loop cover every live session, so a session no client is on that
              // still works keeps the runtime from reading idle.
              activity: () => (settling ? undefined : poolActivity(liveSessions())),
              cwd: () => (settling ? undefined : supervisedCwd),
              nextLoopAt: () =>
                settling || sessionOptions.disableSessionLoops
                  ? undefined
                  : nextWaitingLoopAt(
                      liveSessions().flatMap((session) => session.listSelfPacedLoops()),
                      Date.now(),
                    ),
              name: () => (settling ? undefined : host.session.current.getName()),
            },
            rename: (name) => {
              if (settling) throw new Error('Supervised runtime is stopping.');
              host.session.current.setName(name);
            },
            pr: {
              get: () => (settling ? undefined : linkedPr),
              set: (value) => {
                if (settling) throw new Error('Supervised runtime is stopping.');
                linkedPr = value;
              },
            },
            ...(grantHost === undefined
              ? {}
              : {
                  externalEvents: {
                    list: () => grantHost.adapter.list(),
                    revoke: (grantId) => {
                      if (settling) throw new Error('Supervised runtime is stopping.');
                      return grantHost.adapter.revoke(grantId);
                    },
                  },
                }),
            attachTarget,
            // A daemon hands its owner the URL its transport is served on, token included, so a
            // client in this workspace can connect to it instead of starting a runtime of its own.
            ...(args.daemon === true
              ? {
                  daemon: {
                    url: () => (settling ? undefined : opts.getMonitorWsUrl?.()),
                    restricted: opts.projectAccess?.status === 'restricted',
                  },
                }
              : {}),
            ...(custody === undefined ? {} : { admission: custody.admission }),
          }),
        );
        if (settling) throw new Error('Supervised runtime stopped before readiness.');
        await acknowledgeSupervisedStartup(
          args.supervisedSessionId,
          readinessAbort.signal,
          undefined,
          grantHost === undefined || eventPort === undefined
            ? undefined
            : { grants: grantHost.adapter.list().map((grant) => grant.grantId), eventPort },
        );
        if (settling) throw new Error('Supervised runtime stopped during readiness.');
        if (custody !== undefined) {
          const watched = custody;
          disarmUncertifiedStop = armUncertifiedStop({
            custody: watched,
            stop: (reason) => requestSettle(`secure runtime stopped: ${reason}`),
            isBusy: () => poolActivity(liveSessions()) !== 'idle',
            onActivity: (listener) => watchSessionActivity(liveSessions(), listener),
          });
        }
      } catch (error) {
        const launchedForThisSession = process.argv.some((arg, index) =>
          arg === `--supervised-session-id=${args.supervisedSessionId}` ||
          (arg === '--supervised-session-id' && process.argv[index + 1] === args.supervisedSessionId));
        if (launchedForThisSession && process.connected && process.send) {
          try {
            const refusal =
              error instanceof ExternalEventGrantRefusedError
                ? { code: 'grant-refused', grant: error.grantId }
                : error instanceof ExternalEventEndpointError
                  ? { code: 'events-endpoint-failed' }
                  : error instanceof DaemonNoEndpointError
                    ? { code: 'daemon-no-endpoint' }
                    : error instanceof SupervisedControlPathTooLongError
                      ? { code: 'control-path-too-long', directory: error.directory }
                      : { code: 'startup-failed' };
            process.send({ kind: 'error', id: args.supervisedSessionId, ...refusal }, () => {
              // The parent may already have disconnected; failure reporting is best-effort only.
            });
          } catch {
            // A closed readiness channel cannot prevent host/control cleanup below.
          }
        }
        requestSettle('supervised session startup failed');
        await supervisedControl?.close();
        await lifetime;
        throw error;
      }
    }
    await lifetime;
  } finally {
    secureWorkspaceFence?.close();
    if (args.computerUse) process.stdin.off('end', ownerGone).pause();
    process.off('SIGTERM', onSignal);
    process.off('SIGINT', onSignal);
    if (args.supervisedSessionId !== undefined) process.stderr.off('error', onStderrError);
  }
}

/** The external-event endpoint could not listen on its port; the start fails naming only that. */
class ExternalEventEndpointError extends Error {
  constructor() {
    super('External event endpoint could not be served on its port.');
    this.name = 'ExternalEventEndpointError';
  }
}

/** A daemon's WebSocket transport is not served, so it has no URL to hand its owner. */
class DaemonNoEndpointError extends Error {
  constructor() {
    super('The daemon has no WebSocket endpoint.');
    this.name = 'DaemonNoEndpointError';
  }
}

/** What a runtime tells its launcher about the external events it was handed. */
export interface IOpenedExternalEvents {
  /** The labels of the grants it opened, so the launcher can check them. */
  readonly grants: readonly string[];
  /** The loopback port their endpoint is bound to. */
  readonly eventPort: number;
}

export interface ISupervisedReadinessChannel {
  send(
    message: { kind: 'ready' | 'acknowledged'; id: string } & Partial<IOpenedExternalEvents>,
    done: (error?: Error | null) => void,
  ): void;
  onMessage(listener: (message: unknown) => void): void;
  offMessage(listener: (message: unknown) => void): void;
  onDisconnect(listener: () => void): void;
  offDisconnect(listener: () => void): void;
}

function processReadinessChannel(): ISupervisedReadinessChannel {
  if (!process.send) throw new Error('Supervised serve mode requires a parent readiness channel.');
  return {
    send: (message, done) => {
      process.send?.(message, done);
    },
    onMessage: (listener) => {
      process.on('message', listener);
    },
    offMessage: (listener) => {
      process.off('message', listener);
    },
    onDisconnect: (listener) => {
      process.on('disconnect', listener);
    },
    offDisconnect: (listener) => {
      process.off('disconnect', listener);
    },
  };
}

/**
 * The launcher must receive readiness and acknowledge it before this runtime detaches. The wait has no
 * limit of its own: a launcher that is gone closes the channel, and one that is there owns the start's
 * deadline and ends this process with it.
 */
export async function acknowledgeSupervisedStartup(
  id: string,
  signal: AbortSignal,
  channel: ISupervisedReadinessChannel = processReadinessChannel(),
  externalEvents?: IOpenedExternalEvents,
): Promise<void> {
  if (signal.aborted) throw new Error('Supervised runtime stopped before readiness.');
  await new Promise<void>((resolve, reject) => {
    let done = false;
    let acknowledged = false;
    const finish = (action: () => void): void => {
      if (done) return;
      done = true;
      channel.offMessage(onMessage);
      channel.offDisconnect(onDisconnect);
      signal.removeEventListener('abort', onAbort);
      action();
    };
    const onMessage = (message: unknown): void => {
      if (signal.aborted) {
        finish(() => reject(new Error('Supervised runtime stopped during readiness.')));
        return;
      }
      if (
        typeof message !== 'object' ||
        message === null ||
        !('kind' in message) ||
        !('id' in message) ||
        message.kind !== 'ack' ||
        message.id !== id
      ) {
        finish(() => reject(new Error('Supervised startup acknowledgement was invalid.')));
        return;
      }
      acknowledged = true;
      channel.send({ kind: 'acknowledged', id }, (error) => {
        if (signal.aborted || error)
          finish(() => reject(new Error('Supervised startup acknowledgement could not be sent.')));
        else finish(resolve);
      });
    };
    const onAbort = (): void =>
      finish(() => reject(new Error('Supervised runtime stopped during readiness.')));
    // A launcher that has acknowledged lets go as soon as it hears this runtime's answer, and on Windows
    // that can be told here before the send of the answer is.
    const onDisconnect = (): void =>
      finish(() => {
        if (acknowledged) resolve();
        else reject(new Error('Supervised launcher closed before acknowledgement.'));
      });
    channel.onMessage(onMessage);
    channel.onDisconnect(onDisconnect);
    signal.addEventListener('abort', onAbort, { once: true });
    channel.send({ kind: 'ready', id, ...externalEvents }, (error) => {
      if (error) finish(() => reject(new Error('Supervised readiness could not be sent.')));
    });
  });
}
