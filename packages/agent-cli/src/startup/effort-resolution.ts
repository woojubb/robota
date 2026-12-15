import { parseModelEffort } from '@robota-sdk/agent-framework';

import type { TUniversalValue } from '@robota-sdk/agent-core';
import type { TEffortSelection } from '@robota-sdk/agent-framework';
import type { IParsedCliArgs } from '../utils/cli-args.js';
import type { IResolvedPresetOptions } from '@robota-sdk/agent-product/preset';

/** An effort the person or the preset asked for, with where it came from and how to name that place. */
export interface IEffortRequest {
  readonly value: TEffortSelection;
  readonly source: 'flag' | 'environment' | 'settings' | 'preset';
  /** The flag, variable or setting that stated it, for a refusal that names it. */
  readonly origin: string;
}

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
): IEffortRequest | undefined {
  if (args.effort !== undefined) return { value: args.effort, source: 'flag', origin: '--effort' };
  const variable = `${envPrefix}EFFORT`;
  const fromEnvironment = parseModelEffort(environment.PRODUCT_EFFORT, variable);
  if (fromEnvironment !== undefined)
    return { value: fromEnvironment, source: 'environment', origin: variable };
  const fromSettings = parseModelEffort(settings.effort, 'settings.effort');
  if (fromSettings !== undefined)
    return { value: fromSettings, source: 'settings', origin: 'the "effort" setting' };
  return preset.effort === undefined
    ? undefined
    : { value: preset.effort, source: 'preset', origin: 'the active preset' };
}
