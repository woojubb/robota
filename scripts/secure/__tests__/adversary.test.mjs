import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../adversary.mjs', import.meta.url));

/** One scenario; `signal` is the case's hang bound, on which the script ends its runtimes. */
function run(scenario, signal) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['--import', 'tsx', '--conditions=product-source', script, scenario],
      { signal },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    );
  });
}

describe.skipIf(process.platform === 'win32')(
  'the same-user adversary against real runtimes',
  () => {
    it.for([
      [
        'first-runtime',
        [
          'secure runtime refused plain connect',
          'swapped-key grant reported mismatch',
          'owner key opened a sealed turn',
          'a socket squatter with forged state received no proof',
        ],
      ],
      ['spawner-replay', ['refused a spawner key replayed into a second runtime']],
      ['refused-grant-start', ['external-event start was refused']],
    ])('is refused by the secure runtime: %s', async ([scenario, outcomes], { signal }) => {
      const result = await run(scenario, signal);
      expect(result.error, result.stderr).toBeNull();
      for (const outcome of outcomes) expect(result.stdout).toContain(outcome);
    });

    it('catches the open control socket of a plain runtime as its negative control', async ({
      signal,
    }) => {
      const result = await run('plain-control', signal);
      expect(result.error?.code, result.stderr).toBe(1);
      expect(result.stderr).toContain('plain connect unexpectedly succeeded');
    });
  },
);
