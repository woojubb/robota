/**
 * A host that builds one provider for several sessions passes `execution: { providerOwnership: 'borrowed' }` and closes
 * the provider itself; a session shutting down must then leave it open, while an owning one closes it.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createScriptedProvider } from '@robota-sdk/agent-core/testing';

import { InteractiveSession } from '../interactive-session.js';
import { createTestFrameworkHost } from '../../testing/framework-host.js';

const testHost = createTestFrameworkHost();

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'framework-provider-ownership-')));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function shutdownWith(extra: Record<string, unknown>): Promise<ReturnType<typeof vi.fn>> {
  const { provider } = createScriptedProvider([]);
  const close = vi.fn(async () => {});
  (provider as unknown as { close: () => Promise<void> }).close = close;
  const session = new InteractiveSession({
    model: 'test-model',
    host: testHost,
    cwd: root,
    provider: provider as never,
    bare: true,
    defaultTools: [],
    permissionMode: 'bypassPermissions',
    ...extra,
  });
  await session.shutdown();
  return close;
}

describe('provider ownership of an interactive session', () => {
  it('does not close a borrowed provider when the session shuts down', async () => {
    expect(
      await shutdownWith({ execution: { providerOwnership: 'borrowed' } }),
    ).not.toHaveBeenCalled();
  });

  it('closes an owned provider, and the default is owned', async () => {
    expect(
      await shutdownWith({ execution: { providerOwnership: 'owned' } }),
    ).toHaveBeenCalledOnce();
    expect(await shutdownWith({})).toHaveBeenCalledOnce();
  });
});
