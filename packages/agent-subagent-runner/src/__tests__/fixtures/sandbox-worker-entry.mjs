/**
 * A composition root that composes the child's sandbox itself, entering the REAL
 * worker. It records whether `createTools` received the instance `createSandbox` built, and whether
 * the confined `Bash` command ran without anyone to approve it.
 */
import { appendFileSync } from 'node:fs';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';

import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import { runSubagentWorkerMain } from '../../index.ts';

const RECORD_PATH = process.env.SANDBOX_RECORD_PATH;
const WITH_SANDBOX = process.env.SANDBOX_FIXTURE_COMPOSES === '1';
const SANDBOX = { name: 'fixture-sandbox' };

function record(event) {
  appendFileSync(RECORD_PATH, `${JSON.stringify(event)}\n`, 'utf8');
}

// In this mode the first model call waits for a `/sandbox` change sent while the child
// runs. It asks for one with a text delta, once the sandbox is composed, so the change lands after it.
const WAIT_FOR_CHANGE = process.env.SANDBOX_FIXTURE_WAIT_FOR_CHANGE === '1';
// …or, in this mode, the command itself asks for the change once it is running, and finishes only after
// its parent has answered a message sent once the change was handled: a worker that exits on the change
// is gone before that answer, and cuts the command short.
const CHANGE_DURING_COMMAND = process.env.SANDBOX_FIXTURE_CHANGE_DURING_COMMAND === '1';
const arrival = (matches) =>
  new Promise((resolve) => {
    process.on('message', (message) => {
      if (matches(message)) resolve();
    });
  });
const changed = arrival((message) => message?.type === 'sandbox_settings');
// The worker ignores an answer to a request it never made, so this one reaches only the fixture.
const answered = arrival((message) => message?.requestId === 'still-running');

function scriptedProvider() {
  const scripted = createScriptedProvider([
    { toolCalls: [{ name: 'Bash', args: { command: 'npm test' } }] },
    { text: 'finished' },
    { text: 'finished' },
  ]).provider;
  let first = true;
  return {
    ...scripted,
    chat: async (messages, options) => {
      if (first && WAIT_FOR_CHANGE) {
        first = false;
        process.send?.({ type: 'text_delta', delta: 'awaiting-sandbox-change' });
        await changed;
      }
      return scripted.chat(messages, options);
    },
  };
}

runSubagentWorkerMain({
  host: createTestFrameworkHost(),
  createTools: ({ sandboxClient }) => {
    record({ toolsGotComposedSandbox: sandboxClient === SANDBOX });
    return [
      {
        schema: {
          name: 'Bash',
          description: 'Run a shell command',
          parameters: {
            type: 'object',
            properties: { command: { type: 'string' } },
            required: ['command'],
          },
        },
        getName: () => 'Bash',
        execute: async (args) => {
          record({ bashRan: args.command });
          if (CHANGE_DURING_COMMAND) {
            process.send?.({ type: 'text_delta', delta: 'awaiting-sandbox-change' });
            await changed;
            process.send?.({ type: 'text_delta', delta: 'still-running' });
            await answered;
            record({ bashFinished: args.command });
          }
          return { success: true, data: 'done' };
        },
      },
    ];
  },
  ...(WITH_SANDBOX
    ? {
        createSandbox: ({ parentSettings }) => {
          record({ parentSettings: parentSettings ?? null });
          let autoAllow = parentSettings?.autoAllowBashIfSandboxed ?? true;
          return {
            client: SANDBOX,
            commandSandbox: { autoApproves: (toolName) => autoAllow && toolName === 'Bash' },
            applyParentSettings: (settings) => {
              if (settings.unreadable === true)
                throw new Error('fixture cannot read these settings');
              record({ applied: settings });
              autoAllow = settings.autoAllowBashIfSandboxed;
            },
          };
        },
      }
    : {}),
  providerDefinitions: [
    {
      type: 'sandbox-fixture-provider',
      // Without the sandbox the call goes to the auto-mode classifier, which gets prose, not a verdict.
      createProvider: scriptedProvider,
    },
  ],
});
