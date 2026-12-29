import { describe, expect, it, vi } from 'vitest';

import {
  capacityMeasurements,
  deliveredVersion,
  executorApplication,
  waitForExecutorRollout,
} from './executor-rollout.mjs';

const before = {
  id: 'app',
  name: 'robota-agent-server-executor-staging',
  image: 'old',
  version: 1,
};
const after = { ...before, image: 'new', version: 2 };
const attested = (configuration: string, ready = true, version = 'delivered-worker') => ({
  version,
  configuration,
  ready,
});

describe('executor rollout evidence', () => {
  it('selects the exact environment and the latest fully deployed Worker version', () => {
    expect(executorApplication([before], 'staging')).toBe(before);
    expect(() => executorApplication([before], 'production')).toThrow(/cannot identify/);
    const deployments = [
      { annotations: { 'workers/message': 'commit earlier' }, versions: [] },
      {
        annotations: { 'workers/message': 'commit delivered' },
        versions: [{ version_id: 'delivered-worker', percentage: 100 }],
      },
    ];
    expect(deliveredVersion(deployments, 'delivered')).toBe('delivered-worker');
    expect(() => deliveredVersion(deployments, 'earlier')).toThrow(/latest Worker/);
  });

  it('takes the fast path when the executor image and configuration did not change', async () => {
    const instances = vi.fn();
    const pause = vi.fn();
    const changed = await waitForExecutorRollout({
      environment: 'staging',
      before,
      after: before,
      beforeAttestation: attested('same'),
      version: 'delivered-worker',
      attestation: async () => attested('same'),
      instances,
      pause,
    });
    expect(changed).toBe(false);
    expect(instances).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
  });

  it('waits for the executor Durable Objects to adopt the delivered Worker before the fast path', async () => {
    const attestation = vi
      .fn()
      .mockResolvedValueOnce(attested('same', false))
      .mockResolvedValueOnce(attested('same'));
    const pause = vi.fn();
    expect(
      await waitForExecutorRollout({
        environment: 'staging',
        before,
        after: before,
        beforeAttestation: attested('same'),
        version: 'delivered-worker',
        attestation,
        instances: vi.fn(),
        pause,
      }),
    ).toBe(false);
    expect(attestation).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('does not take the fast path while the old Worker still answers', async () => {
    const attestation = vi
      .fn()
      .mockResolvedValueOnce(attested('same', true, 'old-worker'))
      .mockResolvedValueOnce(attested('same', true));
    const pause = vi.fn();
    expect(
      await waitForExecutorRollout({
        environment: 'staging',
        before,
        after: before,
        beforeAttestation: attested('same', true, 'old-worker'),
        version: 'delivered-worker',
        attestation,
        instances: vi.fn(),
        pause,
      }),
    ).toBe(false);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it('waits until the old executor has drained before allowing a canary run', async () => {
    const instances = vi
      .fn()
      .mockResolvedValueOnce([{ name: 'executor-0', state: 'running', version: 1 }])
      .mockResolvedValueOnce([
        { name: 'executor-0', state: 'running', version: 2 },
        { name: 'executor-1', state: 'inactive', version: null },
      ]);
    const changed = await waitForExecutorRollout({
      environment: 'staging',
      before,
      after,
      beforeAttestation: attested('same', true, 'old-worker'),
      version: 'delivered-worker',
      attestation: async () => attested('same'),
      instances,
      pause: async () => {},
    });
    expect(changed).toBe(true);
    expect(instances).toHaveBeenCalledTimes(2);
  });

  it('allows all four executors to drain and ignores unstarted instances', async () => {
    let minutes = 0;
    const changed = await waitForExecutorRollout({
      environment: 'staging',
      before,
      after,
      beforeAttestation: attested('same'),
      version: 'delivered-worker',
      attestation: async () => attested('same'),
      instances: async () => [
        {
          name: 'executor-3',
          state: minutes < 60 ? 'running' : 'stopped',
          version: before.version,
        },
        { name: 'executor-2', state: 'inactive', version: null },
      ],
      now: () => minutes * 60_000,
      pause: async () => {
        minutes += 15;
      },
    });
    expect(changed).toBe(true);
    expect(minutes).toBe(60);
  });

  it('does not wait on terminated old container instances', async () => {
    expect(
      await waitForExecutorRollout({
        environment: 'staging',
        before,
        after,
        beforeAttestation: attested('same'),
        version: 'delivered-worker',
        attestation: async () => attested('same'),
        instances: async () => [
          { name: 'old-stopped', state: 'stopped', version: 1 },
          { name: 'old-failed', state: 'failed', version: 1 },
          { name: 'old-inactive', state: 'inactive', version: 1 },
          { name: 'current', state: 'running', version: 2 },
        ],
        timeoutMs: 0,
      }),
    ).toBe(true);
  });

  it('requires fresh Durable Object configuration even when the image is unchanged', async () => {
    const attestation = vi
      .fn()
      .mockResolvedValueOnce(attested('new', false))
      .mockResolvedValueOnce(attested('new'));
    const instances = vi.fn();
    expect(
      await waitForExecutorRollout({
        environment: 'staging',
        before,
        after: before,
        beforeAttestation: attested('old'),
        version: 'delivered-worker',
        attestation,
        instances,
        pause: async () => {},
      }),
    ).toBe(true);
    expect(instances).not.toHaveBeenCalled();
  });

  it('fails closed when an old executor cannot drain within the bound', async () => {
    let time = 0;
    await expect(
      waitForExecutorRollout({
        environment: 'staging',
        before,
        after,
        beforeAttestation: attested('same'),
        version: 'delivered-worker',
        attestation: async () => attested('same'),
        instances: async () => [{ name: 'executor-0', state: 'running', version: 1 }],
        now: () => time,
        pause: async () => void (time += 5),
        timeoutMs: 10,
        pollMs: 5,
      }),
    ).rejects.toThrow(/old container instance/);
  });
});

describe('delivery capacity measurements', () => {
  const cold = { name: 'executor-2', before: 'stopped', after: 'fresh', elapsedMs: 401 };
  const warm = { name: 'executor-3', before: 'fresh', after: 'fresh', elapsedMs: 0 };
  const reading = { version: 'current', verified: 2, databaseBytes: 4096, executors: [cold, warm] };

  it('logs only validated measurements from the current deployment', () => {
    const body = {
      ...reading,
      secret: 'private',
      executors: [{ ...cold, owner: 'private' }, warm],
    };
    expect(capacityMeasurements(body, 'current')).toEqual({
      signal: 'platform.capacity',
      databaseBytes: 4096,
      executors: [cold, warm],
    });
  });

  it.each([
    null,
    { verified: 2 },
    { ...reading, version: 'previous' },
    { ...reading, verified: 1 },
    { ...reading, databaseBytes: -1 },
    { ...reading, executors: [cold] },
    { ...reading, executors: [cold, cold] },
    { ...reading, executors: [cold, { ...warm, after: 'stale' }] },
    { ...reading, executors: [cold, { ...warm, before: 'draining' }] },
    { ...reading, executors: [cold, { ...warm, elapsedMs: -1 }] },
  ])('rejects missing, stale or invalid evidence', (body) => {
    expect(() => capacityMeasurements(body, 'current')).toThrow(/capacity evidence/);
  });
});
