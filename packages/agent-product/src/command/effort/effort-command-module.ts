import { effortChoices, EFFORT_LEVEL_LABELS, executeEffortCommand } from './effort-command.js';

import type { IModelEffortCapability } from '@robota-sdk/agent-core';
import type { ICommandModule, ISystemCommand } from '@robota-sdk/agent-framework';
import type { ICommand, ICommandSource } from '@robota-sdk/agent-interface/command';

export function createEffortCommandEntry(capability?: IModelEffortCapability | null): ICommand {
  const choices = effortChoices(capability);
  return {
    name: 'effort',
    displayName: 'Model Effort',
    description:
      choices.length === 0
        ? 'Show the model’s effort behavior'
        : 'Show or change the model effort level',
    source: 'effort',
    ...(choices.length > 0 && { argumentHint: choices.join(' | ') }),
    ...(capability !== undefined && {
      subcommands: choices.map((value) => ({
        name: value,
        displayName: EFFORT_LEVEL_LABELS[value],
        description:
          value === 'auto'
            ? 'Use the model default'
            : `Use ${EFFORT_LEVEL_LABELS[value].toLowerCase()} effort`,
        source: 'effort',
      })),
    }),
    // User-only: the effort tier is the user's cost/latency preference.
    modelInvocable: false,
  };
}

function createEffortSystemCommand(capability?: IModelEffortCapability | null): ISystemCommand {
  const entry = createEffortCommandEntry(capability);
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
      return executeEffortCommand(context, args, capability);
    },
  };
}

export class EffortCommandSource implements ICommandSource {
  readonly name = 'effort';

  constructor(private readonly capability?: IModelEffortCapability | null) {}

  getCommands(): ICommand[] {
    return [createEffortCommandEntry(this.capability)];
  }
}

/** A null capability keeps the status command available and disables effort selection. */
export function createEffortCommandModule(
  capability?: IModelEffortCapability | null,
): ICommandModule {
  return {
    name: 'agent-command-effort',
    commandSources: [new EffortCommandSource(capability)],
    systemCommands: [createEffortSystemCommand(capability)],
  };
}
