import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { removeTestHome, startTestHomeBroker } from '../../__tests__/helpers/test-home.js';
import { validateForwardedEnvironment } from '../../startup/early-forwarded-daemon.js';
import { resolveCliRuntimeContext } from '../../startup/product-bootstrap.js';
import { childProductEnvironment } from '../child-environment.js';
import { nativeRuntimeProviderAdditions } from '../native-runtime-additions.js';
import { productProviderDefinitions } from '../provider-definitions.js';
import { restartProductEnvironment } from '../restart-environment.js';
import { productChildProviderEnvironment } from '../subagent-composition.js';
import { createProductUserSettingsSources } from '../user-settings.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await removeTestHome(root);
});

function runtimeWith(declared: readonly string[] | undefined) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'entry-environment-')));
  roots.push(root);
  const productRuntime = createTestProductRuntime('test-product', {
    HOME: root,
    ENTRY_ROOT: '/entry/root',
    ENTRY_UNDECLARED: 'stays-home',
  });
  const providerAdditions =
    declared === undefined ? undefined : { definitions: () => [], childEnvironment: declared };
  return resolveCliRuntimeContext({
    productRuntime,
    ...(providerAdditions === undefined ? {} : { providerAdditions }),
  });
}

describe('the variables an entry declares reach every child and restart environment', () => {
  it('carries a declared variable, and only a declared one, into the child environment', () => {
    const runtime = runtimeWith(['ENTRY_ROOT']);

    const child = childProductEnvironment(runtime);
    expect(child['ENTRY_ROOT']).toBe('/entry/root');
    expect(child['ENTRY_UNDECLARED']).toBeUndefined();
  });

  it('carries it into the restart environment and the subagent worker environment', () => {
    const runtime = runtimeWith(['ENTRY_ROOT']);

    expect(
      restartProductEnvironment(
        runtime,
        createProductUserSettingsSources(runtime),
        productProviderDefinitions(),
      )['ENTRY_ROOT'],
    ).toBe('/entry/root');
    expect(
      productChildProviderEnvironment(runtime, { name: 'openai', model: 'm' }, [])['ENTRY_ROOT'],
    ).toBe('/entry/root');
  });

  it('carries nothing when the entry declares nothing', () => {
    const runtime = runtimeWith(undefined);

    expect(childProductEnvironment(runtime)['ENTRY_ROOT']).toBeUndefined();
    expect(
      restartProductEnvironment(
        runtime,
        createProductUserSettingsSources(runtime),
        productProviderDefinitions(),
      )['ENTRY_ROOT'],
    ).toBeUndefined();
  });

  it('keeps the declaration when the runtime is resolved again from its own options', () => {
    const runtime = runtimeWith(['ENTRY_ROOT']);
    const again = resolveCliRuntimeContext({
      productRuntime: runtime,
      providerAdditions: {
        definitions: () => [],
        childEnvironment: ['ENTRY_ROOT', 'ENTRY_SECOND'],
      },
    });

    expect(again.forwardedEnvironment).toEqual(['ENTRY_ROOT', 'ENTRY_SECOND']);
    expect(resolveCliRuntimeContext({ productRuntime: runtime })).toBe(runtime);
  });

  it('declares the native install root for the published entry and the secure forwarding admits it', async () => {
    expect(nativeRuntimeProviderAdditions.childEnvironment).toEqual(['NATIVE_RUNTIME_ROOT']);
    const runtime = runtimeWith(['ENTRY_ROOT']);
    await startTestHomeBroker(runtime.userHome!, runtime);
    await expect(
      validateForwardedEnvironment(runtime, productProviderDefinitions(), runtime.userHome!, true, {
        ENTRY_ROOT: '/entry/root',
      }),
    ).resolves.toBeUndefined();
    await expect(
      validateForwardedEnvironment(runtime, productProviderDefinitions(), runtime.userHome!, true, {
        ENTRY_UNDECLARED: 'stays-home',
      }),
    ).rejects.toThrow(/not admitted/i);
  });
});
