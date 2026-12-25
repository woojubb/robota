import { createBuiltInBinaryEnvironment } from '../helpers/product-runtime.js';
/**
 * Black-box e2e proving the BUILT binary can start a subagent worker.
 *
 * A worker resolved as a file beside the library that starts it works from source and fails in the
 * artifact: bundling `agent-subagent-runner` into `agent-cli/dist/node/bin.js` moves that directory
 * one package along, where no worker file is emitted, and the child dies with `Cannot find module`
 * before it can say anything. A unit test of the resolved path stays green through that.
 *
 * That is why this suite is build-gated rather than a unit test: the invariant is about the
 * ARTIFACT, and only an artifact can be asked.
 *
 * Coverage:
 * - the built binary, re-executed with the worker-mode flag, completes the IPC handshake
 *   — the step a worker that cannot be loaded never reaches;
 * - the same flag typed by hand, with no IPC channel, is refused loudly and non-zero
 *   (a worker that cannot report must not look started);
 * - the shipped bundle names no worker file at all, so there is no path left to get wrong.
 *
 * Deliberately NOT a full subagent run: that needs a model provider in the child. The handshake is
 * the whole of what the worker entry decides.
 *
 * Build-gated (`*.bintest.ts`, `test:bin` project): requires `pnpm --filter @robota-sdk/agent-cli build`.
 */
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';

import { describe, expect, it, onTestFinished } from 'vitest';

/** The built Node bundle. */
const BUILT_BUNDLE = fileURLToPath(new URL('../../../dist/node/bin.js', import.meta.url));
/** Kept in step with `SUBAGENT_WORKER_MODE_FLAG`; spelled out so the wire contract is visible here. */
const WORKER_MODE_FLAG = '--__agent-subagent-worker';
const MISUSE_EXIT_CODE = 2;

/** The built bundle in worker mode. The case ends it and removes its home when it is over. */
function startWorker(channel: readonly 'ipc'[]) {
  const home = mkdtempSync(join(tmpdir(), 'agent-worker-home-'));
  const child = spawn(process.execPath, [BUILT_BUNDLE, WORKER_MODE_FLAG], {
    stdio: ['ignore', 'ignore', 'pipe', ...channel],
    env: createBuiltInBinaryEnvironment(home),
  });
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk;
  });
  // `close` rather than `exit`: by then everything it wrote has been read.
  const closed = new Promise<number | null>((resolve) => child.once('close', resolve));
  onTestFinished(async () => {
    child.kill('SIGKILL');
    await closed;
    rmSync(home, { recursive: true, force: true });
  });
  return { child, closed, stderr: () => stderr };
}

/** The first message of a worker started over an IPC channel; a worker that ends without one fails. */
async function handshakeWithWorker(): Promise<{ message: unknown; stderr: string }> {
  const { child, closed, stderr } = startWorker(['ipc']);
  const message = await Promise.race([
    once(child, 'message').then(([first]: unknown[]) => first),
    closed.then((code) => {
      throw new Error(`worker ended before any message (code ${code}); stderr: ${stderr()}`);
    }),
  ]);
  return { message, stderr: stderr() };
}

describe('the built binary is its own subagent worker', () => {
  it('completes the worker IPC handshake', async () => {
    const { message, stderr } = await handshakeWithWorker();

    // A child that dies at module load never sends `ready`.
    expect(message).toMatchObject({ type: 'ready' });
    expect(stderr).not.toMatch(/Cannot find module/);
  });

  it('refuses the flag when there is no IPC channel', async () => {
    const { closed, stderr } = startWorker([]);

    expect(await closed).toBe(MISUSE_EXIT_CODE);
    expect(stderr()).toMatch(/requires an IPC channel/);
  });

  it("the built binary composes PRODUCT's pack tools, not an imported default set", async () => {
    // The strongest available real-artifact check, and the one the scratch-pack scenario could not
    // reach: the built binary composes statically, so there is no runtime pack-injection path. The
    // child declares what it composed, so the claim is verified per run rather than assumed.
    //
    // A child built from `createDefaultTools()` regardless of the product would make this assertion
    // about the DEFAULT tier and say nothing about the product's packs. It reads the product's own
    // surface.
    const { message } = await handshakeWithWorker();
    const names = (message as { composedToolNames?: readonly string[] }).composedToolNames;

    expect(names).toBeDefined();
    expect(names?.length ?? 0).toBeGreaterThan(0);
    // The invariant, asserted in the CHILD: these come from `agent-product/coding`, which the
    // product profile hands the whole tool surface.
    expect(names).toEqual(expect.arrayContaining(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash']));
  });

  it('ships no worker file for anything to look for', () => {
    // The guarantee is not that a worker file is where something looks for it, but that nothing
    // looks. The executable can share emitted chunks with another entry. Inspect its reachable
    // graph, not only the small entry file, so the worker flag cannot disappear behind an import.
    const pending = [BUILT_BUNDLE];
    const seen = new Set<string>();
    let workerFlagFound = false;
    while (pending.length > 0) {
      const file = pending.pop();
      if (file === undefined || seen.has(file)) continue;
      seen.add(file);
      const source = readFileSync(file, 'utf8');
      expect(source).not.toContain('child-process-subagent-worker.js');
      workerFlagFound ||= source.includes(WORKER_MODE_FLAG);
      for (const match of source.matchAll(/\bfrom["'](\.[^"']+)["']/gu)) {
        pending.push(join(dirname(file), match[1] as string));
      }
    }
    expect(workerFlagFound).toBe(true);
  });
});
