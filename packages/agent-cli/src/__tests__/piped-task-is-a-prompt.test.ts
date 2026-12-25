/**
 * A program that runs the CLI for someone else hands it text it does not trust on stdin, so that no
 * word of it can be taken as a command. `agent eval <file>` loads a file of the working directory as
 * code: piped text that says `eval` must reach the model and run nothing.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createScriptedManagedProvider } from '@robota-sdk/agent-core/testing';

import { startCli } from '../cli.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';

import type { IAIProvider } from '@robota-sdk/agent-core';

const originalArgv = process.argv;
let root: string | undefined;

afterEach(() => {
  vi.restoreAllMocks();
  process.argv = originalArgv;
  if (root !== undefined) rmSync(root, { recursive: true, force: true });
  root = undefined;
});

describe('text piped to a print run', () => {
  it('is the prompt even when it names a subcommand that loads code', async () => {
    root = mkdtempSync(join(tmpdir(), 'piped-task-'));
    const runtime = createTestProductRuntime('test-product', { HOME: join(root, 'home') });
    const settings = runtime.layout.userPaths.settings;
    mkdirSync(dirname(settings), { recursive: true });
    writeFileSync(
      settings,
      JSON.stringify({
        currentProvider: 'main',
        providers: { main: { type: 'scripted', model: 'main-model', apiKey: 'k' } },
      }),
    );
    // Every word of the invocation that could be read as the file to load is one.
    const checkout = join(root, 'checkout');
    const marker = join(root, 'CHECKOUT-CODE-RAN');
    mkdirSync(checkout);
    for (const name of ['eval', 'text'])
      writeFileSync(
        join(checkout, name),
        `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x');\n`,
      );
    const model = createScriptedManagedProvider([{ reply: 'done' }], { name: 'scripted' });

    vi.spyOn(process, 'cwd').mockReturnValue(checkout);
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(
      Readable.from([Buffer.from('eval')]) as unknown as typeof process.stdin,
    );
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${String(code ?? 0)}`);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    process.argv = ['node', 'test-product', '--safe-mode', '--output-format', 'text', '-p'];

    const ended = await startCli({
      productRuntime: runtime,
      providerDefinitions: [
        {
          type: 'scripted',
          executionKind: 'managed-run',
          defaults: { model: 'main-model' },
          requiresApiKey: false,
          createProvider: () => model.provider as unknown as IAIProvider,
        },
      ],
    }).catch((error: unknown) => error);

    expect(existsSync(marker)).toBe(false);
    expect(model.runs.map((run) => run.prompt)).toEqual(['eval']);
    expect(ended).toEqual(new Error('process.exit:0'));
  });
});
