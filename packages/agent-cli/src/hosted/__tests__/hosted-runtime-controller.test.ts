import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { HostedRuntimeController } from '../hosted-runtime-controller.js';
import { drivenClock, hostedFixture } from './hosted-fixture.js';
import type { IHostedRuntimeExecutor } from '../hosted-runtime-types.js';

/** The runtime's first admission refresh, with the fixture's proof lifetime. */
const REFRESH_MS = 5000;

const fixtures: Awaited<ReturnType<typeof hostedFixture>>[] = [];
async function fixture() {
  const clock = drivenClock();
  const value = await hostedFixture({ now: clock.now });
  fixtures.push(value);
  /** What every controller of this fixture is built from; no deadline passes unless advanced. */
  const options = { environment: value.environment, resume: false, clock };
  return { ...value, clock, options };
}
afterEach(async () => {
  for (const value of fixtures.splice(0)) await value.close();
  vi.restoreAllMocks();
});

/** A mock that says when it was first called. */
function called<T>(result: () => Promise<T>) {
  let mark!: () => void;
  const first = new Promise<void>((resolve) => {
    mark = resolve;
  });
  const mock = vi.fn(async () => {
    mark();
    return result();
  });
  return { mock, first };
}

function immediateExecutor(): IHostedRuntimeExecutor {
  return {
    run: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
  };
}

