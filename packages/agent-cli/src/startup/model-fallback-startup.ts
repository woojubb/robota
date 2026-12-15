/**
 * Put the model fallback chain in front of the session's provider.
 *
 * The chain comes from `--fallback-model` when it is given and from the `fallbackModel` setting
 * otherwise. Only this process's sessions and the in-process subagents that share its provider use
 * it; a child-process subagent is bound to one connection and runs without it.
 */

import {
  createLogger,
  ExecutionCapabilityError,
  executionCapabilities,
  modelStepProvider,
} from '@robota-sdk/agent-core';
import {
  applyModelFallback,
  describeModelFallback,
  readMergedProviderSettings,
  selectFallbackModelEntries,
} from '@robota-sdk/agent-framework';

import type {
  IAIProvider,
  TExecutionProvider,
  TProviderDefinition,
  IProviderDefinitionConfig,
  TProviderCredentialResolver,
} from '@robota-sdk/agent-core';
import type { IOrgPolicy, TSettingsSource } from '@robota-sdk/agent-framework';

const logger = createLogger('agent-cli:model-fallback');

export interface IApplyModelFallbackChainInput<P extends TExecutionProvider = IAIProvider> {
  provider: P;
  /** `--fallback-model`, already split; wins over the setting when given. */
  fallbackFlag: readonly string[] | undefined;
  settingsSources: readonly TSettingsSource[];
  /** The primary's resolved config, on the model the session runs. */
  primaryConfig: IProviderDefinitionConfig;
  /** `--provider`, when given. */
  providerOverride?: string;
  providerDefinitions: readonly TProviderDefinition[];
  environment?: Readonly<Record<string, string | undefined>>;
  resolveProviderCredential?: TProviderCredentialResolver;
  orgPolicy?: IOrgPolicy;
  /** Where a dropped entry is announced. */
  notice: (message: string) => void;
  /**
   * Also announce each move there. For print mode, which shows no turn history, so the note a
   * session adds to its history would never be seen.
   */
  announceMoves?: boolean;
}

/**
 * The provider to run sessions on: the one given, or a fallback chain over it. A chain moves a model
 * request to another model, so a chain configured for a provider that answers no model requests the
 * host sends is refused rather than ignored.
 */
export function applyModelFallbackChain<P extends TExecutionProvider>(
  input: IApplyModelFallbackChainInput<P>,
): P | IAIProvider {
  const settings = readMergedProviderSettings(input.settingsSources);
  const entries = selectFallbackModelEntries(input.fallbackFlag, settings);
  if (!executionCapabilities(input.provider).modelRequests) {
    if (entries.length === 0) return input.provider;
    throw new ExecutionCapabilityError(
      input.provider.name,
      'modelRequests',
      'a model fallback chain (remove --fallback-model or the fallbackModel setting)',
    );
  }
  const profile =
    input.primaryConfig.source === 'env-default'
      ? undefined
      : (input.providerOverride ?? settings.currentProvider);
  const { provider, notices } = applyModelFallback({
    provider: modelStepProvider(input.provider, 'a model fallback chain'),
    entries,
    settings,
    primary: { ...(profile !== undefined && { profile }), config: input.primaryConfig },
    providerDefinitions: input.providerDefinitions,
    ...(input.resolveProviderCredential !== undefined && {
      resolveCredential: input.resolveProviderCredential,
    }),
    ...(input.environment !== undefined && { environment: input.environment }),
    ...(input.orgPolicy?.allowedProviders !== undefined && {
      allowedProviders: input.orgPolicy.allowedProviders,
    }),
    providerOptions: {
      ...(input.announceMoves === true && {
        onFallback: (notice) => input.notice(describeModelFallback(notice)),
      }),
      onUnreachable: (target, error) =>
        logger.warn(
          `Fallback model ${target.ref.model} (${target.ref.provider}) could not be reached; trying the next one: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ),
    },
  });
  for (const message of notices) input.notice(message);
  return provider;
}
