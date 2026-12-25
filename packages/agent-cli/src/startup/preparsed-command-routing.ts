import { resolveCliRuntimeContext } from './product-bootstrap.js';
import { restartProductEnvironment } from '../product/restart-environment.js';
import { startProviderDefinitions } from '../product/provider-definitions.js';
import { withholdProviderCredentials } from '../product/command-environment.js';
import { createProductUserSessionStore } from '../product/session-stores.js';
import { createRestrictedWorkspaceProjectAccess } from '@robota-sdk/agent-framework';
import { stopSupervisedSession } from '@robota-sdk/agent-local-host';
import { realpathSync } from 'node:fs';
import { isIP } from 'node:net';

import { runEvalCommand } from '../eval/eval-command.js';
import { createCliOpenRouterConnectionHost } from './openrouter-connection-host.js';
import { PrintTerminal } from '../print-terminal.js';
import { isDoctorCommandName, runDoctorRoute } from './doctor-route.js';
import { runtimeVersion } from './version.js';
import { runSessionAnalyze } from '../session-analyzer/session-analyze-command.js';
import { runSessionListCommand } from '../session-inventory/session-list-command.js';
import {
  productSessionClaimsLocations,
  runSessionReleaseCommand,
} from '../session-inventory/session-release-command.js';
import { launchSupervisedSession } from '../session-inventory/supervised-session-launch.js';
import {
  resolveSupervisedDirectory,
  isSupervisedSessionName,
  linkSupervisedPr,
  listSupervisedExternalEvents,
  parseSupervisedPr,
  renameSupervisedSession,
  revokeSupervisedExternalEventGrant,
  unlinkSupervisedPr,
} from '../session-inventory/supervised-session-control.js';
import { readExternalEventGrantFiles } from '../external-events/external-event-grant-file.js';
import { validateExternalEventEndpoint } from '../external-events/external-event-http-host.js';
import { formatExternalEventGrantRows } from '../external-events/external-event-grant-format.js';

import type { IExternalEventGrant } from '@robota-sdk/agent-interface/transport';
import { runSessionViewCommand } from '../session-inventory/session-view-command.js';
import { runDaemonCommand } from '../session-inventory/daemon-command.js';
import {
  isDaemonAttachInvocation,
  runDaemonAttachCommand,
} from '../session-inventory/daemon-attach-command.js';
import { createAttachedAppRender, type IAttachedAppPresentation } from './attached-app-render.js';
import { runSessionAttachCommand } from '../session-inventory/session-attach-command.js';
import type { TAttachedAppRender } from '../session-inventory/session-attach-command.js';
import type { ISessionViewCommandOptions } from '../session-inventory/session-view-command.js';
import { validateNodeOtlpLiveTelemetrySettings } from '../telemetry/live-trace-otlp.js';
import { runSecureCommand } from '../secure/secure-command.js';
import { productSecureMode } from '../product/session-sealing.js';
import { startSecureBackground } from '../session-inventory/secure-background-start.js';
import { secureOwnerControl } from '../session-inventory/secure-owner-control.js';
import { runUsageCommand } from '../usage/usage-command.js';
import { runUsageExportCommand, usageHelpFor } from '../usage/usage-export-command.js';
import { subcommandHelpFor } from '../utils/cli-help.js';
import {
  RESTRICTED_WORKSPACE_FLAG,
  createInitialCliWorkspaceComposition,
  createInitialCliWorkspaceSettingsSources,
  createInitialCliWorkspaceSources,
  resolveInitialCliWorkspaceProjectAccess,
} from './workspace-project-composition.js';
import type { ICliWorkspaceComposition } from './workspace-project-composition.js';
import { runMcpLoginCommand, runMcpLogoutCommand } from './mcp-login-command.js';
import { runMcpAddCommand } from './mcp-add-server.js';
import { runDeskForgetCommand, runDeskPairCommand } from '../desk/desk-pair-command.js';
import { runDeskServeCommand } from '../desk/desk-serve-command.js';
import { resolveMcpApprovalStore } from './mcp-approval-file-store.js';
import { runWorkspaceTrustCommand } from './workspace-trust-command.js';
import { sealedConversationRefusal } from './sealed-conversation-refusal.js';
import { optionArgv } from '../utils/option-argv.js';
import {
  formatHeadlessWorkspaceTrustError,
  formatHeadlessRestrictedNotice,
  requiresHeadlessWorkspaceTrust,
} from './workspace-trust-admission.js';
import {
  canAskToTrust,
  prepareWorkspaceTrustApproval,
  trustQuestionFor,
} from './interactive-trust-prompt.js';