// A hosted runtime proves its files from the POSIX owner and mode; Windows has neither.
describe.skipIf(process.platform === 'win32')('hosted runtime ownership and lifecycle', () => {
  it('owns observed session/model usage, execution completion and exactly one teardown', async () => {
    const value = await fixture();
    value.setUsage({ sessions: 1, modelCalls: 2, modelTokens: 30, costMicros: 400 });
    const executor = immediateExecutor();
    executor.run = vi.fn(async (_admission, control) => {
      control.observe({ sessions: 1, modelCalls: 2, modelTokens: 30, costMicros: 400 });
    });
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor: async () => executor,
    });
    await controller.run();
    expect(controller.status()).toEqual({
      state: 'stopped',
      usage: { sessions: 1, modelCalls: 2, modelTokens: 30, costMicros: 400 },
    });
    await controller.stop('again');
    expect(executor.stop).toHaveBeenCalledOnce();
    expect(executor.release).toHaveBeenCalledOnce();
    await expect(controller.run()).rejects.toThrow(/cannot reuse/);
  });

  it('owns broker-signed cumulative observations without executor-injected counters', async () => {
    const value = await fixture();
    const usage = { sessions: 1, modelCalls: 2, modelTokens: 30, costMicros: 400 };
    value.setProofTransform((proof) => ({ ...proof, usage: proof.role === 'broker' ? usage : null }));
    const controller = new HostedRuntimeController({
      ...value.options, createExecutor: async () => immediateExecutor(),
    });
    await controller.run();
    expect(controller.status()).toEqual({ state: 'stopped', usage });
  });

  it('refuses exhausted broker-observed budget before allocating an executor', async () => {
    const value = await fixture();
    value.writeConfig({ ...value.config, limits: { sessions: 1, modelCalls: 1, modelTokens: 30, costMicros: 400 } });
    value.setProofTransform((proof) => ({ ...proof, usage: proof.role === 'broker'
      ? { sessions: 1, modelCalls: 2, modelTokens: 30, costMicros: 400 } : null }));
    const createExecutor = vi.fn(async () => immediateExecutor());
    const controller = new HostedRuntimeController({ ...value.options, createExecutor });
    await expect(controller.run()).rejects.toThrow(/usage limit/u);
    expect(createExecutor).not.toHaveBeenCalled();
  });

  it('does not provision or execute after failed worker/broker admission', async () => {
    const value = await fixture();
    value.setUnavailable('broker');
    const createExecutor = vi.fn(async () => immediateExecutor());
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor,
    });
    await expect(controller.run()).rejects.toThrow(/broker backend/);
    expect(createExecutor).not.toHaveBeenCalled();
    expect(controller.status().state).toBe('failed');
  });

  it('preserves a factory refusal when no executor was allocated', async () => {
    const value = await fixture();
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor: async () => {
        throw new Error('task worker execution adapter is unavailable');
      },
    });
    await expect(controller.run()).rejects.toThrow('task worker execution adapter is unavailable');
    expect(controller.status().state).toBe('failed');
  });

  it('bounds a hung provision without claiming cleanup, then cleans a late resource', async () => {
    const value = await fixture();
    const executor = immediateExecutor();
    let provision!: (value: IHostedRuntimeExecutor) => void;
    const held = new Promise<IHostedRuntimeExecutor>((resolve) => {
      provision = resolve;
    });
    const released = called(async () => undefined);
    executor.release = released.mock;
    const create = called(async () => held);
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor: create.mock,
    });
    const running = controller.run().catch((error: Error) => error);
    await create.first;
    const stopping = controller.stop('during hung provisioning').catch((error: Error) => error);
    value.clock.advance(5000);
    expect(((await stopping) as Error).message).toContain('resource cleanup failed');
    expect(((await running) as Error).message).toContain('resource cleanup failed');
    expect(controller.status().state).toBe('failed');
    expect(executor.release).not.toHaveBeenCalled();
    provision(executor);
    await released.first;
    expect(executor.run).not.toHaveBeenCalled();
    expect(executor.stop).toHaveBeenCalledOnce();
    expect(executor.release).toHaveBeenCalledOnce();
    expect(controller.status().state).toBe('failed');
  });

  it('denies malformed or decreasing usage observations', async () => {
    const value = await fixture();
    const executor = immediateExecutor();
    executor.run = vi.fn(async (_admission, control) => {
      control.observe({ sessions: 1, modelCalls: 1, modelTokens: 10, costMicros: 20 });
      control.observe({ sessions: 1, modelCalls: 1, modelTokens: 9, costMicros: 20 });
    });
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor: async () => executor,
    });
    await expect(controller.run()).rejects.toThrow(/moved backward/);
    expect(executor.release).toHaveBeenCalledOnce();
  });

  it('waits for an in-flight provision and cleans the resulting resource before stop settles', async () => {
    const value = await fixture();
    const executor = immediateExecutor();
    let provision!: (value: IHostedRuntimeExecutor) => void;
    const held = new Promise<IHostedRuntimeExecutor>((resolve) => {
      provision = resolve;
    });
    const create = called(async () => held);
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor: create.mock,
    });
    const running = controller.run().catch((error: Error) => error);
    await create.first;
    let finished = false;
    const stopping = controller.stop('during provisioning').then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    provision(executor);
    await stopping;
    expect(await running).toBeInstanceOf(Error);
    expect(executor.run).not.toHaveBeenCalled();
    expect(executor.stop).toHaveBeenCalledOnce();
    expect(executor.release).toHaveBeenCalledOnce();
  });

  it('stops a real owned child process when the runtime lifetime is exhausted', async () => {
    const value = await fixture();
    value.writeConfig({ ...value.config, lifetimeMs: 150 });
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      cwd: value.directory,
      env: {},
      stdio: 'ignore',
    });
    const exited = new Promise<void>((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', () => resolve());
    });
    const stop = vi.fn(async () => {
      child.kill('SIGTERM');
      await exited;
    });
    const release = vi.fn(async () => undefined);
    const run = called(() => exited);
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor: async () => ({ run: run.mock, stop, release }),
    });
    try {
      const running = controller.run().catch((error: Error) => error);
      await run.first;
      value.clock.advance(149);
      expect(controller.status().state).toBe('running');
      value.clock.advance(1);
      expect(((await running) as Error).message).toContain('lifetime exhausted');
      expect(stop).toHaveBeenCalledOnce();
      expect(release).toHaveBeenCalledOnce();
      expect(() => process.kill(child.pid!, 0)).toThrow();
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  });

  it('stops active execution when a current broker epoch cannot be verified', async () => {
    const value = await fixture();
    const executor = immediateExecutor();
    const run = called(() => new Promise<void>(() => undefined));
    executor.run = run.mock;
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor: async () => executor,
    });
    const running = controller.run().catch((error: Error) => error);
    await run.first;
    value.setProofTransform((proof) => ({ ...proof, epoch: 2 }));
    value.clock.advance(REFRESH_MS);
    expect(((await running) as Error).message).toContain('admission was lost');
    expect(executor.stop).toHaveBeenCalledOnce();
    expect(executor.release).toHaveBeenCalledOnce();
  });

  it('stops active execution when its admission expires without a renewal', async () => {
    const value = await fixture();
    value.setProofTransform((proof) => ({ ...proof, expiresAt: proof.issuedAt + 4000 }));
    const executor = immediateExecutor();
    const run = called(() => new Promise<void>(() => undefined));
    executor.run = run.mock;
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor: async () => executor,
    });
    const running = controller.run().catch((error: Error) => error);
    await run.first;
    // The refresh gets no answer from here on, so nothing renews the admission.
    value.setBrokerHold(() => new Promise<void>(() => undefined));
    value.clock.advance(3999);
    expect(controller.status().state).toBe('running');
    value.clock.advance(1);
    expect(controller.status().state).not.toBe('running');
    expect(((await running) as Error).message).toContain('admission expired');
    expect(executor.release).toHaveBeenCalledOnce();
  });

  it.each(['sessions', 'modelCalls', 'modelTokens', 'costMicros'] as const)(
    'stops a real owned process when refreshed %s exceeds the owner limit', async (key) => {
      const value = await fixture();
      value.writeConfig({ ...value.config, limits: { ...value.config.limits, [key]: 1 } });
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        cwd: value.directory, env: {}, stdio: 'ignore',
      });
      const exited = new Promise<void>((resolve, reject) => {
        child.once('error', reject); child.once('exit', () => resolve());
      });
      const run = called(() => exited);
      const stop = vi.fn(async () => { child.kill('SIGTERM'); await exited; });
      const release = vi.fn(async () => undefined);
      const controller = new HostedRuntimeController({ ...value.options,
        createExecutor: async () => ({ run: run.mock, stop, release }),
      });
      try {
        const running = controller.run().catch((error: Error) => error);
        await run.first;
        value.setUsage({ ...value.usage(), [key]: 2 });
        value.clock.advance(REFRESH_MS);
        expect(((await running) as Error).message).toContain('usage limit exhausted');
        expect(controller.status().usage[key]).toBe(2);
        expect(stop).toHaveBeenCalledOnce(); expect(release).toHaveBeenCalledOnce();
        expect(() => process.kill(child.pid!, 0)).toThrow();
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await exited;
      }
    },
  );

  it('collects final accounting after a short execution before reporting success', async () => {
    const value = await fixture();
    const executor = immediateExecutor();
    executor.run = vi.fn(async () => value.setUsage({ sessions: 1, modelCalls: 3, modelTokens: 6, costMicros: 9 }));
    const controller = new HostedRuntimeController({ ...value.options,
      createExecutor: async () => executor });
    await controller.run();
    expect(controller.status().usage).toEqual(value.usage());
    expect(controller.status().usage.modelCalls).toBe(3);
    expect(executor.release).toHaveBeenCalledOnce();
  });

  it('refuses success when final broker accounting is unavailable and still releases the worker', async () => {
    const value = await fixture();
    const executor = immediateExecutor();
    executor.run = vi.fn(async () => value.setUnavailable('broker'));
    const controller = new HostedRuntimeController({ ...value.options,
      createExecutor: async () => executor });
    await expect(controller.run()).rejects.toThrow(/broker backend/u);
    expect(executor.stop).toHaveBeenCalledOnce(); expect(executor.release).toHaveBeenCalledOnce();
  });

  it('refuses a current signed accounting regression on refresh', async () => {
    const value = await fixture();
    value.setUsage({ sessions: 1, modelCalls: 2, modelTokens: 4, costMicros: 6 });
    const executor = immediateExecutor();
    const run = called(() => new Promise<void>(() => undefined));
    executor.run = run.mock;
    const controller = new HostedRuntimeController({ ...value.options,
      createExecutor: async () => executor });
    const running = controller.run().catch((error: Error) => error);
    await run.first;
    value.setUsage({ sessions: 1, modelCalls: 1, modelTokens: 4, costMicros: 6 });
    value.clock.advance(REFRESH_MS);
    expect(((await running) as Error).message).toContain('accounting moved backward');
    expect(executor.release).toHaveBeenCalledOnce();
  });

  it('still attempts release when stop fails and reports failed cleanup', async () => {
    const value = await fixture();
    const executor = immediateExecutor();
    executor.stop = vi.fn(async () => {
      throw new Error('synthetic stop failure');
    });
    const controller = new HostedRuntimeController({
      ...value.options,
      createExecutor: async () => executor,
    });
    await expect(controller.run()).rejects.toThrow(/resource cleanup failed/);
    expect(executor.release).toHaveBeenCalledOnce();
    expect(controller.status().state).toBe('failed');
  });

  it('requires fresh admission on restart rather than resurrecting an old grant', async () => {
    const value = await fixture();
    const firstExecutor = immediateExecutor();
    const first = new HostedRuntimeController({
      ...value.options,
      createExecutor: async () => firstExecutor,
    });
    await first.run();
    value.setProofTransform((proof) => ({ ...proof, epoch: 2 }));
    const createExecutor = vi.fn(async () => immediateExecutor());
    const next = await first.restart({
      ...value.options,
      createExecutor,
    });
    await expect(next.run()).rejects.toThrow(/epoch/);
    expect(createExecutor).not.toHaveBeenCalled();
    expect(firstExecutor.release).toHaveBeenCalledOnce();
  });
});
