import { createTestProductRuntime } from './helpers/product-runtime.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

const runner = vi.hoisted(() => ({ runSubagentWorkerMain: vi.fn() }));
const core = vi.hoisted(() => ({ startCliCore: vi.fn(async () => undefined) }));

vi.mock('@robota-sdk/agent-subagent-runner', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-subagent-runner')>()),
  runSubagentWorkerMain: runner.runSubagentWorkerMain,
}));
vi.mock('../cli-core.js', () => ({ startCliCore: core.startCliCore }));

const { SUBAGENT_WORKER_MODE_FLAG } = await import('@robota-sdk/agent-subagent-runner');
const { startCli } = await import('../cli.js');

describe('startCli({ productRuntime: createTestProductRuntime() }) from an embedder’s own entry', () => {
  const argv = process.argv;
  afterEach(() => {
    process.argv = argv;
    vi.clearAllMocks();
  });

  it('runs the subagent worker when started again as one, instead of a second CLI', async () => {
    process.argv = ['node', '/embedder/entry.js', SUBAGENT_WORKER_MODE_FLAG];

    const called = new Promise<void>((resolve) => {
      runner.runSubagentWorkerMain.mockImplementationOnce(() => resolve());
    });
    let settled = false;
    const started = startCli({ productRuntime: createTestProductRuntime() }).finally(() => {
      settled = true;
    });
    // `startCli` ending without the worker call ends the wait too.
    await Promise.race([called, started]);
    // The call is made synchronously, so a `startCli` that returns after it has done so by now.
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(runner.runSubagentWorkerMain).toHaveBeenCalledTimes(1);
    expect(core.startCliCore).not.toHaveBeenCalled();
    // The worker ends the process; code after `await startCli({ productRuntime: createTestProductRuntime() })` must not run in the child.
    expect(settled).toBe(false);
  });

  it('treats the worker flag after `--` as text and starts the CLI', async () => {
    process.argv = ['node', '/embedder/entry.js', '-p', '--', SUBAGENT_WORKER_MODE_FLAG];

    await startCli({ productRuntime: createTestProductRuntime() });

    expect(core.startCliCore).toHaveBeenCalledTimes(1);
    expect(runner.runSubagentWorkerMain).not.toHaveBeenCalled();
  });

  it('starts the CLI otherwise', async () => {
    process.argv = ['node', '/embedder/entry.js'];

    await startCli({ productRuntime: createTestProductRuntime() });

    expect(core.startCliCore).toHaveBeenCalledTimes(1);
    expect(runner.runSubagentWorkerMain).not.toHaveBeenCalled();
  });
});
