import { startCliEntry } from './cli-entry.js';
import { bindProductArtifact } from './product/consumer-artifact.js';

import type { IStartCliOptions } from './startup/cli-options-types.js';
import type { ICliRuntimeContext } from './product/runtime-context.js';
import type { IProductCliArtifact } from './product/artifact.js';

export type { IProductCliArtifact } from './product/artifact.js';

export interface IProductCliHost {
  /** Resolve and validate the exact invocation without launching a session. */
  resolveRuntime(options?: IStartCliOptions): ICliRuntimeContext;
  /** Run the full CLI, including daemon and worker modes when this entry is re-executed. */
  run(options?: IStartCliOptions): Promise<void>;
}

export function createProductCliHost(input: IProductCliArtifact): IProductCliHost {
  const { prepare, resolveRuntime } = bindProductArtifact(input);
  return Object.freeze({
    resolveRuntime,
    run: (options?: IStartCliOptions) => startCliEntry(prepare(options)),
  });
}
