/**
 * The GUI Settings screen's typed read/write, wired into the WS transport the same
 * way `reportCurrentSessionUsage` wires usage reads. It also adds the "Providers & Models" section:
 * its list read from `buildProviderProfilesSnapshot`, its writes (`providerProfile`, `providerModel`,
 * `deleteProviderProfile`) routed through `/provider switch|delete` and `/model`.
 *
 * Every write goes through the SAME path its slash command uses (`session.executeCommand`), so
 * "the behavior matches the TUI" is structural, not a promise kept by hand — a refusal a command
 * would give (an unknown id, a guarded permission mode, an organization's policy) is the same refusal
 * reported here, and an optional `remoteCommandPolicy` gates a Settings-screen write exactly as it
 * would the command. The one exception is language's restart: `/language`'s host action always
 * restarts the process (the language is baked into the system prompt at startup), and a
 * Settings-screen change must not — a restart would drop every connected window — so `applyPatch`'s
 * `language` case runs it through `createWithoutRestart`.
 */
import { createPresetRegistry } from '@robota-sdk/agent-product/preset';
import {
  buildPermissionModeSubcommands,
  buildProviderProfilesSnapshot,
  RECOMMENDED_RESPONSE_LANGUAGES,
  readMergedProviderSettings,
  readPermissionRuleLayers,
} from '@robota-sdk/agent-framework';

import type {
  ICommandHostAdapters,
  IOrgPolicy,
  ISettingsDocumentStore,
  TSettingsSource,
} from '@robota-sdk/agent-framework';
import type { TCommandSurfaceLocality } from '@robota-sdk/agent-interface/command';
import type { TProviderDefinition } from '@robota-sdk/agent-core';
import type {
  ISettingsChoice,
  ISettingsMcpServer,
  ISettingsPermissionRule,
  ISettingsPlugin,
  ISettingsSnapshot,
  TSettingsPatch,
} from '@robota-sdk/agent-interface/session';
import type {
  IProtocolSession,
  ISettingsReporter,
  TSettingsUpdateOutcome,
} from '@robota-sdk/agent-transport';

