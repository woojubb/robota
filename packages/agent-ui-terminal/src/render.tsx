/**
 * Ink render entry point.
 */

import chalk from 'chalk';
import React from 'react';

import App from './App.js';
import { AttentionTracker } from './attention/attention-tracker.js';
import { FocusReportingStdin } from './attention/focus-input-filter.js';
import { createTerminalModeHooks } from './terminal-mode-hooks.js';
import { KeybindingsProvider } from './keybindings/keybindings-context.js';
import { InputReadinessProvider } from './input-readiness-context.js';
import { openTerminalInput } from './open-terminal-input.js';
import { ProductDisplayNameProvider } from './product-display-name-context.js';
import { renderTree } from './render-tree.js';
import { sessionLeftNotice } from './session-left-notice.js';
import { writeScreenReaderAnnouncement } from './screen-reader-announcement.js';
import { ScreenReaderProvider } from './screen-reader-context.js';
import { ScreenReaderPacingProvider } from './screen-reader-pacing-context.js';
import { awaitStartupQuietPeriod, resolvePacing } from './screen-reader-pacing.js';
import type { IScreenReaderPacingOverrides } from './screen-reader-pacing.js';
import { createParkedStdout, toPacingPort } from './screen-reader-stdout.js';
import { isInteractiveColorTerminal, supportsFocusReporting } from './terminal-capabilities.js';
import { TerminalCapabilitiesProvider } from './terminal-capabilities-context.js';
import type { ITerminalCapabilityOverrides } from './terminal-capabilities-context.js';
import { createFocusReportingWriter } from './terminal-focus-reporting.js';
import { TerminalHandoffController } from './terminal-handoff-controller.js';
import { sessionProviderOptions } from '@robota-sdk/agent-framework';
import { TuiInteractionChannel } from './TuiInteractionChannel.js';
import { WireTuiChannel } from './wire-tui-channel.js';

import type {
  IAttachedSessionConnection,
  TAttachedSessionEnd,
} from './attached-session-connection.js';
import type { IAttentionSource } from './attention/attention-tracker.js';
import type { IKeybindingsSource } from './keybindings/node-keybindings-source.js';
import type { TScreenReaderChannel } from './screen-reader-announcement.js';
import type { IThemeRegistry } from './theme/theme-registry.js';
import type { ITuiAppChannelPort } from './tui-app-channel-port.js';
import type { ITuiCliAdapter } from './tui-cli-adapter.js';
import type { ITuiInteractionChannelOptions } from './TuiInteractionChannel.js';
import type { ITuiClientCommands } from './wire-tui-client-commands.js';
import type {
  TProviderCredentialResolver,
  IToolWithEventService,
  TProviderDefinition,
} from '@robota-sdk/agent-core';
import type { TPermissionMode } from '@robota-sdk/agent-core';
import type {
  IBackgroundTaskRunner,
  ICommandHostAdapters,
  IFrameworkHost,
  IOutputStylePrompt,
  ICommandModule,
  IRemoteCommandPolicy,
  TSubagentRunnerFactory,
  IAgentDefinition,
  TShellExecFn,
  CommandRegistry,
  IMemoryStore,
  IPromptHistoryOptions,
  IAutomaticMemoryConfig,
  IPerTurnRecallConfig,
  TWorkspaceProjectAccess,
  IEditCheckpointStore,
  TInteractiveSessionOptions,
  IOrgPolicy,
  IProviderErrorGuidance,
  IProjectSettingsPath,
  IContributionSource,
  ISkillRootDescriptor,
  IHostSettingsSource,
  IToolCallHandoffPolicy,
  ICreateSessionOptions,
  ILivePromptTracePort,
  TSessionProviderOptions,
  TSessionShutdownOutcome,
} from '@robota-sdk/agent-framework';
import type { TReducedMotionOverride } from '@robota-sdk/agent-interface/command';
import type {
  IInteractiveSessionStore,
  IPromptHistorySource,
} from '@robota-sdk/agent-interface/session';
import type { ITransportRegistryView } from '@robota-sdk/agent-interface/transport';

/**
 * The provider is the seam's: a model-step provider, or a managed one that runs its own loop and so
 * needs `execution.journals`. The options carry it on by reference, never field by field.
 */
export type IRenderOptions = IRenderOptionsBase & TSessionProviderOptions;

