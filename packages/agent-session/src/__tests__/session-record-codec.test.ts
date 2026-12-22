/**
 * The versioned total decoder for a persisted interactive-session record.
 *
 * Two table-driven suites do most of the work, both built from ONE maximal fixture:
 *   1. a malformed corpus, asserting `corrupt` and never a throw;
 *   2. a single-field mutation per nested contract family, asserting the reported field PATH.
 *
 * The second is the property test the issue asks for, spelled as a table: no single-field mutation
 * of a valid record decodes as valid.
 */

import { PARAMETER_SCHEMA_KEYWORDS } from '@robota-sdk/agent-core';
import { describe, expect, it } from 'vitest';

import {
  INTERACTIVE_SESSION_RECORD_KEYS,
  SESSION_RECORD_ENVELOPE_VERSION,
  decodeInteractiveSessionRecord,
  decodeVersionedInteractiveSessionRecord,
} from '../session-record-codec/index.js';

import type { IParameterSchema } from '@robota-sdk/agent-core';
import type { IInteractiveSessionRecord } from '@robota-sdk/agent-interface/session';
import type { TSessionRecordDecodeOutcome } from '../session-record-codec/index.js';

/** A record with every optional field populated and every nested contract family present. */
function maximalRecord(): IInteractiveSessionRecord {
  return {
    id: 'session-1',
    name: 'a named session',
    cwd: '/work',
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-02T00:00:00.000Z',
    systemPrompt: 'be useful',
    systemPromptManifest: {
      harnessVersion: 'sha256:0123456789ab',
      sections: [
        { id: 'preset-persona', source: 'persona', characters: 9 },
        { id: 'runtime-cwd', source: 'runtime', characters: 40 },
      ],
    },
    sandboxSnapshotId: 'snapshot-1',
    messages: [
      {
        id: 'm1',
        role: 'user',
        content: 'hello',
        timestamp: new Date('2026-08-01T00:00:01.000Z'),
        state: 'complete',
        name: 'someone',
        metadata: { seen: true, count: 2, tag: 'x', tags: ['a'], scores: { a: 1 } },
        parts: [
          { type: 'text', text: 'hello' },
          { type: 'image_inline', mimeType: 'image/png', data: 'AAA' },
          { type: 'image_uri', uri: 'https://example.test/i.png', mimeType: 'image/png' },
          { type: 'audio_inline', mimeType: 'audio/wav', data: 'YXVkaW8=' },
          { type: 'resource_link', uri: 'fixture://snapshot', name: 'snapshot', size: 3 },
          { type: 'resource_embedded', uri: 'fixture://text', text: 'persisted effect' },
          { type: 'resource_embedded', uri: 'fixture://binary', blob: 'YmluYXJ5' },
        ],
      },
      {
        id: 'm2',
        role: 'assistant',
        content: null,
        timestamp: new Date('2026-08-01T00:00:02.000Z'),
        state: 'complete',
        toolCalls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }],
      },
      {
        id: 'm3',
        role: 'system',
        content: 'system text',
        timestamp: new Date('2026-08-01T00:00:03.000Z'),
        state: 'interrupted',
      },
      {
        id: 'm4',
        role: 'tool',
        content: 'tool output',
        timestamp: new Date('2026-08-01T00:00:04.000Z'),
        state: 'complete',
        toolCallId: 'c1',
        name: 'read',
      },
    ],
    history: [
      {
        id: 'h1',
        timestamp: new Date('2026-08-01T00:00:05.000Z'),
        category: 'chat',
        type: 'user',
        data: { anything: { nested: [1, 'two', false, null] } },
      },
    ],
    toolSchemas: [
      {
        name: 'read',
        description: 'read a file',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'the path' },
            depth: { type: 'integer', minimum: 0, maximum: 9, default: 1 },
            query: { type: 'string', minLength: 1, maxLength: 4096 },
            tags: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 5 },
            labels: { type: 'object', minProperties: 1, maxProperties: 9 },
            mode: { enum: ['a', 'b'] },
            either: { anyOf: [{ type: 'string' }, { type: 'number' }] },
            list: { type: 'array', items: { type: 'string' }, additionalProperties: false },
          },
          required: ['path'],
        },
        outputSchema: { type: 'string', pattern: '^.*$', format: 'uri' },
      },
    ],
    backgroundTasks: [
      {
        id: 't1',
        kind: 'agent',
        label: 'a task',
        agentType: 'general-purpose',
        status: 'completed',
        mode: 'background',
        parentSessionId: 'session-1',
        parentTaskId: 't0',
        resumeSessionId: 'session-1-fork',
        depth: 1,
        cwd: '/work',
        pid: 4242,
        startedAt: '2026-08-01T00:01:00.000Z',
        updatedAt: '2026-08-01T00:02:00.000Z',
        lastActivityAt: '2026-08-01T00:01:30.000Z',
        completedAt: '2026-08-01T00:02:00.000Z',
        promptPreview: 'do the thing',
        isolation: 'worktree',
        currentAction: 'writing',
        unread: false,
        logPath: '/logs/t1.log',
        transcriptPath: '/logs/t1.jsonl',
        transcriptSealed: true,
        worktreePath: '/wt/t1',
        branchName: 'feat/t1',
        worktreeStatus: 'clean',
        worktreeNextAction: 'none',
        worktreeBaseRevision: 'abc1234',
        parentWorktreeStatus: 'clean',
        timeoutReason: 'idle',
        metadata: { retries: 0, flagged: false, owner: 'me' },
        result: {
          taskId: 't1',
          kind: 'agent',
          output: 'done',
          metadata: { lines: 12 },
          usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
          deniedToolCalls: {
            total: 2,
            byReason: {
              'denied-by-person': 1,
              'no-approver': 1,
              'approver-error': 0,
              cancelled: 0,
            },
          },
        },
        error: { category: 'timeout', message: 'too slow', recoverable: true },
      },
      {
        id: 't2',
        kind: 'process',
        label: 'a process task',
        status: 'completed',
        mode: 'background',
        parentSessionId: 'session-1',
        depth: 0,
        cwd: '/work',
        updatedAt: '2026-08-01T00:02:00.000Z',
        unread: false,
        result: {
          taskId: 't2',
          kind: 'process',
          output: 'exited',
          exitCode: 1,
          signalCode: 'SIGTERM',
        },
      },
      {
        // A scheduled-kind task, so `commandPreview`/`nextFireAt`/`schedule` — no longer
        // legal on the agent-kind `t1` above — are still covered by the maximal fixture.
        id: 't3',
        kind: 'scheduled',
        label: 'a scheduled task',
        status: 'sleeping',
        mode: 'background',
        parentSessionId: 'session-1',
        depth: 0,
        cwd: '/work',
        updatedAt: '2026-08-01T00:04:00.000Z',
        unread: false,
        commandPreview: 'echo hi',
        nextFireAt: '2026-08-03T00:00:00.000Z',
        schedule: {
          cronExpression: '0 * * * *',
          agentInstruction: 'wake up',
          command: 'echo hi',
          shell: '/bin/zsh',
          env: { KEY: 'value' },
        },
      },
    ],
    backgroundTaskEvents: [
      { type: 'background_task_created', task: taskState() },
      { type: 'background_task_started', task: taskState() },
      { type: 'background_task_updated', task: taskState() },
      { type: 'background_task_text_delta', taskId: 't1', delta: 'chunk' },
      { type: 'background_task_tool_start', taskId: 't1', toolName: 'read', firstArg: 'a.ts' },
      { type: 'background_task_tool_end', taskId: 't1', toolName: 'read', success: true },
      {
        type: 'background_task_permission_request',
        taskId: 't1',
        requestId: 'r1',
        toolName: 'write',
        toolArgs: { path: 'a.ts', force: false, retries: 1 },
      },
      { type: 'background_task_completed', task: taskState() },
      { type: 'background_task_failed', task: taskState() },
      { type: 'background_task_cancelled', task: taskState() },
      { type: 'background_task_closed', taskId: 't1' },
      { type: 'background_task_waking', taskId: 't1', instruction: 'continue' },
    ],
    backgroundJobGroups: [
      {
        id: 'g1',
        parentSessionId: 'session-1',
        waitPolicy: 'wait_all',
        taskIds: ['t1'],
        status: 'completed',
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:03:00.000Z',
        label: 'a group',
        completedAt: '2026-08-01T00:03:00.000Z',
        results: [
          {
            taskId: 't1',
            label: 'a task',
            status: 'completed',
            summary: 'ok',
            outputRef: '/logs/t1.log',
            transcriptSealed: true,
            startedAt: '2026-08-01T00:01:00.000Z',
            completedAt: '2026-08-01T00:02:00.000Z',
            error: { category: 'runner', message: 'noted', recoverable: false },
          },
        ],
      },
    ],
    backgroundJobGroupEvents: [
      { type: 'background_job_group_created', group: jobGroupState() },
      { type: 'background_job_group_updated', group: jobGroupState() },
      { type: 'background_job_group_completed', group: jobGroupState() },
    ],
    skillActivationEvents: [
      {
        type: 'skill-activation',
        skillName: 'a-skill',
        source: 'plugin',
        invocation: 'model-tool',
        mode: 'fork',
        status: 'failed',
        timestamp: '2026-08-01T00:04:00.000Z',
        qualifiedName: 'plugin:a-skill',
        error: 'it failed',
      },
    ],
    memoryEvents: [
      {
        type: 'memory_candidate_saved',
        at: '2026-08-01T00:05:00.000Z',
        candidateId: 'c1',
        topic: 'a topic',
        reason: 'because',
        data: { nested: { ok: true }, list: [1, 2] },
      },
    ],
    usedMemoryReferences: [{ topic: 'a topic', path: '/mem/a.md', score: 0.5, truncated: false }],
    contextReferences: [
      {
        id: 'r1',
        sourcePath: '/work/AGENTS.md',
        relativePath: 'AGENTS.md',
        originalReference: '@AGENTS.md',
        loadType: 'prompt-reference',
        status: 'active',
        byteLength: 120,
        loadedAt: '2026-08-01T00:06:00.000Z',
        lastUsedAt: '2026-08-01T00:07:00.000Z',
      },
    ],
    goal: {
      id: 'goal-1',
      objective: 'finish it',
      status: 'stopped',
      stopReason: 'no-progress',
      iterations: 3,
      maxIterations: 10,
      startedAt: '2026-08-01T00:08:00.000Z',
      progress: [{ iteration: 1, signal: 'continue', reason: 'more to do' }],
      requirements: { checks: ['pnpm test', 'pnpm lint'], commit: true },
      startedFrom: { commit: 'c0', tree: 't0', committed: true, branch: 'feat/x' },
      startedSettings: { '': { 'filter.x.clean': 'd1' }, lib: { 'remote.origin.url': 'd2' } },
      endedAt: '2026-08-01T00:08:30.000Z',
      verification: {
        iteration: 1,
        passed: false,
        problem: 'The checks changed the working tree.',
        source: { commit: 'c1', tree: 't1', committed: false },
        checks: [
          { command: 'pnpm test', exitCode: 0, durationMs: 12.5, output: 'ok' },
          { command: 'pnpm lint', exitCode: null, durationMs: 3, output: 'Aborted' },
        ],
      },
    },
    plan: {
      id: 'plan-1',
      objective: 'plan it',
      steps: [{ id: 's1', description: 'first', status: 'done' }],
      phase: 'executing',
      createdAt: '2026-08-01T00:09:00.000Z',
      approvedAt: '2026-08-01T00:10:00.000Z',
    },
    activeBranch: { branchId: 'b1', checkpointId: 'cp1' },
  };
}

