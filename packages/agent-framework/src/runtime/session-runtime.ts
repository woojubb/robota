import type { IBackgroundTaskRunner } from '@robota-sdk/agent-executor';

import type { InteractiveSession } from '../interactive/interactive-session.js';
import { requireFrameworkHost } from '../host/require-framework-host.js';
import { buildRuntimeSession } from './runtime-host.js';
import type { IInteractiveSessionStandardOptions } from '../interactive/interactive-session-options.js';
import { assertTrustedProjectCoversCwd } from './trusted-project-cwd.js';
import { createRestrictedWorkspaceProjectAccess } from '../workspace-trust/index.js';

import type { TSessionResponseFormat } from '../assembly/create-session-types.js';
import type { IHostSettingsSource } from '../config/settings-source.js';
import type { IOrgPolicy } from '../command-api/org-policy/org-policy-types.js';
import type { IFrameworkHost } from '../host/framework-host.js';
import type { ICommandHostAdapters, ICommandModule } from '../commands/index.js';
import type { CommandRegistry, IRemoteCommandPolicy } from '../commands/index.js';
import type { ISessionActivity } from '../interactive/session-activity.js';
import type { IInteractiveSessionStore } from '../interactive/session-store-types.js';
import type { TModelAliases } from '../assembly/model-aliases.js';
import type { TSubagentRunnerFactory } from '../subagents/index.js';
import type { TShellExecFn } from '../utils/skill-prompt.js';
import type { TWorkspaceProjectAccess } from '../workspace-trust/index.js';
import type { IAIProvider, IToolWithEventService, TPermissionMode } from '@robota-sdk/agent-core';
import type { ITransportRegistryView } from '@robota-sdk/agent-interface/transport';

export interface IAgentRuntimeConfig {
  /** The platform the runtime's sessions run on; `{}` is a host with nothing to lend. See `IFrameworkHost`. */
  host: IFrameworkHost;
  cwd: string;
  provider: IAIProvider;
  /** Host-owned initial project decision. Absence produces an observable Restricted runtime. */
  projectAccess?: TWorkspaceProjectAccess;
  /** Explicit user settings layers for sessions created by this runtime. */
  userSettingsSources?: readonly IHostSettingsSource[];
  commandModules?: readonly ICommandModule[];
  commandHostAdapters?: ICommandHostAdapters;
  backgroundTaskRunners?: IBackgroundTaskRunner[];
  subagentRunnerFactory?: TSubagentRunnerFactory;
  /** Short model names for agent definitions, by provider name; see `TModelAliases`. */
  modelAliases?: TModelAliases;
  /** Runtime default; explicit undefined disables persistence for sessions that omit an override. */
  sessionStore?: IInteractiveSessionStore | undefined;
  /** Host admission shared by every session this runtime builds. Absent, nothing is gated. */
  sessionActivity?: ISessionActivity;
  transportRegistry?: ITransportRegistryView;
  reloadPluginCommandSource?: (registry: CommandRegistry) => void;
  orgPolicy?: IOrgPolicy;
  /** Optional remote-command policy. Absent → allow (local == remote); provide one only to restrict. */
  remoteCommandPolicy?: IRemoteCommandPolicy;
}

/** Session-specific options for IAgentRuntime.createSession(). Runtime fields (cwd, provider, etc.) are inherited automatically. */
export interface IHeadlessSessionOptions {
  permissionMode?: TPermissionMode;
  maxTurns?: number;
  /** Omitted inherits the runtime store; explicit undefined disables persistence for this session. */
  sessionStore?: IInteractiveSessionStore | undefined;
  sessionName?: string;
  bare?: boolean;
  allowedTools?: string[];
  /** Denied tool names — added to permissions.deny. denied > allowed. */
  deniedTools?: string[];
  /** Override the model from config. When set, takes precedence over config.provider.model. */
  model?: string;
  appendSystemPrompt?: string;
  /** Replace the entire system prompt. Takes precedence over the default builder. */
  systemPrompt?: string;
  shellExec?: TShellExecFn;
  agentName?: string;
  /** Additional tools registered alongside the default CLI tools. */
  additionalTools?: IToolWithEventService[];
  /** Resume an existing persisted session by ID. Requires sessionStore to be configured. */
  resumeSessionId?: string;
  /** Request structured output from the provider for this session (incl. `json_schema`). */
  responseFormat?: TSessionResponseFormat;
}

