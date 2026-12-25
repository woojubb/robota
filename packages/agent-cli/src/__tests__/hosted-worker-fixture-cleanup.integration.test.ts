/** Cleanup of the local transport simulation, not a claim about cloud VM deletion. */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hostedWorkerCliFixture } from './helpers/hosted-worker-cli.js';

describe('hosted worker fixture cleanup', () => {
  it('drains an active run on close', async () => {
    const fixture = await hostedWorkerCliFixture();
    const program = join(fixture.worker, 'heartbeat.mjs');
    try {
      // The interval keeps the probe alive until it is killed.
      writeFileSync(
        program,
        `process.stdout.write('ready ' + process.pid + '\\n'); setInterval(() => {}, 1000);`,
      );
      const running = fixture.runFixtureProcess(program);
      const pid = Number((await running.line(/^ready (\d+)$/u))[1]);
      await fixture.close();
      // Close has waited for the run: its process is gone and its result is there to read.
      expect(() => process.kill(pid, 0)).toThrow();
      await expect(running.result).resolves.toMatchObject({ status: null });
    } finally {
      await fixture.close();
    }
  });
});
