import { parseModelEffort } from '@robota-sdk/agent-framework';

import type { TUniversalValue } from '@robota-sdk/agent-core';
import type { TEffortSelection } from '@robota-sdk/agent-framework';
import type { IParsedCliArgs } from '../utils/cli-args.js';
import type { IResolvedPresetOptions } from '@robota-sdk/agent-product/preset';

/**
 * The highest-priority effort selection that was given: flag, then environment, then settings, then
 * the preset. None given is `undefined`, which asks for no effort setting; the serving provider
 * states the level it applies and reports it, so the CLI keeps no default of its own.
 *
 * The environment is the product runtime's, where the product's own alias of the variable is already
 * folded into the canonical name; `envPrefix` is that alias prefix, so an error names the variable
 * the running product accepts.
 */
export function resolveCliModelEffort(
  args: Pick<IParsedCliArgs, 'effort'>,
  environment: NodeJS.ProcessEnv,
  envPrefix: string,
  settings: Record<string, TUniversalValue>,
  preset: Pick<IResolvedPresetOptions, 'effort'>,
): TEffortSelection | undefined {
  return (
    args.effort ??
    parseModelEffort(environment.PRODUCT_EFFORT, `${envPrefix}EFFORT`) ??
    parseModelEffort(settings.effort, 'settings.effort') ??
    preset.effort
  );
}