export interface IAgentRuntime {
  readonly cwd: string;
  readonly provider: IAIProvider;
  readonly projectAccess: TWorkspaceProjectAccess;
  readonly commandModules: readonly ICommandModule[];
  readonly commandHostAdapters: ICommandHostAdapters;
  readonly backgroundTaskRunners: IBackgroundTaskRunner[];
  readonly subagentRunnerFactory: TSubagentRunnerFactory | undefined;
  readonly sessionStore: IInteractiveSessionStore | undefined;
  readonly transportRegistry: ITransportRegistryView | undefined;
  readonly reloadPluginCommandSource: (registry: CommandRegistry) => void;
  createSession(opts: IHeadlessSessionOptions): InteractiveSession;
  /**
   * The recipe `createSession` builds from: what a runtime host or a session pool needs to build this
   * runtime's sessions itself, such as one per chat a client opens.
   */
  sessionRecipe(opts: IHeadlessSessionOptions): IInteractiveSessionStandardOptions;
}

export function createAgentRuntime(config: IAgentRuntimeConfig): IAgentRuntime {
  requireFrameworkHost(config.host, 'createAgentRuntime');
  // A host that lends no runner factory has no runner: the manager then refuses a task ("No background task runner registered for kind").
  const backgroundTaskRunners =
    config.backgroundTaskRunners ?? config.host.createBackgroundTaskRunners?.() ?? [];
  const commandModules = config.commandModules ?? [];
  const commandHostAdapters = config.commandHostAdapters ?? {};
  const sessionStore = 'sessionStore' in config ? config.sessionStore : undefined;
  const projectAccess =
    config.projectAccess ??
    createRestrictedWorkspaceProjectAccess('identity-unavailable', config.cwd);
  assertTrustedProjectCoversCwd(config.host, projectAccess, config.cwd);

  const sessionRecipe = (opts: IHeadlessSessionOptions): IInteractiveSessionStandardOptions => {
    const effectiveSessionStore = 'sessionStore' in opts ? opts.sessionStore : sessionStore;
    return {
      host: config.host,
      cwd: config.cwd,
      provider: config.provider,
      projectAccess,
      ...(config.userSettingsSources !== undefined
        ? { userSettingsSources: config.userSettingsSources }
        : {}),
      backgroundTaskRunners,
      subagentRunnerFactory: config.subagentRunnerFactory,
      ...(config.modelAliases !== undefined ? { modelAliases: config.modelAliases } : {}),
      commandModules,
      commandHostAdapters,
      permissionMode: opts.permissionMode,
      maxTurns: opts.maxTurns,
      sessionStore: effectiveSessionStore,
      ...(config.sessionActivity !== undefined ? { sessionActivity: config.sessionActivity } : {}),
      sessionName: opts.sessionName,
      bare: opts.bare,
      allowedTools: opts.allowedTools,
      deniedTools: opts.deniedTools,
      model: opts.model,
      appendSystemPrompt: opts.appendSystemPrompt,
      systemPrompt: opts.systemPrompt,
      shellExec: opts.shellExec,
      agentName: opts.agentName,
      orgPolicy: config.orgPolicy,
      ...(config.remoteCommandPolicy ? { remoteCommandPolicy: config.remoteCommandPolicy } : {}),
      additionalTools: opts.additionalTools,
      resumeSessionId: opts.resumeSessionId,
      ...(opts.responseFormat ? { responseFormat: opts.responseFormat } : {}),
    };
  };

  return {
    cwd: config.cwd,
    provider: config.provider,
    projectAccess,
    commandModules,
    commandHostAdapters,
    backgroundTaskRunners,
    subagentRunnerFactory: config.subagentRunnerFactory,
    sessionStore,
    transportRegistry: config.transportRegistry,
    reloadPluginCommandSource: config.reloadPluginCommandSource ?? (() => {}),
    createSession(opts: IHeadlessSessionOptions): InteractiveSession {
      return buildRuntimeSession(sessionRecipe(opts));
    },
    sessionRecipe,
  };
}
