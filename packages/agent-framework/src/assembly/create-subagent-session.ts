import type { IToolAppView, TUniversalMessagePart } from '@robota-sdk/agent-core';
import type { IPathProtectionPolicy } from '@robota-sdk/agent-core';
/**
 * Subagent session factory — assembles an isolated child Session for subagent execution.
 *
 * Unlike `createSession`, this factory does not load config files or context from disk.
 * It receives pre-resolved config and context from the parent session, applies tool
 * filtering and model resolution from the agent definition, and creates a lightweight
 * Session suitable for subagent use.
 */

import {
  DEFERRED_WITHOUT_LOADER_MESSAGE,
  TOOL_SEARCH_TOOL_NAME,
  assertResidentToolRemains,
  isToolDeniedOutright,
  BackgroundHooks,
} from '@robota-sdk/agent-core';
import { Session } from '@robota-sdk/agent-session';

import { formatDeferredToolRoster } from './deferred-tool-roster.js';
import { requireFrameworkHost } from '../host/require-framework-host.js';
import { createModelPermissionClassifier } from './model-permission-classifier.js';
import { resolveModelAlias } from './model-aliases.js';
import { hostSessionPorts } from './host-session-ports.js';
import { assertConfiguredHookTypesExecutable } from './hook-type-reachability.js';
import { assembleSubagentPrompt } from './subagent-prompts.js';
import { unwrapToolCallHandoff } from './tool-call-handoff.js';
import { bindAdvisorTools, sessionAdvisorAccess } from '../advisor/advisor-tool.js';
import { resolveRoleFallbackChain } from '../routing/role-model-routing.js';
import { createProviderSafeModelCommandToolName } from '../tools/model-command-tool-projection.js';

import type { TModelAliases } from './model-aliases.js';
import type { TSubagentSuffix } from './subagent-prompts.js';
import type { IAgentDefinition } from '../agents/agent-definition-types.js';
import type { ISystemCommandSemanticRoles } from '../command-api/index.js';
import type { IResolvedConfig } from '../config/config-types.js';
import type { ILoadedContext } from '../context/context-loader.js';
import type { IFrameworkHost } from '../host/framework-host.js';
import type { IInteractiveSessionStore } from '../interactive/session-store-types.js';
import type {
  IToolWithEventService,
  IHookTypeExecutor,
  THooksConfig,
  TProviderCallObservation,
  TTrackBackgroundHook,
} from '@robota-sdk/agent-core';
import type {
  TBackgroundPermissionPolicy,
  TPermissionMode,
  TToolArgs,
} from '@robota-sdk/agent-core';
import type { IAIProvider, TRoleModelMap } from '@robota-sdk/agent-core';
import type {
  ICommandSandboxApproval,
  ISessionLogger,
  ITerminalOutput,
  TPermissionHandler,
} from '@robota-sdk/agent-session';

const LEGACY_AGENT_TOOL_NAME = 'Agent';

/**
 * The context members a subagent assembly READS, and no others.
 *
 * `parentContext` demanded the parent's whole `ILoadedContext` — seven members, two of them
 * (`agentsFileEntries`, `projectNotesFileEntries`) carrying the full text of every AGENTS.md and
 * CLAUDE.md the parent loaded — while this assembly reads exactly two. Declared structurally, as
 * `parentConfig` is: the in-process runner passes its full `ILoadedContext` and
 * satisfies it, and the child-process runner passes a projection carrying only these two, which is
 * what keeps the file contents off the wire.
 */
export interface ISubagentParentContext {
  readonly agentsMd: ILoadedContext['agentsMd'];
  readonly projectNotesMd: ILoadedContext['projectNotesMd'];
}

