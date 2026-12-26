/**
 * A print run hands the provider and its execution (the journal it records in, the helper for its
 * side requests) to the headless channel as the one value `composeManagedRun` made, by reference.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import { OUTSIDE, OUTSIDE_SHOWN } from '../../__tests__/helpers/failing-interface.js';
import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { PRODUCT_MODEL_ALIASES } from '../../product/model-aliases.js';
import { runPrintMode } from '../print-mode.js';

const seen = vi.hoisted(() => vi.fn());
const turn = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@robota-sdk/agent-framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-framework')>()),
  HeadlessInteractionChannel: class {
    constructor(options: unknown) {
      seen(options);
    }

    run = turn;

    async runGoal(): Promise<void> {}

    getExitCode(): number {
      return 0;
    }
  },
}));

class ExitSentinel extends Error {}

const testHost = createTestFrameworkHost();
const UNSET_AFTER_COMMAND_ADAPTERS = 22;

async function runWith(providerOptions: unknown): Promise<void> {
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
      providerOptions,
      {},
      [],
      {},
      [],
      {},
      [],
      {},
      ...Array.from({ length: UNSET_AFTER_COMMAND_ADAPTERS }, () => undefined),
    ),
  ).rejects.toBeInstanceOf(ExitSentinel);
}

describe('print mode with a managed provider', () => {
  afterEach(() => {
    seen.mockClear();
    vi.restoreAllMocks();
  });

  it('gives the channel the managed provider and its execution, the same objects the composition made', async () => {
    const provider = { name: 'managed' };
    const execution = {
      journals: { name: 'journals' },
      helperProvider: { name: 'helper' },
      providerOwnership: 'borrowed',
    };

    await runWith({ provider, execution });

    const options = seen.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(options['provider']).toBe(provider);
    expect(options['execution']).toBe(execution);
  });

  it('passes no execution when the composition made none, and none of the old per-layer keys', async () => {
    await runWith({ provider: { name: 'model-step' } });

    const options = seen.mock.calls[0]?.[0] as Record<string, unknown>;
    expect('execution' in options).toBe(false);
    expect('executionJournals' in options).toBe(false);
    expect('helperProvider' in options).toBe(false);
    expect('providerOwnership' in options).toBe(false);
  });

  it.each([
    [
      'throws',
      (): Promise<void> => Promise.reject(new Error(`The provider refused: ${OUTSIDE}`)),
      1,
    ],
    [
      'reports it',
      async (): Promise<void> => {
        const { output } = seen.mock.calls[0]![0] as {
          output: { stderr: { write(text: string): void } };
        };
        output.stderr.write(`The provider refused: ${OUTSIDE}\n`);
      },
      0,
    ],
  ])(
    'prints why a run failed without the control sequences of outside text, when it %s',
    async (_how, run, code) => {
      const printed = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
      turn.mockImplementationOnce(run);

      await runWith({ provider: { name: 'model-step' } });

      expect(printed.mock.calls.map(([text]) => text)).toContain(
        `The provider refused: ${OUTSIDE_SHOWN}\n`,
      );
      expect(process.exit).toHaveBeenCalledWith(code);
    },
  );

  it('teaches the channel the product model aliases, and states the effort the result reports', async () => {
    await runWith({ provider: { name: 'model-step' } });

    const options = seen.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(options['modelAliases']).toBe(PRODUCT_MODEL_ALIASES);
    expect(options['reportEffort']).toBe(true);
  });
});
