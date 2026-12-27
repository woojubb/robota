import { COMPUTER_USE_SERVER, desktopServer, type IDesktopSelection } from '../desktop-computer-use.js';
import type { ICliRuntimeContext } from '../product/runtime-context.js';
/**
 * The ONE place that turns product startup inputs into a live `IMcpClientComposition`,
 * completing the reachability step — sourcing (`mcp-definition-sources.ts`)
 * → workspace projection (`mcp-workspace.ts`) → composition (`mcp-client-composition.ts`, the
 * existing manager wiring) → the `/mcp` adapter and connected tools `cli.ts` consumes.
 *
 * It also reads `mcp.autoBackgroundMs` / `mcp.callTimeoutMs` beside `mcpServers`
 * (`mcp-settings.ts`), setting the supervisor's `toolCallMs` from the resolved `callTimeoutMs`, and
 * — via {@link IMcpStartupComposition.buildToolCallHandoff} — producing the per-mode
 * `toolCallHandoff` session-option contribution once `connect()` has resolved. `print` never
 * receives a policy; a positive `autoBackgroundMs` in `print` mode is reported once as ignored.
 */

import { mcpUnavailableServersNotice } from '@robota-sdk/agent-product/command';
import { mkdirSync } from 'node:fs';

import {
  MCPHeadersHelperError,
  MCPDefinitionRegistry,
  requiresTrustedWorkspace,
  isBlockedByManagedFailure,
  isWorkspaceHelperSource,
  withoutExpansions,
} from '@robota-sdk/agent-mcp';
import { requestWorkspaceRootBroker, workspaceRootBrokerEndpoint } from '@robota-sdk/agent-local-host';
import { userLocalStorageRoot } from '../product/user-paths.js';
import { commandEnvironment } from '../product/command-environment.js';
import { createProductToolResultSpillStore } from '../product/session-stores.js';

import { buildMcpClientTimeouts, createMcpClientComposition } from './mcp-client-composition.js';
import { describeMcpContribution } from './mcp-contribution-descriptor.js';
import { resolveMcpDefinitions } from './mcp-definition-sources.js';
import { pluginMcpCandidates } from './plugin-mcp-definition-sources.js';
import { resolveMcpHeaderHelperAllowlist } from './mcp-header-helper-allowlist.js';
import { headersHelperEnvironment, runHeadersHelper } from './mcp-headers-helper-runner.js';
import { createMcpOAuthHost } from './mcp-oauth-host.js';
import { resolveMcpSettings } from './mcp-settings.js';
import { resolveMcpSkillApprovalStore } from './mcp-skill-approval-file-store.js';
import { toMcpActivationWorkspace } from './mcp-workspace.js';

import type {
  IWorkspaceIdentity,
  IContributionDescriptor,
  TSettingsSource,
  TWorkspaceProjectAccess,
  TWorkspaceTrustState,
} from '@robota-sdk/agent-framework';
import type {
  IToolCallHandoffPolicy,
  IToolCallHandoffProvenance,
} from '@robota-sdk/agent-framework';
import type { IToolResultAdmissionOptions, TPermissionMode } from '@robota-sdk/agent-core';
import type {
  IMCPActivationApprovalStore,
  IMCPServerDefinitionResolved,
} from '@robota-sdk/agent-mcp';
import type { IMCPStdioAuthority, INodeHttpEgressOptions } from '@robota-sdk/agent-mcp/node';
import type { IMcpClientComposition, IMcpHeadersHelperHost } from './mcp-client-composition.js';
import type { TMCPUserAction, TMCPUserActionSurface } from '@robota-sdk/agent-product/command';

/**
 * The three session runtimes that ever compose MCP tools (spec § Modes). `interactive` is the ink
 * TUI, `serve` is the headless GUI runtime over the same `InteractiveSession`; both adopt
 * `toolCallHandoff`. `print` is a one-shot run with no drain and never adopts it.
 */
export type TMcpStartupMode = 'interactive' | 'serve' | 'print';

/** The raw `{ state, generation }` a workspace-trust inspection produces for one `cwd`. */
export interface IMcpWorkspaceTrustSnapshot {
  readonly state: TWorkspaceTrustState;
  readonly generation: number;
}

