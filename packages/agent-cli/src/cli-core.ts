import {
  installProductChildSessions,
  installProductProcessEnvironment,
} from './product/process-environment.js';
import { resolveCliRuntimeContext } from './startup/product-bootstrap.js';
import { assertLocalForwardingPosture, readHostedRuntimeConfig } from './hosted/hosted-runtime-config.js';
import { runHostedRuntime } from './hosted/hosted-runtime-startup.js';

import { PrintTerminal } from './print-terminal.js';
import { readExternalEventGrantFiles } from './external-events/external-event-grant-file.js';
import { createExternalEventVerifier } from './external-events/external-event-verifier.js';
import { createExternalEventReplayStore } from './external-events/external-event-replay-store.js';
import {
  createTuiExternalEventGrants,
  createRefusalReporter,
  type ITuiExternalEventGrants,
} from './external-events/tui-external-event-grants.js';
import { createExternalEventHttpHost } from './external-events/external-event-http-host.js';

import type {
  IInteractiveSession,
  IInteractiveSessionStore,
} from '@robota-sdk/agent-interface/session';
import type { IExternalEventGrant } from '@robota-sdk/agent-interface/transport';
import {
  lockedSessionMessage,
  lockedSessionReason,
  lockedSessionsNotice,
  scanSessionStore,
  InteractiveSession,
  createExternalEventGrantHistory,
  createServeSessionDirectory,
  readMergedProviderSettings,
  type IBackgroundTaskRunner,
  type SessionSlot,
} from '@robota-sdk/agent-framework';
import { readSettings, writeSettings } from '@robota-sdk/agent-framework/node';
import { readStatedModelsOption } from '@robota-sdk/agent-core';
import { assembleProduct } from '@robota-sdk/agent-product';

import { applyModelFallbackChain } from './startup/model-fallback-startup.js';
import { createSetupPlaceholderProvider } from './startup/setup-placeholder-provider.js';
import { readCliProviderSettings } from './startup/provider-startup.js';
import { createCliOpenRouterConnectionHost } from './startup/openrouter-connection-host.js';
import {
  writeErrorLine,
  writeErrorText,
  writeTerminalError,
  writeText,
} from './terminal-output/for-person.js';
import { checkForCliUpdate, formatCliUpdateCheckMessage } from './update-check/update-check.js';
import { resolveCliUpdateNotice } from './update-check/resolve-cli-update-notice.js';
import { exitDuringStartup } from './modes/unread-pipe.js';
import { parseCliArgs, printHelp, subcommandWord, type IParsedCliArgs } from './utils/cli-args.js';
import { optionArgv } from './utils/option-argv.js';
import { isSubcommandName } from './utils/cli-help.js';
import { resolveShellPresetOrExit } from './startup/preset-selection.js';
import { productPluginDirectories } from './product/plugin-paths.js';
import { PRODUCT_MODEL_ALIASES } from './product/model-aliases.js';
import {
  createProductSandbox,
  createSandboxCommandAdapter,
  sandboxStartupProblem,
} from './product/execution-containment.js';
import {
  createProductUserSettingsSources,
  productUserSettingsPath,
} from './product/user-settings.js';
import { readUserSettingsOrExit } from './startup/user-settings.js';
import { runShellCommand } from './startup/shell-exec.js';
import { commandEnvironment, withholdEnvironmentVariables } from './product/command-environment.js';
import { GITHUB_TOKEN_VARIABLES } from './goal/goal-pull-request.js';
import { admitStartupTrustDecision } from './startup/admit-trust-decision.js';
import {
  buildPresetSurfaceOptions,
  toSessionOptions,
  withAppendedSystemPrompt,
} from './startup/preset-surface-options.js';
import {
  contextWindowNotice,
  createStartupNoticeDelivery,
} from './startup/context-window-notice.js';
import { resolveCliModelEffort } from './startup/effort-resolution.js';
import { resolveOutputStyle, selectOutputStyleId } from './startup/output-style-selection.js';
import { bindAssembledCollaborators } from './product/assembled-collaborators.js';
import { createSelectedProductProfile } from './product/product-profile.js';
import { createProductUserSessionStore } from './product/session-stores.js';
import { declareProductProcessMode } from './product/process-presence.js';
import {
  buildProductRuntimeOptions,
  loadReplayProvider,
  reportUnknownPresetModules,
  selectProductCommandModules,
  createChannelReadyHandler,
} from './product/runtime-plumbing.js';
import { createSettingsReporter } from './product/settings-reporter.js';
import { COMPUTER_USE_FLAG, matchesDesktopSelection } from './desktop-computer-use.js';
import { createRemoteControlController } from './remote-control/index.js';
import { createDeviceMeshHost, startDeviceListReissue } from './devices/index.js';
import { createRunScope } from './startup/run-scope.js';
import { createCliUsageTransportRegistry } from './usage/usage-transport-registry.js';
import { driverListenerPort, resolveServeObserverOptions } from './utils/serve-observer-args.js';
import {
  answerSpawnerPairOrExit,
  canonicalDirectory,
  readSupervisedTransportToken,
  SECURE_SURFACES,
  startListener,
  SUPERVISED_TRANSPORT_TOKEN_FLAG,
  type ISecureServeRuntime,
} from '@robota-sdk/agent-local-host';
import { registerLockedKeyHolder, startSecureRuntimeOrExit } from './startup/secure-runtime-composition.js';
import { createConfiguredNodeOtlpLiveTelemetryPort } from './telemetry/live-trace-otlp.js';
import { takeProductTelemetryEnvironment } from './telemetry/live-telemetry-env.js';
import { resolveLiveTelemetrySurface } from './telemetry/live-resource.js';
import { createCliLiveContentRedaction } from './telemetry/live-content-secrets.js';
import {
  createProductPackSet,
  OS_SANDBOX_TYPE,
  createProductSubagentRunnerFactory,
} from './product/subagent-composition.js';
import { createEditorFileSlot } from './product/editor-file-slot.js';
import { sweepStaleEphemeralState } from './startup/ephemeral-state.js';
import { reloadPluginCommandSource } from './plugins/default-plugin-command-source-loader.js';
import { runUserLocalDirectCommandIfRequested } from './user-local-direct-command.js';
import { runSessionAnalyze } from './session-analyzer/session-analyze-command.js';
import { runEvalCommand } from './eval/eval-command.js';
import { runtimeVersion } from './startup/version.js';
import { runResetConfig } from './startup/reset-config.js';
import { isFirstRun, markOnboarded, printFirstRunWelcome } from './startup/first-run.js';
import { offerWebSearchMcpServer } from './startup/first-run-web-search.js';
import { warnIfTerminalAppOnMacOS } from './startup/terminal-check.js';
import type { IStartCliOptions } from './startup/command-setup.js';
import type { IFrameworkHost } from '@robota-sdk/agent-framework';
import { buildCommandSetupOrExit } from './startup/command-setup.js';
import {
  areSessionLoopsDisabled,
  createLoopDefaultPromptResolver,
} from './startup/loop-options.js';
import {
  createInitialCliWorkspaceComposition,
  RESTRICTED_WORKSPACE_FLAG,
  resolveStartupWorkspaceProjectAccess,
  SAFE_MODE_FLAG,
  SAFE_MODE_NOTICE,
} from './startup/workspace-project-composition.js';
import { askToTrustWorkspace, startsNewTuiSession } from './startup/interactive-trust-prompt.js';
import { confirmResumeOnTerminal, resolveStartupResume } from './startup/startup-resume.js';
import { startupResumeInput, startupResumeRenderOptions } from './startup/startup-resume-wiring.js';
import {
  askServeOpenTrustQuestion,
  canAskServeOpenTrustQuestion,
} from './startup/headless-serve-trust-prompt.js';
import { runPreparsedCliCommand } from './startup/preparsed-command-routing.js';
import { isEarlyForwardedDaemon, runEarlyForwardedDaemon, validateForwardedEnvironment } from './startup/early-forwarded-daemon.js';
import { forwardedEnvironmentRequested, receiveForwardedEnvironment } from './startup/forwarded-environment.js';
import { deriveCliRuntimeContext } from './product/runtime-context.js';
import { assertProductConversationLaunch, copyProductSecureMode, productSecureMode } from './product/session-sealing.js';
import { applyLaunchInvocation } from './launch-intent/open-invocation-host.js';
import {
  isProjectSetupInvocation,
  routeProjectSetup,
  runProjectSetupWithoutStores,
} from './startup/project-setup-routing.js';
import { tuiInitialInputProps } from './startup/tui-initial-input.js';
import {
  mcpServeProtocolArgs,
  validateMcpServeInvocation,
} from './startup/mcp-serve-invocation.js';
import {
  acpProtocolArgs,
  admitAcpWorkspace,
  validateAcpInvocation,
} from './startup/acp-invocation.js';
import { resolveServeHttpOptions } from './utils/serve-http-args.js';
import { attachHostAdapters, createTuiProcessAdapter } from './startup/host-action-adapters.js';
import { providerHasOwnCredential } from './handoff/handoff-host-adapter.js';
import {
  argvCarryingSafeMode,
  createWorkspaceMoveAdapter,
} from './startup/workspace-move-adapter.js';
import { runPrintMode } from './modes/print-mode.js';
import { requireLocalBrowserTerminal } from './modes/serve-monitor-ui.js';
import { buildServeSessionOptions, runServeMode } from './modes/serve-mode.js';
import { runAcpMode } from './modes/acp-mode.js';
import { runMcpServeMode } from './modes/mcp-serve-mode.js';
import {
  exitProtocolMode,
  leaveFailedProtocolMode,
  reserveMcpStdout,
} from './modes/mcp-stdio-output.js';
import type { IProtocolOutput } from './modes/mcp-stdio-output.js';
import {
  composeMcpClientForStartup,
  mcpAppSurfaceFor,
  mcpStartupModelNotice,
} from './startup/mcp-startup.js';
import { resolveMcpApprovalStore } from './startup/mcp-approval-file-store.js';
import { advisorRequestOrigin, composeCliAdvisor } from './startup/advisor-composition.js';
import { closeRunProvider, composeManagedRun } from './startup/managed-run-composition.js';
import { composeSessionCapabilities } from './startup/session-capabilities.js';
import {
  modelStepProviderDefinitions,
  startProviderDefinitions,
} from './product/provider-definitions.js';
import type { TMcpStartupMode } from './startup/mcp-startup.js';
import { resolveMemorySurfaceOptions } from './startup/memory-enablement.js';
import {
  createProductTuiCliAdapter,
  createTuiPresentationSources,
  resolveTuiRenderFields,
} from './startup/tui-presentation.js';
import { resolveScreenReaderRenderFields } from './startup/screen-reader-enablement.js';
import { resolveProductShellExecutable } from './product/shell.js';
import {
  keyCustodyChannelOf,
  productKeyCustody,
  type ILiveKeyCustodyChannel,
} from './product/key-custody.js';
import {
  formatHeadlessWorkspaceTrustError,
  formatHeadlessRestrictedNotice,
  requiresHeadlessWorkspaceTrust,
} from './startup/workspace-trust-admission.js';