/** Options for creating a subagent session. */
export interface ISubagentOptions {
  /** The platform the subagent runs on; `{}` is a host with nothing to lend. See `IFrameworkHost`. */
  host: IFrameworkHost;
  readonly pathProtection?: IPathProtectionPolicy;
  /** Agent definition (built-in or custom). */
  agentDefinition: IAgentDefinition;
  /**
   * The config members this assembly READS, not the parent's whole config.
   *
   * Declared structurally so both callers satisfy it — the in-process runner passes its full
   * `IResolvedConfig`, and the child-process runner passes a projection carrying only these. Before
   * this it demanded `IResolvedConfig`, which is why the child's wire payload had to carry the
   * parent's resolved credential and `env` map to typecheck, neither of which anything here reads.
   */
  parentConfig: {
    readonly provider: { readonly model: string };
    readonly permissions: IResolvedConfig['permissions'];
    readonly defaultTrustLevel: IResolvedConfig['defaultTrustLevel'];
    readonly hooks?: IResolvedConfig['hooks'];
  };
  /** The two members of the parent's loaded context this assembly reads. */
  parentContext: ISubagentParentContext;
  /** Parent session's available tools (to inherit/filter). */
  parentTools: IToolWithEventService[];
  /** AI provider instance. */
  provider: IAIProvider;
  /**
   * Optional per-role model routing map. When set, a subagent with no explicit `model`
   * alias resolves its model from its role's fallback chain (primary first) keyed by
   * `agentDefinition.role ?? agentDefinition.name`. Rides the existing provider DIP.
   */
  roleModels?: TRoleModelMap;
  /**
   * Short model names the host injects, by provider name. An agent definition's `model` resolves
   * through it for this subagent's provider; without it the name is sent as written.
   */
  modelAliases?: TModelAliases;
  /** Terminal output interface. */
  terminal: ITerminalOutput;
  /**
   * The subagent's execution root. REQUIRED.
   *
   * The spawn contract has always declared it required (`ISubagentSpawnRequest.cwd: string`), but
   * this assembly had no field for it, so the runner could not pass it on and the child session fell
   * back to whatever `process.cwd()` happened to be — the parent's directory, not the subagent's
   * workspace. A worktree-isolated subagent was the case that made that visibly wrong.
   */
  cwd: string;
  /** Stable session ID for transcript files. */
  sessionId?: string;
  /** Optional session store used by a resumed fork to persist its new turns. */
  sessionStore?: IInteractiveSessionStore;
  /** Optional logger for subagent transcripts. */
  sessionLogger?: ISessionLogger;
  /** Whether this is a fork worker (uses fork suffix instead of standard). */
  isForkWorker?: boolean;
  /**
   * Replaces the framework prompt suffix (string verbatim, or a function
   * of the assembly context). Omitted keeps the documented default suffixes.
   */
  suffix?: TSubagentSuffix;
  /** Permission mode from parent (bypassPermissions, acceptEdits, etc.). */
  permissionMode?: TPermissionMode;
  /**
   * The spawned task's permission policy. Resolved BEFORE the session-mode gate, so
   * `deny`/`preapproved`/`inherit-allowlist` bind even when `permissionMode` would auto-allow. Absent →
   * the inherited session-mode gate alone.
   */
  permissionPolicy?: TBackgroundPermissionPolicy;
  /** The task's OWN declared tool allow/deny lists (what `preapproved` consults). */
  taskAllowedTools?: readonly string[];
  taskDisallowedTools?: readonly string[];
  /** Permission handler from parent. */
  permissionHandler?: TPermissionHandler;
  /**
   * The sandbox the subagent's shell tools run under, as the approval it gives a confined command.
   * Built from the same sandbox instance as those tools: the instance knows what it could not restore.
   */
  commandSandbox?: ICommandSandboxApproval;
  /** Plugin hooks configuration from parent session. */
  hooks?: Record<string, unknown>;
  /** Hook type executors from parent session (prompt, agent, etc.). */
  hookTypeExecutors?: IHookTypeExecutor[];
  /**
   * Hands the hooks this session fires without awaiting them to the parent's owner as well, so the
   * parent's shutdown follows them. Absent, only this session's own shutdown does.
   */
  trackBackgroundHook?: TTrackBackgroundHook;
  /** Streaming callback. */
  onTextDelta?: (delta: string) => void;
  /** Called after the session replaces its model context with a compaction summary. */
  onCompact?: (summary: string) => void;
  /** Tool execution callback. */
  onToolExecution?: (event: {
    type: 'start' | 'end';
    toolName: string;
    toolArgs?: TToolArgs;
    success?: boolean;
    denied?: boolean;
    toolResultData?: string;
    toolResultParts?: TUniversalMessagePart[];
    executionId?: string;
    /** The source's view of the result, for a surface that can host one; never model context. */
    view?: IToolAppView;
  }) => void;
  /** Called as each provider call of the subagent's session settles; see `ISessionOptions.onProviderCall`. */
  onProviderCall?: (observation: TProviderCallObservation) => void;
  /** Selected command semantic roles inherited from the parent session. */
  commandSemanticRoles?: ISystemCommandSemanticRoles;
  modelCommandToolPrefix?: string;
}