function taskState() {
  return maximalRecordTask();
}

function maximalRecordTask() {
  return {
    id: 't1',
    kind: 'agent' as const,
    label: 'a task',
    status: 'running' as const,
    mode: 'background' as const,
    parentSessionId: 'session-1',
    depth: 0,
    cwd: '/work',
    updatedAt: '2026-08-01T00:02:00.000Z',
    unread: true,
  };
}

function jobGroupState() {
  return {
    id: 'g1',
    parentSessionId: 'session-1',
    waitPolicy: 'detached' as const,
    taskIds: ['t1'],
    status: 'running' as const,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:03:00.000Z',
    results: [],
  };
}

/** The record as it comes back off disk: JSON, so every `Date` has become a string. */
function persisted(record: IInteractiveSessionRecord = maximalRecord()): unknown {
  return JSON.parse(JSON.stringify(record)) as unknown;
}

/** Mutate one field, addressed by a dotted/bracketed path, on a fresh persisted copy. */
function persistedWith(path: string, value: unknown): unknown {
  const root = persisted() as Record<string, unknown>;
  const steps = path.split(/\.|\[|\]\.?/).filter((step) => step.length > 0);
  const last = steps.pop() as string;
  let cursor: Record<string, unknown> = root;
  for (const step of steps) {
    cursor = cursor[step] as Record<string, unknown>;
  }
  if (value === undefined) delete cursor[last];
  else cursor[last] = value;
  return root;
}

