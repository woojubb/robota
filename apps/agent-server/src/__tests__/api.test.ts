import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ServerApiError, ServerClient } from '../client/client.js';
import { FixtureExecutor } from '../execution/fixture-executor.js';
import { startHarness, type IHarness } from './helpers.js';

async function code(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ServerApiError) return error.code;
    throw error;
  }
  return 'ok';
}

describe('hosted server API', () => {
  let h: IHarness;
  beforeEach(async () => {
    h = await startHarness({ executor: new FixtureExecutor(20) });
  });
  afterEach(() => h.close());

  async function projectWithKey(limits?: { maxConcurrentRuns?: number; dailyTokenLimit?: number }) {
    const project = await h.client.createProject('demo', limits);
    const key = await h.client.issueKey(project.id, 'backend');
    return { project, runner: h.client.withToken(key.secret), key };
  }

  it('serves health and capabilities without credentials', async () => {
    const anonymous = new ServerClient({
      baseUrl: (h.client as unknown as { options: { baseUrl: string } }).options.baseUrl,
    });
    expect((await anonymous.capabilities()).contract).toBe('v1');
  });

  it('runs an agent turn and records usage', async () => {
    const { project, runner } = await projectWithKey();
    const run = await runner.runToCompletion('run-00000001', { input: 'hello' });
    expect(run.status).toBe('succeeded');
    expect(run.output).toBe('echo: hello');
    expect(run.usage?.status).toBe('reported');
    const usage = await h.client.projectUsage(project.id);
    expect(usage.runs).toBe(1);
    expect(usage.promptTokens + usage.completionTokens).toBeGreaterThan(0);
    expect((await h.client.listRuns(project.id))[0]?.id).toBe('run-00000001');
  });

  it('returns the original run for an idempotent retry and refuses a changed request', async () => {
    const { runner } = await projectWithKey();
    const first = await runner.putRun('run-00000002', { input: 'same' });
    const again = await runner.putRun('run-00000002', { input: 'same' });
    expect(again.createdAt).toBe(first.createdAt);
    expect(await code(runner.putRun('run-00000002', { input: 'different' }))).toBe('run_conflict');
  });

  it('keeps runs private to their project', async () => {
    const a = await projectWithKey();
    const b = await projectWithKey();
    await a.runner.runToCompletion('run-00000003', { input: 'secret' });
    expect(await code(b.runner.getRun('run-00000003'))).toBe('not_found');
  });

  it('refuses unauthenticated, wrong-credential and revoked callers', async () => {
    const { project, runner, key } = await projectWithKey();
    const anonymous = new ServerClient({
      baseUrl: (h.client as unknown as { options: { baseUrl: string } }).options.baseUrl,
    });
    expect(await code(anonymous.listProjects())).toBe('unauthenticated');
    expect(await code(runner.listProjects())).toBe('unauthenticated');
    expect(await code(h.client.putRun('run-00000004', { input: 'x' }))).toBe('unauthenticated');
    await h.client.revokeKey(project.id, key.id);
    expect(await code(runner.putRun('run-00000004', { input: 'x' }))).toBe('unauthenticated');
  });

  it('enforces the concurrency limit and the daily token limit', async () => {
    const { runner } = await projectWithKey({ maxConcurrentRuns: 1 });
    await runner.putRun('run-00000005', { input: 'one' });
    expect(await code(runner.putRun('run-00000006', { input: 'two' }))).toBe('quota_exceeded');
    await runner.getRun('run-00000005', 5);

    const tight = await projectWithKey({ dailyTokenLimit: 1 });
    await tight.runner.runToCompletion('run-00000007', { input: 'spend something' });
    expect(await code(tight.runner.putRun('run-00000008', { input: 'again' }))).toBe(
      'quota_exceeded',
    );
  });

  it('refuses unknown models, bad bodies and suspended projects', async () => {
    const { project, runner } = await projectWithKey();
    expect(await code(runner.putRun('run-00000009', { input: 'x', model: 'nope' }))).toBe(
      'model_not_allowed',
    );
    expect(await code(runner.putRun('run-0000000a', { input: '' }))).toBe('invalid_request');
    expect(await code(runner.putRun('short', { input: 'x' }))).toBe('invalid_request');
    await h.client.suspendProject(project.id);
    expect(await code(runner.putRun('run-0000000b', { input: 'x' }))).toBe('project_suspended');
    await h.client.resumeProject(project.id);
    expect((await runner.runToCompletion('run-0000000c', { input: 'x' })).status).toBe('succeeded');
  });

  it('settles a failing run as failed with an error code', async () => {
    const { runner } = await projectWithKey();
    const run = await runner.runToCompletion('run-0000000d', { input: '[fixture:fail]' });
    expect(run.status).toBe('failed');
    expect(run.error?.code).toBe('execution_failed');
    expect(run.usage?.status).toBe('unknown');
  });

  it('cancels a queued or running run', async () => {
    const { runner } = await projectWithKey();
    await runner.putRun('run-0000000e', { input: 'long' });
    const cancelled = await runner.cancelRun('run-0000000e');
    expect(['cancelled', 'running']).toContain(cancelled.status);
    const settled = await runner.getRun('run-0000000e', 5);
    expect(settled.status).toBe('cancelled');
  });
});
