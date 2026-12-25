/**
 * A run's scratch directories hold conversation content (spilled tool results, the editor buffer).
 * They must be gone however the run ends — a print run interrupted or hung up mid-turn, or a crash
 * that the CLI's crash policy rethrows — and the run must end exactly as it did before: death by the
 * same signal, or the same exit code.
 *
 * Each case runs the real source in a child process, because a signal's default action and Node's
 * fatal-exception exit are what is under test.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';
import { resolveSdk } from './helpers/sdk-url.js';
import {
  endSourceRuns,
  fromSource,
  spawnSourceRun,
  type ISourceRun,
} from './helpers/source-run.js';

const source = (relative: string): string =>
  pathToFileURL(fileURLToPath(new URL(relative, import.meta.url))).href;
const sdk = resolveSdk;
const roots: string[] = [];

afterEach(async () => {
  await endSourceRuns();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-scratch-end-')));
  roots.push(root);
  return root;
}

/** Run `entry`, which reads nothing from stdin, as a module in a process of its own. */
function runEntry(entry: string, options: { cwd: string; env: NodeJS.ProcessEnv }): ISourceRun {
  const run = spawnSourceRun(process.execPath, fromSource(entry), options);
  run.child.stdin.end();
  return run;
}

/** How the process ended, once everything it wrote has been read. */
async function endOf(run: ISourceRun): Promise<{ code: number | null; signal: string | null }> {
  const { status } = await run.ended;
  return { code: status, signal: run.child.signalCode };
}

describe('a crash the CLI crash policy rethrows', () => {
  it('removes the registered scratch directories and still exits with the fatal-handler code', async () => {
    const root = tempRoot();
    const parent = join(root, 'spill');
    const entry = join(root, 'crash-entry.mjs');
    writeFileSync(
      entry,
      [
        `import { installCliCrashPolicy } from ${JSON.stringify(source('../cli-crash-policy.ts'))};`,
        `import { removeDirectoryOnProcessExit } from ${JSON.stringify(sdk('@robota-sdk/agent-core/node'))};`,
        `import { createProcessScopedDirectory } from ${JSON.stringify(sdk('@robota-sdk/agent-os/node-lock'))};`,
        "import { writeFileSync } from 'node:fs';",
        "installCliCrashPolicy('test-product');",
        `const directory = createProcessScopedDirectory(${JSON.stringify(parent)}, 'agent-tool-results-').path;`,
        "writeFileSync(directory + '/result.txt', 'conversation content');",
        'removeDirectoryOnProcessExit(directory);',
        "setImmediate(() => { throw new Error('boom from a headless run'); });",
      ].join('\n'),
    );

    const run = runEntry(entry, { cwd: root, env: process.env });

    // 7: an `uncaughtException` handler threw — what the rethrowing crash policy has always produced.
    expect(await endOf(run), run.stderr()).toEqual({ code: 7, signal: null });
    expect(run.stderr()).toContain('boom from a headless run');
    expect(readdirSync(parent)).toEqual([]);
  });
});

// Windows has no such signals: a run ended from outside runs nothing more, and the next start sweeps what it left.
describe.skipIf(process.platform === 'win32')('a print run ended by a signal mid-turn', () => {
  for (const signal of ['SIGINT', 'SIGHUP'] as const) {
    it(`leaves no spilled result after ${signal} and still dies by ${signal}`, async () => {
      const root = tempRoot();
      const home = join(root, 'home');
      const project = join(root, 'project');
      mkdirSync(home);
      mkdirSync(project);
      const entry = join(root, 'print-entry.mjs');
      writeFileSync(
        entry,
        [
          "import { writeFileSync } from 'node:fs';",
          `import { startCli } from ${JSON.stringify(source('../cli.ts'))};`,
          `import { createTestProductRuntime } from ${JSON.stringify(source('./helpers/product-runtime.ts'))};`,
          `import { prepareSpillParentDirectory } from ${JSON.stringify(source('../startup/ephemeral-state.ts'))};`,
          `import { createNodeToolResultSpillStore } from ${JSON.stringify(sdk('@robota-sdk/agent-framework/node'))};`,
          `const productRuntime = createTestProductRuntime('test-product', { HOME: ${JSON.stringify(home)}, PRODUCT_SCRATCH_END_TEST_KEY: 'test-only-key' });`,
          'const providerDefinition = {',
          "  type: 'scratch-end-test',",
          "  defaults: { model: 'test-model', apiKey: '$ENV:PRODUCT_SCRATCH_END_TEST_KEY' },",
          '  requiresApiKey: true,',
          '  createProvider: () => ({',
          "    name: 'scratch-end-test',",
          "    version: 'test',",
          '    async chat() {',
          "      const store = createNodeToolResultSpillStore({ parentDirectory: prepareSpillParentDirectory(productRuntime), sealing: 'plain' });",
          "      await store.write('a spilled tool result');",
          "      process.stderr.write('spilled\\n');",
          '      return new Promise(() => {});',
          '    },',
          "    async generateResponse() { return { content: 'unused' }; },",
          '    supportsTools: () => true,',
          '    validateConfig: () => true,',
          '  }),',
          '};',
          // Nobody has trusted the project, so the run is Restricted either way. Said outright, it needs
          // no workspace broker, whose start the product bounds and which would outlive the run.
          "process.argv = ['node', 'test-product', '--restricted-workspace', '-p', 'say hello'];",
          'await startCli({ productRuntime, providerDefinitions: [providerDefinition] });',
          `writeFileSync(${JSON.stringify(join(root, 'spill-parent'))}, productRuntime.layout.userPaths.spill);`,
        ].join('\n'),
      );

      const run = runEntry(entry, {
        cwd: project,
        env: { ...process.env, HOME: home, PRODUCT_SCRATCH_END_TEST_KEY: 'test-only-key' },
      });
      await run.said(/^spilled$/mu);
      const spill = join(home, '.test-product', 'spill');
      expect(readdirSync(spill)).toHaveLength(1);
      run.child.kill(signal);

      expect(await endOf(run), run.stderr()).toEqual({ code: null, signal });
      expect(readdirSync(spill)).toEqual([]);
      expect(existsSync(join(root, 'spill-parent'))).toBe(false);
    });
  }
});