function issuePaths(outcome: TSessionRecordDecodeOutcome): string[] {
  return outcome.status === 'corrupt' ? outcome.issues.map((issue) => issue.path) : [];
}

describe('decodeInteractiveSessionRecord — total over unknown input', () => {
  const corpus: Array<[string, unknown]> = [
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['a JSON string', '{}'],
    ['an array', []],
    ['an empty object', {}],
    ['a boolean', true],
    ['a record missing every required field', { name: 'x' }],
    [
      'a record whose messages are absent',
      {
        id: 'a',
        cwd: '/',
        createdAt: '2026-08-01T00:00:00.000Z',
        updatedAt: '2026-08-01T00:00:00.000Z',
      },
    ],
  ];

  it.each(corpus)('reports %s as corrupt without throwing', (_label, value) => {
    expect(() => decodeInteractiveSessionRecord(value)).not.toThrow();
    const outcome = decodeInteractiveSessionRecord(value);
    expect(outcome.status).toBe('corrupt');
    if (outcome.status === 'corrupt') expect(outcome.issues.length).toBeGreaterThan(0);
  });
});

describe('decodeInteractiveSessionRecord — a maximal record round-trips', () => {
  it('decodes a persisted maximal record to valid', () => {
    const outcome = decodeInteractiveSessionRecord(persisted());
    if (outcome.status !== 'valid') {
      throw new Error(`expected valid, got ${outcome.status}: ${JSON.stringify(outcome, null, 2)}`);
    }
    expect(outcome.record).toStrictEqual(maximalRecord());
  });

  it('revives the contract-declared Date members as Date instances', () => {
    const outcome = decodeInteractiveSessionRecord(persisted());
    if (outcome.status !== 'valid') throw new Error('expected valid');
    for (const message of outcome.record.messages) {
      expect(message.timestamp).toBeInstanceOf(Date);
    }
    for (const entry of outcome.record.history ?? []) {
      expect(entry.timestamp).toBeInstanceOf(Date);
    }
    expect(outcome.record.messages[0]?.timestamp.toISOString()).toBe('2026-08-01T00:00:01.000Z');
  });

  it('accepts a record that is already in memory, with real Date members', () => {
    const outcome = decodeInteractiveSessionRecord(maximalRecord());
    expect(outcome.status).toBe('valid');
  });

  it('retains prompt execution root identity through persisted history decoding', () => {
    const record = maximalRecord();
    const root = {
      usageObservationId: 'turn-1',
      turnId: 'turn-1',
      outcome: 'success',
      promptExecutionStartedAt: '2026-08-01T00:00:01.000Z',
      promptExecutionEndedAt: '2026-08-01T00:00:02.000Z',
      promptExecutionOutcome: 'success',
      promptExecutionTraceId: '1234567890abcdef1234567890abcdef',
      promptExecutionSpanId: '1234567890abcdef',
    };
    record.history!.push({
      id: 'usage-observation_turn-1',
      timestamp: new Date('2026-08-01T00:00:02.000Z'),
      category: 'event',
      type: 'usage-observation',
      data: root,
    });
    const child = {
      traceId: root.promptExecutionTraceId,
      parentSpanId: root.promptExecutionSpanId,
      spanId: 'abcdef1234567890',
      startedAt: '2026-08-01T00:00:01.100Z',
      endedAt: '2026-08-01T00:00:01.900Z',
      outcome: 'failure',
      round: 1,
      callId: '123e4567-e89b-42d3-a456-426614174000',
      disposition: 'invoked',
      providerId: 'openai',
      modelId: 'gpt-4o',
      usageProvenance: 'complete',
      promptTokens: 100,
      completionTokens: 50,
      totalTokens: 150,
      cacheReadTokens: 60,
      cacheWriteTokens: 30,
    };
    record.history!.push({
      id: 'provider-call-trace-1',
      timestamp: new Date('2026-08-01T00:00:01.900Z'),
      category: 'event',
      type: 'provider-call-trace',
      data: child,
    });
    const toolChild = {
      traceId: root.promptExecutionTraceId,
      parentSpanId: root.promptExecutionSpanId,
      spanId: 'fedcba0987654321',
      startedAt: '2026-08-01T00:00:01.200Z',
      endedAt: '2026-08-01T00:00:01.800Z',
      outcome: 'success',
    };
    record.history!.push({
      id: 'tool-body-trace-1',
      timestamp: new Date('2026-08-01T00:00:01.800Z'),
      category: 'event',
      type: 'tool-body-trace',
      data: toolChild,
    });

    const outcome = decodeInteractiveSessionRecord(JSON.parse(JSON.stringify(record)));
    if (outcome.status !== 'valid') throw new Error('expected valid');
    expect(outcome.record.history?.at(-3)?.data).toEqual(root);
    expect(outcome.record.history?.at(-2)?.data).toEqual(child);
    expect(outcome.record.history?.at(-1)?.data).toEqual(toolChild);
  });
});

