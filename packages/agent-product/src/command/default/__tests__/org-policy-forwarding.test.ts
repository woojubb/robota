/**
 * The default command modules forward the org policy.
 *
 * `provider-command-profile-operations.ts` enforces `allowedProviders` on the `orgPolicy` it is
 * given, and through `createDefaultCommandModules` is how it is given one. `org-policy.test.ts`
 * covers that enforcement by constructing the provider module DIRECTLY with a policy, so it is
 * green whether or not anything upstream forwards one. This drives the same enforcement through the
 * factory, so it fails exactly when the forwarding is missing.
 *
 * There is deliberately no "the factory accepts an orgPolicy" case. At runtime JavaScript accepts an
 * undeclared extra property silently, so that assertion would pass whether or not the parameter
 * exists. The signature is the type checker's job.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { SystemCommandExecutor } from '@robota-sdk/agent-framework';
import { createTestCommandHost } from '@robota-sdk/agent-framework/testing';

import { createDefaultCommandModules } from '../default-command-modules.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';
import type {
  IOrgPolicy,
  IProviderCommandSettingsAdapter,
  TProviderSettingsDocument,
} from '@robota-sdk/agent-framework';

const providerDefinitions: readonly IProviderDefinition[] = ['anthropic', 'openai'].map((type) => ({
  type,
  displayName: type,
  defaults: { model: 'm', apiKey: `$ENV:${type.toUpperCase()}_API_KEY` },
  setupSteps: [],
  requiresApiKey: true,
  createProvider: () => {
    throw new Error('not used');
  },
}));

const SETTINGS: TProviderSettingsDocument = {
  currentProvider: 'anthropic',
  providers: {
    anthropic: { type: 'anthropic', model: 'm' },
    openai: { type: 'openai', model: 'm' },
  },
};

const adapter: IProviderCommandSettingsAdapter = {
  readMergedSettings: () => SETTINGS,
  readTargetSettings: () => ({}),
  writeTargetSettings: () => undefined,
};

/** User-local storage lives in a private per-run directory, never a fixed name under /tmp. */
const USER_LOCAL_STORAGE_ROOT = mkdtempSync(join(tmpdir(), 'agent-test-test-'));
afterAll(() => rmSync(USER_LOCAL_STORAGE_ROOT, { recursive: true, force: true }));

const POLICY: IOrgPolicy = { allowedProviders: ['anthropic'], adminContact: 'ops@example.com' };

/** Build the provider executor the way the PRODUCT does — through the default-modules factory. */
function executorThroughFactory(orgPolicy?: IOrgPolicy): SystemCommandExecutor {
  const { modules } = createDefaultCommandModules({
    cwd: '/work',
    userLocalStorageRoot: USER_LOCAL_STORAGE_ROOT,
    providerDefinitions,
    providerSettingsAdapter: adapter,
    ...(orgPolicy === undefined ? {} : { orgPolicy }),
  });
  const provider = modules.find((module) => module.name === 'agent-command-provider');
  if (provider === undefined) throw new Error('the provider command module was not built');
  return new SystemCommandExecutor([...(provider.systemCommands ?? [])]);
}

describe('the default command modules forward the org policy', () => {
  it('blocks a disallowed provider switch when a policy is supplied to the FACTORY', async () => {
    const result = await executorThroughFactory(POLICY).execute(
      'provider',
      createTestCommandHost(),
      'switch openai',
    );

    expect(result?.success).toBe(false);
    expect(result?.message).toContain('"openai" is not allowed');
    expect(result?.message).toContain('ops@example.com');
  });

  it('does not block when no policy is supplied — absence stays distinguishable', async () => {
    // The control. A factory that attached a policy of its own would satisfy the case above and
    // change behaviour for every user who has no org policy at all.
    const result = await executorThroughFactory().execute(
      'provider',
      createTestCommandHost(),
      'switch openai',
    );

    expect(result?.message ?? '').not.toContain('is not allowed');
  });
});
