/** The settings' routes: the model provider the agent runs on, and what the person may change. */
import { answers, get, put, takes } from '../base/contract/route.js';

export interface IProviderSettings {
  readonly type: string;
  readonly model: string;
  readonly baseURL?: string;
  readonly apiKeyEnv?: string;
}

export interface ISettings {
  readonly provider?: IProviderSettings;
  readonly activeProvider?: Pick<IProviderSettings, 'type' | 'model'>;
  /** The window a run on the active model is planned against, as the serving provider states it. */
  readonly contextWindow?: number;
  /** Present when nobody states a window for the active model: what that means and where to state it. */
  readonly contextWindowNote?: string;
  readonly providerManaged?: boolean;
  readonly providerRestartRequired?: boolean;
  readonly providerTypes: readonly string[];
  readonly stateDir: string;
  readonly browser: { readonly available: boolean };
}

export interface IProviderInput {
  readonly type: string;
  readonly model: string;
  readonly baseURL?: string;
  readonly apiKeyEnv?: string;
}

export const SETTINGS_ROUTES = {
  read: get('settings', answers<ISettings>()),
  saveProvider: put(
    'settings/provider',
    answers<{ readonly saved: true; readonly restartRequired: boolean }>(),
    takes<IProviderInput>(),
  ),
};