describe('decodeInteractiveSessionRecord — every subset keyword survives a reload', () => {
  /** One value per `IParameterSchema` member: a new member fails to compile until it is added. */
  const everyMember: { [K in keyof Required<IParameterSchema>]: IParameterSchema[K] } = {
    type: 'string',
    description: 'a node',
    enum: ['a', 'b'],
    items: { type: 'string' },
    properties: { nested: { type: 'string' } },
    required: ['nested'],
    anyOf: [{ type: 'string' }],
    additionalProperties: false,
    minimum: 1,
    maximum: 2,
    minLength: 0,
    maxLength: 3,
    minItems: 0,
    maxItems: 4,
    minProperties: 0,
    maxProperties: 5,
    pattern: '^a',
    format: 'uri',
    default: 'a',
  };

  it('covers the subset the projector derives from the type', () => {
    expect(Object.keys(everyMember).sort()).toEqual([...PARAMETER_SCHEMA_KEYWORDS].sort());
  });

  it.each(PARAMETER_SCHEMA_KEYWORDS)(
    '%s is declared and decoded, not refused or dropped',
    (key) => {
      const node = { [key]: everyMember[key] };
      const outcome = decodeInteractiveSessionRecord(
        persistedWith('toolSchemas[0].parameters.properties.path', node),
      );

      expect(issuePaths(outcome)).toEqual([]);
      const decoded = outcome.status === 'valid' ? outcome.record.toolSchemas?.[0] : undefined;
      expect(decoded?.parameters.properties['path']).toEqual(node);
    },
  );
});

