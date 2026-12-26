import type {
  IAgentConfig,
  IToolResultAdmissionOptions,
  TProviderDefinition,
} from '@robota-sdk/agent-core';
import type { IMCPActivationApprovalStore } from '@robota-sdk/agent-mcp';
import type { IMCPStdioAuthority, INodeHttpEgressOptions } from '@robota-sdk/agent-mcp/node';
import type {
  ICommandMCPActivationAdapter,
  ICommandModule,
  IWorkspaceProjectMutation,
  IWorkspaceProjectSettingsWriter,
  TWorkspaceProjectAccess,
} from '@robota-sdk/agent-framework';
import type { IOutputStyleSource } from '@robota-sdk/agent-product/preset';
import type { IProductConfig, TConfigEnvironment } from '@robota-sdk/product-config';
import type { IProviderAdditions } from '../product/provider-additions.js';
import type { ICliRuntimeContext } from '../product/runtime-context.js';
import type {
  IHostedRuntimeClock,
  THostedRuntimeExecutorFactory,
} from '../hosted/hosted-runtime-types.js';
import type { TSessionShutdownTimer } from '../modes/session-shutdown.js';
import type { IOpenRouterConnectionHost } from './openrouter-connection-host.js';

/**
 * Leaf type module: holds {@link IStartCliOptions} so it can be imported by both
 * `command-setup.ts` and `doctor-inputs.ts` without creating an import cycle between them.
 * Re-exported from `command-setup.ts` so existing imports keep working.
 */
export interface IStartCliOptions {
  /** Optional operator override for the installed hosted worker execution owner. */
  hostedRuntimeExecutorFactory?: THostedRuntimeExecutorFactory;
  /** Host-owned clock of a hosted runtime; the system's when absent, never chosen by settings or arguments. */
  hostedRuntimeClock?: IHostedRuntimeClock;
  /**
   * Until when the runtime may become ready that `daemon start --spawner-fd` starts for a supervising
   * client; the launcher's own limit without it. Host-owned, never chosen by settings or arguments.
   */
  forwardedStartDeadline?: AbortSignal;
  /**
   * How long the workspace-root broker may stay silent on each request this process makes of it: a
   * whole number of milliseconds from 1 to 2^31-1, no limit at 0, ten seconds without it. Host-owned,
   * never chosen by settings or arguments.
   */
  brokerTimeoutMs?: number;
  /**
   * How long a subagent worker this process starts may take to report that it is ready: a whole number
   * of milliseconds from 1 to 2^31-1, thirty seconds without it. Host-owned, never chosen by settings
   * or arguments.
   */
  subagentReadyTimeoutMs?: number;
  /**
   * How long a client of a secure runtime's control socket, its spawner or its owner, may take to
   * complete the handshake of its link: a whole number of milliseconds from 1 to 2^31-1, ten seconds
   * without it. Host-owned, never chosen by settings or arguments.
   */
  linkHandshakeTimeoutMs?: number;
  /**
   * How long each MCP session may take to start, in whole milliseconds from 1 to 2^31-1.
   * Defaults to ten seconds. A stdio authority can impose a shorter limit.
   */
  mcpStartupTimeoutMs?: number;
  /**
   * The timer that ends each wait of a mode that is leaving: for a session to shut down that `acp`,
   * `mcp serve` or the session pool of `--serve` leaves, for the client of the first two to take what
   * was written for it, and for whoever started a run that fails to take the reason. The system's
   * without it. Host-owned, never chosen by settings or arguments.
   */
  leaveTimer?: TSessionShutdownTimer;
  /** Host-owned product configuration resolved once per invocation. */
  productConfig?: IProductConfig;
  /** Explicit source/development environment snapshot; never retained across invocations. */
  environment?: TConfigEnvironment;
  /** Explicit absolute product environment-file selection. */
  productConfigFile?: string;
  /** Already-resolved context shared by this invocation and its mode branches. */
  productRuntime?: ICliRuntimeContext;
  commandModules?: readonly ICommandModule[];
  providerDefinitions?: readonly TProviderDefinition[];
  /**
   * Definitions this entry adds to the product's own provider set, with the environment variables
   * they are composed from. Unlike `providerDefinitions`, additions leave the set the product's own,
   * so child-process subagents rebuild it and the declared variables reach every child and restart.
   */
  providerAdditions?: IProviderAdditions;
  /** Host-owned credential connection port; never supplied by settings or a remote client. */
  providerConnectionHost?: IOpenRouterConnectionHost;
  /** Initial trusted-or-restricted workspace decision. Absence is Restricted. */
  projectAccess?: TWorkspaceProjectAccess;
  /** `--safe-mode`: every customization off — see `SAFE_MODE_FLAG`. */
  safeMode?: boolean;
  /** Separately approved project-settings write capability. */
  projectSettingsWriter?: IWorkspaceProjectSettingsWriter;
  /** Separately approved bounded project mutation capability. */
  projectMutation?: IWorkspaceProjectMutation;
  /** Host-composed MCP definition registry and trust-admission controller. */
  mcpActivationAdapter?: ICommandMCPActivationAdapter;
  /** Host-owned per-server subprocess capabilities; never inferred from settings. */
  mcpStdioAuthorities?: Readonly<Record<string, IMCPStdioAuthority>>;
  /** Host-owned approval state, shared with the canonical MCP activation controller. */
  mcpApprovalStore?: IMCPActivationApprovalStore;
  /** Host-owned HTTP transport policy; never supplied by MCP settings or a remote caller. */
  mcpHttpTransportDeps?: INodeHttpEgressOptions;
  /** Local embedding-host policy; worker hosts supply their own, never a serialized host function. */
  toolExecutionPolicy?: IAgentConfig['toolExecutionPolicy'];
  /** Host-configured character limits; generic admission validates the ordering and ceiling. */
  mcpResultAdmissionLimits?: Pick<
    IToolResultAdmissionOptions,
    'warningChars' | 'hardChars' | 'repositoryMaxChars'
  >;
  /** Host-composed managed output styles, applied above user/project style sources. */
  managedOutputStyleSources?: readonly IOutputStyleSource[];
}
