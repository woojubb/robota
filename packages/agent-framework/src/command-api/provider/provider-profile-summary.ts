/**
 * The Settings screen's "Providers & Models" list: every configured provider profile,
 * with its provider's plain label, its model's label, whether it is the one in use, and any known
 * credential problem.
 *
 * Reads the SAME merged settings and provider definitions `buildModelListSnapshot`
 * (`provider-model-catalog.ts`) does, so the two can never disagree about which profiles are
 * configured or what a model's label is — a profile listed here that has no model is exactly the one
 * `buildModelListSnapshot` would skip, so the Settings screen is the one place that can still show it
 * (with `model` absent) and offer fixing it via Edit.
 */

import { findProviderDefinition } from '@robota-sdk/agent-core';

import { resolveProviderEnvironment, type TProviderEnvironment } from './provider-environment.js';
import { providerCredentialIssue, type IProviderProfileSettings } from './provider-settings.js';
import type { TProviderDefinition } from '@robota-sdk/agent-core';
import type {
  ISettingsProviderProfile,
  ISettingsProvidersSection,
} from '@robota-sdk/agent-interface/session';

/** The provider's plain display name — never its internal `type` id, unless nothing else is known. */
function providerLabel(
  definition: TProviderDefinition | undefined,
  profile: IProviderProfileSettings,
): string {
  return definition?.displayName ?? profile.type ?? 'Unknown provider';
}

/** The catalog's display name for a configured model id, falling back to the raw id. */
function modelLabel(modelId: string, definition: TProviderDefinition | undefined): string {
  return definition?.modelCatalog?.find((entry) => entry.id === modelId)?.displayName ?? modelId;
}

/**
 * Every configured profile, in settings order (the Settings screen marks the current one with
 * `current` rather than reordering around it — unlike the model list's current-first order, which
 * exists only to break a same-id tie). `allowedProviders`, when set, is the org policy's allowlist of
 * profile names (`IOrgPolicy.allowedProviders`) — the same filter `buildModelListSnapshot` applies,
 * so Settings never offers managing a profile a switch would then refuse.
 */
export function buildProviderProfilesSnapshot(
  providers: Record<string, IProviderProfileSettings> | undefined,
  currentProfileName: string | undefined,
  providerDefinitions: readonly TProviderDefinition[],
  allowedProviders?: readonly string[],
  /** What `$ENV:` references resolve against (the host's startup snapshot); absent, every reference reads as unset. */
  environment?: TProviderEnvironment,
): ISettingsProvidersSection {
  const all = providers ?? {};
  const resolve = resolveProviderEnvironment(environment);
  const profiles: ISettingsProviderProfile[] = [];
  for (const name of Object.keys(all)) {
    if (allowedProviders !== undefined && !allowedProviders.includes(name)) continue;
    const profile = all[name];
    if (profile === undefined) continue;
    const definition =
      typeof profile.type === 'string'
        ? findProviderDefinition(providerDefinitions, profile.type)
        : undefined;
    const issue = providerCredentialIssue(profile, definition, resolve);
    profiles.push({
      name,
      providerLabel: providerLabel(definition, profile),
      ...(typeof profile.model === 'string' && profile.model.length > 0
        ? { model: { id: profile.model, label: modelLabel(profile.model, definition) } }
        : {}),
      current: name === currentProfileName,
      ...(issue && { connectionState: issue === 'missing' ? 'Key missing' : 'Key incompatible' }),
    });
  }
  return { profiles };
}
