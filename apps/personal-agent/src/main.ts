/**
 * `personal-agent` command line.
 *
 *   personal-agent configure --type <provider> --model <model> [--base-url <url>] [--api-key-env <VAR>]
 *   personal-agent env
 *   personal-agent start [--no-gui] [--server --public-url <https://host> [--gui-port N] [--ws-port N]]
 *   personal-agent access-code
 *
 * Every command takes `--state-dir <dir>`; without it the state directory comes from
 * `PERSONAL_AGENT_STATE_DIR` or defaults to `~/.robota/personal`.
 */
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { resolveContextWindow } from '@robota-sdk/agent-core';

import { privateBotChannel } from './channels/node/telegram-channel.js';
import { openTelegramBroker } from './channels/node/telegram-broker.js';
import { createNodeHost } from './base/host/node/state-files.js';
import { createConnectedWebSearchTool } from './connectors/tools.js';

import { ensureStateDir, resolveStateDir } from './base/host/node/state-dir.js';
import { loadConfig, saveConfig } from './settings/config.js';
import { startLocalMode } from './base/server/local-mode.js';
import {
  createProviderForProbe,
  createPersonalServingProvider,
  createProviderFromProfile,
  providerFromLaunchEnvironment,
} from './settings/provider.js';
import { createPersonalCapabilities } from './compose.js';
import { startMaintenanceChannel } from './base/unit/maintenance-channel.js';
import { createMaintenanceController } from './base/unit/maintenance-control.js';
import {
  checkProcessProtection,
  MAINTENANCE_KEY_VARIABLE,
  maintenanceSettingsFrom,
} from './base/unit/maintenance-settings.js';
import { createUnitActivity } from './base/unit/activity.js';
import { registryUrlFrom } from './connectors/catalog-source.js';
import { clientMetadataUrlFrom } from './connectors/client-metadata-url.js';
import { ensureEnvFile, openInEditor, withEnvFile } from './settings/env-file.js';
import type { IUnitActivityOptions } from './base/unit/activity.js';
import type { IMaintenanceChannel } from './base/unit/maintenance-channel.js';
import type { IStopSettle } from './base/unit/maintenance-control.js';
import type { IMaintenanceSettings } from './base/unit/maintenance-settings.js';
import {
  DEFAULT_GUI_PORT,
  DEFAULT_WS_PORT,
  parsePort,
  parsePublicOrigin,
  serverAccessCode,
} from './base/server/access.js';
import { PERSONAL_CONTRIBUTIONS } from './compose.js';

const USAGE = `Usage:
  personal-agent configure --type <provider> --model <model> [--base-url <url>] [--api-key-env <VAR>]
  personal-agent env        open the owner-only .env for your provider key in your editor
  personal-agent start [--no-gui] [--gui-port 7360]
                            choose a web UI port; the selected port is kept for the next local start
  personal-agent start --server --public-url https://agent.example.com [--gui-port 7360] [--ws-port 7361]
                            publish through a TLS reverse proxy on this host (see the guide)
  personal-agent start --telegram-owner <user-id> --telegram-token-file <path> [--telegram-notifications]
                            answer your private texts. Also send reports only with the notifications flag
  personal-agent access-code   print the published agent's access code
Options for every command: --state-dir <dir>`;

export interface IMainOptions {
  /** The private bot process, replaceable by a local double in a launch check. */
  readonly openBot?: typeof openTelegramBroker;
  /**
   * Binds the channel of a managed unit, which is one whose process environment carries its host's key.
   * Absent, the real channel is bound on the contract's port. An unmanaged unit never binds one.
   */
  readonly bindMaintenance?: (settings: IMaintenanceSettings) => Promise<IMaintenanceChannel>;
  /** What the gate of a managed unit's work waits on; its real pause and lease timers when absent. */
  readonly unitActivity?: IUnitActivityOptions;
  /** How a managed unit's stop waits for work still in flight; a few seconds when absent. */
  readonly stopSettle?: IStopSettle;
}