/**
 * Filter parent tools according to the agent definition's tool constraints.
 *
 * Filtering order:
 * 0. Unwrap any tool-call handoff wrapper — this is the ONE derivation point every
 *    derived session's tool list passes through (in-process subagents via this function, forks via
 *    `interactive-session-fork.ts`), so subagents and forks never hold a wrapper even though the
 *    parent's session-local list does. A no-op for a tool that was never wrapped.
 * 1. Remove disallowed tools (denylist)
 * 2. Keep only allowed tools (allowlist), if specified
 * 3. Always remove agent-spawning tools (subagents cannot spawn subagents)
 */
function filterTools(
  parentTools: IToolWithEventService[],
  agentDefinition: IAgentDefinition,
  subagentSpawnCommandName: string | undefined,
  modelCommandToolPrefix?: string,
): IToolWithEventService[] {
  let tools = parentTools.map(unwrapToolCallHandoff);

  // Step 1: Remove disallowed tools — read as deny rules, so a name also withholds its aliases
  const disallowed = agentDefinition.disallowedTools;
  if (disallowed) {
    tools = tools.filter((t) => !isToolDeniedOutright(t.getName(), disallowed));
  }

  // Step 2: Keep only allowed tools (if allowlist specified)
  if (agentDefinition.tools) {
    const allowSet = new Set(agentDefinition.tools);
    tools = tools.filter((t) => allowSet.has(t.getName()));
  }

  // Step 3: Always remove agent-spawning tools
  const projectedSpawnToolName = subagentSpawnCommandName
    ? createProviderSafeModelCommandToolName(subagentSpawnCommandName, modelCommandToolPrefix)
    : undefined;
  tools = tools.filter(
    (tool) =>
      tool.getName() !== LEGACY_AGENT_TOOL_NAME &&
      (projectedSpawnToolName === undefined || tool.getName() !== projectedSpawnToolName),
  );

  return tools;
}

/**
 * The residency contract crosses into the child unchanged. A deferred tool that survives
 * the allow/deny lists is unreachable without its loader, and an allowlist naming the tool does not
 * name the loader — so the parent's loader travels with it. A set in which every survivor is
 * deferred is refused, exactly as the parent's assembly refuses it. Mutates `tools` in place, which
 * is the fresh array `filterTools` returned.
 */
function carryResidencyContract(
  tools: IToolWithEventService[],
  parentTools: readonly IToolWithEventService[],
): void {
  assertResidentToolRemains(tools.map((tool) => tool.schema));
  const hasDeferred = tools.some((tool) => tool.schema.deferLoading === true);
  if (!hasDeferred || tools.some((tool) => tool.getName() === TOOL_SEARCH_TOOL_NAME)) return;
  const loader = parentTools.find((tool) => tool.getName() === TOOL_SEARCH_TOOL_NAME);
  if (loader === undefined) throw new Error(DEFERRED_WITHOUT_LOADER_MESSAGE);
  // This loader comes from the RAW `parentTools`, not the already-unwrapped `tools`
  // array — unwrap it too, so a (hypothetical) wrapped loader never reaches the child.
  tools.push(unwrapToolCallHandoff(loader));
}

/**
 * Create a fully-configured Session for subagent execution.
 *
 * Assembles provider, tools, and system prompt from parent context and
 * agent definition, then returns a new Session instance.
 */
