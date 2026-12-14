import { ENV_REFERENCE_PREFIX, isEnvReference } from '@robota-sdk/agent-core';
import { executeModelCommand, executeProviderCommand } from '@robota-sdk/agent-product/command';
import { NATIVE_RUNTIME_PROVIDER_TYPE } from '@robota-sdk/agent-provider-native-runtime';

import type { IUserInteraction, TProviderDefinition } from '@robota-sdk/agent-core';
import type {
  ICommandHostContext,
  ICommandModule,
  IProviderCommandModuleOptions,
  IProviderCommandSettingsAdapter,
  TProviderSettingsDocument,
} from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';

interface INativeProfileCommandPolicy {
  readonly cliName: string;
  projectSettings(next: TProviderSettingsDocument): TProviderSettingsDocument;
}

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
  policy: INativeProfileCommandPolicy,
  execute: (settings: IProviderCommandSettingsAdapter) => Promise<ICommandResult>,
): Promise<ICommandResult> {
  let nativeWrite: { next: TProviderSettingsDocument; target: string; merged: string } | undefined;
  const result = await execute({
    ...settings,
    writeTargetSettings(next) {
      const merged = settings.readMergedSettings();
      const target = settings.readTargetSettings();
      const projected = policy.projectSettings(next);
      const nativeSelections = [next.currentProvider, merged.currentProvider].filter(
        (name): name is string =>
          name !== undefined &&
          (projected.providers?.[name]?.type === NATIVE_RUNTIME_PROVIDER_TYPE ||
            merged.providers?.[name]?.type === NATIVE_RUNTIME_PROVIDER_TYPE),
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
    (nativeWrite === undefined
      ? settings.readMergedSettings()
      : policy.projectSettings(nativeWrite.next)
    ).providers?.[switchAction.profileName]?.type === NATIVE_RUNTIME_PROVIDER_TYPE
  ) {
    return {
      success: false,
      message: `The native runtime cannot be switched in a running session. Configure it with \`${policy.cliName} --configure\` or start a new session with \`${policy.cliName} --provider <profile>\`.`,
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

function runModelCommand(
  context: ICommandHostContext,
  args: string,
  options: IProviderCommandModuleOptions,
  policy: INativeProfileCommandPolicy,
): Promise<ICommandResult> {
  const session = context.getSession();
  const active: unknown =
    'getExecutionProvider' in session && typeof session.getExecutionProvider === 'function'
      ? session.getExecutionProvider()
      : undefined;
  const native =
    typeof active === 'object' &&
    active !== null &&
    'kind' in active &&
    active.kind === 'managed-run' &&
    'name' in active &&
    active.name === NATIVE_RUNTIME_PROVIDER_TYPE;
  if (!native)
    return guardNativeSelectionWrite(options.settings, policy, (settings) =>
      executeModelCommand(context, args, { ...options, settings }),
    );

  let unchanged = false;
  return guardNativeSelectionWrite(options.settings, policy, (settings) =>
    executeModelCommand(
      {
        ...context,
        getUserInteraction: () => context.getUserInteraction(),
        getSession: () => ({
          ...session,
          getModelId: () => session.getModelId(),
          getExecutionCapabilities: () => session.getExecutionCapabilities(),
          applyModelOptions(update) {
            if (update.model !== session.getModelId())
              throw new Error(
                `Start a new session with \`${policy.cliName} --provider <profile> --model <model>\` to change the native model.`,
              );
            unchanged = true;
          },
        }),
      },
      args,
      {
        ...options,
        settings: {
          ...settings,
          writeTargetSettings(next) {
            if (!unchanged) settings.writeTargetSettings(next);
          },
        },
      },
    ),
  );
}

export function withNativeProfileCommands(
  modules: readonly ICommandModule[],
  options: IProviderCommandModuleOptions,
  policy: INativeProfileCommandPolicy,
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
                      return runModelCommand(context, args, options, policy);
                    }
                    const interaction = withNativeCredentialReferencePrompt(
                      context.getUserInteraction(),
                      options.providerDefinitions,
                    );
                    try {
                      return await guardNativeSelectionWrite(options.settings, policy, (settings) =>
                        executeProviderCommand(
                          {
                            ...context,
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
