import { describe, expect, it, vi } from 'vitest';

import { createBackgroundProcessTool } from '../background-process-tool.js';

import type { IBackgroundTaskManager } from '@robota-sdk/agent-executor';
import type { IToolResult } from '@robota-sdk/agent-core';
import type {
  IBackgroundTaskState,
  TBackgroundTaskRequest,
} from '@robota-sdk/agent-interface/execution';

function parseToolResult(toolResult: IToolResult): Record<string, unknown> {
  return JSON.parse(toolResult.data as string);
}

function makeTaskState(request: TBackgroundTaskRequest): IBackgroundTaskState {
  return {
    id: 'process_1',
    kind: 'process',
    label: request.label,
    status: 'running',
    mode: request.mode,
    parentSessionId: request.parentSessionId,
    depth: request.depth,
    cwd: request.cwd,
    updatedAt: '2026-04-30T00:00:00.000Z',
    ...(request.kind === 'process' ? { commandPreview: request.command } : {}),
    unread: false,
  };
}

function makeManager(spawn = vi.fn()): IBackgroundTaskManager {
  return {
    spawn,
    wait: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    cancel: vi.fn(),
    close: vi.fn(),
    pauseScheduledTask: vi.fn(),
    resumeScheduledTask: vi.fn(),
    editScheduledTask: vi.fn(),
    send: vi.fn(),
    readLog: vi.fn(),
    shutdown: vi.fn(),
    whenReleased: vi.fn(),
    subscribe: vi.fn(),
  };
}

describe('BackgroundProcess tool', () => {
  it('spawns a managed process task and returns metadata immediately', async () => {
    const spawn = vi.fn(async (request: TBackgroundTaskRequest) => makeTaskState(request));
    const manager = makeManager(spawn);
    const tool = createBackgroundProcessTool({
      backgroundTaskManager: manager,
      cwd: '/workspace',
      parentSessionId: 'session_1',
    });

    const result = parseToolResult(
      await tool.execute({
        command: 'pnpm test',
        timeout: 5000,
        workingDirectory: '/workspace/pkg',
        stdin: 'input\n',
        outputLimitBytes: 1024,
      }),
    );

    expect(spawn).toHaveBeenCalledWith({
      kind: 'process',
      label: 'pnpm test',
      mode: 'background',
      parentSessionId: 'session_1',
      depth: 0,
      cwd: '/workspace/pkg',
      command: 'pnpm test',
      stdin: 'input\n',
      timeoutMs: 5000,
      outputLimitBytes: 1024,
    });
    expect(result).toMatchObject({
      success: true,
      background: true,
      output: '',
      taskId: 'process_1',
      status: 'running',
      command: 'pnpm test',
    });
  });

  it.each([-1, 1.5, 2 ** 31])(
    'answers a timeout of %d with an error that names it, and starts nothing',
    async (timeout) => {
      const spawn = vi.fn(async (request: TBackgroundTaskRequest) => makeTaskState(request));
      const tool = createBackgroundProcessTool({
        backgroundTaskManager: makeManager(spawn),
        cwd: '/workspace',
      });

      const result = parseToolResult(await tool.execute({ command: 'pnpm test', timeout }));

      expect(result['success']).toBe(false);
      expect(result['error']).toMatch(
        /^Background process error: Configuration Error: timeout must be a whole number of milliseconds/,
      );
      expect(spawn).not.toHaveBeenCalled();
    },
  );

  it('hands a timeout of 0, which sets no limit, to the task', async () => {
    const spawn = vi.fn(async (request: TBackgroundTaskRequest) => makeTaskState(request));
    const tool = createBackgroundProcessTool({
      backgroundTaskManager: makeManager(spawn),
      cwd: '/workspace',
    });

    const result = parseToolResult(await tool.execute({ command: 'pnpm dev', timeout: 0 }));

    expect(result['success']).toBe(true);
    expect(spawn).toHaveBeenCalledWith(expect.objectContaining({ timeoutMs: 0 }));
  });

  it('returns a structured error when the process runner is unavailable', async () => {
    const manager = makeManager(vi.fn(async () => Promise.reject(new Error('no process runner'))));
    const tool = createBackgroundProcessTool({ backgroundTaskManager: manager, cwd: '/workspace' });

    const result = parseToolResult(await tool.execute({ command: 'long command' }));

    expect(result['success']).toBe(false);
    expect(result['background']).toBe(true);
    expect(result['error']).toBe('Background process error: no process runner');
  });
});

describe('BackgroundProcess execution root', () => {
  it('refuses to fall back to the process directory when built without a root', async () => {
    const spawn = vi.fn(async (request: TBackgroundTaskRequest) => makeTaskState(request));
    const tool = createBackgroundProcessTool({ backgroundTaskManager: makeManager(spawn) });
    const result = parseToolResult(await tool.execute({ command: 'ls' }));
    expect(spawn).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).toContain('no execution root');
  });
});