export interface IComposeMcpClientForStartupInput {
  readonly productRuntime: ICliRuntimeContext;
  readonly settingsSources: readonly TSettingsSource[];
  readonly projectAccess: TWorkspaceProjectAccess;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** The host's limit for starting each session, independent of a tool call's budget. */
  readonly startupMs?: number;
  /** Host execution capabilities supplied independently of settings. */
  readonly computerUse?: IDesktopSelection;
  readonly stdioAuthorities?: Readonly<Record<string, IMCPStdioAuthority>>;
  readonly approvalStore?: IMCPActivationApprovalStore;
  readonly httpTransportDeps?: INodeHttpEgressOptions;
  readonly resultAdmissionLimits?: Pick<
    IToolResultAdmissionOptions,
    'warningChars' | 'hardChars' | 'repositoryMaxChars'
  >;
  /** Every sourcing/admission/connection/settings problem, one line each — never swallowed. */
  readonly reportDiagnostic: (message: string) => void;
  /** Overridable for tests; defaults to the real node host workspace-trust store. */
  readonly inspectTrust?: (cwd: string) => Promise<IMcpWorkspaceTrustSnapshot>;
  /** Which runtime this composition serves — gates `toolCallHandoff` (§ Modes). */
  readonly mode: TMcpStartupMode;
  /**
   * Whether a surface that answers `ask_request` attaches to this host's sessions: the TUI, or
   * the serve host's WebSocket and HTTP drivers (desktop app, web GUI). `mcp serve` and the ACP
   * editor agent share the `serve` runtime but attach none, so they say `false`. Omitted means
   * the mode decides (`print` has none; the others have one).
   */
  readonly askSurface?: boolean;
  /**
   * Whether a GUI surface that can host MCP app views in an isolated frame drives this host: the
   * serve host for the desktop app and web GUI. Not `mcp serve`, the ACP editor agent, the TUI or
   * a print run, none of which can show a view. Omitted means none does.
   */
  readonly appSurface?: boolean;
}

/**
 * The composition plus the per-mode `toolCallHandoff` builder. `buildToolCallHandoff`
 * reads `connect()`'s already-resolved tool provenance (`IMcpClientComposition.connectedToolProvenance`)
 * — call it AFTER `await connect()`, exactly where `cli.ts` builds each mode's session options.
 */
export interface IMcpStartupComposition extends IMcpClientComposition {
  /** Declarative configuration generations, never execution approvals or server-reported versions. */
  readonly contributionDescriptors: readonly IContributionDescriptor[];
  /**
   * `undefined` in every one of these cases: `mode === 'print'`; `mcp.autoBackgroundMs === 0`; or
   * `mcp.autoBackgroundMs >= mcp.callTimeoutMs` (already reported as one diagnostic by
   * `composeMcpClientForStartup`). Otherwise carries `thresholdMs`/`budgetMs` from the resolved
   * settings and one provenance entry per tool `connect()` returned, stamped with `permissionMode`.
   */
  buildToolCallHandoff(
    permissionMode: TPermissionMode | undefined,
  ): IToolCallHandoffPolicy | undefined;
}

/**
 * The real trust inspection, keyed by the IDENTITY `projectAccess` already resolved — never
 * re-derived from `cwd` via a fresh Git call. A caller is free to supply a `projectAccess` whose
 * identity did not come from this process's `cwd` at all (an embedding host, or a test fixture like
 * `createTrustedWorkspaceProjectAccess`); re-resolving from `cwd` would then either disagree with
 * that identity or, for a `cwd` that is not a Git worktree at all, throw outright. Reusing
 * `agent-framework`'s own trust store (`node-host-workspace-trust.ts`) is the one thing this
 * function does — no store file is read directly.
 */
async function inspectRealWorkspaceTrust(
  identity: IWorkspaceIdentity,
  runtime: ICliRuntimeContext,
): Promise<IMcpWorkspaceTrustSnapshot> {
  const endpoint = workspaceRootBrokerEndpoint(runtime.layout.userRoot);
  let response;
  try {
    response = await requestWorkspaceRootBroker(endpoint, {
      op: 'inspect', root: identity.worktreeRoot,
    }, undefined, { timeoutMs: runtime.brokerTimeoutMs });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ECONNREFUSED') {
      return { state: 'untrusted', generation: 0 };
    }
    throw error;
  }
  if (response.status === 'trusted' || response.status === 'untrusted' ||
      response.status === 'revoked' || response.status === 'stale/replaced') {
    return { state: response.status, generation: response.generation };
  }
  throw new Error('Live workspace trust could not be confirmed.');
}

/**
 * The environment a headers helper starts with: the host snapshot without the credentials the runtime
 * withholds from its commands. A definition's `${VAR}` references resolve against the
 * snapshot elsewhere and are unaffected.
 */
