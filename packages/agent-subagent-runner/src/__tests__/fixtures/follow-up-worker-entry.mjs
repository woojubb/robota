/**
 * The REAL worker entry point over a provider the test paces, so a follow-up prompt can be
 * sent while the initial turn is still running.
 *
 * Every provider call waits for the file `gate-<n>` in `FOLLOW_FIXTURE_DIR` before it answers
 * `answer-<n>`, and each call is announced (its number, and the user prompt it was asked) when it
 * starts and when it ends. `FOLLOW_FIXTURE_HOLD_RESULT` holds the terminal `result` message back until
 * `gate-result`: the worker has finished its turns and is finishing, but is not gone, so a prompt sent
 * now meets a worker that is alive and no longer taking input.
 */
import { join } from 'node:path';

import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import { runSubagentWorkerMain } from '../../../dist/node/index.js';
import { announce, gate } from './fixture-steps.mjs';

if (!process.argv.includes('--__agent-subagent-worker')) {
  process.stderr.write('follow-up fixture started without the worker-mode flag\n');
  process.exit(2);
}

const DIRECTORY = process.env.FOLLOW_FIXTURE_DIR;

if (process.env.FOLLOW_FIXTURE_HOLD_RESULT === '1') {
  const send = process.send.bind(process);
  const exit = process.exit.bind(process);
  process.send = (message, handle, options, callback) => {
    if (message?.type !== 'result') return send(message, handle, options, callback);
    // The worker exits by itself when its result takes too long to flush. A held result has not
    // begun to, so that exit waits for the gate too.
    let exitAsked = false;
    process.exit = () => {
      exitAsked = true;
    };
    announce({ held: 'result' });
    void gate(join(DIRECTORY, 'gate-result')).then(() => {
      process.exit = exit;
      send(message, handle, options, (error) => {
        callback?.(error);
        if (exitAsked) exit(0);
      });
    });
    return true;
  };
}

let calls = 0;
runSubagentWorkerMain({
  host: createTestFrameworkHost(),
  createTools: () => [],
  ...(process.env.FOLLOW_FIXTURE_FAIL_SANDBOX === '1'
    ? {
        createSandbox: () => ({
          client: {},
          applyParentSettings: () => {
            announce({ chat: 0, phase: 'change' });
            throw new Error('fixture sandbox update failed');
          },
        }),
      }
    : {}),
  providerDefinitions: [
    {
      type: 'openai',
      createProvider: () => ({
        name: 'openai',
        chat: async (messages) => {
          calls += 1;
          const number = calls;
          const asked = [...messages].reverse().find((message) => message.role === 'user');
          announce({ chat: number, phase: 'start', prompt: asked?.content });
          await gate(join(DIRECTORY, `gate-${number}`));
          announce({ chat: number, phase: 'end' });
          if (process.env.FOLLOW_FIXTURE_FAIL_FIRST === '1' && number === 1)
            throw new Error('fixture first turn failed');
          return { role: 'assistant', content: `answer-${number}`, timestamp: new Date() };
        },
      }),
    },
  ],
});
