// @runs-on darwin win32 (and Linux): process start, pipes and ownership differ by platform.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import type { Readable } from 'node:stream';

import { expect, it } from 'vitest';

const preload = new URL('../../testing/spawn-recorder.mjs', import.meta.url).href;

async function run(program: string) {
  const child = spawn(process.execPath, ['--import', preload, '--eval', program], {
    stdio: ['ignore', 'ignore', 'pipe', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk;
  });
  // Descriptor 4 has to be drained for the child's `close` to arrive.
  (child.stdio[4] as Readable).resume();
  const [status] = await once(child, 'close');
  return { status: status as number | null, stderr };
}

it('rejects a child started while descriptor 4 is still open', async () => {
  const result = await run("require('node:child_process').spawnSync(process.execPath, ['--version'])");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain('A child was started before the spawner pair closed.');
});

it('allows a child after descriptor 4 closes', async () => {
  const result = await run("require('node:fs').closeSync(4); const child = require('node:child_process').spawnSync(process.execPath, ['--version']); if (child.status !== 0) process.exit(1)");
  expect(result.status, result.stderr).toBe(0);
  expect(result.stderr).toContain('TEST_SPAWNER_PAIR_CLOSED');
});