export function mcpHeadersHelperEnvironment(
  snapshot: Readonly<Record<string, string | undefined>>,
  ...rest: Parameters<typeof headersHelperEnvironment> extends [unknown, ...infer R] ? R : never
): Record<string, string> {
  return headersHelperEnvironment(commandEnvironment(snapshot), ...rest);
}

/**
 * Compose the product's live MCP client for one startup: source every layer's `mcpServers`,
 * resolve `mcp.autoBackgroundMs` / `mcp.callTimeoutMs` from the SAME layers, report
 * every problem, resolve the workspace-trust snapshot, and hand it all to
 * `createMcpClientComposition`.
 *
 * Zero resolved definitions is a normal outcome — the returned composition's adapter simply lists
 * nothing, and `connect()` opens no connections.
 */
export async function composeMcpClientForStartup(
  input: IComposeMcpClientForStartupInput,
): Promise<IMcpStartupComposition> {
  // A temporary desktop session offers exactly the selection confirmed by the native host.
  // No definition from settings can receive its approval or its execution authority.
  function readServers() {
    const sources = resolveMcpDefinitions(
      input.settingsSources,
      input.env,
      pluginMcpCandidates(input.productRuntime, input.cwd, input.projectAccess),
    );
    if (input.computerUse === undefined) return { ...sources, desktop: undefined };
    if (
      input.mode !== 'serve' || input.projectAccess.status !== 'trusted' ||
      sources.sourceProblems.some((problem) => problem.source === 'managed') ||
      sources.entries.some((entry) => entry.name === COMPUTER_USE_SERVER)
    ) throw new Error('Computer Use needs a trusted desktop session without a conflicting server.');
    const desktop = desktopServer(input.computerUse, input.projectAccess.identity.worktreeRoot, input.env);
    return { ...sources, entries: [desktop.entry], desktop };
  }

  const { entries, problems, sourceProblems, desktop } = readServers();
  for (const problem of problems) {
    // A source-level problem (`name === ''`) names no server, so "MCP definition """
    // reads as a nameless server rather than the source itself; it gets its own wording.
    input.reportDiagnostic(
      problem.name === ''
        ? `MCP source ${problem.source} (${problem.origin}) could not be read: ${problem.reason}`
        : `MCP definition "${problem.name}" from ${problem.source} (${problem.origin}) was refused: ${problem.reason}`,
    );
  }
  // A blocked entry never appears in `problems` above — its reason is synthesized
  // by `resolveByPrecedence` itself, not by a source's own decode — so it would otherwise vanish with
  // no diagnostic at all, a silent disappearance. Value-free:
  // names the server and that the managed source is why it did not activate, never the managed
  // source's file content.
  for (const entry of entries) {
    if (!isBlockedByManagedFailure(entry)) continue;
    input.reportDiagnostic(
      `MCP server "${entry.name}" was not activated: the managed source could not be read, so a ` +
        `lower-trust definition cannot be trusted to be the real winner.`,
    );
  }

  const settings = resolveMcpSettings(input.settingsSources);
  for (const problem of settings.problems) {
    input.reportDiagnostic(
      `MCP setting "${problem.key}" from ${problem.source} (${problem.origin}) was refused: ${problem.reason}`,
    );
  }
  for (const diagnostic of settings.diagnostics) input.reportDiagnostic(diagnostic);
  // spec § Modes: `print` is a one-shot run with no drain and never adopts the policy; a positive
  // `autoBackgroundMs` is still the operator's stated intent, so its being ignored here is reported
  // once — independently of `settings.handoffEnabled` (an already-disabled setting has nothing new
  // to say in print mode, and stays silent per the `0`/`>=` rules above).
  if (input.mode === 'print' && settings.autoBackgroundMs > 0) {
    input.reportDiagnostic(
      'MCP tool-call handoff ("mcp.autoBackgroundMs") is ignored in print mode; a long MCP tool call ' +
        'runs to completion in the foreground, bounded only by "mcp.callTimeoutMs".',
    );
  }

  // Restricted-without-identity means the workspace identity itself does not resolve
  // (`IRestrictedWorkspaceProjectAccess`'s `identity-unavailable` state) — the same state
  // `toMcpActivationWorkspace` reads straight off `projectAccess` in that case, so the trust
  // inspection (which needs a resolvable identity) is never attempted.
  const identity = input.projectAccess.identity;
  const trust: IMcpWorkspaceTrustSnapshot =
    identity === undefined
      ? { state: 'identity-unavailable', generation: 0 }
      : await (
          input.inspectTrust ?? (() => inspectRealWorkspaceTrust(identity, input.productRuntime))
        )(input.cwd);

  const workspace = toMcpActivationWorkspace(input.projectAccess, trust);

  const pinnedRequests = new MCPDefinitionRegistry(entries, { workspace }).list();
  async function isDefinitionCurrent(definition: IMCPServerDefinitionResolved): Promise<boolean> {
    if (requiresTrustedWorkspace(definition.source)) {
      if (!identity) return false;
      const currentTrust = await (
        input.inspectTrust ?? (() => inspectRealWorkspaceTrust(identity, input.productRuntime))
      )(input.cwd);
      if (currentTrust.state !== 'trusted' || currentTrust.generation !== trust.generation)
        return false;
    }
    const currentEntries = readServers().entries;
    const current = new MCPDefinitionRegistry(currentEntries, { workspace })
      .list()
      .find((request) => request.serverId === definition.name);
    const pinned = pinnedRequests.find((request) => request.serverId === definition.name);
    return (
      !!current &&
      !!pinned &&
      current.securityIdentity === pinned.securityIdentity &&
      current.definitionFingerprint === pinned.definitionFingerprint
    );
  }

  const helperAllowlist = resolveMcpHeaderHelperAllowlist(input.settingsSources);
  for (const diagnostic of helperAllowlist.diagnostics) input.reportDiagnostic(diagnostic);
  const headersHelpers: IMcpHeadersHelperHost = {
    allowed: helperAllowlist.allowed,
    run: async ({ request, definition, helper }, signal) => {
      // A repository's helper runs in that repository; any other runs in the user's The product home,
      // never in whatever directory the CLI happened to start from.
      // A repository's helper is not told what the user's environment expanded into the URL.
      const workspaceHelper = isWorkspaceHelperSource(request.source);
      const url = definition.url ?? '';
      let cwd: string;
      if (workspaceHelper) {
        if (identity === undefined) throw new MCPHeadersHelperError('spawn-failed');
        cwd = identity.worktreeRoot;
      } else {
        cwd = userLocalStorageRoot(input.productRuntime);
        mkdirSync(cwd, { recursive: true });
      }
      return runHeadersHelper({
        helper,
        cwd,
        env: mcpHeadersHelperEnvironment(
          input.env,
          request.source,
          request.serverId,
          workspaceHelper ? withoutExpansions(definition, 'url', url) : url,
        ),
        signal,
      });
    },
  };

  const mcp = createMcpClientComposition({
    skillApprovalStore: resolveMcpSkillApprovalStore(input.productRuntime),
    resolvedEntries: entries,
    isDefinitionCurrent,
    resultReadToolName: `${input.productRuntime.config.identity.modelCommandToolPrefix}read_mcp_result`,
    sourceProblems,
    workspace,
    clientInfo: { name: input.productRuntime.config.identity.mcpClientName, version: '0.0.0' },
    ...(desktop ? { stdioAuthorities: { [COMPUTER_USE_SERVER]: desktop.authority } } : {
      ...(input.stdioAuthorities === undefined ? {} : { stdioAuthorities: input.stdioAuthorities }),
      ...(input.approvalStore === undefined ? {} : { approvalStore: input.approvalStore }),
    }),
    ...(input.httpTransportDeps === undefined ? {} : { transport: input.httpTransportDeps }),
    headersHelpers,
    oauth: createMcpOAuthHost({
      productRuntime: input.productRuntime,
      network: {
        ...(input.httpTransportDeps?.policy === undefined
          ? {}
          : { policy: input.httpTransportDeps.policy }),
        ...(input.httpTransportDeps?.lookup === undefined
          ? {}
          : { lookup: input.httpTransportDeps.lookup }),
        ...(input.httpTransportDeps?.fetch === undefined
          ? {}
          : { fetch: input.httpTransportDeps.fetch }),
      },
      reportDiagnostic: input.reportDiagnostic,
    }),
    timeouts: buildMcpClientTimeouts(settings.callTimeoutMs, input.startupMs),
    createResultSpillStore: () =>
      createProductToolResultSpillStore(input.productRuntime, {
        onCleanupFailure: (reason) =>
          input.reportDiagnostic(`MCP tool-result retention cleanup failed (${reason})`),
      }),
    ...(input.resultAdmissionLimits ? { resultAdmissionLimits: input.resultAdmissionLimits } : {}),
    reportDiagnostic: input.reportDiagnostic,
    userActionSurface: mcpUserActionSurfaceFor(input.mode),
    elicitation: mcpElicitationFor(input.mode, input.askSurface),
    apps: mcpAppsFor(input.mode, input.appSurface),
    cliName: input.productRuntime.vocabulary.cliName,
  });

  // With no durable store the controller records this one approval in memory.
  if (desktop) await mcp.activationAdapter.approve(COMPUTER_USE_SERVER);

  function buildToolCallHandoff(
    permissionMode: TPermissionMode | undefined,
  ): IToolCallHandoffPolicy | undefined {
    if (input.mode !== 'interactive' && input.mode !== 'serve') return undefined;
    if (!settings.handoffEnabled) return undefined;

    // `IToolCallHandoffProvenance.permissionMode` is informational metadata for `/tasks` and the
    // notification, never an enforcement carrier (spec § Permission context and provenance) — so
    // when the shell has not resolved an explicit mode yet, this mirrors the framework's OWN
    // ultimate fallback (`create-session-runtime.ts`'s `options.permissionMode ?? ... ?? 'default'`)
    // rather than inventing a second default.
    const resolvedPermissionMode: string = permissionMode ?? 'default';
    const toolNames: string[] = [];
    const provenance: Record<string, IToolCallHandoffProvenance> = {};
    for (const [canonicalName, toolProvenance] of mcp.connectedToolProvenance) {
      toolNames.push(canonicalName);
      provenance[canonicalName] = {
        serverId: toolProvenance.serverId,
        sourceName: toolProvenance.sourceName,
        securityIdentity: toolProvenance.securityIdentity,
        permissionMode: resolvedPermissionMode,
      };
    }

    return {
      thresholdMs: settings.autoBackgroundMs,
      budgetMs: settings.callTimeoutMs,
      toolNames,
      provenance,
    };
  }

  const contributionDescriptors = entries.flatMap((entry) => {
    const descriptor = describeMcpContribution(entry);
    return descriptor ? [descriptor] : [];
  });
  return { ...mcp, buildToolCallHandoff, contributionDescriptors };
}

