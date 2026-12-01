import { ENV_REFERENCE_PREFIX, isEnvReference } from '@robota-sdk/agent-core';
import { executeModelCommand, executeProviderCommand } from '@robota-sdk/agent-product/command';
import { NATIVE_RUNTIME_PROVIDER_TYPE } from '@robota-sdk/agent-provider-native-runtime';

import type { IUserInteraction, TProviderDefinition } from '@robota-sdk/agent-core';
import type {
  ICommandModule,
  IProviderCommandModuleOptions,
  IProviderCommandSettingsAdapter,
  TProviderSettingsDocument,
} from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';

class NativeCredentialReferenceRequiredError extends Error {
  constructor() {
    super(
      'Enter the native runtime credential as $ENV:VARIABLE_NAME, and set that variable before retrying.',
    );
  }
}

/** The shared setup resolves environment references without handing them to the acquisition host. */
export function withNativeCredentialReferencePrompt(
  interaction: IUserInteraction | undefined,
  providerDefinitions: readonly TProviderDefinition[],
): IUserInteraction | undefined {
  const native = providerDefinitions.find(({ type }) => type === NATIVE_RUNTIME_PROVIDER_TYPE);
  if (interaction === undefined || native === undefined) return interaction;
  const connectionTitle = `Connect with ${native.displayName ?? native.type}`;
  let nativeConnection = false;
  return {
    async ask(request, options) {
      if (request.id === 'provider-connection-method')
        nativeConnection = request.title === connectionTitle;
      if (!nativeConnection || request.id !== 'provider-connection-key')
        return interaction.ask(request, options);

      const response = await interaction.ask(
        {
          ...request,
          title: 'Native runtime credential reference ($ENV:VARIABLE_NAME)',
        },
        options,
      );
      if (response.type === 'answer') {
        const reference = response.text?.trim() ?? '';
        if (
          !isEnvReference(reference) ||
          reference.slice(ENV_REFERENCE_PREFIX.length).trim() === ''
        )
          throw new NativeCredentialReferenceRequiredError();
      }
      return response;
    },
  };
}

async function guardNativeSelectionWrite(
  settings: IProviderCommandSettingsAdapter,
  cliName: string,
  execute: (settings: IProviderCommandSettingsAdapter) => Promise<ICommandResult>,
): Promise<ICommandResult> {
  let nativeWrite: { next: TProviderSettingsDocument; target: string; merged: string } | undefined;
  const result = await execute({
    ...settings,
    writeTargetSettings(next) {
      const merged = settings.readMergedSettings();
      const target = settings.readTargetSettings();
      const nativeSelections = [next.currentProvider, merged.currentProvider].filter(
        (name): name is string =>
          name !== undefined &&
          (next.providers?.[name]?.type ?? merged.providers?.[name]?.type) ===
            NATIVE_RUNTIME_PROVIDER_TYPE,
      );
      if (nativeSelections.length > 0 && JSON.stringify(next) === JSON.stringify(target)) return;
      if (
        nativeSelections.some(
          (name) =>
            (name === next.currentProvider && next.currentProvider !== target.currentProvider) ||
            JSON.stringify(next.providers?.[name]) !== JSON.stringify(target.providers?.[name]),
        )
      ) {
        // Native setup accepts environment references alone. Other providers still commit their
        // writes synchronously inside their credential host transaction.
        nativeWrite = { next, target: JSON.stringify(target), merged: JSON.stringify(merged) };
        return;
      }
      settings.writeTargetSettings(next);
    },
  });
  if (!result.success) return result;
  const switchAction = result.hostActions?.find((action) => action.type === 'provider-hot-swap');
  if (
    switchAction?.type === 'provider-hot-swap' &&
    (nativeWrite?.next.providers?.[switchAction.profileName]?.type ??
      settings.readMergedSettings().providers?.[switchAction.profileName]?.type) ===
      NATIVE_RUNTIME_PROVIDER_TYPE
  ) {
    return {
      success: false,
      message: `The native runtime cannot be switched in a running session. Configure it with \`${cliName} --configure\` or start a new session with \`${cliName} --provider <profile>\`.`,
    };
  }
  if (nativeWrite === undefined) return result;
  if (
    nativeWrite.target !== JSON.stringify(settings.readTargetSettings()) ||
    nativeWrite.merged !== JSON.stringify(settings.readMergedSettings())
  ) {
    return {
      success: false,
      message: 'Provider settings changed before the update could be saved. Run the command again.',
    };
  }
  settings.writeTargetSettings(nativeWrite.next);
  return result;
}

export function withNativeProfileCommands(
  modules: readonly ICommandModule[],
  options: IProviderCommandModuleOptions,
  cliName: string,
): readonly ICommandModule[] {
  if (!options.providerDefinitions.some(({ type }) => type === NATIVE_RUNTIME_PROVIDER_TYPE))
    return modules;
  return modules.map((module) =>
    module.name !== 'agent-command-provider' && module.name !== 'agent-command-model'
      ? module
      : {
          ...module,
          systemCommands: module.systemCommands?.map((command) =>
            command.name !== 'provider' && command.name !== 'model'
              ? command
              : {
                  ...command,
                  async execute(context, args) {
                    if (command.name === 'model') {
                      return guardNativeSelectionWrite(options.settings, cliName, (settings) =>
                        executeModelCommand(context, args, { ...options, settings }),
                      );
                    }
                    const interaction = withNativeCredentialReferencePrompt(
                      context.getUserInteraction(),
                      options.providerDefinitions,
                    );
                    try {
                      return await guardNativeSelectionWrite(
                        options.settings,
                        cliName,
                        (settings) =>
                          executeProviderCommand(
                            {
                              getUserInteraction: () => interaction,
                              isSetupRequired: () => context.isSetupRequired?.() === true,
                            },
                            args,
                            { ...options, settings },
                          ),
                      );
                    } catch (error) {
                      if (!(error instanceof NativeCredentialReferenceRequiredError)) throw error;
                      return { success: false, message: error.message };
                    }
                  },
                },
          ),
        },
  );
}
