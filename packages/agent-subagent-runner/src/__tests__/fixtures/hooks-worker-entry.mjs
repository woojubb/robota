/**
 * The REAL worker entry over session hooks the test paces, so what still runs when the answer is sent
 * can be held there.
 *
 * A hook announces its start, waits for the file `gate-<event>` in `HOOKS_FIXTURE_DIR` and then writes
 * `<event>-ended` there, which a hook its process cut off never does. The provider answers `done` at
 * once, or, with `HOOKS_FIXTURE_HOLD_TURN`, only ends when the turn is aborted. Before that it starts the
 * program `HOOKS_FIXTURE_DESCENDANT` or sends a message no parent accepts (`HOOKS_FIXTURE_MALFORMED`).
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import { runSubagentWorkerMain } from '../../index.ts';
import { announce, gate } from './fixture-steps.mjs';

const DIRECTORY = process.env.HOOKS_FIXTURE_DIR;

const untilAborted = (signal) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });

runSubagentWorkerMain({
  host: createTestFrameworkHost(),
  createTools: () => [],
  createHookTypeExecutors: () => [
    {
      type: 'command',
      execute: async (_definition, { hook_event_name: hook }) => {
        announce({ hook, phase: 'start' });
        await gate(join(DIRECTORY, `gate-${hook}`));
        writeFileSync(join(DIRECTORY, `${hook}-ended`), '');
        return { outcome: 'allow', source: 'command', stdout: '' };
      },
    },
  ],
  providerDefinitions: [
    {
      type: 'openai',
      createProvider: () => ({
        name: 'openai',
        chat: async (_messages, options) => {
          const descendant = process.env.HOOKS_FIXTURE_DESCENDANT;
          if (descendant) spawn(process.execPath, ['-e', descendant], { stdio: 'ignore' });
          if (process.env.HOOKS_FIXTURE_MALFORMED === '1') process.send({ type: 'result' });
          if (process.env.HOOKS_FIXTURE_HOLD_TURN === '1') {
            announce({ turn: 'held' });
            await untilAborted(options.signal);
          }
          return { role: 'assistant', content: 'done', timestamp: new Date() };
        },
      }),
    },
  ],
});