describe('decodeInteractiveSessionRecord — background task result kind discrimination', () => {
  it('rejects an agent-kind result carrying process-only exitCode', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('backgroundTasks[0].result.exitCode', 0),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[0].result.exitCode');
  });

  it('rejects an agent-kind result carrying process-only signalCode', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('backgroundTasks[0].result.signalCode', 'SIGTERM'),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[0].result.signalCode');
  });

  it('rejects a process-kind result carrying agent-only usage', () => {
    const record = persisted() as { backgroundTasks: Array<Record<string, unknown>> };
    const task = record.backgroundTasks[0]!;
    task['kind'] = 'process';
    (task['result'] as Record<string, unknown>)['kind'] = 'process';
    const outcome = decodeInteractiveSessionRecord(record);
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[0].result.usage');
  });

  it('rejects a process-kind result carrying agent-only deniedToolCalls', () => {
    const record = persisted() as { backgroundTasks: Array<Record<string, unknown>> };
    const task = record.backgroundTasks[0]!;
    task['kind'] = 'process';
    (task['result'] as Record<string, unknown>)['kind'] = 'process';
    const outcome = decodeInteractiveSessionRecord(record);
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[0].result.deniedToolCalls');
  });
});

describe('decodeInteractiveSessionRecord — background task state kind discrimination', () => {
  it('rejects a process-kind task carrying agent-only agentType', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('backgroundTasks[1].agentType', 'general-purpose'),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[1].agentType');
  });

  it('rejects a process-kind task carrying agent-only isolation', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('backgroundTasks[1].isolation', 'worktree'),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[1].isolation');
  });

  it('rejects a process-kind task carrying agent-only resumeSessionId', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('backgroundTasks[1].resumeSessionId', 'session-1-fork'),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[1].resumeSessionId');
  });

  it('rejects a process-kind task carrying agent-only worktreePath', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('backgroundTasks[1].worktreePath', '/wt/t1'),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[1].worktreePath');
  });

  it('rejects an agent-kind task carrying non-agent-only commandPreview', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('backgroundTasks[0].commandPreview', 'ls'),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[0].commandPreview');
  });

  it('rejects an agent-kind task carrying scheduled-only schedule', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('backgroundTasks[0].schedule', {
        cronExpression: '0 * * * *',
      }),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[0].schedule');
  });

  it('rejects a process-kind task carrying scheduled-only nextFireAt', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('backgroundTasks[1].nextFireAt', '2026-08-03T00:00:00.000Z'),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('backgroundTasks[1].nextFireAt');
  });

  it('permits pid/logPath/transcriptPath on a process-kind task — shared, not agent-exclusive', () => {
    const outcome = decodeInteractiveSessionRecord(persistedWith('backgroundTasks[1].pid', 555));
    expect(outcome.status).toBe('valid');
  });
});

