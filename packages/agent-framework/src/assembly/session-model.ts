import { ProviderConfigError } from '../config/provider-config-error.js';

import type { ICreateSessionOptions } from './create-session-types.js';

/**
 * The model a session is assembled with: the option, else the current provider profile's.
 *
 * The framework is provider-neutral and has no default model, so assembly fails by name when
 * neither the caller nor the settings name one, instead of sending one vendor's model name to
 * another.
 */
export function requireSessionModel(
  options: Pick<ICreateSessionOptions, 'model' | 'config'>,
): string {
  const model = options.model ?? options.config.provider?.model;
  if (model === undefined || model === '') {
    throw new ProviderConfigError(
      'createSession requires a model: pass `model`, or name one in the current provider profile ' +
        'of the settings. The framework has no default model.',
    );
  }
  return model;
}
