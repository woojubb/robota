import type {
  ICommandHostSessionAccess,
  IProviderCommandModuleOptions,
  TProviderSettingsDocument,
} from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';

/**
 * Save the settings that name a provider and put that provider in place, in one step that leaves
 * nothing behind on refusal. Building the provider reads the saved profile, so the document is
 * written first; when the Session refuses the swap, the previous document is written back and the
 * refusal is reported. Returns `undefined` when the swap was accepted.
 */
export async function saveThenSwapProvider(
  host: ICommandHostSessionAccess,
  options: IProviderCommandModuleOptions,
  next: TProviderSettingsDocument,
  profileName: string,
  label: string,
): Promise<ICommandResult | undefined> {
  const previous = options.settings.readTargetSettings();
  options.settings.writeTargetSettings(next);
  try {
    await host.switchProvider(profileName);
    return undefined;
  } catch (error) {
    options.settings.writeTargetSettings(previous);
    return {
      success: false,
      message: `Could not switch to "${label}": ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
