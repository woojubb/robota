import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { expect, it } from 'vitest';

import { GOAL_CASSETTE_PATH } from '../../src/testing/__fixtures__/goal-cassette-fixture.js';

// The example replays the committed cassette for the host shell: the recording on POSIX, the
// PowerShell cassette translated from it on Windows (see its `provenance`).
it('runs the public SDK replay example without changing the committed cassette', async ({
  signal,
}) => {
  const before = readFileSync(GOAL_CASSETTE_PATH);
  const { stdout: output } = await promisify(execFile)(
    process.execPath,
    [
      '--import',
      new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href,
      '--conditions=source',
      'examples/verify-goal-cassette-replay.mts',
    ],
    {
      cwd: fileURLToPath(new URL('../../', import.meta.url)),
      // Ends the child with a case that hangs.
      signal,
    },
  );
  expect(output).toContain('status: satisfied');
  expect(output).toContain('stopReason: satisfied');
  expect(output).toContain('GOAL.txt: done');
  expect(output).toContain('Bash');
  expect(output).toContain('report_goal_status');
  expect(readFileSync(GOAL_CASSETTE_PATH)).toEqual(before);
});
