/**
 * Provider factory error typing tests.
 *
 * Missing provider configuration must be a typed, catchable error class so the CLI can
 * map it to the documented exit code 3 without message matching.
 */

import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ProviderConfigError } from '../../../config/provider-config-error.js';
import { readProviderSettings } from '../provider-factory.js';

describe('readProviderSettings error typing', () => {
  let cwd: string | undefined;

  afterEach(() => {
    if (cwd) rmSync(cwd, { recursive: true, force: true });
    cwd = undefined;
  });

  it('throws ProviderConfigError when no provider configuration exists', () => {
    cwd = realpathSync(mkdtempSync(join(tmpdir(), 'agent-provider-factory-')));
    try {
      // `cwd` isolates the PROJECT settings and nothing else — the default list also
      // reads the developer's real `~/.agent/settings.json`, so "no configuration exists" has to be
      // stated rather than assumed of the host. `env: {}` closes the other environment-shaped input.
      readProviderSettings([], { env: {} });
      expect.unreachable('readProviderSettings must throw without configuration');
    } catch (error) {
      expect(error).toBeInstanceOf(ProviderConfigError);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('No provider configuration found');
      expect((error as Error).message).not.toContain('agent');
    }
  });
});