import type { ICliRuntimeContext } from '../product/runtime-context.js';
import type { TSettingsSource } from '@robota-sdk/agent-framework';

import type { IStartCliOptions } from './command-setup.js';
import type { IFrameworkHost } from '@robota-sdk/agent-framework';

const SUBCOMMAND_INDEX = 2;
const ACTION_INDEX = 3;
const SUBCOMMAND_ARGUMENT_INDEX = 4;
const START_USAGE =
  'Usage: {{cli}} session start --background [--name <name>] [--restricted-workspace]\n' +
  '         [--external-event-grant <file>]... [--external-event-port <port>]\n' +
  '         [--external-event-trusted-proxy <ip>]...\n';
const EVENTS_USAGE =
  'Usage: {{cli}} session events list <supervised-id> [--json]\n' +
  '       {{cli}} session events revoke <supervised-id> <grant-id>\n';

/** Say that a command has nothing to read in secure mode, and fail, before any store is built. */
function refuseSealedConversations(runtime: ICliRuntimeContext, command: string): void {
  process.stderr.write(sealedConversationRefusal(runtime.config.identity.cliName, command));
  process.exitCode = 1;
}

/** `session start` arguments; `undefined` when they do not fit the usage. */
function parseStartArgs(args: readonly string[]):
  | {
      readonly name?: string;
      readonly restricted: boolean;
      readonly grantFiles: readonly string[];
      readonly port?: string;
      readonly trustedProxies: readonly string[];
    }
  | undefined {
  let name: string | undefined;
  let port: string | undefined;
  const grantFiles: string[] = [];
  const trustedProxies: string[] = [];
  // The one flag without a value: start Restricted, as the headless trust refusal suggests.
  const restricted = args.includes(RESTRICTED_WORKSPACE_FLAG);
  const valued = args.filter((argument) => argument !== RESTRICTED_WORKSPACE_FLAG);
  if (valued[0] !== '--background') return undefined;
  for (let index = 1; index < valued.length; index += 2) {
    const value = valued[index + 1];
    if (value === undefined) return undefined;
    if (valued[index] === '--name' && name === undefined) name = value;
    else if (valued[index] === '--external-event-grant') grantFiles.push(value);
    else if (valued[index] === '--external-event-port' && port === undefined) port = value;
    else if (valued[index] === '--external-event-trusted-proxy') trustedProxies.push(value);
    else return undefined;
  }
  return {
    ...(name !== undefined ? { name } : {}),
    restricted,
    grantFiles,
    ...(port !== undefined ? { port } : {}),
    trustedProxies,
  };
}

/** The endpoint a background session's grants are served on: a port, and proxies to believe. */
function parseEventEndpoint(start: {
  readonly grantFiles: readonly string[];
  readonly port?: string;
  readonly trustedProxies: readonly string[];
}): { readonly port: number; readonly trustedProxies: readonly string[] } | undefined {
  if (start.grantFiles.length === 0) {
    if (start.port !== undefined || start.trustedProxies.length > 0) {
      throw new Error(
        '--external-event-port and --external-event-trusted-proxy go only with external event grants',
      );
    }
    return undefined;
  }
  if (start.port === undefined) {
    throw new Error(
      "--external-event-grant needs --external-event-port: the loopback port the owner's proxy forwards to",
    );
  }
  const port = Number(start.port);
  if (!/^[0-9]+$/u.test(start.port) || port < 1 || port > 65535) {
    throw new Error('--external-event-port must be an integer in 1..65535');
  }
  if (!start.trustedProxies.every((proxy) => isIP(proxy) !== 0)) {
    throw new Error('--external-event-trusted-proxy must be a literal IP address');
  }
  return { port, trustedProxies: start.trustedProxies };
}

/**
 * `session events list|revoke` — the owner's view of a background session's external-event grants,
 * and the way to withdraw one. Bound to the live registration like every other control action.
 */
