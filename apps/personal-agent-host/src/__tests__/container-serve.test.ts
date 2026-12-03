import { mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { HostError } from '../errors.js';
import { FakeRuntime } from '../runtime/fake.js';
import { type IRunningHost, startServe } from '../serve.js';
import { hostEnv } from './admin-harness.js';
import { FakeEngine } from './fake-engine.js';
import { addInput, cleanTempDirs, KEY, tempDir } from './harness.js';

const engines: FakeEngine[] = [];
const hosts: IRunningHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.stop()));
  await Promise.all(engines.splice(0).map((engine) => engine.close()));
  await cleanTempDirs();
});

async function refusal(env: NodeJS.ProcessEnv): Promise<HostError> {
  const error = await startServe(env, { log: () => undefined }).then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HostError);
  return error as HostError;
}

async function serveOnFakeEngine(
  lines: string[] = [],
): Promise<{ engine: FakeEngine; host: IRunningHost }> {
  const engine = new FakeEngine();
  await engine.listen();
  engines.push(engine);
  const host = await startServe(
    hostEnv(await tempDir(), {
      PERSONAL_AGENT_HOST_GUARD_IMAGE: 'guard:test',
      PERSONAL_AGENT_HOST_ENGINE_ENDPOINT: engine.endpoint,
      PERSONAL_AGENT_HOST_DNS_SERVERS: '10.0.0.2, 10.0.0.3',
    }),
    { log: (line) => lines.push(line), reconcileMs: 3_600_000 },
  );
  hosts.push(host);
  return { engine, host };
}

describe('serve with the vm backend', () => {
  it('chooses the vm backend when the runtime is set, and starts units under it', async () => {
    const lines: string[] = [];
    const engine = new FakeEngine();
    await engine.listen();
    engines.push(engine);
    engine.vmRuntimeName = 'io.containerd.kata.v2';
    const host = await startServe(
      hostEnv(await tempDir(), {
        PERSONAL_AGENT_HOST_ALLOW_CONTAINER: 'false',
        PERSONAL_AGENT_HOST_VM_RUNTIME: 'io.containerd.kata.v2',
        PERSONAL_AGENT_HOST_GUARD_IMAGE: 'guard:test',
        PERSONAL_AGENT_HOST_ENGINE_ENDPOINT: engine.endpoint,
        PERSONAL_AGENT_HOST_DNS_SERVERS: '10.0.0.2',
      }),
      { log: (line) => lines.push(line), reconcileMs: 3_600_000 },
    );
    hosts.push(host);
    expect(lines.join('\n')).toContain(
      'VM backend: every unit runs in a guest of its own under the io.containerd.kata.v2 runtime',
    );
    const view = await host.plane.add(addInput('alice', { backend: undefined }));
    expect(view.backend).toBe('vm');
    const [name] = engine.containerNames();
    expect((engine.container(name) as Record<string, any>).HostConfig.Runtime).toBe(
      'io.containerd.kata.v2',
    );
    expect(engine.resolverWrites).toEqual([['10.0.0.2']]);
    expect((await host.plane.status()).runtime).toMatchObject({ backend: 'vm', guard: 'verified' });
  });

  it('names both backends when none is configured', async () => {
    const error = await refusal(
      hostEnv(await tempDir(), {
        PERSONAL_AGENT_HOST_GUARD_IMAGE: 'guard:test',
        PERSONAL_AGENT_HOST_ALLOW_CONTAINER: 'false',
      }),
    );
    expect(error.message).toContain('PERSONAL_AGENT_HOST_VM_RUNTIME');
    expect(error.message).toContain('PERSONAL_AGENT_HOST_ALLOW_CONTAINER=true');
    expect(error.message).toContain('PERSONAL_AGENT_HOST_GUARD_IMAGE');
  });
});