describe('decodeInteractiveSessionRecord — every nested family reports its path', () => {
  const mutations: Array<[string, string, unknown]> = [
    ['root scalar', 'id', 42],
    ['message base', 'messages[0].state', 'halfway'],
    ['message variant', 'messages[1].content', 7],
    ['message part', 'messages[0].parts[1].mimeType', null],
    ['tool call', 'messages[1].toolCalls[0].function', 'read'],
    ['history entry', 'history[0].category', 5],
    ['tool schema', 'toolSchemas[0].name', null],
    ['parameter schema', 'toolSchemas[0].parameters.properties.path.type', 'stringy'],
    ['negative size bound', 'toolSchemas[0].parameters.properties.query.minLength', -1],
    ['fractional size bound', 'toolSchemas[0].parameters.properties.tags.maxItems', 1.5],
    ['textual size bound', 'toolSchemas[0].parameters.properties.labels.minProperties', '1'],
    ['background task', 'backgroundTasks[0].depth', 'deep'],
    ['background task sealed flag', 'backgroundTasks[0].transcriptSealed', false],
    ['background task result', 'backgroundTasks[0].result.output', 12],
    ['background task result exitCode', 'backgroundTasks[1].result.exitCode', 'x'],
    ['background task error', 'backgroundTasks[0].error.category', 'nope'],
    ['background task schedule', 'backgroundTasks[2].schedule.cronExpression', 3],
    ['background task event', 'backgroundTaskEvents[3].delta', 9],
    ['background task event payload', 'backgroundTaskEvents[0].task.id', null],
    ['job group', 'backgroundJobGroups[0].waitPolicy', 'whenever'],
    ['job group result', 'backgroundJobGroups[0].results[0].status', 'nearly'],
    ['job group result sealed flag', 'backgroundJobGroups[0].results[0].transcriptSealed', 'yes'],
    ['job group event', 'backgroundJobGroupEvents[0].group.taskIds', 't1'],
    ['skill activation', 'skillActivationEvents[0].mode', 'sideways'],
    ['memory event', 'memoryEvents[0].type', 'memory_candidate_eaten'],
    ['memory reference', 'usedMemoryReferences[0].score', 'high'],
    ['context reference', 'contextReferences[0].byteLength', '120'],
    ['goal', 'goal.iterations', 'three'],
    ['goal progress', 'goal.progress[0].signal', 'maybe'],
    ['goal requirement', 'goal.requirements.checks[0]', 7],
    ['goal commit requirement', 'goal.requirements.commit', false],
    ['goal source', 'goal.startedFrom.committed', 'yes'],
    ['goal settings', 'goal.startedSettings.lib.setting', 7],
    ['goal check', 'goal.verification.checks[0].exitCode', 'zero'],
    ['plan', 'plan.phase', 'pending'],
    ['plan step', 'plan.steps[0].status', 'started'],
    ['active branch', 'activeBranch.checkpointId', 12],
  ];

  it.each(mutations)('%s: a defect at %s is reported at that path', (_family, path, value) => {
    const outcome = decodeInteractiveSessionRecord(persistedWith(path, value));
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain(path);
  });

  it('reports a missing required nested field at its own path', () => {
    const outcome = decodeInteractiveSessionRecord(persistedWith('goal.objective', undefined));
    expect(issuePaths(outcome)).toContain('goal.objective');
  });

  it('reads a cleared branch head: a null checkpoint id is a head cleared on purpose', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('activeBranch', { branchId: 'branch-1', checkpointId: null }),
    );
    if (outcome.status !== 'valid') throw new Error('expected valid');
    expect(outcome.record.activeBranch).toEqual({ branchId: 'branch-1', checkpointId: null });
  });

  it('still requires the checkpoint id: absent is a defect, only null clears the head', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('activeBranch.checkpointId', undefined),
    );
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('activeBranch.checkpointId');
  });
});

describe('decodeInteractiveSessionRecord — date revival', () => {
  it('accepts an ISO-8601 string', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('messages[0].timestamp', '2026-08-01T00:00:09.000Z'),
    );
    if (outcome.status !== 'valid') throw new Error('expected valid');
    expect(outcome.record.messages[0]?.timestamp.toISOString()).toBe('2026-08-01T00:00:09.000Z');
  });

  it('accepts a Date instance', () => {
    const record = maximalRecord();
    const outcome = decodeInteractiveSessionRecord(record);
    if (outcome.status !== 'valid') throw new Error('expected valid');
    expect(outcome.record.messages[0]?.timestamp.getTime()).toBe(
      record.messages[0]?.timestamp.getTime(),
    );
  });

  it.each([['not-a-date'], [''], [0], [null], [{}]])(
    'rejects %s at messages[0].timestamp',
    (value) => {
      const outcome = decodeInteractiveSessionRecord(persistedWith('messages[0].timestamp', value));
      expect(outcome.status).toBe('corrupt');
      expect(issuePaths(outcome)).toContain('messages[0].timestamp');
    },
  );
});

describe('decodeInteractiveSessionRecord — string timestamps must parse', () => {
  it('rejects an updatedAt that Date.parse cannot read', () => {
    const outcome = decodeInteractiveSessionRecord(persistedWith('updatedAt', 'last thursday'));
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('updatedAt');
  });

  it('rejects an empty createdAt', () => {
    expect(issuePaths(decodeInteractiveSessionRecord(persistedWith('createdAt', '')))).toContain(
      'createdAt',
    );
  });

  it('keeps a valid string timestamp a string', () => {
    const outcome = decodeInteractiveSessionRecord(persisted());
    if (outcome.status !== 'valid') throw new Error('expected valid');
    expect(typeof outcome.record.updatedAt).toBe('string');
  });
});

