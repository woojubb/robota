import { EFFORT_SELECTIONS, executeEffortCommand } from './effort-command.js';

import { EFFORT_LEVEL_LABELS } from '@robota-sdk/agent-framework';

import type { ICommandModule, ISystemCommand } from '@robota-sdk/agent-framework';
import type { ICommand, ICommandSource } from '@robota-sdk/agent-interface/command';

/** The entry lists the whole selection vocabulary; the command validates against the active model when it runs. */
export function createEffortCommandEntry(): ICommand {
  return {
    name: 'effort',
    displayName: 'Model Effort',
    description: 'Show or change the model effort level',
    source: 'effort',
    argumentHint: EFFORT_SELECTIONS.join(' | '),
    subcommands: EFFORT_SELECTIONS.map((value) => ({
      name: value,
      displayName: EFFORT_LEVEL_LABELS[value],
      description:
        value === 'auto'
          ? 'Use the model default'
          : `Use ${EFFORT_LEVEL_LABELS[value].toLowerCase()} effort`,
      source: 'effort',
    })),
    // User-only: the effort tier is the user's cost/latency preference.
    modelInvocable: false,
  };
}

function createEffortSystemCommand(): ISystemCommand {
  const entry = createEffortCommandEntry();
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
        return { message: 'Only the user can change the model effort.', success: false };
      }
      return executeEffortCommand(context, args);
    },
  };
}

export class EffortCommandSource implements ICommandSource {
  readonly name = 'effort';

  getCommands(): ICommand[] {
    return [createEffortCommandEntry()];
  }
}

export function createEffortCommandModule(): ICommandModule {
  return {
    name: 'agent-command-effort',
    commandSources: [new EffortCommandSource()],
    systemCommands: [createEffortSystemCommand()],
  };
}
