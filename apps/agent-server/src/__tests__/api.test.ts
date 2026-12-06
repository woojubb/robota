import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FixtureAgentTurn } from '../adapters/execution/fixture.js';
import { ServerApiError, ServerClient } from '../client/client.js';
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

describe('gateway over the public contract', () => {
  let h: IHarness;
  beforeEach(async () => {
    h = await startHarness({ executors: [new FixtureAgentTurn(20)] });
  });
  afterEach(() => h.close());

  async function projectWithKey(limits?: { maxConcurrentRuns?: number; dailyUnitLimit?: number }) {
    const project = await h.client.createProject('demo', limits);
    const key = await h.client.issueKey(project.id, 'backend');
    return { project, runner: h.client.withToken(key.secret), key };
  }
  const anonymous = (): ServerClient => new ServerClient({ baseUrl: h.baseUrl });

  it('describes its capabilities without credentials', async () => {
    const view = await anonymous().capabilities();
    expect(view.contract).toBe('v1');
    expect(view.capabilities.map((c) => c.id)).toEqual(['agent.turn@1']);
  });

  it('runs an agent turn and records usage in units', async () => {
    const { project, runner } = await projectWithKey();
    const run = await runner.runToCompletion('run-00000001', { input: 'hello' });
    expect(run.status).toBe('succeeded');
    expect(run.result?.output).toBe('echo: hello');
    expect(run.usage?.status).toBe('reported');
    expect(run.usage?.units).toBe(
      (run.usage?.detail.promptTokens ?? 0) + (run.usage?.detail.completionTokens ?? 0),
    );
    const usage = await h.client.projectUsage(project.id);
    expect(usage.runs).toBe(1);
    expect(usage.units).toBeGreaterThan(0);
    expect((await h.client.listRuns(project.id))[0]?.capability).toBe('agent.turn@1');
  });

  it('returns the original run for an idempotent retry and refuses a changed request', async () => {
    const { runner } = await projectWithKey();
    const first = await runner.putRun('run-00000002', { input: 'same' });
    const again = await runner.putRun('run-00000002', { input: 'same', model: 'fixture-echo' });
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
    expect(await code(anonymous().listProjects())).toBe('unauthenticated');
    expect(await code(runner.listProjects())).toBe('unauthenticated');
    expect(await code(h.client.putRun('run-00000004', { input: 'x' }))).toBe('unauthenticated');
    await h.client.revokeKey(project.id, key.id);
    expect(await code(runner.putRun('run-00000004', { input: 'x' }))).toBe('unauthenticated');
  });

  it('enforces the concurrency limit and the daily unit limit', async () => {
    const { runner } = await projectWithKey({ maxConcurrentRuns: 1 });
    await runner.putRun('run-00000005', { input: 'one' });
    expect(await code(runner.putRun('run-00000006', { input: 'two' }))).toBe('quota_exceeded');
    await runner.getRun('run-00000005', 5);

    const tight = await projectWithKey({ dailyUnitLimit: 1 });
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

  it('settles a failing run as failed with an error code and unknown usage', async () => {
    const { runner } = await projectWithKey();
    const run = await runner.runToCompletion('run-0000000d', { input: '[fixture:fail]' });
    expect(run.status).toBe('failed');
    expect(run.error?.code).toBe('execution_failed');
    expect(run.usage?.status).toBe('unknown');
  });

  it('refuses to queue when no executor can run the capability', async () => {
    const down = await startHarness({
      executors: [
        {
          capability: 'agent.turn@1',
          isAvailable: () => false,
          execute: async () => {
            throw new Error('unused');
          },
        },
      ],
    });
    const project = await down.client.createProject('x');
    const key = await down.client.issueKey(project.id, 'k');
    expect(
      await code(down.client.withToken(key.secret).putRun('run-0000000f', { input: 'x' })),
    ).toBe('provider_unavailable');
    await down.close();
  });
});

describe('cancellation', () => {
  it('stops a running run at its next heartbeat and keeps no result', async () => {
    const h = await startHarness({ executors: [new FixtureAgentTurn(5_000)], heartbeatMs: 50 });
    const project = await h.client.createProject('c');
    const runner = h.client.withToken((await h.client.issueKey(project.id, 'k')).secret);
    await runner.putRun('run-cancel-01', { input: 'long' });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runner.cancelRun('run-cancel-01');
    const settled = await runner.getRun('run-cancel-01', 5);
    expect(settled.status).toBe('cancelled');
    expect(settled.result).toBeUndefined();
    await h.close();
  });
});
