import { requireTimerLimit } from '@robota-sdk/agent-core';
import { createZodFunctionTool } from '@robota-sdk/agent-tools';
import { z } from 'zod';

import { requireToolExecutionRoot } from './execution-root.js';

// Defining a tool and telling the permission system what it does arrive together.
import './tool-permission-profiles.js';

import type { IBackgroundTaskManager } from '@robota-sdk/agent-executor';
import type { TBackgroundPrimitive } from '@robota-sdk/agent-interface/execution';

const DEFAULT_PROCESS_TIMEOUT_MS = 120_000;

const BackgroundProcessSchema = z.object({
  command: z.string().describe('The shell command to start in the background'),
  timeout: z
    .number()
    .optional()
    .describe(
      'Optional timeout in whole milliseconds, at most 2147483647. 0 sets no limit. Default is 120000.',
    ),
  workingDirectory: z
    .string()
    .optional()
    .describe('Working directory for the command. Defaults to the current project directory.'),
  stdin: z.string().optional().describe('Optional stdin to write after the process starts.'),
  outputLimitBytes: z
    .number()
    .optional()
    .describe('Maximum captured output bytes kept in the task result.'),
});

type TBackgroundProcessArgs = z.infer<typeof BackgroundProcessSchema>;

export interface IBackgroundProcessToolDeps {
  backgroundTaskManager: IBackgroundTaskManager;
  cwd?: string;
  parentSessionId?: string;
  metadata?: Record<string, TBackgroundPrimitive>;
}

function stringifyStarted(taskId: string, status: string, command: string): string {
  return JSON.stringify({
    success: true,
    background: true,
    output: '',
    taskId,
    status,
    command,
  });
}

function stringifyProcessError(message: string): string {
  return JSON.stringify({
    success: false,
    background: true,
    output: '',
    error: `Background process error: ${message}`,
  });
}

async function startBackgroundProcess(
  args: TBackgroundProcessArgs,
  deps: IBackgroundProcessToolDeps,
): Promise<string> {
  try {
    // Zero is the task's own word for no limit, so it never becomes the delay of a timer.
    if (args.timeout !== undefined && args.timeout !== 0) {
      requireTimerLimit('timeout', args.timeout);
    }
    const state = await deps.backgroundTaskManager.spawn({
      kind: 'process',
      label: args.command,
      mode: 'background',
      parentSessionId: deps.parentSessionId ?? 'unknown-session',
      depth: 0,
      cwd: args.workingDirectory ?? requireToolExecutionRoot(deps.cwd, 'BackgroundProcess'),
      command: args.command,
      stdin: args.stdin,
      timeoutMs: args.timeout ?? DEFAULT_PROCESS_TIMEOUT_MS,
      outputLimitBytes: args.outputLimitBytes,
      metadata: deps.metadata,
    });
    return stringifyStarted(state.id, state.status, args.command);
  } catch (error) {
    return stringifyProcessError(error instanceof Error ? error.message : String(error));
  }
}

export function createBackgroundProcessTool(
  deps: IBackgroundProcessToolDeps,
): ReturnType<typeof createZodFunctionTool> {
  return createZodFunctionTool(
    'BackgroundProcess',
    'Start a shell command as a managed background task. Use this for long-running commands that should not block the current conversation. Use /background list, /background read <taskId>, /background cancel <taskId>, or /background close <taskId> to inspect or control it.',
    BackgroundProcessSchema,
    async (params) => startBackgroundProcess(params as TBackgroundProcessArgs, deps),
  );
}
