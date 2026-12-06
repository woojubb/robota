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

import { createConnectedWebSearchTool } from '@robota-sdk/agent-product/personal';

import { ensureStateDir, loadConfig, resolveStateDir, saveConfig } from './config.js';
import { startLocalMode } from './local-mode.js';
import {
  createProviderForProbe,
  createPersonalServingProvider,
  createProviderFromProfile,
  providerFromLaunchEnvironment,
} from './provider.js';
import { createPersonalCapabilities } from './capabilities.js';
import { createMaintenanceController } from './maintenance-control.js';
import { createUnitActivity } from './unit-activity.js';
import { registryUrlFrom } from './connectors/catalog.js';
import { clientMetadataUrlFrom } from './connectors/client-metadata-url.js';
import { ensureEnvFile, openInEditor, withEnvFile } from './env-file.js';
import type { IMaintenanceController } from './maintenance-control.js';
import {
  DEFAULT_GUI_PORT,
  DEFAULT_WS_PORT,
  parsePort,
  parsePublicOrigin,
  serverAccessCode,
} from './server-access.js';

const USAGE = `Usage:
  personal-agent configure --type <provider> --model <model> [--base-url <url>] [--api-key-env <VAR>]
  personal-agent env        open the owner-only .env for your provider key in your editor
  personal-agent start [--no-gui] [--gui-port 7360]
                            choose a web UI port; the selected port is kept for the next local start
  personal-agent start --server --public-url https://agent.example.com [--gui-port 7360] [--ws-port 7361]
                            publish through a TLS reverse proxy on this host (see the guide)
  personal-agent access-code   print the published agent's access code
Options for every command: --state-dir <dir>`;

/**
 * What makes a unit managed: a host that can ask it to quiesce, resume and stop for a live change.
 * Without it nothing is gated and nothing is served, exactly as before.
 */
export interface IMaintenanceHost {
  /** Serves the controller to the managing host once the agent runs; `close` ends that. */
  serve(controller: IMaintenanceController): Promise<{ close(): Promise<void> }>;
}

export interface IMainOptions {
  readonly maintenance?: IMaintenanceHost;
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
    const provider = {
      type: values.type,
      model: values.model,
      ...(values['base-url'] !== undefined && { baseURL: values['base-url'] }),
      ...(values['api-key-env'] !== undefined && { apiKeyEnv: values['api-key-env'] }),
    };
    // Build it once so a profile that cannot work is refused here rather than at the first turn.
    createProviderFromProfile(provider, merged);
    saveConfig(stateDir, { ...loadConfig(stateDir), provider });
    process.stdout.write(`Provider saved to ${stateDir}\n`);
    return 0;
  }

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
  const activity = mainOptions.maintenance === undefined ? undefined : createUnitActivity();
  const capabilities = createPersonalCapabilities({
    stateDir,
    environment: merged,
    ...(activity !== undefined && { activity }),
    providerAuthority: { managed: managedProvider !== undefined, active: profile },
    ...(connectorHosts.length > 0 && { connectorAllowedHosts: connectorHosts }),
    ...(clientMetadataUrl !== undefined && { connectorClientMetadataUrl: clientMetadataUrl }),
    ...(registryUrl !== undefined && { connectorRegistryUrl: registryUrl }),
  });
  const serving = await createPersonalServingProvider(
    profile,
    environment,
    stateDir,
    managedProvider === undefined ? merged : environment,
  );
  const local = await startLocalMode({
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
  // The addresses the person's browser reaches the page at: a sign-in with a service returns to one.
  const guiOrigins =
    local.gui === undefined
      ? []
      : [
          new URL(local.gui.url).origin,
          `http://localhost:${new URL(local.gui.url).port}`,
          ...(server !== undefined ? [new URL(server.publicOrigin).origin] : []),
        ];
  await capabilities.attach(local.agent, { guiOrigins, conversations: local.conversations });
  if (local.gui !== undefined && server !== undefined) {
    process.stdout.write(
      `Personal agent is published at ${server.publicOrigin} (loopback ${local.gui.url})\nAccess code: ${local.gui.accessCode}\n`,
    );
  } else if (local.gui !== undefined) {
    process.stdout.write(
      `Personal agent is open at ${local.gui.url}\nAccess code: ${local.gui.accessCode}\n`,
    );
  }
  process.stdout.write(`HTTP API at ${local.httpUrl} (bearer printed once): ${local.httpToken}\n`);
  const maintenance =
    activity === undefined
      ? undefined
      : await mainOptions.maintenance?.serve(
          createMaintenanceController({
            activity,
            stateDir,
            closeBrowser: () => capabilities.browser.close(),
            checkpointSessions: () => local.checkpoint(),
          }),
        );
  await new Promise<void>((resolve) => {
    process.once('SIGINT', resolve);
    process.once('SIGTERM', resolve);
  });
  await maintenance?.close();
  await capabilities.dispose();
  await local.stop();
  serving.close?.();
  return 0;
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
