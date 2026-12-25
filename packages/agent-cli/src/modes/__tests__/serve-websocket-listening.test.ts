/** What `--serve` says about the address its WebSocket listener is bound to, and to whom. */
import { afterEach, expect, it, vi } from 'vitest';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';

import type { IServeModeOptions } from '../serve-mode.js';

vi.mock('@robota-sdk/agent-framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-framework')>()),
  // The host starts while a stop is already asked for, so the run ends once it has said what it says.
  startRuntimeHost: async () => {
    process.listeners('SIGTERM').at(-1)!('SIGTERM');
    return {
      session: { current: {} },
      shutdown: async () => undefined,
      waitForCompletion: async () => [],
      waitForFailure: () => new Promise(() => undefined),
    };
  },
}));

const { runServeMode } = await import('../serve-mode.js');

afterEach(() => vi.restoreAllMocks());

async function stderrOf(
  args: Partial<IServeModeOptions['args']>,
  webSocketUrl: string | undefined,
): Promise<string> {
  const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  await runServeMode({
    host: createTestFrameworkHost(),
    productRuntime: createTestProductRuntime(),
    cwd: '/work/project',
    args,
    providerOptions: { provider: {} },
    sessionStore: undefined,
    backgroundTaskRunners: [],
    commandModules: [],
    commandHostAdapters: {},
    transportRegistry: {},
    preset: {},
    getMonitorWsUrl: () => webSocketUrl,
  } as unknown as IServeModeOptions);
  return write.mock.calls.map(([text]) => String(text)).join('');
}

it('names the bound address without its token', async () => {
  expect(await stderrOf({}, 'ws://127.0.0.1:43127?token=launch-token')).toBe(
    'WebSocket listening on ws://127.0.0.1:43127\n',
  );
});

it('says nothing when the listener is not served', async () => {
  expect(await stderrOf({}, undefined)).toBe('');
});

it('says nothing to a launcher, which shows stderr as the reason of a failed start', async () => {
  const supervised = { supervisedSessionId: '8bf9bc27-d773-4e88-b88f-f7a43e9eb1f4' };
  expect(await stderrOf(supervised, 'ws://127.0.0.1:43127?token=launch-token')).toBe('');
});
