import { nativeRuntimeProviderAdditions } from './product/native-runtime-additions.js';
import {
  modelStepProviderDefinitions,
  startProviderDefinitions,
} from './product/provider-definitions.js';
import { createProductSubagentComposition } from './product/subagent-composition.js';

import type { ICliRuntimeContext } from './product/runtime-context.js';
import type { IStartCliOptions } from './startup/cli-options-types.js';

/** What the desktop's headless runtime adds to the product's provider set: the opt-in native runtime. */
export const headlessStartOptions: Pick<IStartCliOptions, 'providerAdditions'> = {
  providerAdditions: nativeRuntimeProviderAdditions,
};

/** The worker child of the headless runtime, built from the same set as its parent. */
export function createHeadlessWorkerComposition(runtime: ICliRuntimeContext) {
  return createProductSubagentComposition(
    runtime,
    modelStepProviderDefinitions(startProviderDefinitions(headlessStartOptions, runtime)),
  );
}
