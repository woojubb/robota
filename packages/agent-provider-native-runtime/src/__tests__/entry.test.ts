import { describe, expect, it } from 'vitest';

import * as entry from '../index.js';

import type { INativeRuntimeDefinitionOptions, INativeRuntimeLoopbackFixture } from '../index.js';

// The type names are checked by the compiler through this import; only values exist at run time.
export type TEntryTypes = [INativeRuntimeDefinitionOptions, INativeRuntimeLoopbackFixture];

describe('package entry', () => {
  it('exposes exactly the provider type and the definition factory at run time', () => {
    expect(Object.keys(entry).sort()).toEqual([
      'NATIVE_RUNTIME_PROVIDER_TYPE',
      'createNativeRuntimeProviderDefinition',
    ]);
  });
});
