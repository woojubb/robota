import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { sealConnectionEnvironment } from '@robota-sdk/agent-executor';
import { afterEach, describe, expect, it } from 'vitest';

import { SUBAGENT_WORKER_MODE_FLAG } from '../index.js';
import {
  removeAfterChildren,
  spawnedChildrenGone,
  temporaryDirectory,
  trackSpawned,
} from './spawned-children.js';
import { sourceWorkerEntry } from './worker-source-entry.js';

/**
 * A child-process subagent's session consults the sandbox its tools run under.
 *
 * In `auto` mode a broad execution allow rule (`Bash(npm *)`) leaves the allow list but stays in the
 * `inherit-allowlist` ceiling, so a command inside the ceiling reaches the sandbox step. Spawns the
 * real `runSubagentWorkerMain` over IPC.
 */
const ENTRY = sourceWorkerEntry('sandbox-worker-entry.mjs');
const TEST_TIMEOUT_MS = 30_000;

afterEach(removeAfterChildren);

interface IRecord {
  toolsGotComposedSandbox?: boolean;
  bashRan?: string;
  parentSettings?: Record<string, unknown> | null;
  applied?: Record<string, unknown>;
  bashFinished?: string;
  /** A terminal message the child sent: its run's one outcome. */
  terminal?: { type: string; message?: string };
}

async function runWorker(
  composesSandbox: boolean,
  parentSandboxSettings?: Record<string, unknown>,
  /** Sent once the running child asks for it, after its sandbox is composed. */
  changeWhileRunning?: Record<string, unknown>,
  /** Ask for the change from inside the running command rather than before the first model call. */
  duringCommand = false,
): Promise<IRecord[]> {
  const dir = temporaryDirectory('agent-worker-sandbox-');
  const recordPath = join(dir, 'records.jsonl');
  const child = trackSpawned(
    spawn(ENTRY.execPath, [...ENTRY.execArgv, ...ENTRY.args, SUBAGENT_WORKER_MODE_FLAG], {
      stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      env: {
        ...process.env,
        SANDBOX_RECORD_PATH: recordPath,
        SANDBOX_FIXTURE_COMPOSES: composesSandbox ? '1' : '0',
        SANDBOX_FIXTURE_WAIT_FOR_CHANGE:
          changeWhileRunning !== undefined && !duringCommand ? '1' : '0',
        SANDBOX_FIXTURE_CHANGE_DURING_COMMAND: duringCommand ? '1' : '0',
      },
    }),
  );
  let stderr = '';
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk: string) => (stderr += chunk));
  const terminals: IRecord[] = [];
  child.on('message', (message: { type?: string; delta?: string; message?: string }) => {
    if (message.type === 'result' || message.type === 'error' || message.type === 'cancelled') {
      terminals.push({
        terminal: {
          type: message.type,
          ...(message.message !== undefined ? { message: message.message } : {}),
        },
      });
      return;
    }
    if (message.type === 'text_delta' && message.delta === 'awaiting-sandbox-change') {
      child.send({ type: 'sandbox_settings', settings: changeWhileRunning });
      return;
    }
    if (message.type === 'text_delta' && message.delta === 'still-running') {
      child.send({ type: 'permission_response', requestId: 'still-running', result: true });
      return;
    }
    if (message.type !== 'ready') return;
    child.send({
      type: 'start',
      payload: {
        taskId: 'agent_1',
        request: {
          permissionPolicy: 'inherit-allowlist',
          agentType: 'general-purpose',
          label: 'Sandboxed',
          parentSessionId: 'session_1',
          mode: 'background',
          depth: 1,
          cwd: dir,
          prompt: 'run the tests',
        },
        agentDefinition: {
          name: 'general-purpose',
          description: 'Sandboxed agent',
          systemPrompt: 'Run tasks.',
        },
        parentConfig: {
          provider: { model: 'scripted' },
          permissions: { allow: ['Bash(npm *)'], deny: [] },
          defaultTrustLevel: 'moderate',
        },
        parentContext: { agentsMd: '', projectNotesMd: '' },
        permissionMode: 'auto',
        ...(parentSandboxSettings !== undefined ? { parentSandboxSettings } : {}),
        providerProfile: { type: 'sandbox-fixture-provider', model: 'scripted' },
        connectionCheck: sealConnectionEnvironment([], {}),
      },
    });
  });
  await spawnedChildrenGone();
  if (terminals.length === 0)
    throw new Error(`the worker ended without an outcome; stderr: ${stderr}`);
  const records = existsSync(recordPath)
    ? readFileSync(recordPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as IRecord)
    : [];
  return [...records, ...terminals];
}

describe('a child-process subagent and its composed sandbox', () => {
  it(
    'runs a confined command inside its ceiling, approved by the sandbox its tools run under',
    async () => {
      const records = await runWorker(true);

      expect(records).toContainEqual({ toolsGotComposedSandbox: true });
      expect(records).toContainEqual({ bashRan: 'npm test' });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'builds the sandbox from the parent’s settings, so a /sandbox change reaches the child',
    async () => {
      const records = await runWorker(true, { autoAllowBashIfSandboxed: false });

      expect(records).toContainEqual({ parentSettings: { autoAllowBashIfSandboxed: false } });
      expect(records.some((record) => record.bashRan !== undefined)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'follows a /sandbox change made while it runs, on the next command',
    async () => {
      const records = await runWorker(
        true,
        { autoAllowBashIfSandboxed: true },
        { autoAllowBashIfSandboxed: false },
      );

      expect(records).toContainEqual({ applied: { autoAllowBashIfSandboxed: false } });
      expect(records.some((record) => record.bashRan !== undefined)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'lets a running command finish, then ends the run with one error, when a change cannot be taken',
    async () => {
      const records = await runWorker(
        true,
        { autoAllowBashIfSandboxed: true },
        { unreadable: true },
        true,
      );

      // Exiting from the message handler would cut the running command short.
      expect(records).toContainEqual({ bashFinished: 'npm test' });
      const terminals = records.filter((record) => record.terminal !== undefined);
      expect(terminals).toEqual([
        { terminal: { type: 'error', message: 'fixture cannot read these settings' } },
      ]);
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'still runs the command after a change that keeps auto-allow on, so the wait is not what stops it',
    async () => {
      const records = await runWorker(
        true,
        { autoAllowBashIfSandboxed: false },
        { autoAllowBashIfSandboxed: true },
      );

      expect(records).toContainEqual({ bashRan: 'npm test' });
    },
    TEST_TIMEOUT_MS,
  );

  it(
    'without a composed sandbox, the same command is not approved on a sandbox’s say-so',
    async () => {
      const records = await runWorker(false);

      expect(records).toContainEqual({ toolsGotComposedSandbox: false });
      expect(records.some((record) => record.bashRan !== undefined)).toBe(false);
    },
    TEST_TIMEOUT_MS,
  );
});
