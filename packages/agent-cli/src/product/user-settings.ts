import { join } from 'node:path';
import { NATIVE_RUNTIME_PROVIDER_TYPE } from '@robota-sdk/agent-provider-native-runtime';
import { isApiKeyPlaintext } from '@robota-sdk/agent-framework';
import { createNodeHostSettingsSource } from '@robota-sdk/agent-framework/node';
import type {
  IHostSettingsSource,
  ISettingsDocumentStore,
  TProviderSettingsDocument,
} from '@robota-sdk/agent-framework';
import type { ICliRuntimeContext } from './runtime-context.js';

const NATIVE_CREDENTIAL_REFERENCE_REQUIRED =
  'Native runtime credentials require a reference. Use --api-key-env <ENV_NAME> or $ENV:VARIABLE_NAME.';

export function productUserSettingsPath(runtime: ICliRuntimeContext): string {
  return runtime.layout.userPaths.settings;
}

export function assertNativeProviderCredentialReference(
  type: string | undefined,
  apiKey: string | undefined,
): void {
  if (type === NATIVE_RUNTIME_PROVIDER_TYPE && isApiKeyPlaintext(apiKey))
    throw new Error(NATIVE_CREDENTIAL_REFERENCE_REQUIRED);
}

/** Enforce the native credential contract for provider writes from startup and live commands. */
export function withNativeProviderSettingsPolicy(
  store: ISettingsDocumentStore,
): ISettingsDocumentStore {
  return {
    ...store,
    read: () => store.read(),
    write(settings) {
      const incoming = (settings as TProviderSettingsDocument).providers;
      for (const [name, profile] of Object.entries(incoming ?? {})) {
        if (
          profile?.type !== NATIVE_RUNTIME_PROVIDER_TYPE ||
          typeof profile.apiKey !== 'string' ||
          !isApiKeyPlaintext(profile.apiKey)
        )
          continue;
        const previous = (store.read() as TProviderSettingsDocument).providers?.[name];
        if (JSON.stringify(profile) !== JSON.stringify(previous))
          throw new Error(NATIVE_CREDENTIAL_REFERENCE_REQUIRED);
      }
      store.write(settings);
    },
  };
}

/** Explicit product settings plus the host-selected third-party compatibility layer. */
export function createProductUserSettingsSources(
  runtime: ICliRuntimeContext,
): readonly IHostSettingsSource[] {
  return [
    createNodeHostSettingsSource('user', productUserSettingsPath(runtime)),
    ...(runtime.userHome !== undefined
      ? (runtime.config.settings.sharedUserFiles ?? []).map((relativePath) =>
          createNodeHostSettingsSource('user', join(runtime.userHome!, relativePath)),
        )
      : []),
  ];
}