export type { IStartCliOptions };

/** Value-only presentation seam: the headless entry never imports the TUI implementation. */
export interface ICliPresentation {
  createThemeSurface: typeof import('./startup/theme-surface.js').createThemeSurface;
  createNodeKeybindingsSource: typeof import('@robota-sdk/agent-ui-terminal').createNodeKeybindingsSource;
  createDefaultTuiCliAdapter: typeof import('@robota-sdk/agent-ui-terminal').createDefaultTuiCliAdapter;
  renderApp: typeof import('@robota-sdk/agent-ui-terminal').renderApp;
  renderSupervisedSessionView: typeof import('@robota-sdk/agent-ui-terminal').renderSupervisedSessionView;
  renderAttachedApp: typeof import('@robota-sdk/agent-ui-terminal').renderAttachedApp;
  installTuiProcessGuards: typeof import('./process-guards.js').installTuiProcessGuards;
  setLiveChannel: typeof import('./process-guards.js').setLiveChannel;
}

/**
 * A supervised daemon's transport token, which arrives on an inherited pipe, never its environment,
 * where any program of this user could read it for as long as the process lives. Read from argv,
 * not the parsed arguments: the workspace trust check runs `git` before the arguments are parsed.
 */
function readHandedOverTransportTokenOrExit(): string | undefined {
  const argv = optionArgv(process.argv);
  if (!argv.includes(SUPERVISED_TRANSPORT_TOKEN_FLAG) && !argv.includes(COMPUTER_USE_FLAG)) return undefined;
  try {
    return readSupervisedTransportToken();
  } catch (error) {
    // allow-fallback: a runtime told to expect a token must not start under another — exit is the correct response
    writeTerminalError(error);
    exitDuringStartup(1);
  }
}

export async function startCliCore(
  initialOptions: IStartCliOptions,
  host: IFrameworkHost,
  createBackgroundTaskRunners: (shellExecutable?: string) => IBackgroundTaskRunner[],
  presentation?: ICliPresentation,
): Promise<void> {
  // First, before anything can start a process: until it is read and closed, the token's pipe is an
  // open descriptor of this process, and whether a process started here gets it is then up to how
  // that process is started. Held by the transport from here on, never written into the environment.
  // The spawner pair of a secure runtime comes first of all, for the same reason and more: it is the
  // one channel only this process and its spawner hold, and it is closed before anything can start.
  const spawnerIdentity = answerSpawnerPairOrExit(optionArgv(process.argv));
  const supervisedTransportToken = readHandedOverTransportTokenOrExit();
  const initialRuntime = resolveCliRuntimeContext(initialOptions);
  assertProductConversationLaunch(initialRuntime, process.argv);
  let productRuntime = initialRuntime;
  let reportedCredentialNames: readonly string[] | undefined;
  const hasForwardedEnvironment = forwardedEnvironmentRequested(process.argv);
  const earlyForwardedDaemon = isEarlyForwardedDaemon(process.argv);
  if (hasForwardedEnvironment || earlyForwardedDaemon) assertLocalForwardingPosture(initialRuntime.environment);
  if (earlyForwardedDaemon && productSecureMode(initialRuntime)) installProductChildSessions(initialRuntime);
  if (hasForwardedEnvironment) {
    if (spawnerIdentity === undefined || !productSecureMode(initialRuntime)) {
      throw new Error('A forwarded environment requires a secure runtime and its spawner pair.');
    }
    const forwarded = await receiveForwardedEnvironment(process.argv);
    installProductChildSessions(initialRuntime);
    await validateForwardedEnvironment(initialRuntime, startProviderDefinitions(initialOptions, initialRuntime), process.cwd(), optionArgv(process.argv).includes('--restricted-workspace'), forwarded.environment, forwarded.availableCredentialNames);
    reportedCredentialNames = forwarded.availableCredentialNames;
    productRuntime = deriveCliRuntimeContext(initialRuntime, { environment: { ...initialRuntime.environment, ...forwarded.environment } });
    copyProductSecureMode(initialRuntime, productRuntime);
  }
  if (earlyForwardedDaemon) {
    await runEarlyForwardedDaemon(productRuntime, startProviderDefinitions(initialOptions, productRuntime), process.argv, initialOptions.forwardedStartDeadline);
    return;
  }
  // The pair and the secure mode of this state root must agree, before the process listens on anything.
  const secureRuntime = startSecureRuntimeOrExit(productRuntime, process.argv, spawnerIdentity);
  // Forwarded provider references remain in the private runtime snapshot, not the ambient env
  // inherited by the trust probe or any other process started before settings are composed.
  installProductProcessEnvironment(hasForwardedEnvironment ? initialRuntime : productRuntime);
  installProductChildSessions(productRuntime);
  // Hosted admission precedes launch handlers, project contributions, provider creation and all modes.
  if (readHostedRuntimeConfig(productRuntime.environment) !== undefined) {
    return runHostedRuntime(initialOptions, productRuntime);
  }
  const options = { ...initialOptions, productRuntime };
  const telemetryInput = { ...productRuntime.environment };
  // The configured service name is product identity, not an exporter setting.
  delete telemetryInput['PRODUCT_TELEMETRY_SERVICE_NAME'];
  const telemetryEnvironment = takeProductTelemetryEnvironment(telemetryInput);
  const telemetryKeys = [
    ...new Set([...Object.keys(productRuntime.environment), ...Object.keys(process.env)]),
  ].filter((key) => {
    if (
      key === 'PRODUCT_TELEMETRY_SERVICE_NAME' ||
      key === `${productRuntime.config.identity.envPrefix}TELEMETRY_SERVICE_NAME`
    )
      return false;
    return (
      key.startsWith('PRODUCT_TELEMETRY_') ||
      key.startsWith(`${productRuntime.config.identity.envPrefix}TELEMETRY_`)
    );
  });
  withholdEnvironmentVariables(telemetryKeys);
  // Telemetry settings may hold collector credentials: they leave process.env before anything else
  // runs, so no child process inherits them. Only the supervised session launch hands them over.

  // `the product open <url>` is decided BEFORE the working directory is read and before the
  // workspace is resolved — it is the one invocation that changes which directory the process is
  // about, and resolving trust for the directory the user happened to start in would be answering
  // the wrong question. On success it has already chdir'd and stripped its two argv tokens.
  const launch = await applyLaunchInvocation(productRuntime);
  if (launch.kind === 'refused') return;
  const initialInput = launch.kind === 'launched' ? launch.initialInput : undefined;
  // A process that runs as its own — print mode, `acp`, MCP over stdio, the terminal — seals with a
  // locked key holder, registered before the first workspace composition builds a session store and
  // after the launch invocation above, which turns an `open` link into the terminal it starts.
  registerLockedKeyHolder(productRuntime, process.argv, secureRuntime);
  // `mcp serve` and `acp` speak a protocol on stdout: reserve it before startup can print anything.
  const parsedProtocolArgs =
    mcpServeProtocolArgs(process.argv.slice(2)) ?? acpProtocolArgs(process.argv.slice(2));
  const protocolOutput = parsedProtocolArgs === undefined ? undefined : reserveMcpStdout();
  try {
    await runCliCore(
      options,
      host,
      createBackgroundTaskRunners,
      presentation,
      initialInput,
      protocolOutput,
      parsedProtocolArgs,
      telemetryEnvironment,
      supervisedTransportToken,
      secureRuntime,
      reportedCredentialNames,
    );
  } finally {
    protocolOutput?.restore();
  }
}

