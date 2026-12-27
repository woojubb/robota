import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createTestProductRuntime } from './helpers/product-runtime.js';

const start = vi.hoisted(() => vi.fn(async () => undefined));
const diagnostics = vi.hoisted(() => vi.fn());
const harden = vi.hoisted(() => vi.fn(() => true));
const hardenProduct = vi.hoisted(() => vi.fn());
vi.mock('../cli.js', () => ({ startCli: start }));
vi.mock('../bootstrap-diagnostics.js', () => ({ installCliDiagnostics: diagnostics }));
// The real calls would change the test worker's own process.
vi.mock('../process-hardening.js', () => ({
  hardenProcessAgainstSameUserInspection: harden,
  hardenProductProcess: hardenProduct,
}));

vi.mock(import('../modes/unread-pipe.js'), () => ({
  leaveUnreadPipesAtExit: vi.fn(),
  writeWithoutWaiting: vi.fn(),
}));
import { leaveUnreadPipesAtExit } from '../modes/unread-pipe.js';
import { startCliEntry } from '../cli-entry.js';
import { formatCliImeHint } from '../cli-crash-policy.js';

afterEach(() => {
  vi.clearAllMocks();
});

describe('public complete CLI entry', () => {
  it('installs configured diagnostics and forwards the complete host options to existing dispatch', async () => {
    const productRuntime = createTestProductRuntime('cedar');
    const options = { productRuntime, commandModules: [] };
    await startCliEntry(options);
    expect(diagnostics).toHaveBeenCalledWith('cedar');
    expect(start).toHaveBeenCalledWith(options);
  });

  it('leaves the host process as it is: hardening belongs to the product executables', async () => {
    // A host that embeds this entry in-process decides for its own process; an undumpable host or one
    // whose SIGUSR1 no longer opens an inspector is a side effect it never asked for.
    const productRuntime = createTestProductRuntime('cedar');

    await startCliEntry({ productRuntime, commandModules: [] });

    expect(start).toHaveBeenCalledTimes(1);
    expect(hardenProduct).not.toHaveBeenCalled();
    expect(harden).not.toHaveBeenCalled();
  });

  it.each([
    { args: ['mcp', 'serve'], protocol: true },
    { args: ['acp'], protocol: true },
    { args: ['doctor'], protocol: false },
  ])('waits for the last error before leaving $args', async ({ args, protocol }) => {
    const argv = process.argv;
    process.argv = [...argv.slice(0, 2), ...args];
    onTestFinished(() => {
      process.argv = argv;
      vi.restoreAllMocks();
    });
    const pending = Promise.withResolvers<void>();
    let release!: () => void;
    const stderr = new Writable({
      write(line, _encoding, done) {
        if (line.length === 0) return done();
        release = done;
        pending.resolve();
      },
    });
    vi.spyOn(process, 'stderr', 'get').mockReturnValue(stderr as typeof process.stderr);
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    start.mockRejectedValueOnce(new Error('refused'));
    const run = startCliEntry({ productRuntime: createTestProductRuntime('cedar') });
    await pending.promise;
    expect(leaveUnreadPipesAtExit).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
    release();
    await run;
    expect(exit).toHaveBeenCalledWith(1);
    if (protocol) expect(leaveUnreadPipesAtExit).toHaveBeenCalledBefore(exit);
    else expect(leaveUnreadPipesAtExit).not.toHaveBeenCalled();
  });

  it('formats the interactive crash hint with the configured CLI name', () => {
    expect(formatCliImeHint('amber')).toContain('[amber] CJK/IME input error');
  });
});
