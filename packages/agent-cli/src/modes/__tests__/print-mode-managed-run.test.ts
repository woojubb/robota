/**
 * A print run hands a managed provider, the journal it records in and the helper for its side requests
 * to the headless channel. Without them the channel receives neither key, so a model-step run is unchanged.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { runPrintMode } from '../print-mode.js';

const seen = vi.hoisted(() => vi.fn());

vi.mock('@robota-sdk/agent-framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-framework')>()),
  HeadlessInteractionChannel: class {
    constructor(options: unknown) {
      seen(options);
    }

    async run(): Promise<void> {}

    async runGoal(): Promise<void> {}

    getExitCode(): number {
      return 0;
    }
  },
}));

class ExitSentinel extends Error {}

const testHost = createTestFrameworkHost();
const UNSET_AFTER_COMMAND_ADAPTERS = 22;

async function runWith(provider: unknown, managedRun?: Record<string, unknown>): Promise<void> {
  vi.spyOn(process, 'exit').mockImplementation(() => {
    throw new ExitSentinel('exit');
  });
  const run = runPrintMode as unknown as (...params: unknown[]) => Promise<void>;
  await expect(
    run(
      createTestProductRuntime(),
      testHost,
      '/work',
      { positional: ['hello'], outputFormat: 'text' },
      provider,
      {},
      [],
      {},
      [],
      {},
      [],
      {},
      ...Array.from({ length: UNSET_AFTER_COMMAND_ADAPTERS }, () => undefined),
      managedRun,
    ),
  ).rejects.toBeInstanceOf(ExitSentinel);
}

describe('print mode with a managed provider', () => {
  afterEach(() => {
    seen.mockClear();
    vi.restoreAllMocks();
  });

  it('gives the channel the managed provider, its journal and its helper', async () => {
    const provider = { name: 'managed' };
    const executionJournals = { name: 'journals' };
    const helperProvider = { name: 'helper' };

    await runWith(provider, {
      executionJournals,
      helperProvider,
      providerOwnership: 'borrowed',
    });

    expect(seen.mock.calls[0]?.[0]).toMatchObject({
      provider,
      executionJournals,
      helperProvider,
      providerOwnership: 'borrowed',
    });
  });

  it('passes neither key when no journal and no helper were composed', async () => {
    await runWith({ name: 'managed' }, {});

    const options = seen.mock.calls[0]?.[0] as Record<string, unknown>;
    expect('executionJournals' in options).toBe(false);
    expect('helperProvider' in options).toBe(false);
    expect('providerOwnership' in options).toBe(false);
  });
});
