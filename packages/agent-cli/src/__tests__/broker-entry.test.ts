/**
 * The entry a source run starts its workspace-root broker with. It is a process of the product's own,
 * so it applies the same-user inspection hardening first, as every entry does
 * (`cli-entry-hardening.test.ts` says why each has its own file). It is started once for each state
 * root, so it must not cost what loading the CLI costs.
 */
import { describe, expect, it, vi } from 'vitest';

const { cliLoaded, interfaceLoaded, hardenProduct, serveInternalRootBroker } = vi.hoisted(() => ({
  cliLoaded: vi.fn(),
  interfaceLoaded: vi.fn(),
  hardenProduct: vi.fn(),
  serveInternalRootBroker: vi.fn(),
}));

// The real call would change the test worker's own process.
vi.mock('../process-hardening.js', () => ({ hardenProductProcess: hardenProduct }));
// The shell every CLI entry reaches. This runs only when something the broker entry imports loads it.
vi.mock('../cli-core.js', () => {
  cliLoaded();
  return { startCliCore: vi.fn() };
});
// What text for a person is sanitized with. The entry reports to the process that started it instead.
vi.mock('@robota-sdk/agent-ui-terminal', () => {
  interfaceLoaded();
  return {};
});
vi.mock('../startup/workspace-root-broker-serve.js', async (importOriginal) => {
  await importOriginal();
  return { serveInternalRootBroker };
});

describe('the source broker entry', () => {
  it('hardens its process, then serves the broker its arguments name, without loading the CLI or its interface', async () => {
    await import('../broker-bin.js');

    expect(hardenProduct).toHaveBeenCalledTimes(1);
    expect(serveInternalRootBroker).toHaveBeenCalledExactlyOnceWith(process.argv);
    expect(hardenProduct.mock.invocationCallOrder[0]).toBeLessThan(
      serveInternalRootBroker.mock.invocationCallOrder[0] ?? 0,
    );
    expect(cliLoaded).not.toHaveBeenCalled();
    expect(interfaceLoaded).not.toHaveBeenCalled();
  });
});