const bindMaintenance = (settings: IMaintenanceSettings): Promise<IMaintenanceChannel> =>
  startMaintenanceChannel({
    ...settings,
    protection: () => checkProcessProtection(),
    exit: (code) => process.exit(code),
  });

/** The flags of `start`. */
interface IStartFlags {
  readonly 'no-gui'?: boolean | undefined;
  readonly server?: boolean | undefined;
  readonly 'public-url'?: string | undefined;
  readonly 'gui-port'?: string | undefined;
  readonly 'ws-port'?: string | undefined;
}

export async function main(
  argv: readonly string[],
  environment: NodeJS.ProcessEnv,
  mainOptions: IMainOptions = {},
): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      'state-dir': { type: 'string' },
      type: { type: 'string' },
      model: { type: 'string' },
      'base-url': { type: 'string' },
      'api-key-env': { type: 'string' },
      'telegram-owner': { type: 'string' },
      'telegram-token-file': { type: 'string' },
      'telegram-notifications': { type: 'boolean' },
      'no-gui': { type: 'boolean' },
      server: { type: 'boolean' },
      'public-url': { type: 'string' },
      'gui-port': { type: 'string' },
      'ws-port': { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  const command = positionals[0] ?? 'start';
  if (values.help === true) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (
    command !== 'configure' &&
    command !== 'start' &&
    command !== 'env' &&
    command !== 'access-code' &&
    command !== 'check-provider'
  ) {
    process.stderr.write(`Unknown command "${command}"\n${USAGE}\n`);
    return 2;
  }
  const owner = values['telegram-owner'];
  const tokenFile = values['telegram-token-file'];
  const notifications = values['telegram-notifications'] === true;
  let bot: IRunAgentOptions['bot'];
  if (owner !== undefined || tokenFile !== undefined || notifications) {
    if (
      command !== 'start' ||
      values['no-gui'] ||
      environment[MAINTENANCE_KEY_VARIABLE] !== undefined ||
      environment['PERSONAL_AGENT_PROVIDER']
    ) {
      throw new Error('Telegram needs a self-hosted start with the web UI for approvals.');
    }
    if (!owner || !/^[1-9]\d*$/u.test(owner) || Number(owner) >= 2 ** 52 || !tokenFile?.trim()) {
      throw new Error(
        'Telegram needs --telegram-owner <numeric user ID> and --telegram-token-file <private path>.',
      );
    }
    bot = { owner: Number(owner), tokenFile, notifications };
  }
  if (command === 'check-provider') {
    try {
      const profile = providerFromLaunchEnvironment(environment);
      if (profile === undefined) throw new Error('No managed provider');
      const provider = await createProviderForProbe(profile, environment);
      const answer = await provider.chat(
        [
          {
            id: randomUUID(),
            role: 'user',
            state: 'complete',
            timestamp: new Date(),
            content: 'Reply OK.',
          },
        ],
        {
          model: profile.model,
          maxTokens: 256,
          onTextDelta: () => undefined,
          signal: AbortSignal.timeout(18_000),
        },
      );
      if (
        answer.role === 'assistant' &&
        answer.state === 'complete' &&
        answer.content?.trim() &&
        !answer.toolCalls?.length
      ) {
        return 0;
      }
    } catch {
      // A provider error can carry headers or response text. Report only the probe outcome.
    }
    process.stderr.write('The managed provider check failed.\n');
    return 1;
  }
  const stateDir = resolveStateDir(values['state-dir'], environment);
  ensureStateDir(stateDir);

  if (command === 'access-code') {
    process.stdout.write(`${serverAccessCode(stateDir)}\n`);
    return 0;
  }
  if (command === 'env') {
    const path = ensureEnvFile(stateDir);
    process.stdout.write(`Opening ${path}\nPaste your key after "=" on its line and save.\n`);
    const status = await openInEditor(path, environment);
    if (status !== 0) process.stderr.write(`Could not open an editor; edit ${path} yourself.\n`);
    return 0;
  }
  const managedProvider = providerFromLaunchEnvironment(environment);
  // A standalone key can be set in the state directory's .env; the process environment wins.
  const merged = withEnvFile(stateDir, environment);

  if (command === 'configure') {
    if (managedProvider !== undefined) {
      process.stderr.write('The host operator manages the provider for this space.\n');
      return 2;
    }
    if (values.type === undefined || values.model === undefined) {
      process.stderr.write(`configure needs --type and --model\n${USAGE}\n`);
      return 2;
    }
    // The operator's stated model facts are not a flag of this command; saving a profile keeps them.
    const stated = loadConfig(stateDir).provider?.options;
    const provider = {
      type: values.type,
      model: values.model,
      ...(values['base-url'] !== undefined && { baseURL: values['base-url'] }),
      ...(values['api-key-env'] !== undefined && { apiKeyEnv: values['api-key-env'] }),
      ...(stated !== undefined && { options: stated }),
    };
    // Build it once so a profile that cannot work is refused here rather than at the first turn.
    createProviderFromProfile(provider, merged);
    saveConfig(stateDir, { ...loadConfig(stateDir), provider });
    process.stdout.write(`Provider saved to ${stateDir}\n`);
    return 0;
  }

  // A managed unit takes its host's requests from its first moment: the channel is bound before the
  // capabilities, the runtime or anything that could start a browser or admit work exists, so no process
  // of the unit's user can take its port and answer for the agent. A unit that cannot bind it does not start.
  const settings = maintenanceSettingsFrom(environment);
  const channel =
    settings === undefined
      ? undefined
      : await (mainOptions.bindMaintenance ?? bindMaintenance)(settings);
  try {
    return await runAgent({
      flags: values,
      bot,
      stateDir,
      environment,
      merged,
      managedProvider,
      channel,
      mainOptions,
    });
  } finally {
    await channel?.close();
  }
}

