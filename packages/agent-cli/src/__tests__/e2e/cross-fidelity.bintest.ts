import { createBuiltInBinaryEnvironment, createBuiltInBinaryRuntime } from '../helpers/product-runtime.js';
import { removeTestHome, startTestHomeBroker } from '../helpers/test-home.js';
/**
 * Cross-fidelity proof that `IAgentDriver` is a real contract.
 *
 * The SAME scenario (`runScenario`) is written once against the `IAgentDriver` interface and run on
 * two independent implementers:
 *   - the in-process programmatic driver (`createProgrammaticAgent`, scripted provider), and
 *   - the built-binary driver (`createBinaryAgentDriver`, the real the product CLI in print/stream-json mode
 *     made deterministic by `--session-log`).
 * Both must observe the identical reply — proving the client-side contract holds across fidelities.
 *
 * Build-gated (`*.bintest.ts`, `test:bin` project): requires `pnpm --filter @robota-sdk/agent-cli build`.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { createProgrammaticAgent } from '@robota-sdk/agent-framework';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBinaryAgentDriver } from '../../testing/binary-agent-driver.js';
import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';

import type { IAgentDriver } from '@robota-sdk/agent-interface/session';

const testHost = createTestFrameworkHost();

const ANSWER = 'CROSS_FIDELITY_OK';
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cross-fidelity.jsonl');

/** One scenario, written against the contract — driver-agnostic. */
async function runScenario(driver: IAgentDriver): Promise<string | undefined> {
  await driver.start();
  await driver.send('hello');
  const last = driver.lastAssistantText();
  await driver.stop();
  return last;
}

function writeProviderSettings(homeDir: string): void {
  const dir = join(homeDir, '.robota');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      providers: {
        // Boots the CLI; --session-log swaps in the replay provider so the key is never used.
        anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'bin-dummy-key' },
      },
    }),
    'utf8',
  );
}

describe('IAgentDriver cross-fidelity', () => {
  let progCwd: string;
  let binCwd: string;
  let homeDir: string;

  beforeEach(async () => {
    progCwd = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-xf-prog-')));
    binCwd = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-xf-bin-')));
    homeDir = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-xf-home-')));
    writeProviderSettings(homeDir);
    await startTestHomeBroker(homeDir, createBuiltInBinaryRuntime(homeDir));
  });

  afterEach(async () => {
    for (const d of [progCwd, binCwd]) rmSync(d, { recursive: true, force: true });
    await removeTestHome(homeDir, createBuiltInBinaryRuntime(homeDir));
  });

  it('the same scenario observes the recorded reply via the programmatic AND binary drivers', async () => {
    // In-process implementer.
    const scripted = createScriptedProvider([{ text: ANSWER }]);
    const programmatic = createProgrammaticAgent({
      host: testHost, provider: scripted.provider, cwd: progCwd, model: 'claude-test-model',
    });
    const programmaticReply = await runScenario(programmatic);

    // Built-binary implementer (deterministic via --session-log).
    const binary = createBinaryAgentDriver({productRuntime: createBuiltInBinaryRuntime(homeDir),
      cwd: binCwd,
      sessionLog: FIXTURE,
      env: createBuiltInBinaryEnvironment(homeDir),
    });
    const binaryReply = await runScenario(binary);

    expect(programmaticReply).toBe(ANSWER);
    expect(binaryReply).toBe(ANSWER);
    // The contract holds across fidelities: identical observation in-process and on the real binary.
    expect(binaryReply).toBe(programmaticReply);
  });
});
