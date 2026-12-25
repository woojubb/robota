import { writeFileSync } from 'node:fs';

import { announce } from './fixture-steps.mjs';

// The runner spawns `execPath args… --__agent-subagent-worker`, so the fixture asserts
// the same entry contract the real composition root satisfies. Without this it would pass while the
// flag was never delivered.
if (!process.argv.includes('--__agent-subagent-worker')) {
  process.stderr.write('fixture worker started without the worker-mode flag\n');
  process.exit(2);
}
if (process.send === undefined) {
  process.stderr.write('fixture worker started without an IPC channel\n');
  process.exit(2);
}

// The process ends only after every message has been written to the IPC channel, as the real
// worker does. `process.send` is asynchronous: an exit a timer tick later can end the process with
// the result still unwritten, which the parent reads as "exited before result: exit code 0" (a
// 300 KB result was lost in 143 of 150 such runs).
let unflushed = 0;
let exitRequested = false;
const sendToParent = process.send.bind(process);
process.send = (message) => {
  unflushed += 1;
  return sendToParent(message, undefined, undefined, () => {
    unflushed -= 1;
    if (exitRequested && unflushed === 0) process.exit(0);
  });
};
function exitAfterFlush() {
  exitRequested = true;
  if (unflushed === 0) process.exit(0);
}

process.send({ type: 'ready' });

// Records the settings the start payload carried and every change sent afterwards, in
// whatever order they arrive. It announces that it has the start and the first change, and answers
// once it has the start and two changes.
const sandboxEcho = { payloadSettings: null, updates: [], started: false };
function answerSandboxEcho() {
  if (!sandboxEcho.started || sandboxEcho.updates.length === 0) return;
  if (sandboxEcho.updates.length === 1) {
    announce({ runningWithChanges: 1 });
    return;
  }
  process.send?.({
    type: 'result',
    output: JSON.stringify({
      payloadSettings: sandboxEcho.payloadSettings,
      updates: sandboxEcho.updates,
    }),
  });
  exitAfterFlush();
}