interface IRunAgentOptions {
  readonly bot: { owner: number; tokenFile: string; notifications: boolean } | undefined;
  readonly flags: IStartFlags;
  readonly stateDir: string;
  readonly environment: NodeJS.ProcessEnv;
  /** The process environment under the state directory's .env. */
  readonly merged: Record<string, string | undefined>;
  readonly managedProvider: ReturnType<typeof providerFromLaunchEnvironment>;
  readonly channel: IMaintenanceChannel | undefined;
  readonly mainOptions: IMainOptions;
}

/** Starts the agent and serves it until the process is told to stop. */
async function runAgent(options: IRunAgentOptions): Promise<number> {
  const {
    flags: values,
    stateDir,
    environment,
    merged,
    managedProvider,
    channel,
    mainOptions,
  } = options;
  const profile = managedProvider ?? loadConfig(stateDir).provider;
  if (profile === undefined) {
    process.stderr.write('No provider is configured. Run `personal-agent configure` first.\n');
    return 2;
  }
  // Published: the public address, fixed loopback ports for the proxy, and the kept access code.
  const publicUrlSetting = values['public-url'] ?? merged['PERSONAL_AGENT_PUBLIC_URL'];
  const server =
    values.server === true
      ? {
          publicOrigin: parsePublicOrigin(
            publicUrlSetting ??
              ((): never => {
                throw new Error('--server needs --public-url (or PERSONAL_AGENT_PUBLIC_URL)');
              })(),
          ),
          guiPort: parsePort(values['gui-port'], DEFAULT_GUI_PORT, '--gui-port'),
          wsPort: parsePort(values['ws-port'], DEFAULT_WS_PORT, '--ws-port'),
          accessCode: serverAccessCode(stateDir),
        }
      : undefined;
  // Hosts the owner names (a service on their own network) may be reached although they are private.
  const connectorHosts = (merged['PERSONAL_AGENT_CONNECTOR_HOSTS'] ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host !== '');
  // The address of a hosted client metadata document naming this agent, for services that take one in place of a registration.
  const clientMetadataUrl = clientMetadataUrlFrom(merged);
  // Where the add form looks for services to suggest: the public registry unless the owner changes or turns it off.
  const registryUrl = registryUrlFrom(merged);
  const serving = await createPersonalServingProvider(
    profile,
    environment,
    stateDir,
    managedProvider === undefined ? merged : environment,
  );
  const contextWindow = resolveContextWindow(undefined, serving.provider, profile.model);
  const activity = channel === undefined ? undefined : createUnitActivity(mainOptions.unitActivity);
  const capabilities = createPersonalCapabilities({
    stateDir,
    environment: merged,
    ...(activity !== undefined && { activity }),
    providerAuthority: {
      managed: managedProvider !== undefined,
      active: profile,
      // Said in the settings when nobody states it: usage then has no maximum and nothing compacts by itself.
      ...(contextWindow !== undefined && { contextWindow }),
    },
    ...(connectorHosts.length > 0 && { connectorAllowedHosts: connectorHosts }),
    ...(clientMetadataUrl !== undefined && { connectorClientMetadataUrl: clientMetadataUrl }),
    ...(registryUrl !== undefined && { connectorRegistryUrl: registryUrl }),
  });
  const local = await startLocalMode({
    contributions: PERSONAL_CONTRIBUTIONS,
    stateDir,
    provider: serving.provider,
    model: profile.model,
    tools: capabilities.tools,
    chatTools: [createConnectedWebSearchTool(capabilities.connectors)],
    instructions: capabilities.instructions,
    gui: values['no-gui'] !== true,
    api: capabilities.api,
    landing: capabilities.landing,
    ...(activity !== undefined && { activity }),
    ...(server !== undefined && { server }),
    ...(server === undefined &&
      values['gui-port'] !== undefined && {
        guiPort: parsePort(values['gui-port'], 0, '--gui-port'),
      }),
  });
  // The controller serves the channel as soon as there is a runtime for it to quiesce and stop.
  if (channel !== undefined && activity !== undefined) {
    channel.wire(
      createMaintenanceController({
        activity,
        stateDir,
        closeIngress: () => local.closeIngress(),
        closeBrowser: () => capabilities.browser.close(),
        checkpointSessions: () => local.checkpoint(),
        releaseSessions: () => local.releaseSessions(),
        ...(mainOptions.stopSettle !== undefined && { settle: mainOptions.stopSettle }),
      }),
    );
  }
  try {
    await capabilities.attach(local.agent, { conversations: local.conversations });
    if (options.bot !== undefined) {
      const { owner, tokenFile, notifications } = options.bot;
      const files = createNodeHost(stateDir).files('channels');
      const broker = (mainOptions.openBot ?? openTelegramBroker)({ owner, tokenFile, stateDir });
      await capabilities.channels.connect(
        privateBotChannel({
          owner,
          broker,
          files,
          notifications,
          notice: async (body) => {
            await capabilities.goals.post({ kind: 'notice', title: 'Private messages', body });
          },
        }),
      );
      process.stdout.write('Telegram private messages enabled. Review approvals in your Feed.\n');
    }
    if (local.gui !== undefined && server !== undefined) {
      process.stdout.write(
        `Personal agent is published at ${server.publicOrigin} (loopback ${local.gui.url})\nAccess code: ${local.gui.accessCode}\n`,
      );
    } else if (local.gui !== undefined) {
      process.stdout.write(
        `Personal agent is open at ${local.gui.url}\nAccess code: ${local.gui.accessCode}\n`,
      );
    }
    process.stdout.write(
      `HTTP API at ${local.httpUrl} (bearer printed once): ${local.httpToken}\n`,
    );
    await new Promise<void>((resolve) => {
      const finish = () => {
        process.off('SIGINT', finish);
        process.off('SIGTERM', finish);
        resolve();
      };
      process.once('SIGINT', finish);
      process.once('SIGTERM', finish);
    });
    return 0;
  } finally {
    try {
      await channel?.close();
      await capabilities.dispose();
    } finally {
      await local.stop();
      serving.close?.();
    }
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exit(1);
    },
  );
}
