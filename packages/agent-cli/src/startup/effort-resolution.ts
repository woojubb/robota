import { parseModelEffort } from '@robota-sdk/agent-framework';

import type { TUniversalValue } from '@robota-sdk/agent-core';
import type {
  ICommandEffortAdapter,
  IModelEffortResolution,
  TEffortSelection,
} from '@robota-sdk/agent-framework';
import type { IParsedCliArgs } from '../utils/cli-args.js';
import type { IResolvedPresetOptions } from '@robota-sdk/agent-product/preset';

type TEffortFold = Pick<IModelEffortResolution, 'source'> & {
  selection: TEffortSelection | undefined;
};

/**
 * Settle the highest-priority selection that was given; none given is `auto`. The CLI folds its own
 * sources and builds the five-field object the pinned SDK consumes; a newer SDK reads effort from
 * the serving provider and ignores it.
 */
function foldEffort(
  candidates: readonly TEffortFold[],
  modelDefault: IModelEffortResolution['modelDefault'],
): IModelEffortResolution {
  const chosen = candidates.find((candidate) => candidate.selection !== undefined);
  const requested: TEffortSelection = chosen?.selection ?? 'auto';
  return {
    requested,
    effective: requested === 'auto' ? modelDefault : requested,
    source: chosen?.source ?? 'model-default',
    disposition: requested === 'auto' ? 'model-default' : 'applied',
    modelDefault,
  };
}

/**
 * Resolve all CLI-owned effort sources before any product surface is assembled. The environment is
 * the product runtime's, where the product's own alias of the variable is already folded into the
 * canonical name; `envPrefix` is that alias prefix, so an error names the variable the running
 * product accepts.
 */
export function resolveCliModelEffort(
  args: Pick<IParsedCliArgs, 'effort'>,
  environment: NodeJS.ProcessEnv,
  envPrefix: string,
  settings: Record<string, TUniversalValue>,
  preset: Pick<IResolvedPresetOptions, 'effort'>,
  modelDefault: IModelEffortResolution['modelDefault'] = 'high',
): IModelEffortResolution {
  return foldEffort(
    [
      { source: 'flag', selection: args.effort },
      {
        source: 'environment',
        selection: parseModelEffort(environment.PRODUCT_EFFORT, `${envPrefix}EFFORT`),
      },
      { source: 'settings', selection: parseModelEffort(settings.effort, 'settings.effort') },
      { source: 'preset', selection: preset.effort },
    ],
    modelDefault,
  );
}

/** Keep the live command state aligned with the startup-selected effort. */
export function createCliEffortAdapter(initial: IModelEffortResolution): ICommandEffortAdapter {
  let current = initial;
  return {
    getResolution: () => current,
    apply: async (selection: TEffortSelection, session) => {
      const next = foldEffort([{ source: 'command', selection }], current.modelDefault);
      await session.applyModelOptions({ effort: next.requested });
      current = next;
      return next;
    },
  };
}
