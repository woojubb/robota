/**
 * The advisor as `the product` composes it: which model advises (the `--advisor` flag, else the saved
 * `advisorModel` setting), whether the organization allows it, the kill switch, and where per-destination
 * consent is kept.
 */

import {
  AdvisorController,
  createAdvisorTool,
  createProviderFromSettings,
  describeProviderDestination,
  formatAdvisorSpec,
  readProviderSettings,
  rememberProviderDestination,
  resolveStartupAdvisorSpec,
} from '@robota-sdk/agent-framework';
import { readSettings, writeSettings } from '@robota-sdk/agent-framework/node';
import { createProviderFromConfig, modelStepProvider } from '@robota-sdk/agent-core';

import type {
  IAIProvider,
  IToolWithEventService,
  TExecutionProvider,
  TProviderDefinition,
  TProviderCredentialResolver,
} from '@robota-sdk/agent-core';
import type {
  IAdvisorConsentStore,
  IAdvisorSpec,
  IAdvisorTarget,
  IOrgPolicy,
  TSettingsSource,
} from '@robota-sdk/agent-framework';

/** Set to `1` (or `true`) to turn the advisor off everywhere, whatever is configured. */
export const ADVISOR_KILL_SWITCH_ENV = 'PRODUCT_DISABLE_ADVISOR';

/** The user-settings key holding the destinations the user agreed to send conversation history to. */
export const ADVISOR_CONSENT_SETTING_KEY = 'advisorConsentDestinations';

const ADVISOR_MODEL_SETTING_KEY = 'advisorModel';

export function isAdvisorKillSwitchOn(env: Record<string, string | undefined>): boolean {
  const value = env[ADVISOR_KILL_SWITCH_ENV]?.trim().toLowerCase();
  return value === '1' || value === 'true';
}

/** Consent kept in the user settings file, so it is asked once per destination, not per session. */
export function createSettingsAdvisorConsentStore(settingsPath: string): IAdvisorConsentStore {
  const read = (): string[] => {
    const value = readSettings(settingsPath)[ADVISOR_CONSENT_SETTING_KEY];
    return Array.isArray(value)
      ? value.filter((entry): entry is string => typeof entry === 'string')
      : [];
  };
  return {
    has: (destination) => read().includes(destination),
    grant: (destination) => {
      const destinations = read();
      if (destinations.includes(destination)) return;
      const settings = readSettings(settingsPath);
      writeSettings(settingsPath, {
        ...settings,
        [ADVISOR_CONSENT_SETTING_KEY]: [...destinations, destination],
      });
    },
  };
}

/**
 * What asked for an advisor, named for a refusal: the flag, or the saved setting when the flag is
 * absent. Absent when none is asked for (including `off`) and when the kill switch turns the
 * advisor off, since an advisor that will not run is no request to refuse.
 */
export function advisorRequestOrigin(
  flag: string | undefined,
  userSettings: Record<string, unknown>,
  safeMode: boolean,
  env: Record<string, string | undefined>,
): string | undefined {
  if (isAdvisorKillSwitchOn(env)) return undefined;
  if (resolveStartupAdvisorSpec(flag, undefined) !== undefined) return '--advisor';
  const saved = safeMode ? undefined : userSettings[ADVISOR_MODEL_SETTING_KEY];
  return resolveStartupAdvisorSpec(flag, saved) === undefined
    ? undefined
    : `the "${ADVISOR_MODEL_SETTING_KEY}" setting`;
}

export interface ICliAdvisorInput {
  readonly flag: string | undefined;
  readonly userSettings: Record<string, unknown>;
  /** Safe mode starts without saved customizations, so the saved advisor is not applied. */
  readonly safeMode: boolean;
  readonly env: Record<string, string | undefined>;
  readonly orgPolicy: IOrgPolicy | null | undefined;
  readonly settingsSources: readonly TSettingsSource[];
  readonly providerDefinitions: readonly TProviderDefinition[];
  readonly userSettingsPath: string;
  readonly resolveProviderCredential?: TProviderCredentialResolver;
  /**
   * The main provider the session starts with and the settings it was built from, so the advisor
   * can tell whether it would send the conversation anywhere new.
   */
  readonly mainProvider: {
    readonly provider: TExecutionProvider;
    readonly config: { readonly name: string; readonly baseURL?: string };
  };
}

export interface ICliAdvisor {
  readonly controller: AdvisorController;
  /** Present only when the session starts with an advisor; the tool list never changes later. */
  readonly tool?: IToolWithEventService;
  readonly notice?: string;
}

/** An advisor answers one model request at a time, which a managed provider does not serve. */
function advisorProvider(provider: TExecutionProvider): IAIProvider {
  return modelStepProvider(provider, 'an advisor');
}

function targetResolver(
  sources: readonly TSettingsSource[],
  providerDefinitions: readonly TProviderDefinition[],
  env: Readonly<Record<string, string | undefined>>,
): (spec: IAdvisorSpec) => IAdvisorTarget {
  return (spec) => {
    const options = { providerOverride: spec.profile, providerDefinitions, env };
    const settings = readProviderSettings(sources, options);
    const model = spec.model ?? settings.model;
    const provider = advisorProvider(createProviderFromSettings(sources, model, options));
    return {
      provider,
      model,
      destination: describeProviderDestination(settings, providerDefinitions),
    };
  };
}

export function composeCliAdvisor(input: ICliAdvisorInput): ICliAdvisor {
  const spec = resolveStartupAdvisorSpec(
    input.flag,
    input.safeMode ? undefined : input.userSettings[ADVISOR_MODEL_SETTING_KEY],
  );
  const allowedProfiles = input.orgPolicy?.allowedProviders;
  rememberProviderDestination(
    input.mainProvider.provider,
    describeProviderDestination(input.mainProvider.config, input.providerDefinitions),
  );
  const controller = new AdvisorController({
    ...(spec !== undefined ? { spec } : {}),
    resolveTarget: targetResolver(input.settingsSources, input.providerDefinitions, input.env),
    ...(input.resolveProviderCredential === undefined
      ? {}
      : {
          validateTarget: (target: IAdvisorSpec) => {
            readProviderSettings(input.settingsSources, {
              providerOverride: target.profile,
              providerDefinitions: input.providerDefinitions,
              env: input.env,
            });
          },
          resolveTargetAsync: async (target: IAdvisorSpec) => {
            const settings = readProviderSettings(input.settingsSources, {
              providerOverride: target.profile,
              providerDefinitions: input.providerDefinitions,
              env: input.env,
            });
            const model = target.model ?? settings.model;
            const resolved = await input.resolveProviderCredential!({ ...settings, model });
            return {
              provider: advisorProvider(
                createProviderFromConfig(resolved, input.providerDefinitions),
              ),
              model,
              destination: describeProviderDestination(settings, input.providerDefinitions),
            };
          },
        }),
    consent: createSettingsAdvisorConsentStore(input.userSettingsPath),
    ...(allowedProfiles !== undefined ? { allowedProfiles } : {}),
    killSwitch: isAdvisorKillSwitchOn(input.env),
  });
  if (controller.isRegistered()) return { controller, tool: createAdvisorTool(controller) };
  if (spec === undefined || isAdvisorKillSwitchOn(input.env)) return { controller };
  return {
    controller,
    notice: `Advisor "${formatAdvisorSpec(spec)}" is not allowed by your organization policy; starting without it.`,
  };
}
