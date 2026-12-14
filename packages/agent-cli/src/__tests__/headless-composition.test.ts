import { describe, expect, it } from 'vitest';

import { createHeadlessWorkerComposition, headlessStartOptions } from '../headless-composition.js';
import { startProviderDefinitions } from '../product/provider-definitions.js';
import { resolveCliRuntimeContext } from '../startup/product-bootstrap.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';

describe('the desktop headless runtime offers the opt-in native runtime', () => {
  const productRuntime = createTestProductRuntime('test-product', {
    HOME: '/tmp/headless-composition-home',
    NATIVE_RUNTIME_ROOT: '/owner/runtime',
  });
  const types = (definitions: readonly { type: string }[]) => definitions.map(({ type }) => type);

  it('resolves the same set for the parent and for its worker', () => {
    const runtime = resolveCliRuntimeContext({ ...headlessStartOptions, productRuntime });
    const parent = startProviderDefinitions(headlessStartOptions, runtime);

    expect(types(parent)).toContain('native-runtime');
    expect(types(createHeadlessWorkerComposition(runtime).providerDefinitions)).toEqual(
      types(parent),
    );
    // The worker carries the root, so the child rebuilds the same registry.
    expect(runtime.forwardedEnvironment).toContain('NATIVE_RUNTIME_ROOT');
  });

  it('offers nothing extra where no install root is configured', () => {
    const bare = createTestProductRuntime('test-product', {
      HOME: '/tmp/headless-composition-home',
    });

    expect(types(startProviderDefinitions(headlessStartOptions, bare))).not.toContain(
      'native-runtime',
    );
  });
});
