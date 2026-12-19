/** The settings' routes: the model provider the agent runs on and the one the person may choose. */
import { findProviderDefinition, formatSupportedProviderTypes } from '@robota-sdk/agent-core';
import { createDefaultProviderDefinitions } from '@robota-sdk/agent-provider/builtin';

import { badRequest, record, text } from '../base/kernel/fields.js';
import { RefusedError } from '../base/kernel/refused.js';
import { loadConfig, saveConfig } from './config.js';
import { createProviderFromProfile } from './provider.js';

import type { THandlers } from '../base/contract/route.js';
import type { IProviderProfile } from './config.js';
import type { SETTINGS_ROUTES } from './contract.js';

export interface IProviderAuthority {
  readonly managed: boolean;
  readonly active?: IProviderProfile;
  /** The context window the serving provider states for the active model; absent when nobody does. */
  readonly contextWindow?: number;
}

export interface ISettingsRoutesOptions {
  readonly stateDir: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** The startup profile the process is actually using and whether the host owns that choice. */
  readonly providerAuthority?: IProviderAuthority;
  /** Whether the agent has a browser on this machine. */
  readonly browserAvailable: () => boolean;
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** What the settings say when the serving provider states no window for the active model. */
function unknownWindowNote(model: string): string {
  return `No context window is known for ${model}: usage is shown without a maximum and the conversation is never compacted automatically. State it in the provider profile as options.models["${model}"].contextWindow.`;
}

export function providerTypes(): string[] {
  return createDefaultProviderDefinitions().map((definition) => definition.type);
}

function providerRestartRequired(saved: IProviderProfile, active: IProviderProfile): boolean {
  return (
    saved.type !== active.type ||
    saved.model !== active.model ||
    saved.baseURL !== active.baseURL ||
    saved.apiKeyEnv !== active.apiKeyEnv ||
    JSON.stringify(saved.options) !== JSON.stringify(active.options)
  );
}

export function createSettingsRoutes(
  options: ISettingsRoutesOptions,
): THandlers<typeof SETTINGS_ROUTES> {
  const { active, managed = false, contextWindow } = options.providerAuthority ?? {};
  const activeProvider =
    active === undefined ? undefined : { type: active.type, model: active.model };
  return {
    read: {
      async run() {
        // Managed instances use the startup profile even if a previous image saved different settings.
        const provider = managed ? activeProvider : loadConfig(options.stateDir).provider;
        return {
          ...(provider !== undefined && { provider }),
          ...(activeProvider !== undefined && { activeProvider }),
          ...(contextWindow !== undefined && { contextWindow }),
          ...(active !== undefined &&
            contextWindow === undefined && { contextWindowNote: unknownWindowNote(active.model) }),
          providerManaged: managed,
          providerRestartRequired:
            !managed &&
            provider !== undefined &&
            active !== undefined &&
            providerRestartRequired(provider, active),
          providerTypes: managed
            ? [activeProvider?.type].filter((type) => type !== undefined)
            : providerTypes(),
          stateDir: options.stateDir,
          browser: { available: options.browserAvailable() },
        };
      },
    },
    saveProvider: {
      input(raw) {
        if (managed) throw new RefusedError('Model settings are managed by your host', 403);
        const body = record(raw);
        const type = text(body, 'type');
        const definitions = createDefaultProviderDefinitions();
        if (findProviderDefinition(definitions, type) === undefined) {
          throw badRequest(
            `unknown provider type; supported: ${formatSupportedProviderTypes(definitions)}`,
          );
        }
        const baseURL = text(body, 'baseURL', true);
        const apiKeyEnv = text(body, 'apiKeyEnv', true);
        if (baseURL !== undefined && !URL.canParse(baseURL))
          throw badRequest('baseURL must be a URL');
        if (apiKeyEnv !== undefined && !ENV_NAME.test(apiKeyEnv))
          throw badRequest('apiKeyEnv must be an environment variable name');
        return {
          type,
          model: text(body, 'model'),
          ...(baseURL !== undefined && { baseURL }),
          ...(apiKeyEnv !== undefined && { apiKeyEnv }),
        };
      },
      async run({ input }) {
        // The form does not edit the operator's stated model facts; saving a profile keeps them.
        const stated = loadConfig(options.stateDir).provider?.options;
        const provider: IProviderProfile = {
          ...input,
          ...(stated !== undefined && { options: stated }),
        };
        try {
          // Built once so a profile that cannot work is refused now, not at the next start.
          createProviderFromProfile(provider, options.environment);
        } catch (error) {
          throw badRequest(error instanceof Error ? error.message : String(error));
        }
        saveConfig(options.stateDir, { ...loadConfig(options.stateDir), provider });
        return {
          saved: true as const,
          restartRequired: active === undefined || providerRestartRequired(provider, active),
        };
      },
    },
  };
}