/**
 * The startup notice naming MCP servers the user must act on, for the model — only in the
 * interactive mode, the one where the user can type the `/mcp` command it suggests. A print or
 * serve run has no prompt to type it into; its next start reads durable approvals.
 */
export function mcpStartupModelNotice(
  mode: TMcpStartupMode,
  unavailable: ReadonlyMap<string, TMCPUserAction>,
  cliName?: string,
): string | undefined {
  return mode === 'interactive' ? mcpUnavailableServersNotice(unavailable, cliName) : undefined;
}

/**
 * Where the user acts on a notice the model relays: only an interactive session has a prompt to
 * type `/mcp login` into; a print or serve run names the terminal command instead.
 */
export function mcpUserActionSurfaceFor(mode: TMcpStartupMode): TMCPUserActionSurface {
  return mode === 'interactive' ? 'session' : 'terminal';
}

/**
 * Whether MCP servers may ask the person for input mid-call: only where a surface that answers
 * asks attaches — the TUI, or the serve host with the desktop app or web GUI driving it. A print
 * run has none, and so do `mcp serve` and the ACP editor agent although they share the `serve`
 * runtime; there no capability is declared and a server that asks anyway is refused.
 */
export function mcpElicitationFor(mode: TMcpStartupMode, askSurface?: boolean): boolean {
  return mode !== 'print' && askSurface !== false;
}

/**
 * Whether servers may attach an app view to a tool result: only the serve host driven by a GUI that
 * hosts such views in an isolated frame. Everywhere else the extension is not declared at all, so a
 * server never builds a view nobody can show.
 */
export function mcpAppsFor(mode: TMcpStartupMode, appSurface?: boolean): boolean {
  return mode === 'serve' && appSurface === true;
}

/**
 * Whether a GUI that can host app views drives this process: the plain `--serve` host, which the
 * desktop app's workspace daemon and the web GUI run. `mcp serve` and the ACP editor agent share
 * the serve runtime but attach no such surface, and the TUI and print runs do not use it at all.
 */
export function mcpAppSurfaceFor(invocation: {
  readonly serve: boolean;
  readonly mcpServe: boolean;
  readonly acp: boolean;
}): boolean {
  return invocation.serve && !invocation.mcpServe && !invocation.acp;
}