async function runSessionEventsCommand(
  args: readonly string[],
  root: string,
  productRuntime: ICliRuntimeContext,
): Promise<number> {
  const [action, id, argument, extra] = args;
  const list =
    action === 'list' &&
    id !== undefined &&
    (argument === undefined || (argument === '--json' && extra === undefined));
  const revoke =
    action === 'revoke' && id !== undefined && argument !== undefined && extra === undefined;
  if (!list && !revoke) {
    process.stderr.write(
      EVENTS_USAGE.replaceAll('{{cli}}', productRuntime.config.identity.cliName),
    );
    return 1;
  }
  try {
    if (revoke) {
      await revokeSupervisedExternalEventGrant(id!, argument!, root);
      process.stdout.write(
        `Revoked external event grant ${argument} on supervised session ${id}.\n`,
      );
      return 0;
    }
    const grants = await listSupervisedExternalEvents(id!, root);
    process.stdout.write(
      argument === '--json'
        ? `${JSON.stringify({ id, grants })}\n`
        : formatExternalEventGrantRows(grants),
    );
    return 0;
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : 'Supervised session external events are unavailable.'}\n`,
    );
    return 1;
  }
}

/** Route subcommands whose own flags must bypass the strict global CLI parser. */
export async function runPreparsedCliCommand(
  initialOptions: IStartCliOptions,
  argv: readonly string[] = process.argv,
  cwd: string = process.cwd(),
  telemetryEnvironment: Readonly<Record<string, string>> = {},
  renderSessionView?: ISessionViewCommandOptions['render'],
  attachedAppPresentation?: IAttachedAppPresentation,
  /** The platform the `eval` route runs its sessions on; the other routes build none. */
  host?: IFrameworkHost,
): Promise<boolean> {
  // Product telemetry settings were removed from process.env at startup; the supervised runtime is
  // the one child that receives them, through its explicit spawn environment.
  const productRuntime = resolveCliRuntimeContext(initialOptions);
  const options = { ...initialOptions, productRuntime };
  const supervisedRoot = resolveSupervisedDirectory(productRuntime);
  const admittedSettings = new Map<string, readonly TSettingsSource[]>();
  const supervisedEnv = (workspace: string = cwd): NodeJS.ProcessEnv => {
    const sources =
      admittedSettings.get(workspace) ??
      (workspace === cwd ? composition.settingsSources : undefined);
    if (sources === undefined)
      throw new Error('Supervised workspace settings have not been admitted.');
    return {
      ...restartProductEnvironment(
        productRuntime,
        sources,
        startProviderDefinitions(options, productRuntime),
      ),
      ...telemetryEnvironment,
    };
  };
  // `the product <subcommand> --help` prints that subcommand's help before anything runs: no command's own
  // option parser, trust check or terminal UI ever sees the flag.
  const subcommandHelp = subcommandHelpFor(argv.slice(SUBCOMMAND_INDEX), productRuntime);
  if (subcommandHelp !== undefined) {
    process.stdout.write(subcommandHelp);
    process.exitCode = 0;
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'desk') {
    const action = argv[ACTION_INDEX];
    process.exitCode = action === 'pair'
      ? await runDeskPairCommand(argv.slice(SUBCOMMAND_ARGUMENT_INDEX), productRuntime)
      : action === 'forget'
        ? runDeskForgetCommand(argv.slice(SUBCOMMAND_ARGUMENT_INDEX), productRuntime)
        : action === 'serve'
          ? await runDeskServeCommand(argv.slice(SUBCOMMAND_ARGUMENT_INDEX), productRuntime)
        : 1;
    if (action !== 'pair' && action !== 'forget' && action !== 'serve')
      process.stderr.write(`Usage: ${productRuntime.config.identity.cliName} desk pair [--url <https-origin>] [--name <device-name>]\n       ${productRuntime.config.identity.cliName} desk serve [--once|--example]\n       ${productRuntime.config.identity.cliName} desk forget\n`);
    return true;
  }
  // the doctor is matched BEFORE the shared composition below, and composes its
  // own inside a failure boundary — a configuration broken enough to throw here must still be
  // diagnosable, and `--repair <id>` / `--yes` must never reach the strict global parser.
  if (isDoctorCommandName(argv[SUBCOMMAND_INDEX])) {
    process.exitCode = await runDoctorRoute(
      {
        version: runtimeVersion(productRuntime),
        terminal: new PrintTerminal(),
        cwd,
        options,
        isTTY: process.stdin.isTTY === true,
      },
      argv.slice(ACTION_INDEX),
      argv[SUBCOMMAND_INDEX],
    );
    return true;
  }
  // One renderer for every attached terminal — `--attach`, `session attach` and an attach from
  // `session view` — present only when the full CLI supplied its terminal presentation.
  const attachedAppRender = async (): Promise<TAttachedAppRender | undefined> =>
    attachedAppPresentation === undefined
      ? undefined
      : createAttachedAppRender(attachedAppPresentation, {
          productRuntime,
          cwd,
          projectAccess: await resolveInitialCliWorkspaceProjectAccess(cwd, options),
          providerDefinitions: startProviderDefinitions(options, productRuntime),
          ...(options.safeMode === true ? { safeMode: true } : {}),
        });
  // `the product --attach`: the full TUI on this workspace's daemon. Its only flags are presentation
  // flags, so the strict global parser, which knows the session-shaping ones, never sees it.
  if (isDaemonAttachInvocation(optionArgv(argv).slice(SUBCOMMAND_INDEX))) {
    const render = await attachedAppRender();
    process.exitCode = await runDaemonAttachCommand(argv.slice(SUBCOMMAND_INDEX), {
      cwd,
      productRuntime,
      ...(render === undefined ? {} : { render }),
    });
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'stop') {
    if (argv.length !== SUBCOMMAND_ARGUMENT_INDEX + 1) {
      process.stderr.write(
        `Usage: ${productRuntime.config.identity.cliName} session stop <supervised-id>\n`,
      );
      process.exitCode = 1;
      return true;
    }
    try {
      await stopSupervisedSession(argv[SUBCOMMAND_ARGUMENT_INDEX]!, supervisedRoot);
      process.stdout.write(`Stopped supervised session ${argv[SUBCOMMAND_ARGUMENT_INDEX]}.\n`);
    } catch (error) {
      process.stderr.write(
        `${error instanceof Error ? error.message : 'Unable to stop supervised session.'}\n`,
      );
      process.exitCode = 1;
    }
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'events') {
    if (productSecureMode(productRuntime)) {
      process.stderr.write('External event management is not available in secure mode.\n');
      process.exitCode = 1;
      return true;
    }
    process.exitCode = await runSessionEventsCommand(
      argv.slice(SUBCOMMAND_ARGUMENT_INDEX),
      supervisedRoot,
      productRuntime,
    );
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'rename') {
    if (
      argv.length !== SUBCOMMAND_ARGUMENT_INDEX + 2 ||
      !isSupervisedSessionName(argv[SUBCOMMAND_ARGUMENT_INDEX + 1])
    ) {
      process.stderr.write(
        `Usage: ${productRuntime.config.identity.cliName} session rename <supervised-id> <name>\n`,
      );
      process.exitCode = 1;
      return true;
    }
    try {
      const id = argv[SUBCOMMAND_ARGUMENT_INDEX]!;
      if (productSecureMode(productRuntime)) {
        const result = await secureOwnerControl({ productRuntime, root: supervisedRoot, id, command: 'rename', fields: { name: argv[SUBCOMMAND_ARGUMENT_INDEX + 1]! } });
        if (result.status !== 'renamed') throw new Error('The secure runtime did not confirm rename.');
      } else await renameSupervisedSession(id, argv[SUBCOMMAND_ARGUMENT_INDEX + 1]!, supervisedRoot);
      process.stdout.write(`Renamed supervised session ${id}.\n`);
      process.exitCode = 0;
    } catch (error) {
      process.stderr.write(
        `${error instanceof Error ? error.message : 'Unable to rename supervised session.'}\n`,
      );
      process.exitCode = 1;
    }
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'link-pr') {
    if (
      argv.length !== SUBCOMMAND_ARGUMENT_INDEX + 2 ||
      !parseSupervisedPr(argv[SUBCOMMAND_ARGUMENT_INDEX + 1])
    ) {
      process.stderr.write(
        `Usage: ${productRuntime.config.identity.cliName} session link-pr <supervised-id> <https-pr-url>\n`,
      );
      process.exitCode = 1;
      return true;
    }
    try {
      const id = argv[SUBCOMMAND_ARGUMENT_INDEX]!;
      if (productSecureMode(productRuntime)) {
        const result = await secureOwnerControl({ productRuntime, root: supervisedRoot, id, command: 'link-pr', fields: { url: argv[SUBCOMMAND_ARGUMENT_INDEX + 1]! } });
        if (result.status !== 'linked') throw new Error('The secure runtime did not confirm the PR link.');
      } else await linkSupervisedPr(id, argv[SUBCOMMAND_ARGUMENT_INDEX + 1]!, supervisedRoot);
      process.stdout.write(`Linked PR to supervised session ${id}.\n`);
      process.exitCode = 0;
    } catch (error) {
      process.stderr.write(
        `${error instanceof Error ? error.message : 'Unable to link supervised session PR.'}\n`,
      );
      process.exitCode = 1;
    }
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'unlink-pr') {
    if (argv.length !== SUBCOMMAND_ARGUMENT_INDEX + 1) {
      process.stderr.write(
        `Usage: ${productRuntime.config.identity.cliName} session unlink-pr <supervised-id>\n`,
      );
      process.exitCode = 1;
      return true;
    }
    try {
      const id = argv[SUBCOMMAND_ARGUMENT_INDEX]!;
      if (productSecureMode(productRuntime)) {
        const result = await secureOwnerControl({ productRuntime, root: supervisedRoot, id, command: 'unlink-pr', fields: {} });
        if (result.status !== 'unlinked') throw new Error('The secure runtime did not confirm PR unlink.');
      } else await unlinkSupervisedPr(id, supervisedRoot);
      process.stdout.write(`Unlinked PR from supervised session ${id}.\n`);
      process.exitCode = 0;
    } catch (error) {
      process.stderr.write(
        `${error instanceof Error ? error.message : 'Unable to unlink supervised session PR.'}\n`,
      );
      process.exitCode = 1;
    }
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'attach') {
    const render = await attachedAppRender();
    process.exitCode = await runSessionAttachCommand(argv.slice(SUBCOMMAND_ARGUMENT_INDEX), {
      productRuntime,
      ...(render === undefined ? {} : { render }),
    });
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'view') {
    const renderAttached = await attachedAppRender();
    const approvals = new Map<string, Awaited<ReturnType<typeof prepareWorkspaceTrustApproval>>>();
    process.exitCode = await runSessionViewCommand(argv.slice(SUBCOMMAND_ARGUMENT_INDEX), {
      productRuntime,
      launchCwd: cwd,
      render: renderSessionView,
      ...(renderAttached === undefined ? {} : { renderAttached }),
      startTrustQuestion: async (targetCwd) => {
        const access = await resolveInitialCliWorkspaceProjectAccess(targetCwd, { productRuntime });
        if (canAskToTrust(access)) {
          const previous = approvals.get(targetCwd);
          if (previous !== undefined) await previous.release();
          approvals.set(targetCwd, await prepareWorkspaceTrustApproval(targetCwd, productRuntime));
        }
        return trustQuestionFor(access, targetCwd, productRuntime);
      },
      start: async (targetCwd, choice) => {
        let access = await resolveInitialCliWorkspaceProjectAccess(targetCwd, { productRuntime });
        // A person in the view answered for a folder not trusted yet: trust it, or run it Restricted.
        // A Restricted answer holds even if the folder became trusted meanwhile; it never widens.
        const restricted = choice === 'restricted';
        const approval = approvals.get(targetCwd);
        approvals.delete(targetCwd);
        if (choice === 'trust' && canAskToTrust(access)) {
          if (approval === undefined) throw new Error('The workspace approval expired.');
          access = await approval.grant();
        } else if (approval !== undefined) {
          await approval.release();
        }
        if (requiresHeadlessWorkspaceTrust(access) && !(restricted && canAskToTrust(access))) {
          throw new Error(
            formatHeadlessWorkspaceTrustError(
              access,
              targetCwd,
              productRuntime.config.identity.cliName,
            ),
          );
        }
        // The child validates the very same settings when it starts; asking here first avoids
        // spawning one that will only exit unexplained. The view itself still shows only its
        // generic "Start failed" text and points the user at `session start`, where this message
        // (thrown here, not swallowed there) actually surfaces.
        validateNodeOtlpLiveTelemetrySettings(telemetryEnvironment, {
          telemetryServiceName: productRuntime.config.identity.telemetryServiceName,
          envPrefix: productRuntime.config.identity.envPrefix,
          serviceVersion: runtimeVersion(productRuntime),
          surface: 'serve',
        });
        admittedSettings.set(
          targetCwd,
          productSecureMode(productRuntime)
            ? createInitialCliWorkspaceSettingsSources(targetCwd, productRuntime,
                restricted ? createRestrictedWorkspaceProjectAccess('untrusted', targetCwd) : access)
            : createInitialCliWorkspaceComposition(targetCwd, {
                productRuntime,
                projectAccess: restricted
                  ? createRestrictedWorkspaceProjectAccess('untrusted', targetCwd)
                  : access,
              }).settingsSources,
        );
        if (productSecureMode(productRuntime)) {
          return (await startSecureBackground(targetCwd, {
            productRuntime, env: supervisedEnv(targetCwd), ...(restricted ? { restricted: true } : {}),
          })).id;
        }
        return (await launchSupervisedSession(targetCwd, {
          productRuntime, env: supervisedEnv(targetCwd), ...(restricted ? { restricted: true } : {}),
        })).id;
      },
    });
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'daemon') {
    process.exitCode = await runDaemonCommand(argv.slice(ACTION_INDEX), {
      productRuntime,
      cwd,
      env: supervisedEnv,
      // The same admission as `session start`, asked before anything is spawned.
      admit: async (workspace, { restricted }) => {
        const access = await resolveInitialCliWorkspaceProjectAccess(
          workspace,
          workspace === realpathSync(cwd) ? options : { productRuntime },
        );
        // A person chose to run this folder Restricted (a front end asked them).
        if (requiresHeadlessWorkspaceTrust(access) && !(restricted && canAskToTrust(access))) {
          throw new Error(
            formatHeadlessWorkspaceTrustError(
              access,
              workspace,
              productRuntime.config.identity.cliName,
            ),
          );
        }
        validateNodeOtlpLiveTelemetrySettings(telemetryEnvironment, {
          telemetryServiceName: productRuntime.config.identity.telemetryServiceName,
          envPrefix: productRuntime.config.identity.envPrefix,
          serviceVersion: runtimeVersion(productRuntime),
          surface: 'serve',
        });
        admittedSettings.set(
          workspace,
          productSecureMode(productRuntime)
            ? createInitialCliWorkspaceSettingsSources(workspace, productRuntime,
                restricted ? createRestrictedWorkspaceProjectAccess('untrusted', workspace) : access)
            : createInitialCliWorkspaceComposition(workspace, {
                productRuntime,
                projectAccess: restricted
                  ? createRestrictedWorkspaceProjectAccess('untrusted', workspace)
                  : access,
              }).settingsSources,
        );
        return { restricted: restricted || access.status === 'restricted' };
      },
      trusted: async (workspace) =>
        (
          await resolveInitialCliWorkspaceProjectAccess(
            workspace,
            workspace === realpathSync(cwd) ? options : { productRuntime },
          )
        ).status === 'trusted',
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    });
    return true;
  }
  // The keyring belongs to the user, not to a workspace: it is routed before any project composition
  // and reads no project setting, so a repository can neither start nor shape it.
  if (argv[SUBCOMMAND_INDEX] === 'secure') {
    process.exitCode = await runSecureCommand(argv.slice(ACTION_INDEX), {
      productRuntime,
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    });
    return true;
  }
  if (productSecureMode(productRuntime) && argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'start') {
    const start = parseStartArgs(argv.slice(SUBCOMMAND_ARGUMENT_INDEX));
    if (start === undefined) {
      process.stderr.write(START_USAGE.replaceAll('{{cli}}', productRuntime.config.identity.cliName));
      process.exitCode = 1;
      return true;
    }
    if (start.grantFiles.length > 0 || start.port !== undefined || start.trustedProxies.length > 0) {
      process.stderr.write('External event grants are not available in secure mode.\n');
      process.exitCode = 1;
      return true;
    }
    const access = await resolveInitialCliWorkspaceProjectAccess(cwd, options);
    if (requiresHeadlessWorkspaceTrust(access) && !(start.restricted && canAskToTrust(access))) {
      process.stderr.write(`${formatHeadlessWorkspaceTrustError(access, cwd, productRuntime.config.identity.cliName)}\n`);
      process.exitCode = 1;
      return true;
    }
    try {
      validateNodeOtlpLiveTelemetrySettings(telemetryEnvironment, {
        telemetryServiceName: productRuntime.config.identity.telemetryServiceName,
        envPrefix: productRuntime.config.identity.envPrefix,
        serviceVersion: runtimeVersion(productRuntime),
        surface: 'serve',
      });
      if (start.restricted || access.status === 'restricted') {
        process.stderr.write(`${formatHeadlessRestrictedNotice(productRuntime.layout.projectSettingsPaths)}\n`);
      }
      const sources = createInitialCliWorkspaceSettingsSources(cwd, productRuntime,
        start.restricted ? createRestrictedWorkspaceProjectAccess('untrusted', cwd) : access);
      withholdProviderCredentials(sources, startProviderDefinitions(options, productRuntime));
      admittedSettings.set(cwd, sources);
      const launched = await startSecureBackground(cwd, {
        productRuntime,
        env: supervisedEnv(),
        ...(start.name === undefined ? {} : { name: start.name }),
        ...(start.restricted ? { restricted: true } : {}),
      });
      process.stdout.write(`Supervised session: ${launched.id}\n`);
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : 'Supervised session could not start.'}\n`);
      process.exitCode = 1;
    }
    return true;
  }
  // Trust inspection must work while the secure key holder is locked; it composes no session store.
  if (argv[SUBCOMMAND_INDEX] === 'trust') {
    process.exitCode = await runWorkspaceTrustCommand(
      argv.slice(ACTION_INDEX), cwd, productRuntime, startProviderDefinitions(options, productRuntime),
    );
    return true;
  }
  const projectAccess = await resolveInitialCliWorkspaceProjectAccess(cwd, options);
  // Without a session store: in secure mode a command holds no key holder, so none may be built, and
  // only the commands below that read saved conversations compose one, where they read it.
  const composition = createInitialCliWorkspaceSources(cwd, { ...options, projectAccess });
  const conversationStores = (): ICliWorkspaceComposition =>
    createInitialCliWorkspaceComposition(cwd, { ...options, projectAccess });
  // Every route from here may run commands, and the provider reads its credential from
  // the startup snapshot, so the live environment those commands inherit drops it now.
  withholdProviderCredentials(
    composition.settingsSources,
    startProviderDefinitions(options, productRuntime),
  );
  if (
    argv[SUBCOMMAND_INDEX] === 'mcp' &&
    (argv[ACTION_INDEX] === 'login' || argv[ACTION_INDEX] === 'logout')
  ) {
    const run = argv[ACTION_INDEX] === 'login' ? runMcpLoginCommand : runMcpLogoutCommand;
    process.exitCode = await run(argv.slice(SUBCOMMAND_ARGUMENT_INDEX), {
      settingsSources: composition.settingsSources,
      env: productRuntime.environment,
      productRuntime,
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    });
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'mcp' && argv[ACTION_INDEX] === 'add') {
    process.exitCode = runMcpAddCommand(argv.slice(SUBCOMMAND_ARGUMENT_INDEX), {
      interactive: process.stdin.isTTY === true && process.stdout.isTTY === true,
      productRuntime,
      settingsSources: composition.settingsSources,
      env: productRuntime.environment,
      approvalStore: resolveMcpApprovalStore(options.mcpApprovalStore, productRuntime),
      stdout: (text) => process.stdout.write(text),
      stderr: (text) => process.stderr.write(text),
    });
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'usage') {
    const usageArgs = argv.slice(ACTION_INDEX);
    // Help reads no saved session, so it is answered before any session store is composed.
    const help = usageHelpFor(usageArgs, productRuntime.config.identity.cliName);
    if (help !== undefined) {
      process.stdout.write(help);
      process.exitCode = 0;
      return true;
    }
    if (productSecureMode(productRuntime)) {
      refuseSealedConversations(productRuntime, usageArgs[0] === 'export' ? 'usage export' : 'usage');
      return true;
    }
    const stores = conversationStores();
    const projectSessionStore =
      stores.sessionStoreScope === 'project' ? stores.sessionStore : undefined;
    process.exitCode =
      usageArgs[0] === 'export'
        ? await runUsageExportCommand(usageArgs.slice(1), productRuntime, projectSessionStore)
        : runUsageCommand(usageArgs, productRuntime, projectSessionStore);
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'analyze') {
    if (productSecureMode(productRuntime)) {
      refuseSealedConversations(productRuntime, 'session analyze');
      return true;
    }
    const stores = conversationStores();
    await runSessionAnalyze(
      argv.slice(SUBCOMMAND_ARGUMENT_INDEX),
      cwd,
      stores.sessionStoreScope === 'project' ? stores.sessionStore : undefined,
      createProductUserSessionStore(productRuntime),
    );
    return true;
  }
  // The user's own remedy for a writer marker a crashed or planted process left; never model-invocable.
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'release') {
    process.exitCode = await runSessionReleaseCommand(argv.slice(SUBCOMMAND_ARGUMENT_INDEX), {
      cliName: productRuntime.config.identity.cliName,
      locations: productSessionClaimsLocations(productRuntime, composition.projectAccess),
    });
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'list') {
    process.exitCode = await runSessionListCommand(
      argv.slice(SUBCOMMAND_ARGUMENT_INDEX),
      productRuntime,
      () => {
        const stores = conversationStores();
        return stores.sessionStoreScope === 'project' ? stores.sessionStore : undefined;
      },
    );
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] === 'session' && argv[ACTION_INDEX] === 'start') {
    const start = parseStartArgs(argv.slice(SUBCOMMAND_ARGUMENT_INDEX));
    if (start === undefined) {
      process.stderr.write(
        START_USAGE.replaceAll('{{cli}}', productRuntime.config.identity.cliName),
      );
      process.exitCode = 1;
      return true;
    }
    // Every grant is validated before anything starts; a refusal names the grant, never a value.
    let grants: IExternalEventGrant[];
    let eventEndpoint: ReturnType<typeof parseEventEndpoint>;
    try {
      eventEndpoint = parseEventEndpoint(start);
      grants = readExternalEventGrantFiles(start.grantFiles);
      // Everything the child's endpoint will check is checked here, so a start fails before it spawns.
      if (eventEndpoint !== undefined) {
        validateExternalEventEndpoint({ grants, trustedProxies: eventEndpoint.trustedProxies });
      }
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : 'grant refused'}\n`);
      process.exitCode = 1;
      return true;
    }
    // The same admission as `daemon start`: Restricted only where a person could have been asked.
    if (
      requiresHeadlessWorkspaceTrust(composition.projectAccess) &&
      !(start.restricted && canAskToTrust(composition.projectAccess))
    ) {
      process.stderr.write(
        `${formatHeadlessWorkspaceTrustError(composition.projectAccess, cwd, productRuntime.config.identity.cliName)}\n`,
      );
      process.exitCode = 1;
      return true;
    }
    try {
      // Validated here, before spawning, so a refused telemetry setting is reported with the real
      // message instead of only the child's generic "exited before it was ready".
      validateNodeOtlpLiveTelemetrySettings(telemetryEnvironment, {
        telemetryServiceName: productRuntime.config.identity.telemetryServiceName,
        envPrefix: productRuntime.config.identity.envPrefix,
        serviceVersion: runtimeVersion(productRuntime),
        surface: 'serve',
      });
      if (start.restricted || composition.projectAccess.status === 'restricted') {
        process.stderr.write(
          `${formatHeadlessRestrictedNotice(productRuntime.layout.projectSettingsPaths)}\n`,
        );
      }
      if (start.restricted) {
        admittedSettings.set(
          cwd,
          createInitialCliWorkspaceComposition(cwd, {
            productRuntime,
            projectAccess: createRestrictedWorkspaceProjectAccess('untrusted', cwd),
          }).settingsSources,
        );
      }
      const { id } = await launchSupervisedSession(cwd, {
        productRuntime,
        env: supervisedEnv(),
        ...(start.name !== undefined ? { name: start.name } : {}),
        ...(start.restricted ? { restricted: true } : {}),
        ...(grants.length > 0 && eventEndpoint !== undefined ? { grants, eventEndpoint } : {}),
      });
      process.stdout.write(`Supervised session: ${id}\n`);
    } catch (error) {
      process.stderr.write(
        `${error instanceof Error ? error.message : 'Supervised session could not start.'}\n`,
      );
      process.exitCode = 1;
    }
    return true;
  }
  if (argv[SUBCOMMAND_INDEX] !== 'eval') return false;
  process.exitCode = await runEvalCommand(argv.slice(ACTION_INDEX), cwd, {
    ...(host !== undefined ? { host } : {}),
    providerDefinitions: startProviderDefinitions(options, productRuntime),
    settingsSources: composition.settingsSources,
    projectAccess: composition.projectAccess,
    environment: productRuntime.environment,
    resolveProviderCredential: (
      options.providerConnectionHost ?? createCliOpenRouterConnectionHost(productRuntime)
    ).resolveCredential,
  });
  return true;
}
