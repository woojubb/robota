import { MODEL_EFFORT_VALUES, selectAction } from '@robota-sdk/agent-core';
import {
  EFFORT_LEVEL_LABELS,
  parseModelEffort,
  resolveModelEffort,
} from '@robota-sdk/agent-framework';

import type {
  ICommandHostAdapterAccess,
  ICommandHostAdapters,
  ICommandHostSessionAccess,
  ICommandHostUserInteraction,
  ICommandHostWorkspace,
  IModelEffortResolution,
  TEffortSelection,
} from '@robota-sdk/agent-framework';
import type { ICommandResult } from '@robota-sdk/agent-interface/command';
import type { IModelEffortCapability } from '@robota-sdk/agent-core';

const EFFORT_SELECTIONS: readonly TEffortSelection[] = ['auto', ...MODEL_EFFORT_VALUES];

export function effortChoices(
  capability: IModelEffortCapability | null | undefined,
): readonly TEffortSelection[] {
  if (capability === undefined) return EFFORT_SELECTIONS;
  if (capability === null || !capability.supportedEfforts.includes(capability.defaultEffort)) {
    return [];
  }
  return ['auto', ...capability.supportedEfforts];
}

/**
 * Re-exported for callers already importing it from here; the canonical definition moved
 * to `agent-framework` (`effort/effort-resolution.ts`) so headless `/goal` output (in that same
 * package) can use the same labels without a circular dependency on the `command` subpath.
 */
export { EFFORT_LEVEL_LABELS };

/**
 * Plain outcome text, replacing the earlier `Model effort: requested=…, effective=…,
 * source=…, disposition=…` internal-field dump. `not-applied` means the model has no matching native
 * control at all — the earlier fields carried no information a person could act on for that case, so
 * it gets its own plain sentence instead of a label.
 */
function formatEffortMessage(resolution: {
  requested: TEffortSelection;
  disposition: string;
}): string {
  if (resolution.disposition === 'not-applied') {
    return "This model doesn't support effort levels, so it will use its default.";
  }
  return `Effort: ${EFFORT_LEVEL_LABELS[resolution.requested]}`;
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

function readCurrentResolution(
  context: ICommandHostAdapterAccess & ICommandHostSessionAccess,
  capability?: IModelEffortCapability,
): IModelEffortResolution {
  const adapter = context.getCommandHostAdapters?.().effort;
  if (adapter !== undefined) return adapter.getResolution();
  const selection = context.getSession().getModelEffort();
  return resolveModelEffort({
    command: selection,
    modelDefault: capability?.defaultEffort ?? (selection === 'auto' ? 'high' : selection),
  });
}

function readAdapters(context: ICommandHostAdapterAccess): ICommandHostAdapters {
  return context.getCommandHostAdapters?.() ?? {};
}

function persistEffortSelection(
  context: ICommandHostAdapterAccess,
  selection: TEffortSelection,
): void {
  const settings = readAdapters(context).settings;
  if (settings === undefined || selection === 'max') return;
  const current = settings.read();
  if (selection === 'auto') {
    const { effort: _effort, ...withoutEffort } = current;
    settings.write(withoutEffort);
    return;
  }
  settings.write({ ...current, effort: selection });
}

export async function executeEffortCommand(
  context: ICommandHostAdapterAccess &
    ICommandHostSessionAccess &
    ICommandHostUserInteraction &
    ICommandHostWorkspace,
  args: string,
  capability?: IModelEffortCapability | null,
): Promise<ICommandResult> {
  const choices = effortChoices(capability);
  if (choices.length === 0) {
    return { message: 'This model uses its default effort.', success: args.trim() === '' };
  }
  let selection: TEffortSelection | undefined;
  try {
    selection = parseModelEffort(args.trim() || undefined, '/effort');
    if (selection === undefined) selection = await askForEffort(context, choices);
  } catch (error) {
    return { message: error instanceof Error ? error.message : String(error), success: false };
  }

  const current = readCurrentResolution(context, capability ?? undefined);
  if (selection === undefined) {
    return {
      message: formatEffortMessage(current),
      success: true,
      data: { effort: current },
    };
  }
  if (!choices.includes(selection)) {
    return {
      message: `This model supports these effort levels: ${choices.join(', ')}.`,
      success: false,
    };
  }

  const adapter = readAdapters(context).effort;
  let resolution;
  try {
    resolution =
      adapter === undefined
        ? resolveModelEffort({
            command: selection,
            modelDefault: capability?.defaultEffort ?? current.effective,
          })
        : await adapter.apply(selection, context.getSession());
    if (adapter === undefined) {
      await context.getSession().applyModelOptions({ effort: selection });
    }
    if (context.getCommandInvocationSource() === 'user') {
      persistEffortSelection(context, selection);
    }
  } catch (error) {
    return {
      message: `Model effort was not applied: ${error instanceof Error ? error.message : String(error)}`,
      success: false,
    };
  }

  return {
    message: formatEffortMessage(resolution),
    success: true,
    data: { effort: resolution },
  };
}
