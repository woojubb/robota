/**
 * The Node host's goal checks: git for the source, and the session's own shell tool for a command, so
 * a check is confined, timed out and killed exactly as the agent's commands are.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createShellTool } from '@robota-sdk/agent-tools/node';

import { gitFailureMessage } from '../git/git-process.js';

import type { IGoalCheckPort, IGoalCheckPortContext } from './goal-check-port.js';
import type { IGitProcessPort } from '../git/git-process.js';
import type { IToolInvocationResult } from '@robota-sdk/agent-tools';

/** The longest the shell tool lets one command run. */
const GOAL_CHECK_TIMEOUT_MS = 600_000;

export function createNodeGoalCheckPort(
  git: IGitProcessPort,
  context: IGoalCheckPortContext,
): IGoalCheckPort {
  const { cwd, sandboxClient, shellExecutable } = context;
  if (sandboxClient !== undefined && sandboxClient.filesystem !== 'shared') {
    throw new Error(
      "A goal's checks need the workspace on this computer, not in a remote sandbox.",
    );
  }
  const shell = createShellTool({
    cwd,
    ...(sandboxClient !== undefined ? { sandboxClient } : {}),
    ...(shellExecutable !== undefined ? { shellExecutable } : {}),
  });

  return {
    async readSource(signal) {
      const head = await git.run(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {
        cwd,
        signal,
      });
      if (head.kind === 'exited' && head.exitCode !== 0) return undefined;
      // A scratch index, built from the commit, sees every change and leaves what is staged alone; the
      // repository's own index could carry flags that hide one.
      const directory = await mkdtemp(join(tmpdir(), 'goal-source-'));
      const indexFile = join(directory, 'index');
      const read = async (...args: string[]): Promise<string> => {
        const outcome = await git.run(args, { cwd, signal, indexFile });
        const failure = gitFailureMessage(args[0] ?? '', outcome);
        if (failure !== undefined || outcome.kind !== 'exited') {
          throw new Error(`The goal's source could not be read: ${failure}`);
        }
        return outcome.stdout.trim();
      };
      try {
        const commit = await read('rev-parse', '--verify', 'HEAD^{commit}');
        await read('read-tree', commit);
        await read('add', '--all', ':/');
        const tree = await read('write-tree');
        return { commit, tree, committed: tree === (await read('rev-parse', `${commit}^{tree}`)) };
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },

    async runCheck(command, signal) {
      const startedAt = Date.now();
      const parameters = { command, timeout: GOAL_CHECK_TIMEOUT_MS };
      const { data } = await shell.execute(parameters, {
        toolName: shell.schema.name,
        parameters,
        signal,
      });
      const result = JSON.parse(String(data)) as IToolInvocationResult;
      return {
        exitCode: result.success ? (result.exitCode ?? null) : null,
        durationMs: Date.now() - startedAt,
        output: [result.output, result.error].filter(Boolean).join('\n'),
      };
    },
  };
}
