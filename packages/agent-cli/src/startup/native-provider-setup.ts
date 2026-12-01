import { ENV_REFERENCE_PREFIX, isEnvReference } from '@robota-sdk/agent-core';
import { executeProviderCommand } from '@robota-sdk/agent-product/command';
import { NATIVE_RUNTIME_PROVIDER_TYPE } from '@robota-sdk/agent-provider-native-runtime';

import type { IUserInteraction, TProviderDefinition } from '@robota-sdk/agent-core';
import type { ICommandModule, IProviderCommandModuleOptions } from '@robota-sdk/agent-framework';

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

export function withNativeCredentialReferenceCommand(
  modules: readonly ICommandModule[],
  options: IProviderCommandModuleOptions,
): readonly ICommandModule[] {
  if (!options.providerDefinitions.some(({ type }) => type === NATIVE_RUNTIME_PROVIDER_TYPE))
    return modules;
  return modules.map((module) =>
    module.name !== 'agent-command-provider'
      ? module
      : {
          ...module,
          systemCommands: module.systemCommands?.map((command) =>
            command.name !== 'provider'
              ? command
              : {
                  ...command,
                  async execute(context, args) {
                    const interaction = withNativeCredentialReferencePrompt(
                      context.getUserInteraction(),
                      options.providerDefinitions,
                    );
                    try {
                      return await executeProviderCommand(
                        {
                          getUserInteraction: () => interaction,
                          isSetupRequired: () => context.isSetupRequired?.() === true,
                        },
                        args,
                        options,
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