async function runCliCore(
  options: IStartCliOptions,
  host: IFrameworkHost,
  createBackgroundTaskRunners: (shellExecutable?: string) => IBackgroundTaskRunner[],
  presentation?: ICliPresentation,
  initialInput?: string,
  protocolOutput?: IProtocolOutput,
  preParsedArgs?: IParsedCliArgs,
  telemetryEnvironment: Readonly<Record<string, string>> = {},
  supervisedTransportToken?: string,
  secureRuntime?: ISecureServeRuntime,
  reportedCredentialNames?: readonly string[],
): Promise<void> {
  const productRuntime = resolveCliRuntimeContext(options);
  const startedIn = process.cwd();
  // The saved sessions of a workspace are found by its directory, as its trust is: by the one spelling.
  const cwd = canonicalDirectory(startedIn);
  // Read from argv (or the embedder's option) before anything is composed, like the
  // access decision it forces to Restricted.
  const safeMode = optionArgv(process.argv).includes(SAFE_MODE_FLAG) || options.safeMode === true;
  let projectAccess = await resolveStartupWorkspaceProjectAccess(process.argv, cwd, {
    ...options,
    safeMode,
  });
  const startupOptions: IStartCliOptions = {
    ...options,
    projectAccess,
    ...(safeMode ? { safeMode: true } : {}),
  };
  if (
    await runPreparsedCliCommand(
      startupOptions,
      process.argv,
      cwd,
      telemetryEnvironment,
      presentation?.renderSupervisedSessionView,
      presentation,
      host,
    )
  )
    return;

  let args: IParsedCliArgs;
  try {
    args = preParsedArgs ?? parseCliArgs();
    // One decision: the modes below read `args.safeMode`, the composition above read `safeMode`.
    args = { ...args, safeMode };
  } catch (error) {
    // allow-fallback: argument validation errors are terminal — exit is the correct response
    writeTerminalError(error);
    exitDuringStartup(1);
  }
  const version = runtimeVersion(productRuntime);
  const {
    mcpServe,
    http: mcpHttp,
    askClient: mcpAskClient,
  } = validateMcpServeInvocation(args, productRuntime.config.identity.cliName);
  const { acp } = validateAcpInvocation(args, productRuntime.config.identity.cliName);
  // The workspace composition may already have built a store, so the presence learns its mode now.
  declareProductProcessMode(
    productRuntime,
    args.printMode || args.goal !== undefined
      ? 'print'
      : mcpServe
        ? 'mcp serve'
        : acp
          ? 'acp'
          : args.serve
            ? 'serve'
            : 'interactive',
  );
  const serveHttp = resolveServeHttpOptions(
    args,
    productRuntime.environment,
    productRuntime.config.identity.envPrefix,
  );
  const serveObserver = resolveServeObserverOptions(
    args,
    productRuntime.environment,
    productRuntime.config.identity.envPrefix,
    {
      driverToken: supervisedTransportToken ?? productRuntime.environment['PRODUCT_WS_TOKEN'],
      driverPort: driverListenerPort(productRuntime.environment),
    },
  );
  // Held by the serve options from here on. Left in the environment, every tool subprocess this
  // runtime starts would inherit the credential that admits an HTTP client or an observer.
  withholdEnvironmentVariables([
    'PRODUCT_HTTP_TOKEN',
    `${productRuntime.config.identity.envPrefix}HTTP_TOKEN`,
    'PRODUCT_OBSERVER_TOKEN',
    `${productRuntime.config.identity.envPrefix}OBSERVER_TOKEN`,
    // The host publishes the pull request, so the agent's commands need no GitHub sign-in.
    ...(args.goalPr !== undefined || args.goalContinue === true ? GITHUB_TOKEN_VARIABLES : []),
  ]);
  if (args.help) {
    writeText(printHelp(productRuntime));
    if (options.providerAdditions?.directSessionHelp)
      writeText(`${productRuntime.config.identity.cliName} ${options.providerAdditions.directSessionHelp}\n`);
    return;
  }

  if (args.version) {
    writeText(`${productRuntime.config.identity.cliName} ${version}\n`);
    return;
  }

  if (args.checkUpdate) {
    const result = await checkForCliUpdate({
      productRuntime,
      currentVersion: version,
      force: true,
    });
    const message = formatCliUpdateCheckMessage(result);
    if (result.status === 'error') {
      // The reason can quote what the registry, or a proxy before it, answered.
      writeErrorLine(message);
      exitDuringStartup(1);
    }
    writeText(`${message}\n`);
    return;
  }

  // Plugin reloads include the project scope only after the host's trust decision admits it.
  // Safe mode: no instruction files or plugins (`bare`) and no hook from any settings layer.
  const safeModeSessionOptions = safeMode
    ? ({ bare: true, skipConfiguredHooks: true } as const)
    : {};
  const reloadPluginCommandSourceInCwd = (
    registry: Parameters<typeof reloadPluginCommandSource>[0],
  ): number => reloadPluginCommandSource(registry, productRuntime, cwd, projectAccess, !safeMode);
  const terminal = new PrintTerminal();

  if (args.reset) {
    // Destructive-action contract: confirm in TTY, require --yes otherwise.
    process.exitCode = await runResetConfig(terminal, {
      productRuntime,
      yes: args.yes,
      isTTY: process.stdin.isTTY === true,
    });
    return;
  }

  // `acp` is deliberately not gated here: refusing at startup would show the editor a crashed agent
  // with no reason. Its trust check runs when the editor creates the session (`admitAcpWorkspace`).
  if (
    (args.printMode || args.goal !== undefined || args.serve || mcpServe) &&
    // Safe mode, and a Restricted start a person chose (a background session started Restricted from
    // the session view), ask for one; the refusal exists so an untrusted project is never silently
    // run without its sources, which is exactly what they request.
    !safeMode &&
    !optionArgv(process.argv).includes(RESTRICTED_WORKSPACE_FLAG) &&
    requiresHeadlessWorkspaceTrust(projectAccess)
  ) {
    // `--serve --open` opens a browser for whoever ran it — someone is at this terminal,
    // unlike every other headless start here. With a TTY to ask on, this asks instead of refusing.
    if (args.serve && args.open && canAskServeOpenTrustQuestion(projectAccess)) {
      const answer = await askServeOpenTrustQuestion(projectAccess, cwd, { productRuntime });
      if (answer.decision === 'quit') {
        process.exitCode = 1;
        return;
      }
      projectAccess = answer.access;
    } else {
      writeErrorLine(
        formatHeadlessWorkspaceTrustError(projectAccess, cwd, productRuntime.config.identity.cliName),
      );
      process.exitCode = 1;
      return;
    }
  }

  if (
    (args.printMode || args.goal !== undefined || args.serve || mcpServe || acp) &&
    projectAccess.status === 'restricted'
  ) {
    writeErrorText(
      `${formatHeadlessRestrictedNotice(productRuntime.layout.projectSettingsPaths)}\n`,
    );
  }

  if (subcommandWord(args) === 'eval') {
    // Normally unreachable — the pre-parse interceptor above handles `eval`.
    // Kept as a defensive fallthrough for non-argv invocations.
    // `eval` is the documented shell exception to `assembleProduct` — it
    // needs no preset, packs, transports or session; see `eval-command.ts` for the equivalence boundary.
    const composition = createInitialCliWorkspaceComposition(cwd, startupOptions);
    process.exitCode = await runEvalCommand(process.argv.slice(3), cwd, {
      host,
      providerDefinitions: startProviderDefinitions(startupOptions, productRuntime),
      settingsSources: composition.settingsSources,
      projectAccess: composition.projectAccess,
      environment: productRuntime.environment,
      resolveProviderCredential: (
        options.providerConnectionHost ?? createCliOpenRouterConnectionHost(productRuntime)
      ).resolveCredential,
    });
    return;
  }

  if (subcommandWord(args) === 'session' && args.positional[1] === 'analyze') {
    // Normally unreachable — the pre-parse interceptor above handles `session analyze`.
    // Kept as a defensive fallthrough for non-argv invocations.
    await runSessionAnalyze(
      process.argv.slice(4),
      cwd,
      undefined,
      createProductUserSessionStore(productRuntime),
    );
    return;
  }

  try {
    if (await runUserLocalDirectCommandIfRequested(args, cwd, terminal, productRuntime)) {
      return;
    }
  } catch (error) {
    // allow-fallback: user-local command failure is terminal — exit is the correct response
    terminal.writeError(error instanceof Error ? error.message : String(error));
    exitDuringStartup(1);
  }

  // Setting up a project or a provider reads no conversation. In secure conversations a command has
  // no key holder, so no conversation store may be built for it, and the startup below builds them
  // before it reaches the setup: these run on their own instead. In a plain state root they run in
  // the startup below.
  if (isProjectSetupInvocation(args) && productSecureMode(productRuntime)) {
    await runProjectSetupWithoutStores({ cwd, args, startOptions: startupOptions, terminal });
    return;
  }

  if (args.serve && args.open) requireLocalBrowserTerminal();

  // A person at a terminal starting a new TUI session: asked about trust, and about web search.
  const interactiveStart =
    startsNewTuiSession(args) && process.stdin.isTTY === true && process.stdout.isTTY === true;
  // A person starting a TUI session is asked, before the project is composed, rather
  // than left in a Restricted session no one mentioned.
  projectAccess = await askToTrustWorkspace(projectAccess, cwd, {
    productRuntime,
    interactive: interactiveStart,
    accessFixed:
      safeMode ||
      optionArgv(process.argv).includes(RESTRICTED_WORKSPACE_FLAG) ||
      options.projectAccess !== undefined,
  });
  admitStartupTrustDecision(startupOptions, projectAccess, cwd);

  // The shell's ONE preset resolution — see `resolveShellPreset` for why it is one. Resolved before
  // command setup so the preset's module-selection delta can reach `createDefaultCommandModules`.
  const userSettings = readUserSettingsOrExit(productRuntime);
  const preset = resolveShellPresetOrExit({
    args,
    settings: userSettings,
    productRuntime,
    safeMode,
    writeError: (message) => terminal.writeError(message),
  });
  const resolvedPreset = preset.options;
  const selectedPresetId = preset.presetId;

  const shellExecutable = resolveProductShellExecutable(productRuntime.environment);
  // The containment choice is named, and `the product doctor` reports the same value.
  const sandbox = createProductSandbox({
    productRuntime,
    cwd,
    settingsSources: createInitialCliWorkspaceComposition(cwd, startupOptions).settingsSources,
  });
  const sandboxProblem = sandboxStartupProblem(sandbox);
  if (sandboxProblem !== undefined) {
    writeErrorLine(sandboxProblem.message);
    if (sandboxProblem.fatal) {
      process.exitCode = 1;
      return;
    }
  }
  const sandboxClient = sandbox.client;
  // Only an ACP editor can carry the file tools' reads and writes; it connects after they are built.
  const editorFiles = acp ? createEditorFileSlot() : undefined;
  const { packContext, packs, packCommandModules } = createProductPackSet(cwd, productRuntime, {
    shellExecutable,
    ...(sandboxClient !== undefined ? { sandboxClient, sandboxType: OS_SANDBOX_TYPE } : {}),
    ...(editorFiles !== undefined ? { editorFiles: editorFiles.current } : {}),
  });
  const tuiSurface = !(args.printMode || args.goal !== undefined || args.serve || mcpServe || acp);
  const tuiSources =
    presentation === undefined
      ? undefined
      : createTuiPresentationSources(presentation, {
          enabled: tuiSurface,
          cwd,
          productRuntime,
          projectAccess,
          settings: userSettings,
          reducedMotionFlag: args.reducedMotion,
          env: productRuntime.environment,
        });
  const keybindingsSource = tuiSources?.keybindingsSource;
  // The local unlock gate is the TUI's alone, and exists only in secure mode.
  const keyCustody =
    presentation !== undefined && tuiSurface ? productKeyCustody(productRuntime) : undefined;
  const theme = tuiSources?.theme;
  const mcpStartupMode: TMcpStartupMode =
    args.printMode || args.goal ? 'print' : args.serve || mcpServe || acp ? 'serve' : 'interactive';
  // Robota as an MCP server and the ACP editor agent run the serve runtime without a surface that
  // answers asks; a server's elicitation there could only be declined.
  const mcpAskSurface = !(args.printMode || args.goal || mcpServe || acp);
  const mcpAppSurface = mcpAppSurfaceFor({ serve: args.serve, mcpServe, acp });
  const mcpApprovalStore = resolveMcpApprovalStore(options.mcpApprovalStore, productRuntime);
  // Decided once: the welcome below is shown for the same first start the web search question is.
  const firstRun = isFirstRun(productRuntime.layout.userPaths.onboarded);
  const mcpSettingsSources = createInitialCliWorkspaceComposition(
    cwd,
    startupOptions,
  ).settingsSources;
  const mcpWillCompose = options.mcpActivationAdapter === undefined && !safeMode;
  if (args.computerUse && (
    !mcpWillCompose || supervisedTransportToken === undefined || secureRuntime !== undefined ||
    projectAccess.status !== 'trusted'
  )) throw new Error('Computer Use requires a trusted local desktop launch.');
  // Before the definitions are resolved below, so a server chosen here connects in this session.
  if (mcpWillCompose) {
    await offerWebSearchMcpServer({
      firstRun,
      interactive: interactiveStart && presentation !== undefined,
      terminal,
      productRuntime,
      settingsSources: mcpSettingsSources,
      env: productRuntime.environment,
      approvalStore: mcpApprovalStore,
    });
  }
  // What this run builds registers its closer here, where it is built; every exit path closes the scope.
  const scope = createRunScope();
  const mcp = mcpWillCompose
    ? await composeMcpClientForStartup({
        productRuntime,
        settingsSources: mcpSettingsSources,
        projectAccess,
        cwd,
        // An embedding host that supplied the exact access object owns its trust decision.
        // Product starts without that object recheck the live broker below.
        ...(options.projectAccess === projectAccess ? {
          inspectTrust: async () => projectAccess.status === 'trusted'
            ? { state: 'trusted' as const, generation: 0 }
            : { state: projectAccess.trustState, generation: 0 },
        } : {}),
        env: productRuntime.environment,
        mode: mcpStartupMode,
        ...(args.computerUse ? { computerUse: args.computerUse } : {}),
        askSurface: mcpAskSurface,
        appSurface: mcpAppSurface,
        ...(productRuntime.mcpStartupTimeoutMs === undefined
          ? {}
          : { startupMs: productRuntime.mcpStartupTimeoutMs }),
        ...(options.mcpStdioAuthorities === undefined
          ? {}
          : { stdioAuthorities: options.mcpStdioAuthorities }),
        approvalStore: mcpApprovalStore,
        ...(options.mcpHttpTransportDeps === undefined
          ? {}
          : { httpTransportDeps: options.mcpHttpTransportDeps }),
        ...(options.mcpResultAdmissionLimits === undefined
          ? {}
          : { resultAdmissionLimits: options.mcpResultAdmissionLimits }),
        reportDiagnostic: (message) => terminal.writeError(message),
      })
    : undefined;
  if (mcp !== undefined) {
    startupOptions.mcpActivationAdapter = mcp.activationAdapter;
    scope.add('MCP connections', () => mcp.shutdown());
  }
  // The device mesh: opened only by an interactive session whose user settings turn it on.
  const deviceMesh = createDeviceMeshHost({
    productRuntime,
    report: (message) => terminal.writeError(message),
  });
  scope.add('Device mesh', () => deviceMesh.close());
  const {
    commandHostAdapters,
    outputStyleRegistry,
    outputStyleLoadErrors,
    providerDefinitions,
    callerSuppliedProviderDefinitions,
    baseCommandModules,
    fixedCommandModules,
    startupUpdateNoticePromise,
    remoteCommandPolicy,
    workspaceComposition,
    orgPolicy,
    providerConnectionHost,
  } = buildCommandSetupOrExit(
    cwd,
    args,
    startupOptions,
    version,
    packCommandModules,
    keybindingsSource,
    theme?.cataloguePort,
    sandbox,
    {
      status: () => deviceMesh.status(),
      identityChanged: () => void deviceMesh.identityChanged(),
    },
    keyCustody?.commands,
    reportedCredentialNames,
  );
  scope.add('Provider connection host', () => providerConnectionHost.shutdown());
  // A process that died without running its exit handlers leaves its scratch directories behind.
  sweepStaleEphemeralState(productRuntime);
  for (const { file, error } of outputStyleLoadErrors) {
    terminal.writeError(`Skipped output style "${file}": ${error}`);
  }
  // A theme file that was refused says so ONCE, here, with the path that refused it.
  // Silence would leave a user editing a file the run has already decided to ignore.
  for (const { fileName, reason } of theme?.skipped ?? []) {
    terminal.writeError(`Skipped theme "${fileName}": ${reason}`);
  }
  // Safe mode loads no user or project output style, so a saved selection of one is not applied.
  const outputStyleId = selectOutputStyleId(args, safeMode ? undefined : userSettings.outputStyle);
  let outputStyle;
  try {
    outputStyle = resolveOutputStyle(outputStyleRegistry, outputStyleId);
  } catch (error) {
    writeTerminalError(error);
    exitDuringStartup(1);
  }
  const outputStyleWasSelected =
    args.outputStyle !== undefined || (!safeMode && userSettings.outputStyle !== undefined);
  if (outputStyleWasSelected) {
    const outputStyleNotice = `Output style: ${outputStyle.name} (${outputStyle.id}; input cost ${outputStyle.tokenCost})`;
    if (args.printMode) {
      writeErrorLine(outputStyleNotice);
    } else {
      terminal.writeLine(outputStyleNotice);
    }
  }
  // A served runtime lets its clients list, start and switch the sessions it saves.
  const serveSessionDirectory =
    args.serve && !args.noSessionPersistence
      ? createServeSessionDirectory<InteractiveSession, SessionSlot<InteractiveSession>>()
      : undefined;
  // Built from the SAME `commandHostAdapters`/`workspaceComposition` objects the rest of
  // this function keeps mutating (e.g. `commandHostAdapters.sandbox` below) — safe because the
  // reporter reads them lazily, per connection, long after startup finishes populating them.
  const settingsReporter = createSettingsReporter({
    commandHostAdapters,
    settingsSources: workspaceComposition.settingsSources,
    settingsStores: workspaceComposition.settingsStores,
    // The "Providers & Models" section reads/filters the same way `/model`'s wire
    // projection does — same provider definitions, same org-policy allowlist.
    providerDefinitions,
    orgPolicy,
    environment: productRuntime.environment,
  });
  // The shell owns/injects transport wiring; `/remote-control` is its declarative trigger.
  const {
    registry: transportRegistry,
    wsTransport,
    observerTransport,
    bindTransports,
    usageReporters,
  } = createCliUsageTransportRegistry(
    productRuntime,
    workspaceComposition.sessionStore,
    workspaceComposition.projectAccess.status === 'trusted',
    args.open,
    serveSessionDirectory,
    args.daemon === true,
    settingsReporter,
    supervisedTransportToken,
    serveObserver,
  );
  // External-event grants (TUI only; the parser refuses them elsewhere): every file is valid, or the
  // TUI does not start. Each session the TUI binds opens them, and a refusal fails that bind.
  let tuiExternalEvents: ITuiExternalEventGrants | undefined;
  let tuiGrants: IExternalEventGrant[] = [];
  if ((args.externalEventGrantFiles?.length ?? 0) > 0) {
    try {
      tuiGrants = readExternalEventGrantFiles(args.externalEventGrantFiles ?? []);
      tuiExternalEvents = createTuiExternalEventGrants(tuiGrants, (line) =>
        terminal.writeLine(line),
      );
    } catch (error) {
      writeTerminalError(error, 'grant refused');
      exitDuringStartup(1);
    }
    commandHostAdapters.externalEvents = tuiExternalEvents.adapter;
    const grants = tuiExternalEvents;
    scope.add('External event grants', () => grants.close());
  }
  // The grants' endpoint listens for the whole TUI run and delivers to whichever session is bound.
  if (tuiExternalEvents !== undefined) {
    const grantsForEndpoint = tuiExternalEvents;
    try {
      const endpoint = createExternalEventHttpHost({
        grants: tuiGrants,
        receive: (grantId, delivery) => grantsForEndpoint.receive(grantId, delivery),
        countRefusal: (grantId, refusal) => grantsForEndpoint.countRefusal(grantId, refusal),
        port: args.externalEventPort ?? 0,
        ...(args.externalEventTrustedProxies !== undefined
          ? { trustedProxies: args.externalEventTrustedProxies }
          : {}),
        audit: createRefusalReporter((line) => terminal.writeLine(line)),
      });
      scope.add('External event endpoint', () => endpoint.stop());
      await startListener(SECURE_SURFACES['external-events'], productSecureMode(productRuntime), () => endpoint.start());
    } catch (error) {
      writeTerminalError(error, 'External event endpoint could not start.');
      exitDuringStartup(1);
    }
  }
  const externalEvents = tuiExternalEvents;
  const bindTuiTransports = async (session: IInteractiveSession): Promise<void> => {
    // The WebSocket listener admits whoever holds its token, which the secure table refuses; a
    // terminal that failed to start on that refusal would be no terminal, so, like a secure runtime,
    // it binds none and the registry starts nothing.
    if (!productSecureMode(productRuntime)) bindTransports(session);
    if (externalEvents === undefined) return;
    if (!(session instanceof InteractiveSession)) {
      throw new Error('External event grants require an InteractiveSession runtime');
    }
    await externalEvents.bind(session);
  };
  const { controller: remoteControlController, setChannel: setRemoteControlChannel } =
    createRemoteControlController(transportRegistry, usageReporters, productRuntime);
  commandHostAdapters.sandbox = createSandboxCommandAdapter(sandbox, {
    read: () => readSettings(productUserSettingsPath(productRuntime)),
    write: (settings) => writeSettings(productUserSettingsPath(productRuntime), settings),
  });
  // A private Computer Use session cannot pair devices, accept handoffs or open remote control.
  const startPeers = args.computerUse ? () => undefined : attachHostAdapters(
    commandHostAdapters,
    remoteControlController,
    terminal,
    productRuntime,
    undefined,
    {
      sessionStore: workspaceComposition.sessionStore,
      // Read when a session arrives, after the provider settings below are resolved.
      hasOwnProvider: () => providerHasOwnCredential(providerSettings, providerDefinitions),
      onHandedOff: () => commandHostAdapters.process?.requestExit('other'),
    },
    deviceMesh,
  );

  reportUnknownPresetModules(
    (message) => terminal.writeError(message),
    baseCommandModules,
    packCommandModules,
    resolvedPreset,
  );

  const projectSetup = await routeProjectSetup({
    cwd,
    args,
    startOptions: startupOptions,
    terminal,
    providerDefinitions,
    workspace: workspaceComposition,
    providerConnectionHost,
    orgPolicy,
  });
  if (projectSetup.handled) {
    await scope.close();
    return;
  }
  // No usable provider, but this is `--serve` (a daemon's child is too) — continue with a
  // placeholder that never calls a model instead of the normal, validated settings read below, which
  // would throw the same "No provider configuration found" this run already tolerated.
  const setupRequired = projectSetup.setupRequired !== undefined;

  const providerSettings = setupRequired
    ? { name: 'setup-placeholder', model: 'setup-required' }
    : await providerConnectionHost.resolveCredential(
        readCliProviderSettings(
          productRuntime,
          workspaceComposition.settingsSources,
          providerDefinitions,
          args.provider,
        ),
      );
  const modelId = resolvedPreset.model ?? providerSettings.model;
  let effortRequest;
  try {
    effortRequest = resolveCliModelEffort(
      args,
      productRuntime.environment,
      productRuntime.config.identity.envPrefix,
      readMergedProviderSettings(workspaceComposition.settingsSources),
      resolvedPreset,
    );
  } catch (error) {
    writeTerminalError(error);
    exitDuringStartup(1);
  }
  if (safeMode) {
    const notice = `${SAFE_MODE_NOTICE}\n`;
    if (args.printMode) writeErrorText(notice);
    else terminal.writeLine(notice.trimEnd());
  }
  if (providerSettings.source === 'env-default' && providerSettings.sourceEnvVar !== undefined) {
    const notice = `Using ${providerSettings.name} (${modelId}) via ${providerSettings.sourceEnvVar} — run \`${productRuntime.config.identity.cliName} --configure\` to persist a profile.`;
    if (args.printMode) writeErrorLine(notice);
    else terminal.writeLine(notice);
  }
  // These are the fold's INPUTS. The modes below never read them — they bind
  // to the identities `assembleProduct` returns (`bindAssembledCollaborators`), like every other
  // product-owned collaborator.
  const backgroundTaskRunnerInput = createBackgroundTaskRunners(shellExecutable);
  const subagentRunnerFactoryInput = createProductSubagentRunnerFactory({
    productRuntime,
    workspace: workspaceComposition,
    packContext,
    providerConfig: { ...providerSettings, model: modelId },
    providerDefinitions: modelStepProviderDefinitions(providerDefinitions),
    reproduction: {
      callerSuppliedDefinitions: callerSuppliedProviderDefinitions,
      replayProvider: args.sessionLog !== undefined,
    },
    notice: writeErrorLine,
    persistTranscripts: !args.noSessionPersistence,
  });

  // The ONE composition call. Everything product-specific about `the product` is declared as DATA
  // in `createSelectedProductProfile` and folded by the product-neutral `assembleProduct`. What remains below is
  // product SHELL only: notices, session-resume UX, memory UX, and mode dispatch.
  //
  // `--session-log` injects a replay provider that overrides settings-based construction — it
  // replays the recorded log deterministically instead of calling a model. Provider settings/model still
  // come from the configured profile (no key is ever used).
  // That parenthesis was true of this process and false of its children until
  // `subagent-provider-reproduction.ts` made it hold session-wide.
  const product = assembleProduct(
    createSelectedProductProfile({
      productRuntime,
      version,
      agentName: resolvedPreset.agentName ?? productRuntime.config.identity.displayName,
      providerDefinitions,
      providerSettings: { ...providerSettings, model: modelId },
      ...(args.sessionLog
        ? {
            provider: loadReplayProvider(
              args.sessionLog,
              readStatedModelsOption(providerSettings.name, providerSettings.options),
            ),
          }
        : {}),
      // Setup mode overrides with the same seam `--session-log` replay uses — the
      // placeholder never calls a model, so nothing below needs to construct a real one.
      ...(setupRequired ? { provider: createSetupPlaceholderProvider() } : {}),
      preset,
      baseCommandModules,
      packs,
      backgroundTaskRunners: backgroundTaskRunnerInput,
      subagentRunnerFactory: subagentRunnerFactoryInput,
      transports: transportRegistry,
    }),
  );
  // Built before the provider so the run closes the provider first and the telemetry port after it,
  // flushing whatever the provider's last work emitted.
  const livePromptTracePort = createConfiguredNodeOtlpLiveTelemetryPort(
    telemetryEnvironment,
    () =>
      writeErrorText(
        `${productRuntime.config.identity.displayName} telemetry export failed.\n`,
      ),
    undefined,
    {
      serviceVersion: version,
      telemetryServiceName: productRuntime.config.identity.telemetryServiceName,
      envPrefix: productRuntime.config.identity.envPrefix,
      surface: resolveLiveTelemetrySurface(args, mcpServe, acp),
    },
    writeErrorLine,
    createCliLiveContentRedaction({
      startedIn,
      projectAccess: workspaceComposition.projectAccess,
      // The startup layers and the user layers a mid-session provider switch reads.
      settingsSources: [
        ...workspaceComposition.settingsSources,
        ...createProductUserSettingsSources(productRuntime),
      ],
      providerDefinitions,
      env: productRuntime.environment,
      startupCredentials: [providerSettings.apiKey],
      resolvedCredentialSecrets: providerConnectionHost.getResolvedSecrets,
    }),
  );
  scope.add('Live telemetry', () => livePromptTracePort?.shutdown());
  // A replayed session answers from its log, so there is nothing to fall back from; a setup-mode
  // placeholder is not a provider a fallback chain could validate either.
  const provider =
    product.provider === undefined || args.sessionLog !== undefined || setupRequired
      ? product.provider
      : applyModelFallbackChain({
          provider: product.provider,
          fallbackFlag: args.fallbackModel,
          settingsSources: workspaceComposition.settingsSources,
          primaryConfig: { ...providerSettings, model: modelId },
          ...(args.provider !== undefined && { providerOverride: args.provider }),
          providerDefinitions,
          environment: productRuntime.environment,
          resolveProviderCredential: providerConnectionHost.resolveCredential,
          ...(orgPolicy !== undefined && { orgPolicy }),
          announceMoves: args.printMode,
          notice: (message) =>
            args.printMode ? writeErrorLine(message) : terminal.writeLine(message),
        });
  // The collaborators every mode receives are the ones assembly returned.
  const { backgroundTaskRunners: assembledBackgroundTaskRunners, subagentRunnerFactory } =
    bindAssembledCollaborators(product, {
      backgroundTaskRunners: backgroundTaskRunnerInput,
      subagentRunnerFactory: subagentRunnerFactoryInput,
    });
  // The assembled product holds the runners readonly; the framework's session options take a
  // mutable array, so hand them a copy rather than widening the product's type.
  const backgroundTaskRunners = [...assembledBackgroundTaskRunners];
  if (provider === undefined) {
    // Unreachable with the product's profile (it always supplies providerSettings) — surfaced, never silent.
    writeErrorText('No provider could be constructed from the resolved settings.\n');
    exitDuringStartup(1);
  }

  // The provider is built once per run and shared by every session of the surface, so the sessions
  // borrow it and the run scope closes it, once, when the run ends.
  scope.add('Provider', () => closeRunProvider(provider));

  // Every surface takes the provider with its execution (journal, helper) as one value.
  const managedRun = await composeManagedRun({
    productRuntime,
    provider,
    noSessionPersistence: args.noSessionPersistence === true,
    userSettings,
    safeMode,
    orgPolicy,
    settingsSources: [
      ...workspaceComposition.settingsSources,
      ...createProductUserSettingsSources(productRuntime),
    ],
    providerDefinitions,
    resolveProviderCredential: providerConnectionHost.resolveCredential,
    scope,
  });
  const { providerOptions } = managedRun;

  // One memory switch (default OFF), resolved once and threaded into print/serve/TUI.
  // Precedence there is settings ← flag ← env (env wins). The screen-reader switch below is
  // deliberately the OTHER way round (the flag wins) — see both resolvers' SPEC entries.
  const requestedMemory = resolveMemorySurfaceOptions({
    productRuntime,
    settings: userSettings,
    args,
    memoryStore: workspaceComposition.memoryStore,
    cwd,
  });
  // The one place the session's defaults are matched to what its provider offers.
  const sessionCapabilities = composeSessionCapabilities({
    provider,
    commandModules: selectProductCommandModules(product, fixedCommandModules, resolvedPreset),
    memory: requestedMemory,
    effort: effortRequest,
    parallelSubagents: resolvedPreset.enableParallelSubagents,
    advisorOrigin: advisorRequestOrigin(
      args.advisor,
      userSettings,
      safeMode,
      productRuntime.environment,
    ),
    autoCompactThreshold: readMergedProviderSettings(workspaceComposition.settingsSources)
      .autoCompactThreshold,
  });
  const memorySessionOptions = sessionCapabilities.memory;
  const windowNotice = setupRequired ? undefined : contextWindowNotice(provider, modelId);
  const startupNotices = [managedRun.notice, sessionCapabilities.notice, windowNotice].filter(
    (notice): notice is string => notice !== undefined,
  );
  // The TUI shows them in its own transcript, after the screen-reader announcement they must not
  // precede. Every other surface writes them to stderr, so a run's stdout stays its output alone.
  const deliverStartupNotices = createStartupNoticeDelivery(tuiSurface ? startupNotices : []);
  if (!tuiSurface) startupNotices.forEach((notice) => writeErrorLine(notice));
  // The kernel's RUNTIME SEAM. `commandModules`, `agentDefinitions`, `toolOptions` and
  // `permissionMode` bind here; the runner collaborators bind to `product` just above. The one
  // surface that does NOT pass through this assembly is `the product eval`, a documented shell exception —
  // see `eval/eval-command.ts` for its equivalence boundary.
  const {
    commandModules,
    agentDefinitions,
    toolOptions,
    permissionMode,
    providerErrorGuidance,
    promptFileReferenceTag,
    modelCommandToolPrefix,
    subagentHookEnvironmentNames,
    observerFailureWarningCode,
  } = buildProductRuntimeOptions({
    product,
    host,
    cwd,
    providerOptions,
    selectedCommandModules: sessionCapabilities.commandModules,
    ...(args.permissionMode !== undefined ? { permissionMode: args.permissionMode } : {}),
    projectAccess: workspaceComposition.projectAccess,
  });
  if (mcp !== undefined) toolOptions.additionalTools.push(...(await mcp.connect()));
  if (args.computerUse && !matchesDesktopSelection(args.computerUse, mcp?.connectedToolProvenance.values() ?? [])) {
    await scope.close();
    throw new Error('Computer Use could not confirm the selected desktop tools.');
  }
  const advisor = composeCliAdvisor({
    flag: args.advisor,
    userSettings,
    safeMode,
    env: productRuntime.environment,
    orgPolicy,
    settingsSources: [
      ...workspaceComposition.settingsSources,
      ...createProductUserSettingsSources(productRuntime),
    ],
    providerDefinitions,
    userSettingsPath: productUserSettingsPath(productRuntime),
    resolveProviderCredential: providerConnectionHost.resolveCredential,
    mainProvider: { provider, config: providerSettings },
  });
  commandHostAdapters.advisor = advisor.controller;
  if (advisor.tool !== undefined) toolOptions.additionalTools.push(advisor.tool);
  if (advisor.notice !== undefined) terminal.writeError(advisor.notice);
  // The session consults the same sandbox the shell tools run under, to let a confined command
  // skip the prompt when the settings say so.
  if (sandboxClient !== undefined) toolOptions.sandboxClient = sandboxClient;
  if (options.toolExecutionPolicy !== undefined)
    toolOptions.toolExecutionPolicy = options.toolExecutionPolicy;
  const toolCallHandoff = mcp?.buildToolCallHandoff(permissionMode);
  // A capability the merge refused (a colliding id) is reported, never silently dropped.
  for (const { kind, id, reason } of product.rejectedCapabilities) {
    terminal.writeError(`Capability ${kind} "${id}" was not composed: ${reason}.`);
  }

  const cli = { cwd, args };
  const presetSurface = withAppendedSystemPrompt(
    buildPresetSurfaceOptions(
      productRuntime,
      {
        ...resolvedPreset,
        effort: undefined,
        enableParallelSubagents: sessionCapabilities.enableParallelSubagents,
      },
      selectedPresetId,
      permissionMode,
      cli,
      outputStyle,
      sessionCapabilities.effort,
    ),
    mcp === undefined
      ? undefined
      : mcpStartupModelNotice(
          mcpStartupMode,
          mcp.unavailableServers,
          productRuntime.vocabulary.cliName,
        ),
  );

  const sessionStore = workspaceComposition.sessionStore;
  // Which saved session the run starts in, and — for one not verified as the owner's — what a person
  // at a terminal says first; a run with no one to ask refuses it (`startup-resume.ts`). A record that
  // is there and unreadable is refused here, once, with the words the session itself would use,
  // before any surface starts: the terminal UI builds its session during its first render, where the
  // same refusal would be thrown, not said.
  const startupResume = await resolveStartupResume(
    startupResumeInput({
      store: sessionStore,
      cwd,
      request: args,
      surface: {
        printMode: args.printMode,
        goal: args.goal !== undefined,
        serve: args.serve,
        mcpServe,
        acp,
        stdinIsTTY: process.stdin.isTTY === true,
        stdoutIsTTY: process.stdout.isTTY === true,
        stderrIsTTY: process.stderr.isTTY === true,
      },
      confirm: confirmResumeOnTerminal,
      write: writeErrorText,
    }),
    (idOrName) => resumeTargetNotFoundMessage(sessionStore, idOrName),
  );
  if (startupResume.kind === 'exit') exitDuringStartup(startupResume.code);
  const resumeSessionId = startupResume.resumeSessionId;

  const screenReader = resolveScreenReaderRenderFields(
    userSettings,
    args.screenReader,
    productRuntime.environment,
  );
  // --goal runs an autonomous headless goal even without an explicit -p.
  if (args.printMode || args.goal) {
    const printRun = runPrintMode(
      productRuntime,
      host,
      cwd,
      args,
      providerOptions,
      sessionStore,
      backgroundTaskRunners,
      subagentRunnerFactory,
      agentDefinitions,
      toolOptions,
      commandModules,
      commandHostAdapters,
      { resumeSessionId, forkSession: args.forkSession },
      { model: modelId, ...presetSurface },
      memorySessionOptions,
      workspaceComposition.projectAccess,
      () => scope.close(),
      orgPolicy,
      providerErrorGuidance,
      safeMode ? [] : productRuntime.layout.agentDefinitionRoots,
      productPluginDirectories(cwd, productRuntime),
      productRuntime.layout.projectSettingsPaths,
      createProductUserSettingsSources(productRuntime),
      workspaceComposition.contributionSources,
      workspaceComposition.skillRoots,
      productRuntime.layout.taskContext,
      promptFileReferenceTag,
      modelCommandToolPrefix,
      subagentHookEnvironmentNames,
      observerFailureWarningCode,
      shellExecutable,
      livePromptTracePort,
      workspaceComposition.createEditCheckpointStore?.(),
      providerConnectionHost.resolveCredential,
    );
    try {
      await printRun;
    } finally {
      await scope.close();
    }
    return;
  }

  if (mcpServe || acp) {
    if (protocolOutput === undefined) throw new Error('Protocol stdout was not reserved');
    const sessionOptions = buildServeSessionOptions({
      providerOptions,
      productRuntime,
      host,
      cwd,
      ...(livePromptTracePort ? { livePromptTrace: livePromptTracePort } : {}),
      args,
      providerDefinitions,
      resolveProviderCredential: providerConnectionHost.resolveCredential,
      providerErrorGuidance,
      promptFileReferenceTag,
      modelCommandToolPrefix,
      subagentHookEnvironmentNames,
      observerFailureWarningCode,
      commandHookShell: shellExecutable,
      sessionStore,
      projectAccess: workspaceComposition.projectAccess,
      ...(workspaceComposition.createEditCheckpointStore !== undefined
        ? { createEditCheckpointStore: workspaceComposition.createEditCheckpointStore }
        : {}),
      orgPolicy,
      backgroundTaskRunners,
      subagentRunnerFactory,
      agentDefinitions,
      agentDefinitionRoots: safeMode ? [] : productRuntime.layout.agentDefinitionRoots,
      ...safeModeSessionOptions,
      pluginDirectories: productPluginDirectories(cwd, productRuntime),
      projectSettingsPaths: productRuntime.layout.projectSettingsPaths,
      userSettingsSources: createProductUserSettingsSources(productRuntime),
      contributionSources: workspaceComposition.contributionSources,
      skillRoots: workspaceComposition.skillRoots,
      taskContext: productRuntime.layout.taskContext,
      ...toolOptions,
      ...(toolCallHandoff !== undefined ? { toolCallHandoff } : {}),
      commandModules,
      commandHostAdapters,
      transportRegistry,
      ...(remoteCommandPolicy ? { remoteCommandPolicy } : {}),
      resumeSessionId,
      model: modelId,
      preset: presetSurface,
      memorySessionOptions,
    });
    const surface = acp ? 'ACP' : 'MCP';
    let failed: { readonly error: unknown } | undefined;
    try {
      protocolOutput.startServing(productRuntime.config.identity.cliName);
      if (acp) {
        await runAcpMode({
          productRuntime,
          sessionOptions,
          version,
          cwd,
          startedIn,
          input: process.stdin,
          output: protocolOutput,
          ...(workspaceComposition.createEditCheckpointStore !== undefined
            ? { createEditCheckpointStore: workspaceComposition.createEditCheckpointStore }
            : {}),
          ...(editorFiles !== undefined ? { editorFiles } : {}),
          ...(options.leaveTimer !== undefined ? { shutdownTimer: options.leaveTimer } : {}),
          admitWorkspace: () =>
            admitAcpWorkspace({
              access: workspaceComposition.projectAccess,
              cwd,
              cliName: productRuntime.config.identity.cliName,
              restrictedByChoice:
                safeMode || optionArgv(process.argv).includes(RESTRICTED_WORKSPACE_FLAG),
            }),
        });
      } else {
        await runMcpServeMode(
          productRuntime,
          sessionOptions,
          version,
          protocolOutput,
          mcpHttp,
          mcpAskClient,
          options.leaveTimer,
        );
      }
    } catch (error) {
      failed = { error };
    } finally {
      await scope.close();
    }
    if (failed !== undefined) {
      await leaveFailedProtocolMode(protocolOutput, surface, options.leaveTimer);
      throw failed.error;
    }
    return await exitProtocolMode(protocolOutput, surface, options.leaveTimer);
  }

  // The headless runtime host. `apps/agent-app` (GUI) spawns `the product --serve` instead of the ink
  // TUI — both the TUI and this entry drive the SAME runtime; the GUI does not control the CLI. No ink is
  // rendered; the WS sidecar is served by the shared `startRuntimeHost`. Placed after the runtime block so it
  // reuses the exact provider/session/transport assembly.
  if (args.serve) {
    const serveRun = runServeMode({
      providerOptions,
      ...(options.leaveTimer !== undefined ? { shutdownTimer: options.leaveTimer } : {}),
      productRuntime,
      host,
      cwd,
      ...(secureRuntime !== undefined ? { secureRuntime } : {}),
      ...(livePromptTracePort ? { livePromptTrace: livePromptTracePort } : {}),
      args,
      providerDefinitions,
      resolveProviderCredential: providerConnectionHost.resolveCredential,
      providerErrorGuidance,
      promptFileReferenceTag,
      modelCommandToolPrefix,
      subagentHookEnvironmentNames,
      observerFailureWarningCode,
      commandHookShell: shellExecutable,
      sessionStore,
      projectAccess: workspaceComposition.projectAccess,
      ...(workspaceComposition.createEditCheckpointStore !== undefined
        ? { createEditCheckpointStore: workspaceComposition.createEditCheckpointStore }
        : {}),
      orgPolicy,
      backgroundTaskRunners,
      subagentRunnerFactory,
      agentDefinitions,
      agentDefinitionRoots: safeMode ? [] : productRuntime.layout.agentDefinitionRoots,
      ...safeModeSessionOptions,
      pluginDirectories: productPluginDirectories(cwd, productRuntime),
      projectSettingsPaths: productRuntime.layout.projectSettingsPaths,
      userSettingsSources: createProductUserSettingsSources(productRuntime),
      contributionSources: workspaceComposition.contributionSources,
      skillRoots: workspaceComposition.skillRoots,
      taskContext: productRuntime.layout.taskContext,
      ...toolOptions,
      ...(toolCallHandoff !== undefined ? { toolCallHandoff } : {}),
      commandModules,
      commandHostAdapters,
      transportRegistry,
      bindTransports,
      ...(serveSessionDirectory !== undefined ? { sessionDirectory: serveSessionDirectory } : {}),
      ...(serveHttp !== undefined ? { http: serveHttp } : {}),
      ...(serveObserver !== undefined && observerTransport !== undefined
        ? {
            observer: {
              configuredPort: serveObserver.port,
              boundPort: () => observerTransport.boundPort,
            },
          }
        : {}),
      // Point the served monitor at the live WS port AND carry the resolved auth token in
      // the `ws-url` (`?token=`) — zero-config authentication for the CLI's own localhost-origin monitor.
      getMonitorWsUrl: () => {
        if (wsTransport.boundPort === undefined) return undefined;
        const base = `ws://127.0.0.1:${wsTransport.boundPort}`;
        return wsTransport.resolvedToken
          ? `${base}?token=${encodeURIComponent(wsTransport.resolvedToken)}`
          : base;
      },
      ...(remoteCommandPolicy ? { remoteCommandPolicy } : {}),
      resumeSessionId,
      model: modelId,
      preset: presetSurface,
      memorySessionOptions,
      ...(setupRequired ? { setupRequired: true } : {}),
    });
    try {
      await serveRun;
    } finally {
      await scope.close();
    }
    return;
  }

  if (!presentation || !theme)
    throw new Error('Interactive presentation unavailable in headless runtime');
  warnIfTerminalAppOnMacOS(terminal, productRuntime.environment);
  // Interactive mode only — the process must survive transient failures.
  presentation.installTuiProcessGuards(productRuntime.config.identity.cliName);
  // Late-bound TUI-mode process adapter (host-executed exit/restart).
  commandHostAdapters.process = createTuiProcessAdapter();
  // `/cd` starts the product again in the target directory, resuming this conversation.
  commandHostAdapters.workspace = createWorkspaceMoveAdapter({
    productRuntime,
    providerDefinitions,
    userHome: productRuntime.userHome ?? productRuntime.layout.userRoot,
    argv: argvCarryingSafeMode(process.argv.slice(2), safeMode),
    requestExit: () => commandHostAdapters.process?.requestExit('other'),
    environment: telemetryEnvironment,
  });
  if (firstRun) {
    printFirstRunWelcome(terminal, productRuntime, screenReader);
    markOnboarded(productRuntime.layout.userPaths.onboarded);
  }
  // A device holding the signing key keeps its roster and revocation list from lapsing while it runs.
  startDeviceListReissue({
    productRuntime,
    onReissued: () => void deviceMesh.identityChanged(),
  });
  // What a linked device asks that needs the operator is asked on this terminal, never in a prompt.
  void deviceMesh.start({
    ...(remoteControlController.operatorApprover !== undefined
      ? { operatorApprover: remoteControlController.operatorApprover }
      : {}),
  });

  const tuiRun = presentation.renderApp({
    // `renderApp` takes the provider and its execution flat; this spread is the only place they come apart.
    ...providerOptions,
    host,
    productDisplayName: `${productRuntime.config.identity.displayName}`,
    ...(livePromptTracePort ? { livePromptTrace: livePromptTracePort } : {}),
    modelCommandToolPrefix,
    subagentHookEnvironmentNames,
    observerFailureWarningCode,
    commandHookShell: shellExecutable,
    promptFileReferenceTag,
    providerDefinitions,
    modelAliases: PRODUCT_MODEL_ALIASES,
    resolveProviderCredential: providerConnectionHost.resolveCredential,
    ...(toolCallHandoff !== undefined ? { toolCallHandoff } : {}),
    ...tuiInitialInputProps(
      initialInput,
      args.positional,
      args.literalPositionals === true ? () => false : isSubcommandName,
    ),
    onChannelReady: createChannelReadyHandler(
      presentation.setLiveChannel,
      (channel: ILiveKeyCustodyChannel) => {
        setRemoteControlChannel(channel);
        keyCustody?.setChannel(keyCustodyChannelOf(channel));
        deliverStartupNotices(channel);
      },
      startPeers,
    ),
    cwd,
    providerErrorGuidance,
    projectAccess: workspaceComposition.projectAccess,
    // A store per session: a switch may build the next session before the old one's turn ends.
    ...(workspaceComposition.createEditCheckpointStore !== undefined
      ? { createEditCheckpointStore: workspaceComposition.createEditCheckpointStore }
      : {}),
    orgPolicy,
    providerOverride: args.provider,
    providerType: providerSettings.name,
    modelId,
    outputStyle: presetSurface.outputStyle,
    language: args.language,
    maxTurns: args.maxTurns,
    version,
    sessionStore: args.noSessionPersistence ? undefined : sessionStore,
    disableSessionLoops: areSessionLoopsDisabled(productRuntime.environment),
    resolveDefaultLoopPrompt: createLoopDefaultPromptResolver({
      productRuntime,
      projectAccess: workspaceComposition.projectAccess,
      userHome: productRuntime.userHome ?? productRuntime.layout.userRoot,
    }),
    ...startupResumeRenderOptions(startupResume),
    forkSession: args.forkSession,
    ...(args.movedFrom !== undefined ? { workspaceMovedFrom: args.movedFrom } : {}),
    sessionName: args.sessionName,
    backgroundTaskRunners,
    subagentRunnerFactory,
    agentDefinitions,
    agentDefinitionRoots: safeMode ? [] : productRuntime.layout.agentDefinitionRoots,
    ...safeModeSessionOptions,
    pluginDirectories: productPluginDirectories(cwd, productRuntime),
    projectSettingsPaths: productRuntime.layout.projectSettingsPaths,
    baselinePermissionAllow: productRuntime.layout.baselinePermissionAllow,
    userSettingsSources: createProductUserSettingsSources(productRuntime),
    environment: productRuntime.environment,
    contributionSources: workspaceComposition.contributionSources,
    skillRoots: workspaceComposition.skillRoots,
    taskContext: productRuntime.layout.taskContext,
    ...toolOptions,
    commandModules,
    commandHostAdapters,
    remoteCommandPolicy,
    shellExec: (command, env) =>
      runShellCommand(command, commandEnvironment(productRuntime.environment), env),
    startupUpdateNotice: resolveCliUpdateNotice(startupUpdateNoticePromise),
    transportRegistry,
    bindTransports: bindTuiTransports,
    // One grant history for the run: every session the TUI switches to shares it.
    ...(externalEvents !== undefined
      ? {
          externalEventVerifierFactory: createExternalEventVerifier,
          externalEventGrantHistory: createExternalEventGrantHistory(
            createExternalEventReplayStore(productRuntime.layout.userRoot),
          ),
        }
      : {}),
    // Remote-control enable/stop run HOST-side via the `remoteControl` command
    // host adapter (wired above) — no TUI-prop wiring remains.
    // Surface-resolved memory fields (empty ⇒ memory OFF).
    ...memorySessionOptions,
    // The presentation every TUI entry resolves alike.
    ...resolveTuiRenderFields({
      productRuntime,
      screenReader,
      settings: userSettings,
      env: productRuntime.environment,
      access: workspaceComposition.projectAccess,
      cwd,
      persistPromptHistory: !args.noSessionPersistence,
    }),
    cliAdapter: createProductTuiCliAdapter(presentation.createDefaultTuiCliAdapter, {
      productRuntime,
      providerDefinitions,
      reloadPluginCommandSource: reloadPluginCommandSourceInCwd,
      ...(keyCustody === undefined ? {} : { keyCustody: keyCustody.port }),
    }),
    reloadPluginCommandSource: reloadPluginCommandSourceInCwd,
    keybindingsSource,
    // The same registry the `/theme` command lists from, so a switch and a listing can
    // never disagree about which themes exist.
    themeRegistry: theme.registry,
    reducedMotion: theme.reducedMotion,
    reducedMotionOverride: theme.reducedMotionOverride,
    ...toSessionOptions(presetSurface),
  });
  try {
    await tuiRun;
  } finally {
    await scope.close();
  }
  process.exit(0);
}

/**
 * What `-r <id|name>` says when it matches no readable session. A sealed session whose keys are
 * locked has no name to match, so it is named by its id when that is what was typed, and otherwise
 * the locked sessions are counted: one of them may be the one meant, and "not found" would read as
 * "never saved".
 */
function resumeTargetNotFoundMessage(
  sessionStore: IInteractiveSessionStore | undefined,
  idOrName: string,
): string {
  const reason = lockedSessionReason(sessionStore, idOrName);
  if (reason !== undefined) return lockedSessionMessage(idOrName, reason);
  const scan = scanSessionStore(sessionStore);
  const notice = lockedSessionsNotice(scan.locked, scan.noKeys);
  return notice === undefined
    ? `Session not found: ${idOrName}`
    : `No readable session matches ${idOrName}. ${notice}`;
}