export function createSubagentSession(options: ISubagentOptions): Session {
  requireFrameworkHost(options.host, 'createSubagentSession');
  const { agentDefinition, parentConfig, parentContext, parentTools, terminal } = options;

  // An unspecified list is the host's built-in executors. A host that lends none leaves a child with
  // nothing to run a declared hook with, and the child must not run on as if it had: its parent
  // refused that config at assembly, and a hook on an advisory event (PostToolUse, Stop, ...) would
  // otherwise run nothing without a word. An explicit list, empty included, is the parent's choice
  // and keeps the fail-closed gate for the types it lacks.
  const hookTypeExecutors = options.hookTypeExecutors ?? options.host.createHookExecutors?.({});
  if (hookTypeExecutors === undefined) {
    assertConfiguredHookTypesExecutable(options.hooks as THooksConfig | undefined, []);
  }

  // Filter tools based on agent definition constraints
  // An inherited Advisor tool is rebound so it reads this subagent's conversation, not the parent's.
  let childSession: Session | undefined;
  const tools = bindAdvisorTools(
    filterTools(
      parentTools,
      agentDefinition,
      options.commandSemanticRoles?.subagentSpawn,
      options.modelCommandToolPrefix,
    ),
    () => (childSession === undefined ? undefined : sessionAdvisorAccess(childSession)),
  );

  carryResidencyContract(tools, parentTools);

  // Resolve model (precedence): explicit alias override > per-role routing > parent model.
  // v1 resolution site (per opaque role key = role ?? name). The subagent runs on the PARENT provider
  // instance (no provider registry to swap providers in v1), so only apply a role's model when its
  // chain entry targets that SAME provider — pick the first `IModelRef` whose `provider` matches. A
  // role whose entries all target a different provider falls back to the parent model rather than
  // running a foreign model string on the parent provider (which would mismatch). Cross-provider
  // fallback is the routing policy's job (`runWithRoleFallback`) once a provider registry is wired.
  const roleKey = agentDefinition.role ?? agentDefinition.name;
  const roleChain = options.roleModels ? resolveRoleFallbackChain(options.roleModels, roleKey) : [];
  const roleModel = roleChain.find((ref) => ref.provider === options.provider.name);
  const model = agentDefinition.model
    ? resolveModelAlias(agentDefinition.model, options.provider.name, options.modelAliases)
    : (roleModel?.model ?? parentConfig.provider.model);

  // Assemble system prompt with framework suffix
  const systemMessage = assembleSubagentPrompt({
    agentBody: agentDefinition.systemPrompt,
    toolRoster: formatDeferredToolRoster(tools),
    projectNotesMd: parentContext.projectNotesMd,
    agentsMd: parentContext.agentsMd,
    isForkWorker: options.isForkWorker ?? false,
    ...(options.suffix !== undefined ? { suffix: options.suffix } : {}),
  });

  const provider = options.provider;

  childSession = new Session({
    pathProtection: options.pathProtection,
    tools,
    provider,
    systemMessage,
    terminal,
    cwd: options.cwd,
    ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
    ...(options.sessionStore !== undefined ? { sessionStore: options.sessionStore } : {}),
    ...(options.sessionLogger !== undefined ? { sessionLogger: options.sessionLogger } : {}),
    model,
    ...(agentDefinition.effort !== undefined ? { effort: agentDefinition.effort } : {}),
    maxTurns: agentDefinition.maxTurns,
    permissions: parentConfig.permissions,
    permissionMode: options.permissionMode,
    // A child started in `auto` mode judges its own calls the way the parent does: with a
    // classifier on its own provider. Without one the session would refuse the mode.
    ...(options.permissionMode === 'auto'
      ? {
          permissionClassifier: createModelPermissionClassifier({
            cwd: options.cwd,
            model,
            readGitRemotes: options.host.readGitRemotes,
          }),
        }
      : {}),
    // The task policy pre-empts the session-mode gate (deny/preapproved/inherit override even
    // bypassPermissions); `preapproved` reads the task's own lists, `inherit-allowlist` reads
    // `parentConfig.permissions` (passed above as `permissions`).
    ...(options.permissionPolicy !== undefined
      ? { permissionPolicy: options.permissionPolicy }
      : {}),
    taskPermissions: {
      ...(options.taskAllowedTools !== undefined ? { allow: options.taskAllowedTools } : {}),
      ...(options.taskDisallowedTools !== undefined ? { deny: options.taskDisallowedTools } : {}),
    },
    defaultTrustLevel: parentConfig.defaultTrustLevel,
    permissionHandler: options.permissionHandler,
    ...(options.commandSandbox !== undefined ? { commandSandbox: options.commandSandbox } : {}),
    hooks: options.hooks,
    hookTypeExecutors: hookTypeExecutors ?? [],
    backgroundHooks: new BackgroundHooks(options.trackBackgroundHook),
    ...hostSessionPorts(options.host, options.cwd),
    onTextDelta: options.onTextDelta,
    onCompact: options.onCompact,
    onToolExecution: options.onToolExecution,
    ...(options.onProviderCall !== undefined ? { onProviderCall: options.onProviderCall } : {}),
  });
  return childSession;
}