process.on('message', (message) => {
  if (!message || typeof message !== 'object') {
    process.send?.({ type: 'error', message: 'malformed' });
    return;
  }

  if (process.env.AGENT_FIXTURE_MODE === 'echo-sandbox-updates') {
    if (message.type === 'sandbox_settings') sandboxEcho.updates.push(message.settings);
    if (message.type === 'start') {
      sandboxEcho.started = true;
      sandboxEcho.payloadSettings = message.payload?.parentSandboxSettings ?? null;
    }
    answerSandboxEcho();
    return;
  }

  if (message.type === 'start') {
    const taskId = message.payload?.taskId ?? 'unknown';
    if (process.env.AGENT_FIXTURE_MODE === 'wait') {
      return;
    }
    // A tool call needing approval. Sends the request once, then reports whatever
    // answer arrives (or never resolves, for a test that cancels the job while it is outstanding).
    if (process.env.AGENT_FIXTURE_MODE === 'permission-request') {
      process.send?.({
        type: 'permission_request',
        requestId: 'r1',
        toolName: 'Glob',
        toolArgs: { pattern: '**/*' },
      });
      return;
    }
    if (process.env.AGENT_FIXTURE_MODE === 'permission-request-wait') {
      process.send?.({ type: 'permission_request', requestId: 'r1', toolName: 'Glob' });
      return;
    }
    // Sends the request, then — without waiting for an answer —
    // immediately reports a result too, simulating the child settling while a request is still
    // outstanding on the parent side.
    if (process.env.AGENT_FIXTURE_MODE === 'permission-request-then-result') {
      process.send?.({ type: 'permission_request', requestId: 'r1', toolName: 'Glob' });
      process.send?.({ type: 'result', output: 'raced' });
      exitAfterFlush();
      return;
    }
    if (process.env.AGENT_FIXTURE_MODE === 'progress') {
      process.send?.({ type: 'tool_start', toolName: 'Read', toolArgs: { file_path: 'file.ts' } });
      process.send?.({ type: 'text_delta', delta: 'partial ' });
      process.send?.({ type: 'tool_end', toolName: 'Read', success: true });
    }
    // Echoes the provider profile EXACTLY as it crossed the IPC boundary, so a test can
    // assert on the wire message rather than on the function that built it. A payload assertion
    // taken parent-side would still pass if the value were re-resolved before `send`.
    if (process.env.AGENT_FIXTURE_MODE === 'echo-profile') {
      process.send?.({ type: 'result', output: JSON.stringify(message.payload?.providerProfile) });
      exitAfterFlush();
      return;
    }
    // Keeps the WHOLE payload as it crossed the boundary in a file and answers with nothing
    // from it, so a test can say where a fork's held record travels — and that nothing else, not
    // the task's result either, carries it.
    if (process.env.AGENT_FIXTURE_MODE === 'record-payload') {
      const payloadPath = process.env.AGENT_FIXTURE_PAYLOAD_PATH;
      writeFileSync(payloadPath, JSON.stringify(message.payload), 'utf8');
      process.send?.({ type: 'result', output: 'recorded' });
      exitAfterFlush();
      return;
    }
    if (process.env.AGENT_FIXTURE_MODE === 'echo-selected-environment') {
      process.send?.({
        type: 'result',
        output: JSON.stringify({
          selected: process.env.SYNTHETIC_SELECTED_PROVIDER_KEY,
          unrelated: process.env.SYNTHETIC_UNRELATED_PARENT_SECRET,
        }),
      });
      exitAfterFlush();
      return;
    }
    // Echoes the two projected fields EXACTLY as they crossed the boundary, for
    // the same reason `echo-profile` exists — review found both declared here and read by the worker
    // while nothing ever SET them, and a parent-side assertion on the builder would not have caught
    // that the value never reached the wire.
    if (process.env.AGENT_FIXTURE_MODE === 'echo-projection') {
      process.send?.({
        type: 'result',
        output: JSON.stringify({
          sessionTiers: message.payload?.sessionTiers ?? null,
          sandboxProjection: message.payload?.sandboxProjection ?? null,
          parentSandboxSettings: message.payload?.parentSandboxSettings ?? null,
        }),
      });
      exitAfterFlush();
      return;
    }
    // Reports the forked process's own OS working directory, so a test can observe where
    // the child actually landed rather than where the request said it should.
    if (process.env.AGENT_FIXTURE_MODE === 'cwd') {
      process.send?.({ type: 'result', output: process.cwd() });
      exitAfterFlush();
      return;
    }
    // A child that reports what it spent, by the model that answered, as the real worker does.
    if (process.env.AGENT_FIXTURE_MODE === 'spend') {
      process.send?.({
        type: 'result',
        output: `completed:${taskId}`,
        usage: { promptTokens: 300, completionTokens: 120, totalTokens: 420 },
        spendByModel: [
          {
            providerId: 'vendor',
            modelId: 'child-model',
            calls: 3,
            usageUnknown: 0,
            promptTokens: 300,
            completionTokens: 120,
            totalTokens: 420,
            cost: { status: 'billed', amountMicroUsd: 900, unpriced: 1 },
          },
        ],
      });
      exitAfterFlush();
      return;
    }
    if (process.env.AGENT_FIXTURE_MODE === 'usage') {
      process.send?.({
        type: 'result',
        output: `completed:${taskId}`,
        usage: { promptTokens: 300, completionTokens: 120, totalTokens: 420 },
      });
      exitAfterFlush();
      return;
    }
    process.send?.({ type: 'result', output: `completed:${taskId}` });
    exitAfterFlush();
    return;
  }

  if (message.type === 'send') {
    // The real worker answers a follow-up before it runs it; this stand-in answers and ends.
    process.send?.({ type: 'send_accepted', sendId: message.sendId });
    process.send?.({ type: 'result', output: `sent:${message.prompt}` });
    exitAfterFlush();
    return;
  }

  if (message.type === 'cancel') {
    process.send?.({ type: 'cancelled', reason: message.reason });
    exitAfterFlush();
    return;
  }

  if (message.type === 'permission_response') {
    process.send?.({ type: 'result', output: `permission:${message.requestId}:${message.result}` });
    exitAfterFlush();
    return;
  }

  process.send?.({ type: 'error', message: 'unknown message' });
});