describe('serve with the container backend', () => {
  it('refuses without the setting that says accounts are trusted, naming it', async () => {
    const dir = await tempDir();
    const error = await refusal(
      hostEnv(dir, {
        PERSONAL_AGENT_HOST_ALLOW_CONTAINER: 'false',
        PERSONAL_AGENT_HOST_GUARD_IMAGE: 'guard:test',
      }),
    );
    expect(error.code).toBe('refused');
    expect(error.message).toContain('PERSONAL_AGENT_HOST_ALLOW_CONTAINER');
    expect(error.message).toMatch(/trusted accounts/u);
  });

  it('refuses without the image that applies the guard, naming it', async () => {
    const error = await refusal(hostEnv(await tempDir()));
    expect(error.message).toContain('PERSONAL_AGENT_HOST_GUARD_IMAGE');
  });

  it('serves units on the engine behind the settings, guarded, and says who it is for', async () => {
    const lines: string[] = [];
    const { engine, host } = await serveOnFakeEngine(lines);
    expect(lines.join('\n')).toMatch(/Container backend: .*trusted people only/u);
    expect(lines.join('\n')).toContain('no proxy is configured');

    const view = await host.plane.add(addInput('alice'));
    expect(view.id).toBe('alice');
    expect(engine.containerNames()).toHaveLength(1);
    expect(engine.containerNames()[0]).toMatch(/^pah-[a-f0-9]{8}-alice$/u);
    expect(engine.guardRules).toContain('ip daddr { 10.0.0.2, 10.0.0.3 }');
    expect((await host.plane.status()).runtime.guard).toBe('verified');
    // The key went into the one unit, and nowhere in the engine's other calls.
    const carrying = engine.requests.filter((r) => JSON.stringify(r.body ?? null).includes(KEY));
    expect(carrying.map((r) => r.path)).toEqual(['/containers/create']);
  });

  it('stops every unit when the guard is lost and cannot be reapplied', async () => {
    const { engine, host } = await serveOnFakeEngine();
    await host.plane.add(addInput('alice'));
    expect(engine.containerNames()).toHaveLength(1);
    engine.flushGuard();
    engine.guardApplyFailure = { code: 1, output: 'Error: Operation not supported' };
    const report = await host.plane.reconcile();
    expect(report.guard).toBe('unverified');
    expect(report.stopped).toEqual(['alice']);
    expect(engine.containerNames()).toEqual([]);
  });

  it.each(['restarting', 'paused', 'unknown-future-state'])(
    'stops an existing container in %s state when the guard is lost',
    async (status) => {
      const { engine, host } = await serveOnFakeEngine();
      await host.plane.add(addInput('alice'));
      const [name] = engine.containerNames();
      if (!name) throw new Error('expected unit container');
      engine.setContainerStatus(name, status);
      engine.flushGuard();
      engine.guardApplyFailure = { code: 1, output: 'Error: Operation not supported' };
      const report = await host.plane.reconcile();
      expect(report.guard).toBe('unverified');
      expect(report.stopped).toEqual(['alice']);
      expect(engine.container(name)).toBeUndefined();
      expect(engine.volumeNames()).toContain(`${name}-state`);
      expect(engine.networkNames()).toContain(name);
    },
  );


  it('logs audit write failure while a scheduled pass still stops every unit', async () => {
    const dir = await tempDir();
    const runtime = new FakeRuntime();
    const lines: string[] = [];
    const host = await startServe(hostEnv(dir), {
      runtime,
      log: (line) => lines.push(line),
      reconcileMs: 20,
    });
    hosts.push(host);
    await host.plane.add(addInput('alice'));
    await host.plane.add(addInput('bob'));
    await unlink(join(dir, 'audit.log'));
    await mkdir(join(dir, 'audit.log'));
    runtime.setGuard('unverified');

    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (lines.includes('reconcile: audit log write failed')) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(lines).toContain('reconcile: audit log write failed');
    expect((await runtime.list()).every((unit) => unit.state === 'stopped')).toBe(true);
    expect(lines.join('\n')).not.toContain('alice');
    expect(lines.join('\n')).not.toContain('bob');
    expect(lines.join('\n')).not.toContain(KEY);
  });

  it('reports a verified recovery audit failure without replacing the original error', async () => {
    const dir = await tempDir();
    const runtime = new FakeRuntime();
    const lines: string[] = [];
    let failDiagnostic = false;
    const host = await startServe(hostEnv(dir), {
      runtime,
      log: (line) => {
        lines.push(line);
        if (failDiagnostic && line === 'reconcile: audit log write failed') throw new Error('log sink failed');
      },
      reconcileMs: 3_600_000,
    });
    hosts.push(host);
    await host.plane.add(addInput('alice'));
    await unlink(join(dir, 'audit.log'));
    await mkdir(join(dir, 'audit.log'));
    runtime.setGuard('unverified');
    runtime.failNext('stop', new Error('injected stop failure'));
    await host.plane.reconcile();

    runtime.setGuard('verified');
    const original = new Error('injected recovery failure');
    vi.spyOn(runtime, 'recoverProviderChecks').mockRejectedValue(original);
    runtime.calls.length = 0;
    await expect(host.plane.recover()).rejects.toBe(original);
    expect(lines).toContain('reconcile: audit log write failed');
    const status = await host.plane.status();
    expect(status.audit.failures).toBeGreaterThan(0);
    expect(status.audit.last).toBe('audit: write failed');
    expect(runtime.calls.some((call) => /^(?:start|stop):/u.test(call))).toBe(false);
    failDiagnostic = true;
    await expect(host.plane.recover()).rejects.toBe(original);
    expect(lines.join('\n')).not.toContain('alice');
    expect(lines.join('\n')).not.toContain(KEY);
  });

  it('reapplies a flushed guard from the reconcile loop and keeps the units running', async () => {
    const { engine, host } = await serveOnFakeEngine();
    await host.plane.add(addInput('alice'));
    engine.flushGuard();
    const report = await host.plane.reconcile();
    expect(report.guard).toBe('verified');
    expect(report.stopped).toEqual([]);
    expect(engine.guardRules).toBeDefined();
    expect(engine.containerNames()).toHaveLength(1);
  });
});