describe('decodeInteractiveSessionRecord — unknown keys', () => {
  it.each([
    ['the root', 'surprise'],
    ['a message', 'messages[0].surprise'],
    ['a background task', 'backgroundTasks[0].surprise'],
    ['the goal', 'goal.surprise'],
  ])('rejects an unknown key on %s', (_where, path) => {
    const outcome = decodeInteractiveSessionRecord(persistedWith(path, 'x'));
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain(path);
  });

  it.each([
    ['history data', 'history[0].data.surprise'],
    ['message metadata', 'messages[0].metadata.surprise'],
    ['memory event data', 'memoryEvents[0].data.surprise'],
    ['task metadata', 'backgroundTasks[0].metadata.surprise'],
  ])('permits an unknown key inside %s', (_where, path) => {
    const outcome = decodeInteractiveSessionRecord(persistedWith(path, 'x'));
    expect(outcome.status).toBe('valid');
  });

  // A member ANOTHER variant declares is the case that separates per-variant key sets from one
  // union of all four. An implementation using the union would accept every one of these, and every
  // other unknown-key assertion in this file would stay green — so without these three the
  // discriminated key set is correct by construction and verified by nothing.
  it.each([
    ['toolCallId on a user message', 'messages[0].toolCallId', 'c1'],
    ['toolCalls on a user message', 'messages[0].toolCalls', []],
    ['name on an assistant message', 'messages[1].name', 'someone'],
    ['toolCallId on an assistant message', 'messages[1].toolCallId', 'c1'],
  ])('rejects %s — a member only another variant declares', (_case, path, value) => {
    const outcome = decodeInteractiveSessionRecord(persistedWith(path, value));
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain(path);
  });

  it('permits an unknown property name inside a tool schema properties map', () => {
    const outcome = decodeInteractiveSessionRecord(
      persistedWith('toolSchemas[0].parameters.properties.surprise', { type: 'string' }),
    );
    expect(outcome.status).toBe('valid');
  });
});

describe('decodeVersionedInteractiveSessionRecord — version gate', () => {
  it('decodes an envelope at the current version', () => {
    const outcome = decodeVersionedInteractiveSessionRecord({
      schemaVersion: SESSION_RECORD_ENVELOPE_VERSION,
      record: persisted(),
    });
    expect(outcome.status).toBe('valid');
  });

  it.each([[0], [3], [1.5], [-1]])('reports version %s as unsupported', (version) => {
    const outcome = decodeVersionedInteractiveSessionRecord({
      schemaVersion: version,
      record: persisted(),
    });
    // The raw `cwd` is still readable despite the version mismatch, so it rides along —
    // a caller that only wants to know which workspace this legacy record belongs to gets an answer.
    expect(outcome).toEqual({ status: 'unsupported', schemaVersion: version, cwd: '/work' });
  });

  it.each([
    ['a string version', '1'],
    ['an absent version', undefined],
    ['a null version', null],
  ])('reports %s as unsupported with schemaVersion undefined', (_label, version) => {
    const envelope: Record<string, unknown> = { record: persisted() };
    if (version !== undefined) envelope['schemaVersion'] = version;
    expect(decodeVersionedInteractiveSessionRecord(envelope)).toEqual({
      status: 'unsupported',
      schemaVersion: undefined,
      cwd: '/work',
    });
  });

  it('does not report nested field issues for an unsupported version', () => {
    const outcome = decodeVersionedInteractiveSessionRecord({
      schemaVersion: 99,
      record: { total: 'garbage' },
    });
    expect(outcome.status).toBe('unsupported');
    expect('issues' in outcome).toBe(false);
  });

  it('reports a non-envelope as corrupt rather than unsupported', () => {
    expect(decodeVersionedInteractiveSessionRecord(null).status).toBe('corrupt');
    expect(decodeVersionedInteractiveSessionRecord([]).status).toBe('corrupt');
  });

  it('reports a valid envelope carrying a corrupt record as corrupt', () => {
    const outcome = decodeVersionedInteractiveSessionRecord({
      schemaVersion: SESSION_RECORD_ENVELOPE_VERSION,
      record: persistedWith('id', 42),
    });
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toContain('record.id');
  });
});

