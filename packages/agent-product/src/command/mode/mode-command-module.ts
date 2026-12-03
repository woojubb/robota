import {
  PERMISSION_MODE_COMMAND_DESCRIPTION,
  VALID_PERMISSION_MODES,
} from '@robota-sdk/agent-framework';

import { executeModeCommand, modeChoices } from './mode-command.js';

import type { TPermissionMode } from '@robota-sdk/agent-core';
import type { ICommandModule, ISystemCommand } from '@robota-sdk/agent-framework';
import type { ICommand, ICommandSource } from '@robota-sdk/agent-interface/command';

export function createModeCommandEntry(
  allowed: readonly TPermissionMode[] = VALID_PERMISSION_MODES,
): ICommand {
  return {
    name: 'mode',
    displayName: 'Interaction Mode',
    description: PERMISSION_MODE_COMMAND_DESCRIPTION,
    source: 'mode',
    argumentHint: allowed.join(' | '),
    subcommands: modeChoices(allowed),
    // User-only: changes the permission mode; permission widening is the user's.
    modelInvocable: false,
  };
}

function createModeSystemCommand(allowed: readonly TPermissionMode[]): ISystemCommand {
  const entry = createModeCommandEntry(allowed);
  return {
    name: entry.name,
    displayName: entry.displayName,
    description: entry.description,
    requiresPermission: false,
    userInvocable: true,
    modelInvocable: false,
    argumentHint: entry.argumentHint,
    subcommands: entry.subcommands,
    lifecycle: 'inline',
    execute: (context, args) => {
      if (context.getCommandInvocationSource() === 'model') {
        return { message: 'Only the user can change the permission mode.', success: false };
      }
      return executeModeCommand(context, args, allowed);
    },
  };
}

export class ModeCommandSource implements ICommandSource {
  readonly name = 'mode';

  constructor(private readonly allowed: readonly TPermissionMode[] = VALID_PERMISSION_MODES) {}

  getCommands(): ICommand[] {
    return [createModeCommandEntry(this.allowed)];
  }
}

export function createModeCommandModule(
  allowed: readonly TPermissionMode[] = VALID_PERMISSION_MODES,
): ICommandModule {
  return {
    name: 'agent-command-mode',
    commandSources: [new ModeCommandSource(allowed)],
    systemCommands: [createModeSystemCommand(allowed)],
  };
}
