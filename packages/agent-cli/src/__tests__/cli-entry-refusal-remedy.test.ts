import { afterEach, describe, expect, it, vi } from 'vitest';
import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';
import { createTestProductRuntime } from './helpers/product-runtime.js';
import { composeSessionCapabilities } from '../startup/session-capabilities.js';

// The same refusal the CLI's startup composition throws for an explicit request the provider cannot serve.
const start = vi.hoisted(() => vi.fn());
vi.mock('../cli.js', () => ({ startCli: start }));
vi.mock('../bootstrap-diagnostics.js', () => ({ installCliDiagnostics: vi.fn() }));

import { startCliEntry } from '../cli-entry.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('a startup refusal reaches the person with its remedy', () => {
  it('prints the error sentence, then the remedy, and exits non-zero', async () => {
    start.mockImplementation(() => {
      composeSessionCapabilities({
        provider: createScriptedManagedProvider([{ reply: 'done' }], { name: 'x' }).provider,
        commandModules: [],
        memory: {},
        effort: { value: 'high', source: 'flag', origin: '--effort' },
        parallelSubagents: undefined,
        advisorOrigin: undefined,
        autoCompactThreshold: undefined,
      });
    });
    const written: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
      written.push(String(chunk));
      return true;
    });
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);

    await startCliEntry({ productRuntime: createTestProductRuntime('cedar'), commandModules: [] });

    const text = written.join('');
    expect(text).toContain('effort high (--effort) needs requestOptions');
    expect(text).toContain(
      'Remove that request, or choose a provider that accepts request options',
    );
    expect(text).toContain('`cedar --provider <profile>`');
    expect(exit).toHaveBeenCalledWith(1);
  });
});
