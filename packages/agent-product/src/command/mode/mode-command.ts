import { selectAction } from '@robota-sdk/agent-core';
import {
  buildPermissionModeSubcommands,
  isPermissionMode,
  parsePermissionModeArgument,
  readCommandPermissionMode,
  VALID_PERMISSION_MODES,
} from '@robota-sdk/agent-framework';

import { tryWritePermissionMode } from '../permissions/permissions-command.js';

import type {
  ICommandHostAdapterAccess,
  ICommandHostSessionAccess,
  ICommandHostUserInteraction,
} from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';
import type { TPermissionMode } from '@robota-sdk/agent-core';

export function modeChoices(allowed: readonly TPermissionMode[]) {
  return buildPermissionModeSubcommands().filter((mode) =>
    allowed.some((name) => name === mode.name),
  );
}

/**
 * Ask the user to pick a permission mode inline. Returns the chosen mode name, or
 * `undefined` when no interactive renderer is attached or the user cancelled — the caller then reports
 * the current mode instead of changing it (never a silent guess).
 */
async function resolveModeViaAsk(
  context: ICommandHostUserInteraction,
  allowed: readonly TPermissionMode[],
): Promise<string | undefined> {
  const ui = context.getUserInteraction();
  if (!ui) return undefined;
  const options = modeChoices(allowed).map((sub) => ({
    value: sub.name,
    label: sub.displayName ?? sub.name,
    description: sub.description,
  }));
  const response = await ui.ask(selectAction('mode', 'Select interaction mode', options));
  return response.type === 'answer' ? response.values[0] : undefined;
}

export async function executeModeCommand(
  context: ICommandHostAdapterAccess & ICommandHostSessionAccess & ICommandHostUserInteraction,
  args: string,
  allowed: readonly TPermissionMode[] = VALID_PERMISSION_MODES,
): Promise<ICommandResult> {
  let arg: string | undefined = parsePermissionModeArgument(args);

  if (arg === undefined) {
    arg = await resolveModeViaAsk(context, allowed);
    if (arg === undefined) {
      // No interactive answer — report the current mode without changing it.
      const mode = readCommandPermissionMode(context);
      return { message: `Current mode: ${mode}`, success: true, data: { mode } };
    }
  }

  if (!isPermissionMode(arg) || !allowed.includes(arg)) {
    return {
      message: `Invalid mode. Valid: ${allowed.join(' | ')}`,
      success: false,
    };
  }

  const refused = tryWritePermissionMode(context, arg);
  if (refused !== undefined) return refused;
  return {
    message: `Permission mode set to: ${arg}`,
    success: true,
    data: { mode: arg },
  };
}