export interface ICreateSettingsReporterOptions {
  readonly commandHostAdapters: ICommandHostAdapters;
  readonly settingsSources: readonly TSettingsSource[];
  readonly settingsStores: readonly ISettingsDocumentStore[];
  /** Reads/builds the "Providers & Models" section and its writes' `switch`/`model` path. */
  readonly providerDefinitions?: readonly TProviderDefinition[];
  /** The same allowlist `buildModelListSnapshot` filters by — never offer what it refuses. */
  readonly orgPolicy?: IOrgPolicy | null;
  /** The startup environment snapshot `$ENV:` credential references are checked against. */
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

/** The sandbox mode the ON/OFF switch applies: confined, without a prompt for each command. */
const SANDBOX_ENABLED_MODE = 'auto-allow';
const SANDBOX_DISABLED_MODE = 'off';
const SANDBOX_REGULAR_MODE = 'regular';
const SKIPS_ALL_CHECKS_MODE = 'bypassPermissions';

/**
 * The switch has only two positions (on = `auto-allow`, off = `off`), but a host reached via `/sandbox`
 * or a saved setting can also be sitting in the third real mode, `regular` — confined, but each command
 * still prompts. That state reads as "on" (it isn't `off`), so its description must say prompts still
 * appear; the flat "without a prompt for each one" sentence is only true of `auto-allow`.
 */
function sandboxDescription(mode: string | undefined): string {
  if (mode === SANDBOX_REGULAR_MODE) {
    return 'Confines shell commands to the workspace and temp directories; prompts still appear for each one, as usual.';
  }
  return 'Confines shell commands to the workspace and temp directories, without a prompt for each one.';
}

type TWithoutRestart = <T>(change: () => Promise<T>) => Promise<T>;

/**
 * Runs a change with the host's restart swapped for a no-op on the shared adapters object. Changes
 * can overlap, so the first puts the stand-in there and only the last takes it out: one that restored
 * what it found would let the other restart the host, or leave a stand-in there for good.
 */
function createWithoutRestart(adapters: ICommandHostAdapters): TWithoutRestart {
  let underWay = 0;
  let restore = (): void => {};
  return async (change) => {
    if (underWay === 0) {
      const host = adapters.process;
      adapters.process = host && { ...host, requestRestart: () => {} };
      restore = () => {
        adapters.process = host;
      };
    }
    underWay += 1;
    try {
      return await change();
    } finally {
      underWay -= 1;
      if (underWay === 0) restore();
    }
  };
}

export function createSettingsReporter(options: ICreateSettingsReporterOptions): ISettingsReporter {
  const withoutRestart = createWithoutRestart(options.commandHostAdapters);
  return {
    getSettings: (session, locality) => buildSnapshot(session, options, locality),
    updateSettings: (session, patch, locality) =>
      applyPatch(session, patch, options, withoutRestart, locality),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function asStringArray(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

/** `data.outputStyles` / `data.presets` as the two commands' `list` branches shape them. */
function asChoices(
  value: unknown,
  map: (entry: Record<string, unknown>) => ISettingsChoice,
): ISettingsChoice[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map(map);
}

/** Where an MCP server is configured, in plain words — the source tiers `/mcp status` prints raw. */
function mcpScopeLabel(source: unknown): string {
  return source === 'project' || source === 'local' ? 'This project' : 'All projects';
}

/** `data.servers` as `/mcp status` shapes it (`ICommandMCPActivationSummary[]`). */
function asMcpServers(value: unknown): ISettingsMcpServer[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((entry) => {
    const allowed = asBoolean(entry['allowed']);
    const connection = entry['connection'];
    const status: ISettingsMcpServer['status'] = !allowed
      ? 'disabled'
      : connection === 'connected'
        ? 'connected'
        : 'failed';
    return {
      id: asString(entry['serverId']),
      name: asString(entry['displayName']) || asString(entry['serverId']),
      scopeLabel: mcpScopeLabel(entry['source']),
      status,
      // `connectionFailureReason` is absent, not merely empty, when `connect()`/`reload()` never
      // attempted this server at all (an sse/ws transport, which that loop skips outright) — so the
      // fallback here must not read as "still in progress" the way "Not yet connected." would.
      ...(status === 'failed'
        ? {
            statusReason:
              asString(entry['connectionFailureReason']) ||
              'Connection status is not available for this server.',
          }
        : {}),
      toolNames: asStringArray(entry['toolNames']),
      enabled: allowed,
    };
  });
}

/** `data.plugins` as `/plugin list` shapes it (`ICommandInstalledPlugin[]`). */
function asPlugins(value: unknown): ISettingsPlugin[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isRecord).map((entry) => {
    const name = asString(entry['name']);
    return {
      id: name,
      name,
      description: asString(entry['description']),
      enabled: asBoolean(entry['enabled']),
    };
  });
}

async function buildSnapshot(
  session: IProtocolSession,
  options: ICreateSettingsReporterOptions,
  locality?: TCommandSurfaceLocality,
): Promise<ISettingsSnapshot> {
  const { commandHostAdapters, settingsSources, settingsStores, providerDefinitions, orgPolicy, environment } = options;
  const status = session.getStatusSnapshot();

  // Reads the SAME `list` branch `/output-style`, `/preset`, `/mcp status` and `/plugin list`
  // render — never a bare `executeCommand(name, '')`, which would open an interactive ask instead
  // of listing.
  const [outputStyleResult, presetResult, mcpResult, pluginsResult] = await Promise.all([
    session.executeCommand('output-style', 'list', 'remote'),
    session.executeCommand('preset', 'list', 'remote'),
    session.executeCommand('mcp', 'status', 'remote'),
    session.executeCommand('plugin', 'list', 'remote'),
  ]);

  const outputStyleData = isRecord(outputStyleResult?.data) ? outputStyleResult.data : {};
  const outputStyleChoices = asChoices(outputStyleData['outputStyles'], (entry) => ({
    id: asString(entry['id']),
    label: asString(entry['name']) || asString(entry['id']),
    description: asString(entry['description']),
  }));
  const activeOutputStyle = asString(outputStyleData['active']);

  const presetData = isRecord(presetResult?.data) ? presetResult.data : {};
  const presetChoices = asChoices(presetData['presets'], (entry) => ({
    id: asString(entry['id']),
    label: asString(entry['title']) || asString(entry['id']),
    description: asString(entry['description']),
  }));
  const activePreset = asString(presetData['active']);

  // Pure/no-side-effect resolution (agent-product/preset's own contract) — peeks at what applying a preset
  // WOULD set the permission mode to, so the client can ask for confirmation before it ever sends
  // the patch, the same way it confirms picking "Skip all checks" from the mode control directly.
  const presetRegistry = createPresetRegistry();
  const skipsAllChecksPresetIds = presetChoices
    .map((choice) => choice.id)
    .filter((id) => presetRegistry.resolvePreset(id).permissionMode === SKIPS_ALL_CHECKS_MODE);

  const settingsDocument = commandHostAdapters.settings?.read() ?? {};
  const language = asString(settingsDocument['language']);

  // `displayName` is the plain label `@robota-sdk/agent-framework`'s own `PERMISSION_MODE_LABELS`
  // sets for every mode — reused here rather than kept as a second table.
  const permissionModeChoices: ISettingsChoice[] = buildPermissionModeSubcommands().map((sub) => ({
    id: sub.name,
    label: sub.displayName ?? sub.name,
    description: sub.description ?? '',
  }));

  const sandboxStatus = commandHostAdapters.sandbox?.status();

  const mcpData = isRecord(mcpResult?.data) ? mcpResult.data : {};
  const pluginsData = isRecord(pluginsResult?.data) ? pluginsResult.data : {};

  // The SAME merged read `/provider`'s own command reads (`readMergedProviderSettings`
  // over these `settingsSources`) — never just `commandHostAdapters.settings.read()`, which is the
  // raw user-scope document and would miss a profile defined at another settings layer.
  const providerSettings = readMergedProviderSettings(settingsSources);
  const providersSection = buildProviderProfilesSnapshot(
    providerSettings.providers,
    providerSettings.currentProvider,
    providerDefinitions ?? [],
    orgPolicy?.allowedProviders,
    environment,
  );

  return {
    language: {
      current: language,
      recommended: RECOMMENDED_RESPONSE_LANGUAGES.map((entry) => ({
        id: entry.code,
        label: entry.description,
        description: entry.code,
      })),
      appliesNote: 'Takes effect the next time The agent starts — changing it here never restarts it.',
    },
    outputStyle: { current: activeOutputStyle, choices: outputStyleChoices },
    preset: { current: activePreset, choices: presetChoices, skipsAllChecksPresetIds },
    permissionMode: {
      current: status.permissionMode,
      choices: permissionModeChoices,
      skipsAllChecksMode: SKIPS_ALL_CHECKS_MODE,
    },
    permissionRules: buildPermissionRules(settingsSources, settingsStores),
    sandbox: {
      enabled: sandboxStatus !== undefined && sandboxStatus.mode !== SANDBOX_DISABLED_MODE,
      available: sandboxStatus !== undefined && sandboxStatus.unavailable === undefined,
      ...(sandboxStatus?.unavailable !== undefined
        ? { unavailableReason: sandboxStatus.unavailable }
        : {}),
      description: sandboxDescription(sandboxStatus?.mode),
    },
    mcp: { servers: asMcpServers(mcpData['servers']) },
    plugins: {
      plugins: asPlugins(pluginsData['plugins']),
      // Install/uninstall run third-party code, so they stay local-surface-only.
      canInstall: locality !== 'remote',
    },
    providers: providersSection,
  };
}

function buildPermissionRules(
  sources: readonly TSettingsSource[],
  stores: readonly ISettingsDocumentStore[],
): ISettingsPermissionRule[] {
  const writableScopes = new Set<string>(stores.map((store) => store.scope));
  const rules: ISettingsPermissionRule[] = [];
  for (const layer of readPermissionRuleLayers(sources)) {
    for (const kind of ['allow', 'deny', 'ask'] as const) {
      for (const pattern of layer[kind]) {
        rules.push({
          id: `${layer.scope}:${kind}:${pattern}`,
          scope: layer.scope,
          source: layer.source,
          kind,
          pattern,
          removable: writableScopes.has(layer.scope),
        });
      }
    }
  }
  return rules;
}

function failure(
  code: 'not_available' | 'invalid' | 'refused' | 'update_failed',
  message: string,
): TSettingsUpdateOutcome {
  return { ok: false, code, message };
}

async function succeed(
  session: IProtocolSession,
  options: ICreateSettingsReporterOptions,
  locality?: TCommandSurfaceLocality,
): Promise<TSettingsUpdateOutcome> {
  return { ok: true, settings: await buildSnapshot(session, options, locality) };
}

async function applyPatch(
  session: IProtocolSession,
  patch: TSettingsPatch,
  options: ICreateSettingsReporterOptions,
  withoutRestart: TWithoutRestart,
  locality?: TCommandSurfaceLocality,
): Promise<TSettingsUpdateOutcome> {
  const { commandHostAdapters } = options;
  switch (patch.field) {
    case 'language': {
      if (!commandHostAdapters.settings)
        return failure('not_available', 'Language is not available on this host.');
      // A served host wires its process adapter once it has started, and a client may connect before.
      // Run then, `/language` could find the adapter by the time it asks for its restart, with nothing
      // swapped out, so nothing runs and nothing is written.
      if (!commandHostAdapters.process) {
        return failure(
          'not_available',
          'The language cannot be changed before this session has started. Try again in a moment.',
        );
      }
      // Routes through its slash command, like every other field, so an optional
      // `remoteCommandPolicy` gates a Settings-screen language change identically to a typed
      // `/language` — the one thing still special-cased is the restart `/language`'s host action
      // always requests afterward (the language is baked into the system prompt at startup): a
      // Settings-screen change must never restart the shared process, since that would drop every
      // connected window. Given a non-empty language (always true here — the Settings screen never
      // sends an empty patch), `/language` asks nothing and writes the settings file at once. All it
      // can wait for is the session's own initialization, so only a restart asked for in that wait is
      // lost.
      const result = await withoutRestart(() =>
        session.executeCommand('language', patch.language, 'remote'),
      );
      if (!result || !result.success) {
        return failure('invalid', result?.message ?? 'Could not change the language.');
      }
      return succeed(session, options, locality);
    }
    case 'outputStyle': {
      const result = await session.executeCommand('output-style', patch.styleId, 'remote');
      if (!result || !result.success) {
        return failure('invalid', result?.message ?? 'Could not switch the output style.');
      }
      return succeed(session, options, locality);
    }
    case 'preset': {
      const result = await session.executeCommand('preset', patch.presetId, 'remote');
      if (!result || !result.success) {
        return failure('invalid', result?.message ?? 'Could not switch the preset.');
      }
      return succeed(session, options, locality);
    }
    case 'permissionMode': {
      const result = await session.executeCommand('mode', patch.mode, 'remote');
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not change the permission mode.');
      }
      return succeed(session, options, locality);
    }
    case 'sandbox': {
      const mode = patch.enabled ? SANDBOX_ENABLED_MODE : SANDBOX_DISABLED_MODE;
      const result = await session.executeCommand('sandbox', mode, 'remote');
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not change the sandbox.');
      }
      return succeed(session, options, locality);
    }
    case 'removePermissionRule': {
      // The command reads the scope as one word. Whitespace could select a different rule.
      if (!/^\S+$/u.test(patch.scope)) {
        return failure('invalid', 'The permission rule scope must be one word.');
      }
      // A command drops the space around its arguments, and such a rule would then name another one.
      if (patch.pattern !== patch.pattern.trim()) {
        return failure('invalid', 'This rule starts or ends with a space. Delete it in its file.');
      }
      const rule = `${patch.scope} ${patch.kind} ${patch.pattern}`;
      const result = await session.executeCommand('permissions', `remove ${rule}`, 'remote');
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not remove that permission rule.');
      }
      return succeed(session, options, locality);
    }
    // MCP servers and plugins. Every write below goes through the exact command
    // its slash counterpart uses (`/mcp approve|reject|reload`, `/plugin enable|disable|install|
    // uninstall`, `/reload-plugins`) — never a bespoke adapter call — so a refusal the command gives
    // is the refusal reported here too.
    case 'mcpServerEnabled': {
      const verb = patch.enabled ? 'approve' : 'reject';
      const result = await session.executeCommand('mcp', `${verb} ${patch.serverId}`, 'remote');
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not change that MCP server.');
      }
      return succeed(session, options, locality);
    }
    case 'reloadMcpServers': {
      const result = await session.executeCommand('mcp', 'reload', 'remote');
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not reload the MCP servers.');
      }
      return succeed(session, options, locality);
    }
    case 'pluginEnabled': {
      const verb = patch.enabled ? 'enable' : 'disable';
      const result = await session.executeCommand('plugin', `${verb} ${patch.pluginId}`, 'remote');
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not change that plugin.');
      }
      return succeed(session, options, locality);
    }
    case 'reloadPlugins': {
      const result = await session.executeCommand('reload-plugins', '', 'remote');
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not reload the plugins.');
      }
      return succeed(session, options, locality);
    }
    case 'installPlugin': {
      const result = await session.executeCommand(
        'plugin',
        `install ${patch.pluginId}`,
        'remote',
        undefined,
        locality,
      );
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not install that plugin.');
      }
      return succeed(session, options, locality);
    }
    case 'uninstallPlugin': {
      const result = await session.executeCommand(
        'plugin',
        `uninstall ${patch.pluginId}`,
        'remote',
        undefined,
        locality,
      );
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not uninstall that plugin.');
      }
      return succeed(session, options, locality);
    }
    // "Use" — the exact path `/provider switch <profile>` runs (validate, hot-swap,
    // persist), so a switch that would fail changes nothing on disk here either.
    case 'providerProfile': {
      const result = await session.executeCommand('provider', `switch ${patch.profileName}`, 'remote');
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not switch the provider.');
      }
      return succeed(session, options, locality);
    }
    // "Model" — `profileName` is switched to FIRST (a no-op success when it is already
    // current, exactly like "Use"), then `/model <id>` runs against it: two profiles of the same
    // provider type can share a catalog id, and resolving by id alone would silently prefer whichever
    // profile is already current instead of the row this was clicked on.
    case 'providerModel': {
      const switched = await session.executeCommand('provider', `switch ${patch.profileName}`, 'remote');
      if (!switched || !switched.success) {
        return failure('refused', switched?.message ?? 'Could not switch the provider.');
      }
      const result = await session.executeCommand('model', patch.modelId, 'remote');
      if (!result || !result.success) {
        return failure('invalid', result?.message ?? 'Could not switch the model.');
      }
      return succeed(session, options, locality);
    }
    // "Delete" — `/provider delete <profile>`'s direct, non-interactive form: refuses
    // (never an interactive replacement ask) when the profile is the one in use. `--confirmed`: the
    // GUI's "Delete…" button already confirmed through its own ConfirmDialog before sending this
    // patch — a modal write has nowhere to render a follow-up ask, unlike a plainly-typed
    // `delete <profile>`, which still confirms first when a human can answer.
    case 'deleteProviderProfile': {
      const result = await session.executeCommand(
        'provider',
        `delete ${patch.profileName} --confirmed`,
        'remote',
      );
      if (!result || !result.success) {
        return failure('refused', result?.message ?? 'Could not delete the provider profile.');
      }
      return succeed(session, options, locality);
    }
    /* c8 ignore next 3 -- exhaustiveness guard: a patch variant added without a case fails to compile. */
    default: {
      const exhaustive: never = patch;
      return failure('invalid', `Unknown settings field: ${(exhaustive as TSettingsPatch).field}`);
    }
  }
}
