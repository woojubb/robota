/**
 * A model-requested `/monitor` starts its command as a process, so the command is decided by the
 * shell tool's own gate — the user's Bash/Shell rules — never by consent to `/monitor` itself.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { scriptedSession, type ScriptedSessionHarness } from '@robota-sdk/agent-framework/testing';

import { createScheduleCommandModule } from '../schedule-command-module.js';

import type { THooksConfig, TPermissionMode } from '@robota-sdk/agent-core';
import type { TScriptedTurn } from '@robota-sdk/agent-core/testing';
import type { IBackgroundTaskRunner } from '@robota-sdk/agent-framework';
type ISandboxClient = NonNullable<Parameters<typeof scriptedSession>[0]['sandboxClient']>;

/** A sandbox that would let every confined shell command run without a prompt. */
const autoApprovingSandbox: ISandboxClient = {
  filesystem: 'shared',
  wrapCommand: (invocation) => invocation,
  autoApproves: () => true,
  run: () => Promise.reject(new Error('not used')),
  readFile: () => Promise.reject(new Error('not used')),
  writeFile: () => Promise.reject(new Error('not used')),
};

/** The commands the session started as processes; each one runs until it is cancelled. */
let started: string[];

const processRunner: IBackgroundTaskRunner<'process'> = {
  kind: 'process',
  start: ({ taskId, request }) => {
    started.push(request.command);
    const ended = Promise.withResolvers<{ taskId: string; kind: 'process'; output: string }>();
    return {
      taskId,
      result: ended.promise,
      cancel: async () => ended.resolve({ taskId, kind: 'process', output: '' }),
    };
  },
};

let harness: ScriptedSessionHarness | undefined;
beforeEach(() => {
  started = [];
});
afterEach(async () => {
  await harness?.dispose();
  harness = undefined;
  vi.unstubAllEnvs();
});

function session(options: {
  permissionMode: TPermissionMode;
  permissions?: { allow?: string[]; deny?: string[] };
  hooks?: THooksConfig;
  sandboxClient?: ISandboxClient;
  turns?: readonly TScriptedTurn[];
}): ScriptedSessionHarness {
  harness = scriptedSession({
    turns: [],
    commandModules: [createScheduleCommandModule()],
    backgroundTaskRunners: [processRunner],
    ...options,
  });
  return harness;
}

const MONITOR_ARGS = '"sleep 30" "ready" check the server';

function monitorTasks(h: ScriptedSessionHarness) {
  return h.session.listBackgroundTasks().filter((task) => task.kind === 'process');
}

describe('/monitor from the model is decided by the shell gate', () => {
  it('a Bash deny rule refuses the monitored command, even under bypassPermissions', async () => {
    const h = session({
      permissionMode: 'bypassPermissions',
      permissions: { deny: ['Bash(sleep *)'] },
    });

    const result = await h.session.executeModelCommand('monitor', MONITOR_ARGS);

    expect(result?.success).toBe(false);
    expect(result?.message).toContain('shell permission rules refused this command');
    expect(monitorTasks(h)).toEqual([]);
    expect(started).toEqual([]);
  });

  it('an allow rule for a different command does not approve it', async () => {
    // Plan mode refuses an execute call no allow rule matches, so a prompt cannot stand in for it.
    const h = session({ permissionMode: 'plan', permissions: { allow: ['Bash(echo *)'] } });

    const result = await h.session.executeModelCommand('monitor', MONITOR_ARGS);

    expect(result?.success).toBe(false);
    expect(monitorTasks(h)).toEqual([]);
    expect(started).toEqual([]);
  });

  it('starts the monitor when the shell rules allow that command', async () => {
    const h = session({ permissionMode: 'plan', permissions: { allow: ['Bash(sleep *)'] } });

    const result = await h.session.executeModelCommand('monitor', MONITOR_ARGS);

    expect(result?.success).toBe(true);
    expect(monitorTasks(h)).toHaveLength(1);
    expect(started).toEqual(['sleep 30']);
  });

  it('stops deciding when the turn that asked is stopped, and starts nothing', async () => {
    const h = session({
      permissionMode: 'bypassPermissions',
      turns: [{ toolCalls: [{ name: 'command_monitor', args: { args: MONITOR_ARGS } }] }],
    });
    await h.session.whenInitialized();
    const deciding = Promise.withResolvers<void>();
    vi.spyOn(h.session.getSession(), 'checkToolPermission').mockImplementation(
      (_tool, _parameters, signal) =>
        new Promise((resolve) => {
          // A check that cannot be told of the stop would go on, and allow the command.
          if (signal === undefined) resolve(true);
          signal?.addEventListener('abort', () => resolve(false), { once: true });
          deciding.resolve();
        }),
    );
    const interrupted = h.awaitEvent('interrupted');

    const turn = h.submit('watch the server');
    await deciding.promise;
    h.session.abort();
    await turn;

    await interrupted;
    expect(started).toEqual([]);
  });

  it('leaves the user-typed command to the user', async () => {
    const h = session({
      permissionMode: 'bypassPermissions',
      permissions: { deny: ['Bash(sleep *)'] },
    });

    const result = await h.command('monitor', MONITOR_ARGS);

    expect(result?.success).toBe(true);
    expect(started).toEqual(['sleep 30']);
  });

  it('never takes the sandbox auto-approval: the monitor does not run inside the sandbox', async () => {
    // Default mode would auto-run a sandboxed shell command. The monitor's process is started by the
    // background-task manager, outside the sandbox, so it falls to the ask path — and with no one
    // to ask here, it is refused rather than started unconfined.
    const h = session({ permissionMode: 'default', sandboxClient: autoApprovingSandbox });

    const result = await h.session.executeModelCommand('monitor', MONITOR_ARGS);

    expect(result?.success).toBe(false);
    expect(monitorTasks(h)).toEqual([]);
    expect(started).toEqual([]);
  });

  it('runs the PreToolUse hooks, so a guardrail blocks the monitored command', async () => {
    // A command hook runs in the platform's shell: this one, or PowerShell on Windows, which does not
    // read `$SHELL`. `exit 2`, the block verdict, is the same in both.
    vi.stubEnv('SHELL', '/bin/sh');
    const h = session({
      permissionMode: 'bypassPermissions',
      hooks: {
        PreToolUse: [
          {
            matcher: 'Shell',
            hooks: [{ type: 'command', command: 'exit 2' }],
          },
        ],
      },
    });

    const result = await h.session.executeModelCommand('monitor', MONITOR_ARGS);

    expect(result?.success).toBe(false);
    expect(monitorTasks(h)).toEqual([]);
    expect(started).toEqual([]);
  });
});
