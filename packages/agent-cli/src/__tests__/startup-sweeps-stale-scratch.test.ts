/**
 * A start removes the scratch directories a process that died left in the state root. No exit
 * handler can: the process never ran one, and the conversation content in those directories would
 * otherwise stay on disk. Drives the real entry point in print mode as the run that finds them.
 */
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

import {
  holdProcessScopedDirectory,
  leaveProcessScopedDirectory,
} from '@robota-sdk/agent-os/node-lock/testing';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { startCli } from '../cli.js';
import { createTestProductRuntime } from './helpers/product-runtime.js';
import { removeTestHome, startTestHomeBroker } from './helpers/test-home.js';

import type { IProviderDefinition } from '@robota-sdk/agent-core';
import { scriptedReplies } from './helpers/scripted-replies.js';

const originalArgv = process.argv;
const originalHome = process.env.HOME;
const originalKey = process.env['PRODUCT_SCRATCH_SWEEP_TEST_KEY'];
const roots: string[] = [];

const providerDefinition: IProviderDefinition = {
  type: 'scratch-sweep-test',
  defaults: { model: 'test-model', apiKey: '$ENV:PRODUCT_SCRATCH_SWEEP_TEST_KEY' },
  requiresApiKey: true,
  createProvider: () => scriptedReplies('a reply').provider,
};

function tempRoot(prefix: string): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(root);
  return root;
}

beforeEach(() => {
  process.env['PRODUCT_SCRATCH_SWEEP_TEST_KEY'] = 'test-only-key';
});

afterEach(async () => {
  vi.restoreAllMocks();
  process.argv = originalArgv;
  process.env.HOME = originalHome;
  if (originalKey === undefined) delete process.env['PRODUCT_SCRATCH_SWEEP_TEST_KEY'];
  else process.env['PRODUCT_SCRATCH_SWEEP_TEST_KEY'] = originalKey;
  for (const root of roots.splice(0)) await removeTestHome(root);
});

describe('starting a print run', () => {
  it('removes the scratch directories a dead process left in the state root and keeps a live one', async () => {
    const home = tempRoot('test-product-scratch-sweep-home-');
    const project = tempRoot('test-product-scratch-sweep-project-');
    process.env.HOME = home;
    const productRuntime = createTestProductRuntime('test-product', {
      HOME: home,
      PRODUCT_SCRATCH_SWEEP_TEST_KEY: 'test-only-key',
    });
    await startTestHomeBroker(home, productRuntime);
    const { spill, editor } = productRuntime.layout.userPaths;
    const editorPrefix = basename(productRuntime.vocabulary.editorTemporaryDirectoryPrefix);
    // Scratch holding conversation content: of runs that ended, and of one that still runs.
    const stale = [
      leaveProcessScopedDirectory(spill, 'agent-tool-results-'),
      leaveProcessScopedDirectory(editor, editorPrefix),
    ];
    const live = holdProcessScopedDirectory(spill, 'agent-tool-results-', {}, 'live01');
    onTestFinished(() => live.abandon());
    vi.spyOn(process, 'cwd').mockReturnValue(project);
    vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit:${String(code ?? 0)}`);
    }) as never);
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    process.argv = ['node', 'test-product', '-p', 'say hello'];

    await expect(
      startCli({ productRuntime, providerDefinitions: [providerDefinition] }),
    ).rejects.toThrow('process.exit:0');

    for (const directory of stale) expect(existsSync(directory), directory).toBe(false);
    expect(existsSync(live.path)).toBe(true);
  });
});
