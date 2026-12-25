import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { SUBAGENT_WORKER_MODE_FLAG } from '../index.js';
import {
  removeAfterChildren,
  spawnedChildrenGone,
  temporaryDirectory,
  trackSpawned,
} from './spawned-children.js';
import { sourceWorkerEntry } from './worker-source-entry.js';
import { sealConnectionEnvironment } from '@robota-sdk/agent-executor';

/**
 * The injected composition is what the worker uses, on the REAL entry point.
 *
 * `agent-cli`'s bintest asserts what agent composes, but `composedToolNames` is derived from the
 * composition independently of `runInitialPrompt`, so it stays green if `parentTools:` is reverted or
 * built at the wrong root. This spawns the actual `runSubagentWorkerMain` over a real IPC channel and
 * observes which root it asked the composition for.
 */
const ENTRY = sourceWorkerEntry('composition-worker-entry.mjs');
const SCRATCH_TOOL_NAME = 'scratchTool';
const TEST_TIMEOUT_MS = 30_000;

afterEach(removeAfterChildren);

interface IWorkerObservation {
  ready: { composedToolNames?: readonly string[] } | undefined;
  records: {
    createToolsCwd?: string;
    toolSnapshot?: string;
    hookCwd?: string;
    hookSnapshot?: string;
  }[];
}

/**
 * Drives the real worker entry to its own end: through the run of a `start`, or, with none, by
 * cancelling it once it is ready.
 */
async function runWorker(options: {
  start?: { cwd: string; worktree?: string; snapshotId?: string };
}): Promise<IWorkerObservation> {
  const recordPath = join(temporaryDirectory('worker-composition-'), 'records.jsonl');
  const child = trackSpawned(
    spawn(ENTRY.execPath, [...ENTRY.execArgv, ...ENTRY.args, SUBAGENT_WORKER_MODE_FLAG], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: { ...process.env, WORKER_RECORD_PATH: recordPath },
    }),
  );
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => (stderr += chunk));

  let ready: IWorkerObservation['ready'];
  child.on('message', (message: { type?: string; composedToolNames?: readonly string[] }) => {
    if (message.type !== 'ready') return;
    ready = message;
    if (!options.start) {
      child.send({ type: 'cancel' });
      return;
    }
    child.send({
      type: 'start',
      payload: {
        taskId: 'agent_1',
        request: {
          permissionPolicy: 'inherit-allowlist',
          agentType: 'general-purpose',
          label: 'Scratch',
          parentSessionId: 'session_1',
          mode: 'background',
          depth: 1,
          cwd: options.start.cwd,
          prompt: 'do work',
        },
        ...(options.start.worktree ? { worktree: { path: options.start.worktree } } : {}),
        ...(options.start.snapshotId
          ? { sandboxProjection: { type: 'scratch', snapshotId: options.start.snapshotId } }
          : {}),
        // Both DTOs are decoded totally at the worker, so the fixture carries every
        // required field — a payload the guard refuses never reaches `createTools` at all.
        agentDefinition: {
          name: 'general-purpose',
          description: 'Scratch agent',
          systemPrompt: 'Run tasks.',
        },
        parentConfig: {},
        parentContext: { agentsMd: '', projectNotesMd: '' },
        providerProfile: { type: 'scratch-provider', model: 'scratch-model' },
        // The environment check the parent seals before spawning; this test compares none.
        connectionCheck: sealConnectionEnvironment([], {}),
      },
    });
  });
  await spawnedChildrenGone();
  if (ready === undefined) throw new Error(`the worker was never ready; stderr: ${stderr}`);
  const records = existsSync(recordPath)
    ? readFileSync(recordPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as IWorkerObservation['records'][number])
    : [];
  return { ready, records };
}

describe('the injected composition reaches the real worker', () => {
  it(
    'declares the INJECTED tool surface, not an imported default set',
    async () => {
      const { ready } = await runWorker({});

      // A default tier would report Read/Write/Edit/…; only the injected recipe reports this name.
      expect(ready?.composedToolNames).toEqual([SCRATCH_TOOL_NAME]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'builds the job tools at the execution root, not at the parent cwd',
    async () => {
      // The line the bintest cannot reach: `parentTools: composition.createTools({ cwd:
      // subagentExecutionRoot(payload) })`. Reverting it to `[]`, or to `payload.request.cwd`,
      // changes what this observes.
      const worktree = temporaryDirectory('worker-worktree-');
      const requestCwd = temporaryDirectory('worker-parent-');

      const { records } = await runWorker({ start: { cwd: requestCwd, worktree } });

      const roots = records.map((record) => record.createToolsCwd).filter(Boolean);
      // The worktree wins over `request.cwd` — that is `subagentExecutionRoot`.
      expect(roots).toContain(worktree);
      expect(roots).not.toContain(requestCwd);
    },
    TEST_TIMEOUT_MS,
  );
  it(
    'hands the restored sandbox and execution root to the hook factory',
    async () => {
      const cwd = temporaryDirectory('hook-boundary-parent-');
      const worktree = temporaryDirectory('hook-boundary-child-');
      const { records } = await runWorker({
        start: { cwd, worktree, snapshotId: 'task-checkpoint' },
      });
      expect(records).toContainEqual({
        createToolsCwd: worktree,
        toolSnapshot: 'task-checkpoint',
      });
      expect(records).toContainEqual({ hookCwd: worktree, hookSnapshot: 'task-checkpoint' });
    },
    TEST_TIMEOUT_MS,
  );
});