export interface IRenderOptionsBase {
  /** The platform the TUI's sessions run on; `{}` is a host with nothing to lend. */
  host: IFrameworkHost;
  cwd: string;
  livePromptTrace?: ILivePromptTracePort;
  /** Product identity for terminal labels, title, and host-facing copy. */
  productDisplayName?: string;
  modelCommandToolPrefix?: string;
  subagentHookEnvironmentNames?: ICreateSessionOptions['subagentHookEnvironmentNames'];
  observerFailureWarningCode?: ICreateSessionOptions['observerFailureWarningCode'];
  commandHookShell?: string;
  /** Skip instruction files and plugin discovery (`--safe-mode`). */
  bare?: boolean;
  /** Run no hook the settings layers declare (`--safe-mode`). */
  skipConfiguredHooks?: boolean;
  promptFileReferenceTag?: string;
  providerErrorGuidance?: IProviderErrorGuidance;
  projectAccess?: TWorkspaceProjectAccess;
  projectSettingsPaths?: readonly IProjectSettingsPath[];
  baselinePermissionAllow?: readonly string[];
  /** Host-selected task-context root; absent means no framework task-directory scan. */
  taskContext?: { readonly enabled?: boolean; readonly dir?: string };
  contributionSources?: readonly IContributionSource[];
  skillRoots?: readonly ISkillRootDescriptor[];
  userSettingsSources?: readonly IHostSettingsSource[];
  environment?: Readonly<Record<string, string | undefined>>;
  resolveProviderCredential?: TProviderCredentialResolver;
  /**
   * The org policy, forwarded to the session so `blockedCommands` is
   * enforced on the direct CLI path as well as under `--serve`.
   *
   * DECLARED, not merely spread through: `toChannelOptions` below copies field by field, so it
   * drops a field this type does not have. A shell that forwards the policy with a conditional
   * spread would not hear of that, because a spread bypasses TypeScript's excess-property check;
   * written plainly, a missing declaration does not compile.
   */
  orgPolicy?: IOrgPolicy | undefined;
  /**
   * Builds the authority- and permission-backed edit checkpoint store for one session; absent, no
   * session keeps checkpoints. A factory, not a store: a session switch builds the next channel
   * while the old session may still be finishing a turn, and a store holds one turn in progress.
   */
  createEditCheckpointStore?: () => IEditCheckpointStore;
  /** The host's way to build each external-event grant's verifier; absent, no grant opens. */
  externalEventVerifierFactory?: TInteractiveSessionOptions['externalEventVerifierFactory'];
  /**
   * The run's grant history, handed to every session this TUI builds so a switch replays no
   * spent token and resets no rate. DECLARED for the reason `orgPolicy` above is.
   */
  externalEventGrantHistory?: TInteractiveSessionOptions['externalEventGrantHistory'];
  providerOverride?: string | undefined;
  /**
   * Forwarded to the session so `/provider switch` can construct the provider it switches TO.
   *
   * The session cannot discover these — they are assembled at the composition root from the provider
   * packages. Without them the hot-swap throws with an empty supported-list, which is the failure
   * this option exists to prevent rather than a nicety.
   */
  providerDefinitions?: readonly TProviderDefinition[];
  providerType?: string | undefined;
  modelId?: string;
  /** Resolves a short model name in an agent definition or fork skill to a full model id. */
  modelAliases?: ITuiInteractionChannelOptions['modelAliases'];
  /** Resolved provider-neutral response style. */
  outputStyle?: IOutputStylePrompt;
  /** Resolved preset effort, forwarded to the session's `effort` seam. */
  effort?: ITuiInteractionChannelOptions['effort'];
  temperature?: number;
  maxOutputTokens?: number;
  /** Preset prompt seed, distinct from the replacing `systemPrompt` option. */
  presetSystemPrompt?: string;
  /** The product's own prompt sections, kept through a live preset switch. */
  productSections?: ITuiInteractionChannelOptions['productSections'];
  /** CLI-sourced additive prompt text, composed before the TUI is rendered. */
  appendSystemPrompt?: string;
  responseFormat?: ITuiInteractionChannelOptions['responseFormat'];
  language?: string;
  permissionMode?: TPermissionMode;
  maxTurns?: number;
  allowedTools?: readonly string[];
  deniedTools?: readonly string[];
  version?: string;
  sessionStore?: IInteractiveSessionStore;
  disableSessionLoops?: boolean;
  resolveDefaultLoopPrompt?: () => string;
  resumeSessionId?: string;
  /**
   * The SHA-256 of the stored record bytes the person accepted as theirs for `resumeSessionId`. Over a
   * store that seals, a resumed record that is not shown to be the owner's is resumed only if it is
   * exactly these bytes; the product shell sets it once the person has said the record is theirs.
   * Applies to the startup session only: a later switch carries the digest of its own pick.
   */
  acceptedDigest?: string;
  showSessionPickerOnStart?: boolean;
  /** Text a deep link prefilled into the composer. Never submitted on its own. */
  initialInput?: string;
  /** Where that text came from; `external-link` renders the provenance notice. */
  initialInputOrigin?: 'external-link';
  forkSession?: boolean;
  /** The startup session is the target of a `/cd` from this directory. */
  workspaceMovedFrom?: string;
  sessionName?: string;
  backgroundTaskRunners?: IBackgroundTaskRunner[];
  /** The tool-call handoff policy the composition root computed for this runtime. */
  toolCallHandoff?: IToolCallHandoffPolicy;
  subagentRunnerFactory?: TSubagentRunnerFactory;
  /**
   * Subagent definitions contributed by the composition root (the capability packs
   * `assembleProduct` merged). Forwarded to the session's `agentDefinitions` seam; absent ⇒ unchanged.
   */
  agentDefinitions?: readonly IAgentDefinition[];
  agentDefinitionRoots?: readonly string[];
  pluginDirectories?: { readonly user?: string; readonly project?: string };
  /**
   * Tools contributed by the composition root (the capability packs `assembleProduct` merged)
   * and, when the profile hands the packs the whole tool surface, the suppressed framework default tier
   * (`defaultTools: []`). Forwarded to the session's tool-composition seam; absent ⇒ unchanged.
   */
  additionalTools?: IToolWithEventService[];
  defaultTools?: readonly IToolWithEventService[];
  /** The sandbox the shell tools run under, so the session can let a confined command skip the prompt. */
  sandboxClient?: ICreateSessionOptions['sandboxClient'];
  toolExecutionPolicy?: ICreateSessionOptions['toolExecutionPolicy'];
  commandModules?: readonly ICommandModule[];
  commandHostAdapters?: ICommandHostAdapters;
  shellExec?: TShellExecFn;
  /** Optional remote-command policy (allow-by-default; local == remote). */
  remoteCommandPolicy?: IRemoteCommandPolicy;
  startupUpdateNotice?: Promise<string | undefined>;
  transportRegistry?: ITransportRegistryView;
  bindTransports?: ITuiInteractionChannelOptions['bindTransports'];
  cliAdapter: ITuiCliAdapter;
  reloadPluginCommandSource?: (registry: CommandRegistry) => void;
  agentName?: string;
  /** Active preset id selected at startup (runtime state). Defaults to 'default'. */
  activePresetId?: string;
  /** Preset persona block composed as a `source: 'persona'` system-prompt section (priority 5). */
  persona?: string;
  /** Preset execution capability: activate agent runtime + subagent/background dispatch. */
  enableParallelSubagents?: boolean;
  /** Preset execution capability: run a post-task self-verification step. */
  selfVerification?: boolean;
  /**
   * Called with each live channel (including session-switch re-creations). Lets the embedding
   * product wire process-level concerns (error routing into the live session).
   */
  onChannelReady?: (channel: TuiInteractionChannel) => void;
  /**
   * Optional durable-memory store injected by the surface (agent-cli). Forwarded to the
   * channel → `buildRuntimeSession`; absent ⇒ memory OFF. Enablement is surface-owned.
   */
  memoryStore?: IMemoryStore;
  /** Optional automatic post-turn capture policy (absent ⇒ capture OFF). */
  automaticMemory?: IAutomaticMemoryConfig;
  /** Optional per-turn recall policy (absent ⇒ recall OFF, startup-only injection). */
  recallMemory?: IPerTurnRecallConfig;
  /**
   * The resolved screen-reader mode. DECLARED, not spread through — `toChannelOptions`
   * below copies field by field, so an undeclared field compiles, arrives and is silently dropped
   * (the containment hazard the `orgPolicy` comment above records). Absent ⇒ mode OFF.
   */
  screenReader?: boolean | undefined;
  /** Host-selected raw timing overrides; absent values use the renderer's defaults. */
  screenReaderPacing?: IScreenReaderPacingOverrides;
  /** Host-selected cursor and turn-mark overrides; absent values use terminal detection. */
  terminalCapabilities?: ITerminalCapabilityOverrides;
  /** Which input turned the mode on — printed in the confirmation line. */
  screenReaderChannel?: TScreenReaderChannel | undefined;
  /** Mode off, but the environment suggests a reader is running ⇒ one advisory line. */
  screenReaderHint?: boolean | undefined;
  /** One watched source shared with the optional `/keybindings` command. */
  keybindingsSource?: IKeybindingsSource;
  /**
   * The theme catalogue this run renders from, shared with the optional `/theme`
   * command. DECLARED, not spread — see the `screenReader` note above. Absent ⇒ the built-ins.
   */
  themeRegistry?: IThemeRegistry;
  /** Reduced motion as the product shell resolved it (settings ← env ← flag). */
  reducedMotion?: boolean | undefined;
  /** Which tier decided it, when that was not the settings. */
  reducedMotionOverride?: TReducedMotionOverride | undefined;
  /**
   * The focus-reporting override the product shell resolved from its own environment.
   * `true` forces DECSET 1004 on, `false` is the kill switch, absent ⇒ on for an interactive TTY.
   */
  focusReporting?: boolean | undefined;
  /**
   * Prompt history, resolved by the product shell. `promptHistory` is the session-side
   * writer (forwarded to the channel like `memoryStore`); `promptHistorySource` and
   * `promptHistoryProject` feed the input area's Ctrl+R search. DECLARED, not spread through — the
   * projection below copies field by field. Absent ⇒ nothing is written and `ctrl+r` is inert.
   */
  promptHistory?: IPromptHistoryOptions;
  promptHistorySource?: IPromptHistorySource;
  promptHistoryProject?: string;
}

