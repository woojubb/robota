import { MODEL_EFFORT_VALUES, selectAction } from '@robota-sdk/agent-core';
import { EFFORT_LEVEL_LABELS, parseModelEffort } from '@robota-sdk/agent-framework';

import type {
  ICommandHostAdapterAccess,
  ICommandHostSessionAccess,
  ICommandHostUserInteraction,
  ICommandHostWorkspace,
  TEffortSelection,
} from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';
import type { IModelEffortCapability, TModelEffort } from '@robota-sdk/agent-core';

/** Every selection the command knows; the active model narrows it when the command runs. */
export const EFFORT_SELECTIONS: readonly TEffortSelection[] = ['auto', ...MODEL_EFFORT_VALUES];

const NO_EFFORT_LEVELS = 'This model has no effort levels, so it uses its default.';

/** What the active model offers, or none when it states no usable effort table entry. */
function effortChoices(
  capability: IModelEffortCapability | undefined,
): readonly TEffortSelection[] {
  if (capability === undefined) return [];
  const { supportedEfforts, defaultEffort } = capability;
  if (defaultEffort !== undefined && !supportedEfforts.includes(defaultEffort)) return [];
  return ['auto', ...supportedEfforts];
}

/** The tier the selection means for this model: `auto` is the model's own default, null if not stated. */
function effectiveEffort(
  selection: TEffortSelection,
  capability: IModelEffortCapability,
): TModelEffort | null {
  if (selection === 'auto') return capability.defaultEffort ?? null;
  return capability.supportedEfforts.includes(selection) ? selection : null;
}

function formatEffortMessage(
  selection: TEffortSelection,
  capability: IModelEffortCapability,
): string {
  const effective = effectiveEffort(selection, capability);
  if (selection === 'auto') {
    return effective === null ? 'Effort: Auto' : `Effort: Auto (${EFFORT_LEVEL_LABELS[effective]})`;
  }
  if (effective === null) {
    return `Effort: ${EFFORT_LEVEL_LABELS[selection]}, which this model does not offer (it supports: ${effortChoices(capability).join(', ')}).`;
  }
  return `Effort: ${EFFORT_LEVEL_LABELS[selection]}`;
}

function effortData(
  selection: TEffortSelection,
  capability: IModelEffortCapability,
): ICommandResult['data'] {
  const effective = effectiveEffort(selection, capability);
  return {
    effort: {
      selection,
      effective,
      disposition:
        selection === 'auto' ? 'model-default' : effective === null ? 'not-applied' : 'exact',
    },
  };
}

async function askForEffort(
  context: ICommandHostUserInteraction,
  choices: readonly TEffortSelection[],
): Promise<TEffortSelection | undefined> {
  const interaction = context.getUserInteraction();
  if (interaction === undefined) return undefined;
  const response = await interaction.ask(
    selectAction(
      'effort',
      'Select model effort',
      choices.map((value) => ({ value, label: EFFORT_LEVEL_LABELS[value] })),
    ),
  );
  const selected = response.type === 'answer' ? response.values[0] : undefined;
  return parseModelEffort(selected, '/effort');
}

function persistEffortSelection(
  context: ICommandHostAdapterAccess,
  selection: TEffortSelection,
): void {
  const settings = context.getCommandHostAdapters?.().settings;
  if (settings === undefined || selection === 'max') return;
  const current = settings.read();
  if (selection === 'auto') {
    const { effort: _effort, ...withoutEffort } = current;
    settings.write(withoutEffort);
    return;
  }
  settings.write({ ...current, effort: selection });
}

/**
 * Reads the session's selection and what its serving provider declares for the active model when it
 * runs, so the choices and the reported tier follow `/model` with nothing to keep in step.
 */
export async function executeEffortCommand(
  context: ICommandHostAdapterAccess &
    ICommandHostSessionAccess &
    ICommandHostUserInteraction &
    ICommandHostWorkspace,
  args: string,
): Promise<ICommandResult> {
  const session = context.getSession();
  const capability = session.getModelEffortCapability();
  const choices = effortChoices(capability);
  if (capability === undefined || choices.length === 0) {
    return { message: NO_EFFORT_LEVELS, success: args.trim() === '' };
  }

  let requested: TEffortSelection | undefined;
  try {
    requested = parseModelEffort(args.trim() || undefined, '/effort');
    if (requested === undefined) requested = await askForEffort(context, choices);
  } catch (error) {
    return { message: error instanceof Error ? error.message : String(error), success: false };
  }

  if (requested === undefined) {
    const current = session.getModelEffort();
    return {
      message: formatEffortMessage(current, capability),
      success: true,
      data: effortData(current, capability),
    };
  }
  if (!choices.includes(requested)) {
    return {
      message: `This model supports these effort levels: ${choices.join(', ')}.`,
      success: false,
    };
  }

  try {
    await session.applyModelOptions({ effort: requested });
    if (context.getCommandInvocationSource() === 'user') {
      persistEffortSelection(context, requested);
    }
  } catch (error) {
    return {
      message: `Model effort was not applied: ${error instanceof Error ? error.message : String(error)}`,
      success: false,
    };
  }

  return {
    message: formatEffortMessage(requested, capability),
    success: true,
    data: effortData(requested, capability),
  };
}