describe('decodeInteractiveSessionRecord — issues accumulate', () => {
  it('reports every independent defect in one outcome', () => {
    const broken = persisted() as Record<string, unknown>;
    broken['id'] = 42;
    broken['cwd'] = null;
    const outcome = decodeInteractiveSessionRecord(broken);
    expect(issuePaths(outcome)).toEqual(expect.arrayContaining(['id', 'cwd']));
  });

  it('carries a message on every issue', () => {
    const outcome = decodeInteractiveSessionRecord({});
    if (outcome.status !== 'corrupt') throw new Error('expected corrupt');
    for (const issue of outcome.issues) {
      expect(issue.message.length).toBeGreaterThan(0);
    }
  });
});

describe('self-paced session-loop record', () => {
  const loop = {
    loopId: 'loop_stable',
    instruction: 'Check the current task',
    createdAt: '2026-09-24T00:00:00.000Z',
    expiresAt: '2026-10-01T00:00:00.000Z',
    revision: 2,
    generation: 1,
    phase: 'waiting',
    nextAllowedAt: '2026-09-24T00:20:00.000Z',
    delaySeconds: 1200,
    reason: 'Waiting for CI',
    fallbackUsed: false,
  };

  it('round-trips a durable loop independently of an ephemeral scheduled task', () => {
    const record = { ...(persisted() as object), sessionLoops: [loop] };
    const outcome = decodeInteractiveSessionRecord(record);
    expect(outcome.status).toBe('valid');
    if (outcome.status === 'valid') expect(outcome.record.sessionLoops).toEqual([loop]);
  });

  it('rejects malformed lifecycle members with located defects', () => {
    const record = {
      ...(persisted() as object),
      sessionLoops: [{ ...loop, revision: -1, nextAllowedAt: 'not-a-date' }],
    };
    const outcome = decodeInteractiveSessionRecord(record);
    expect(outcome.status).toBe('corrupt');
    expect(issuePaths(outcome)).toEqual(
      expect.arrayContaining(['sessionLoops[0].revision', 'sessionLoops[0].nextAllowedAt']),
    );
  });
});

describe('key parity between the contract and the decoder', () => {
  it('decodes every key the record contract declares', () => {
    const declared = {
      id: true,
      name: true,
      cwd: true,
      createdAt: true,
      updatedAt: true,
      messages: true,
      pendingExecution: true,
      history: true,
      systemPrompt: true,
      systemPromptManifest: true,
      toolSchemas: true,
      backgroundTasks: true,
      backgroundTaskEvents: true,
      backgroundJobGroups: true,
      backgroundJobGroupEvents: true,
      sessionLoops: true,
      skillActivationEvents: true,
      memoryEvents: true,
      usedMemoryReferences: true,
      contextReferences: true,
      sandboxSnapshotId: true,
      goal: true,
      plan: true,
      activeBranch: true,
    } satisfies Record<keyof IInteractiveSessionRecord, true>;

    expect([...INTERACTIVE_SESSION_RECORD_KEYS].sort()).toEqual(Object.keys(declared).sort());
  });

  it('exports a schema version', () => {
    expect(Number.isInteger(SESSION_RECORD_ENVELOPE_VERSION)).toBe(true);
  });
});

describe('decodeInteractiveSessionRecord — a background task without a result keeps its shape', () => {
  it('does not add a result key that was not persisted', () => {
    const raw = persisted() as { backgroundTasks: Array<Record<string, unknown>> };
    for (const task of raw.backgroundTasks) delete task['result'];
    const outcome = decodeInteractiveSessionRecord(raw);
    if (outcome.status !== 'valid') throw new Error(`expected valid, got ${outcome.status}`);
    for (const task of outcome.record.backgroundTasks ?? []) {
      expect(Object.prototype.hasOwnProperty.call(task, 'result')).toBe(false);
    }
  });
});

describe('resource observation record validation', () => {
  it.each([
    { type: 'resource_link', uri: 'fixture://receipt', name: 'receipt', size: -1 },
    { type: 'resource_link', uri: 'fixture://receipt', name: 'receipt', size: 1.5 },
    { type: 'resource_link', uri: 'fixture://receipt', name: 'receipt', description: 3 },
    { type: 'resource_embedded', uri: 'fixture://receipt', text: 'text', blob: 'YQ==' },
    { type: 'resource_embedded', uri: 'fixture://receipt' },
    { type: 'resource_embedded', uri: 'fixture://receipt', blob: 3 },
    { type: 'audio_inline', mimeType: 'audio/wav', data: null },
  ])('rejects malformed observation %# without throwing', (part) => {
    const value = JSON.parse(JSON.stringify(maximalRecord()));
    value.messages[0].parts = [part];
    expect(() => decodeInteractiveSessionRecord(value)).not.toThrow();
    expect(decodeInteractiveSessionRecord(value).status).toBe('corrupt');
  });
});