/** Map render options to TuiInteractionChannel constructor options. */
export function toChannelOptions(
  options: IRenderOptions,
  resumeSessionId?: string,
  acceptedDigest?: string,
): ConstructorParameters<typeof TuiInteractionChannel>[0] {
  return {
    host: options.host,
    cwd: options.cwd,
    ...(options.livePromptTrace ? { livePromptTrace: options.livePromptTrace } : {}),
    ...sessionProviderOptions(options),
    ...(options.providerErrorGuidance !== undefined
      ? { providerErrorGuidance: options.providerErrorGuidance }
      : {}),
    ...(options.promptFileReferenceTag !== undefined
      ? { promptFileReferenceTag: options.promptFileReferenceTag }
      : {}),
    ...(options.modelCommandToolPrefix !== undefined
      ? { modelCommandToolPrefix: options.modelCommandToolPrefix }
      : {}),
    ...(options.subagentHookEnvironmentNames !== undefined
      ? { subagentHookEnvironmentNames: options.subagentHookEnvironmentNames }
      : {}),
    ...(options.observerFailureWarningCode !== undefined
      ? { observerFailureWarningCode: options.observerFailureWarningCode }
      : {}),
    ...(options.commandHookShell !== undefined
      ? { commandHookShell: options.commandHookShell }
      : {}),
    ...(options.bare === true ? { bare: true } : {}),
    ...(options.skipConfiguredHooks === true ? { skipConfiguredHooks: true } : {}),
    ...(options.projectAccess !== undefined ? { projectAccess: options.projectAccess } : {}),
    ...(options.projectSettingsPaths !== undefined
      ? { projectSettingsPaths: options.projectSettingsPaths }
      : {}),
    ...(options.baselinePermissionAllow !== undefined
      ? { baselinePermissionAllow: options.baselinePermissionAllow }
      : {}),
    ...(options.taskContext !== undefined ? { taskContext: options.taskContext } : {}),
    ...(options.contributionSources !== undefined
      ? { contributionSources: options.contributionSources }
      : {}),
    ...(options.skillRoots !== undefined ? { skillRoots: options.skillRoots } : {}),
    ...(options.userSettingsSources !== undefined
      ? { userSettingsSources: options.userSettingsSources }
      : {}),
    ...(options.environment !== undefined ? { environment: options.environment } : {}),
    ...(options.resolveProviderCredential !== undefined
      ? { resolveProviderCredential: options.resolveProviderCredential }
      : {}),
    ...(options.orgPolicy !== undefined ? { orgPolicy: options.orgPolicy } : {}),
    ...(options.externalEventVerifierFactory !== undefined
      ? { externalEventVerifierFactory: options.externalEventVerifierFactory }
      : {}),
    ...(options.externalEventGrantHistory !== undefined
      ? { externalEventGrantHistory: options.externalEventGrantHistory }
      : {}),
    ...(options.providerDefinitions ? { providerDefinitions: options.providerDefinitions } : {}),
    // The display model id doubles as the session's model override so `--model` actually reaches
    // the provider chat call (header/status line == the model actually called).
    ...(options.modelId !== undefined ? { model: options.modelId } : {}),
    ...(options.modelAliases !== undefined ? { modelAliases: options.modelAliases } : {}),
    ...(options.effort !== undefined ? { effort: options.effort } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
    ...(options.presetSystemPrompt !== undefined
      ? { presetSystemPrompt: options.presetSystemPrompt }
      : {}),
    ...(options.productSections !== undefined ? { productSections: options.productSections } : {}),
    ...(options.appendSystemPrompt !== undefined
      ? { appendSystemPrompt: options.appendSystemPrompt }
      : {}),
    ...(options.responseFormat !== undefined ? { responseFormat: options.responseFormat } : {}),
    ...(options.outputStyle !== undefined ? { outputStyle: options.outputStyle } : {}),
    permissionMode: options.permissionMode,
    maxTurns: options.maxTurns,
    allowedTools: options.allowedTools,
    deniedTools: options.deniedTools,
    sessionStore: options.sessionStore,
    disableSessionLoops: options.disableSessionLoops,
    resolveDefaultLoopPrompt: options.resolveDefaultLoopPrompt,
    resumeSessionId,
    ...(acceptedDigest !== undefined ? { acceptedDigest } : {}),
    forkSession: options.forkSession,
    sessionName: options.sessionName,
    backgroundTaskRunners: options.backgroundTaskRunners,
    ...(options.toolCallHandoff !== undefined ? { toolCallHandoff: options.toolCallHandoff } : {}),
    subagentRunnerFactory: options.subagentRunnerFactory,
    ...(options.agentDefinitions !== undefined
      ? { agentDefinitions: options.agentDefinitions }
      : {}),
    ...(options.agentDefinitionRoots !== undefined
      ? { agentDefinitionRoots: options.agentDefinitionRoots }
      : {}),
    ...(options.pluginDirectories !== undefined
      ? { pluginDirectories: options.pluginDirectories }
      : {}),
    ...(options.additionalTools !== undefined ? { additionalTools: options.additionalTools } : {}),
    ...(options.defaultTools !== undefined ? { defaultTools: options.defaultTools } : {}),
    ...(options.toolExecutionPolicy !== undefined
      ? { toolExecutionPolicy: options.toolExecutionPolicy }
      : {}),
    ...(options.sandboxClient !== undefined ? { sandboxClient: options.sandboxClient } : {}),
    commandModules: options.commandModules,
    commandHostAdapters: options.commandHostAdapters,
    shellExec: options.shellExec,
    remoteCommandPolicy: options.remoteCommandPolicy,
    transportRegistry: options.transportRegistry,
    bindTransports: options.bindTransports,
    language: options.language,
    reloadPluginCommandSource: options.reloadPluginCommandSource,
    agentName: options.agentName,
    activePresetId: options.activePresetId,
    persona: options.persona,
    enableParallelSubagents: options.enableParallelSubagents,
    selfVerification: options.selfVerification,
    // Forward the surface-resolved memory fields (absent ⇒ OFF).
    ...(options.memoryStore ? { memoryStore: options.memoryStore } : {}),
    ...(options.automaticMemory ? { automaticMemory: options.automaticMemory } : {}),
    ...(options.recallMemory ? { recallMemory: options.recallMemory } : {}),
    // Declared above AND projected here — the hand-maintained copy is the exact place an
    // undeclared option disappears, so both halves are asserted by one test.
    ...(options.screenReader !== undefined ? { screenReader: options.screenReader } : {}),
    // The session-side writer (absent ⇒ nothing is recorded).
    promptHistory: options.promptHistory,
  };
}

/** `onSessionLeft` hears what became of the last channel's session, also when the render failed. */
export async function waitForRenderAndStop<TResult>(
  waitUntilExit: () => Promise<TResult>,
  getActiveChannel: () => Pick<ITuiAppChannelPort, 'stop'> | undefined,
  onSessionLeft: (end: TSessionShutdownOutcome) => void,
): Promise<void> {
  let renderFailure: Error | undefined;
  try {
    await waitUntilExit();
  } catch (cause) {
    renderFailure = cause instanceof Error ? cause : new Error(String(cause));
  }
  let stopFailure: Error | undefined;
  try {
    const end = await getActiveChannel()?.stop();
    if (end !== undefined) onSessionLeft(end);
  } catch (cause) {
    stopFailure = cause instanceof Error ? cause : new Error(String(cause));
  }
  if (renderFailure !== undefined && stopFailure !== undefined) {
    throw new AggregateError([renderFailure, stopFailure], 'TUI render and teardown both failed.');
  }
  if (renderFailure !== undefined) throw renderFailure;
  if (stopFailure !== undefined) throw stopFailure;
}

export async function renderApp(options: IRenderOptions): Promise<void> {
  // Library Neutrality Rule: NO process-level error policy here — process survival
  // is the product assembly's boundary (agent-cli installs the guards via onChannelReady).
  try {
    await options.keybindingsSource?.start();
    await renderStartedApp(options, (services) => ({
      createChannel: createInProcessChannelFactory(options, services),
    }));
  } finally {
    options.keybindingsSource?.dispose();
  }
}

/**
 * What the full TUI needs to attach to a session a host runs (a daemon) instead of building one.
 * Only presentation options: everything else belongs to the host's session.
 */
export interface IRenderAttachedAppOptions extends Pick<
  IRenderOptions,
  | 'cwd'
  | 'productDisplayName'
  | 'version'
  | 'cliAdapter'
  | 'screenReader'
  | 'screenReaderChannel'
  | 'screenReaderHint'
  | 'screenReaderPacing'
  | 'terminalCapabilities'
  | 'keybindingsSource'
  | 'themeRegistry'
  | 'reducedMotion'
  | 'reducedMotionOverride'
  | 'focusReporting'
  | 'promptHistorySource'
  | 'promptHistoryProject'
> {
  /** The session protocol connection; closing it belongs to the caller. */
  readonly connection: IAttachedSessionConnection;
  /** Shown as the session's label until the session reports its own name. */
  readonly sessionLabel: string;
  /** This terminal's driver id, from the attach handshake. */
  readonly driverId: string;
  /** Commands this terminal runs itself (`/shell`, `/theme`, ...); the host never sees them. */
  readonly clientCommands?: ITuiClientCommands;
  /**
   * How this terminal is on the session: `'drive'` (the default) sends prompts and answers questions;
   * `'observe'` only watches, and the host refuses anything else from it.
   */
  readonly mode?: 'drive' | 'observe';
  /** Print the screen-reader line; false when this process already printed it. Default true. */
  readonly announce?: boolean;
}

/**
 * Render the full TUI on a session the terminal is attached to over the session protocol. Leaving
 * only detaches: the session keeps running. Resolves `'user'` when the user leaves (`/exit`,
 * Ctrl-C) and `'closed'` when the connection closed.
 */
export async function renderAttachedApp(
  options: IRenderAttachedAppOptions,
): Promise<TAttachedSessionEnd> {
  let end: TAttachedSessionEnd = 'user';
  let endApp: () => void = () => undefined;
  const ended = new Promise<void>((resolve) => {
    endApp = resolve;
  });
  try {
    await options.keybindingsSource?.start();
    await renderStartedApp(options, (services) => {
      let channel: WireTuiChannel | undefined;
      return {
        // One channel for the App's life: a session switch is the host's, and the channel follows it.
        createChannel: () =>
          (channel ??= new WireTuiChannel({
            connection: {
              send: options.connection.send,
              subscribe: options.connection.subscribe,
              onClose: options.connection.onClose,
            },
            driverId: options.driverId,
            sessionName: options.sessionLabel,
            role: options.mode ?? 'drive',
            terminalHandoff: services.terminalHandoff,
            attention: services.attention,
            ...(options.clientCommands !== undefined
              ? { clientCommands: options.clientCommands, cwd: options.cwd }
              : { clientCommands: undefined }),
            onEnd: (reason) => {
              end = reason;
              endApp();
            },
          })),
        requestSessionSwitch: async (sessionId) => channel?.requestSessionSwitch(sessionId),
        ...(options.connection.ownerSessions !== undefined && options.mode !== 'observe'
          ? {
              ownerSessions: options.connection.ownerSessions.directory,
              onOwnerInvalidated: options.connection.ownerSessions.onInvalidate,
            }
          : {}),
        ended,
      };
    });
  } finally {
    options.keybindingsSource?.dispose();
  }
  return end;
}

/** Presentation options the App shell reads, whichever kind of channel it renders. */
type TAppShellOptions = Pick<
  IRenderOptions,
  | 'cwd'
  | 'productDisplayName'
  | 'modelCommandToolPrefix'
  | 'providerOverride'
  | 'providerType'
  | 'modelId'
  | 'permissionMode'
  | 'version'
  | 'sessionStore'
  | 'resumeSessionId'
  | 'acceptedDigest'
  | 'showSessionPickerOnStart'
  | 'initialInput'
  | 'initialInputOrigin'
  | 'startupUpdateNotice'
  | 'transportRegistry'
  | 'commandHostAdapters'
  | 'cliAdapter'
  | 'promptHistorySource'
  | 'promptHistoryProject'
  | 'themeRegistry'
  | 'reducedMotion'
  | 'reducedMotionOverride'
  | 'screenReader'
  | 'screenReaderPacing'
  | 'terminalCapabilities'
  | 'screenReaderChannel'
  | 'screenReaderHint'
  | 'keybindingsSource'
  | 'focusReporting'
> & {
  /** Print the screen-reader line. Default true; false when this process already printed it. */
  readonly announce?: boolean;
};

/** Terminal-wide services a channel is built with; they outlive every channel. */
export interface IChannelServices {
  readonly terminalHandoff: TerminalHandoffController;
  readonly attention: IAttentionSource;
}

/** Where the App's channels come from, and how a session switch and an app end are decided. */
interface IAppChannelComposition {
  readonly createChannel: (resumeSessionId?: string, acceptedDigest?: string) => ITuiAppChannelPort;
  /** Present when the host switches sessions and the channel follows it. */
  readonly requestSessionSwitch?: (sessionId: string) => Promise<void>;
  readonly ownerSessions?: NonNullable<IAttachedSessionConnection['ownerSessions']>['directory'];
  readonly onOwnerInvalidated?: NonNullable<
    IAttachedSessionConnection['ownerSessions']
  >['onInvalidate'];
  /** Settles when the app ends without the user closing it (the connection closed). */
  readonly ended?: Promise<void>;
}

/**
 * The in-process factory: every channel builds its own session, and its own checkpoint store, from
 * the render options. A resumed session's store restores its active branch from the persisted pointer.
 */
export function createInProcessChannelFactory(
  options: IRenderOptions,
  services: IChannelServices,
): (resumeSessionId?: string, acceptedDigest?: string) => ITuiAppChannelPort {
  // The move is announced by the FIRST session only — a later switch to another
  // session (a `/fork` attach) did not move anywhere.
  let pendingWorkspaceMovedFrom = options.workspaceMovedFrom;
  return (resumeSessionId, acceptedDigest) => {
    const workspaceMovedFrom = pendingWorkspaceMovedFrom;
    pendingWorkspaceMovedFrom = undefined;
    const channel = new TuiInteractionChannel({
      ...toChannelOptions(options, resumeSessionId, acceptedDigest),
      ...(options.createEditCheckpointStore !== undefined
        ? { editCheckpointStore: options.createEditCheckpointStore() }
        : {}),
      ...(workspaceMovedFrom !== undefined ? { workspaceMovedFrom } : {}),
      terminalHandoff: services.terminalHandoff,
      attention: services.attention,
    });
    // Expose each live channel (incl. session-switch re-creations) to the embedding product,
    // e.g. for process-level error routing.
    options.onChannelReady?.(channel);
    return channel;
  };
}

async function renderStartedApp(
  options: TAppShellOptions,
  compose: (services: IChannelServices) => IAppChannelComposition,
): Promise<void> {
  // One resolved boolean drives Ink's own screen-reader support AND the React context
  // every component reads. Both are set here so they can never disagree.
  const screenReader = options.screenReader === true;
  if (options.announce !== false) {
    writeScreenReaderAnnouncement({
      enabled: screenReader,
      channel: options.screenReaderChannel,
      hint: options.screenReaderHint,
    });
  }
  const pacing = resolvePacing({ enabled: screenReader, overrides: options.screenReaderPacing });
  // The pre-write park. Constructed only when the mode is on AND the interval is
  // non-zero, so with the mode off `stdout` is not passed at all and Ink defaults to
  // `process.stdout` — the object it keys its instance map by.
  const parked =
    screenReader && pacing.preparkMs > 0
      ? createParkedStdout({ stdout: process.stdout, preparkMs: pacing.preparkMs })
      : undefined;

  // Chalk (ink's styling engine) does not implement the NO_COLOR convention itself
  // (verified: chalk 5's vendored supports-color reads only FORCE_COLOR/TTY/TERM), so on a real
  // TTY `NO_COLOR=1` would still color every component. Sync chalk once with the package's single
  // color gate (`terminal-capabilities.ts` — the SSOT that DOES honor NO_COLOR) so gate-off means
  // zero SGR color output. Gate-on changes nothing: chalk's own level detection stays authoritative.
  if (!isInteractiveColorTerminal()) {
    chalk.level = 0;
  }

  // One terminal-handoff controller per process (one Ink instance / App). Shared across
  // channel re-creations (session switch) so the handoff capability survives a session swap.
  const handoffController = new TerminalHandoffController();

  // Focus reporting is negotiated once for the process; the tracker outlives channels.
  // Screen-reader mode keeps the recap (a plain notice line) — only the row countdown tick is off.
  const focusReportingSupported = supportsFocusReporting({ override: options.focusReporting });
  const focusReporting = createFocusReportingWriter({ supported: () => focusReportingSupported });
  const attention = new AttentionTracker({
    focusReporting: focusReportingSupported,
    now: Date.now,
  });
  // Concrete framework creation has one composition boundary. React receives only the bounded port;
  // App owns which narrowed channel is active, while each channel owns its own lifecycle.
  const composition = compose({ terminalHandoff: handoffController, attention });
  let activeChannel: ITuiAppChannelPort | undefined;
  const createChannel = (resumeSessionId?: string, acceptedDigest?: string): ITuiAppChannelPort => {
    activeChannel = composition.createChannel(resumeSessionId, acceptedDigest);
    return activeChannel;
  };

  // The startup quiet period sits between the confirmation line and the first frame, so a reader
  // finishes announcing the mode before the prompt lands. A keypress ends it early; `0` skips it.
  await awaitStartupQuietPeriod(pacing.startupQuietMs, process.stdin);

  // The filtering proxy is attached only now: the quiet period consumed its own keystroke above, and
  // from here on every byte reaches Ink through the proxy, minus the focus sequences.
  const stdin = new FocusReportingStdin(process.stdin, {
    negotiated: () => focusReporting.negotiated,
    onFocusIn: () => attention.focusIn(),
    onFocusOut: () => attention.focusOut(),
    onKeystroke: () => attention.keystroke(),
  });
  // Until the app's first channel start has settled no screen takes a prompt, and a person types as soon
  // as the program is up. Keys wait in the proxy from here until the app says the start has settled.
  const startSettled = stdin.deferInput({ preservePauses: true });
  // Registered once the proxy exists, because a handover holds it: what is typed while another
  // program has the terminal never reaches the composer.
  handoffController.setTerminalModeHooks(
    createTerminalModeHooks({
      focusReporting,
      ...(parked === undefined ? {} : { parked }),
      stdin,
    }),
  );
  openTerminalInput();
  // Requested only now, so a focus event the terminal answers with lands in the proxy, never in
  // the quiet period's keypress wait; the tracker's idle source runs until the first one arrives.
  focusReporting.enable();
  attention.start();

  const pacingPort = parked === undefined ? undefined : toPacingPort(parked);
  const tree = (
    <ProductDisplayNameProvider
      name={options.productDisplayName}
      modelCommandToolPrefix={options.modelCommandToolPrefix}
    >
      <KeybindingsProvider source={options.keybindingsSource}>
        <ScreenReaderProvider enabled={screenReader}>
          <TerminalCapabilitiesProvider overrides={options.terminalCapabilities}>
            <App
              {...(composition.ownerSessions !== undefined
                ? { ownerSessions: composition.ownerSessions }
                : {})}
              {...(composition.onOwnerInvalidated !== undefined
                ? { onOwnerInvalidated: composition.onOwnerInvalidated }
                : {})}
              cwd={options.cwd}
              createChannel={createChannel}
              {...(composition.requestSessionSwitch !== undefined
                ? { requestSessionSwitch: composition.requestSessionSwitch }
                : {})}
              providerOverride={options.providerOverride}
              providerType={options.providerType}
              modelId={options.modelId}
              permissionMode={options.permissionMode}
              version={options.version}
              sessionStore={options.sessionStore}
              resumeSessionId={options.resumeSessionId}
              acceptedDigest={options.acceptedDigest}
              showSessionPickerOnStart={options.showSessionPickerOnStart}
              initialInput={options.initialInput}
              initialInputOrigin={options.initialInputOrigin}
              startupUpdateNotice={options.startupUpdateNotice}
              transportRegistry={options.transportRegistry}
              pluginAdapter={options.commandHostAdapters?.plugin}
              cliAdapter={options.cliAdapter}
              promptHistorySource={options.promptHistorySource}
              promptHistoryProject={options.promptHistoryProject}
              themeRegistry={options.themeRegistry}
              reducedMotion={options.reducedMotion}
              reducedMotionOverride={options.reducedMotionOverride}
            />
          </TerminalCapabilitiesProvider>
        </ScreenReaderProvider>
      </KeybindingsProvider>
    </ProductDisplayNameProvider>
  );
  const instance = renderTree(
    <InputReadinessProvider input={stdin} onReady={startSettled}>
      {pacingPort === undefined ? (
        tree
      ) : (
        <ScreenReaderPacingProvider port={pacingPort}>{tree}</ScreenReaderPacingProvider>
      )}
    </InputReadinessProvider>,
    {
      exitOnCtrlC: false,
      isScreenReaderEnabled: screenReader,
      stdin: stdin.asInkStdin(),
      ...(parked === undefined ? {} : { stdout: parked.asInkStdout() }),
    },
  );
  // The controller needs the Ink instance to clear the frame before a handoff.
  handoffController.setInkInstance(instance);
  // Unmounting resolves `waitUntilExit`, so an app the host ended leaves the way a user exit does.
  void composition.ended?.then(() => instance.unmount());
  let leftNotice: string | undefined;
  try {
    await waitForRenderAndStop(
      () => instance.waitUntilExit(),
      () => activeChannel,
      (end) => {
        leftNotice = sessionLeftNotice(end);
      },
    );
  } finally {
    // The last frame of a session must not be the one the park loses: drain before restoring.
    await parked?.flush();
    // Leave the terminal as it was found: no focus sequences after exit, no reader on stdin.
    handoffController.setTerminalModeHooks(undefined);
    focusReporting.disable();
    attention.dispose();
    stdin.detach();
    process.stdin.pause();
    // No transcript is left to say it in, and until here a frame could still have been drawn over it.
    if (leftNotice !== undefined) process.stderr.write(`${leftNotice}\n`);
  }
}
