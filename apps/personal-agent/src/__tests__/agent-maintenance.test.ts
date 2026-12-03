import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createPersonalAgent } from '../agent.js';
import { createProviderFromProfile } from '../provider.js';
import { createUnitActivity } from '../unit-activity.js';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const extra = { sessionName: 'Goal', instructions: 'Work.', permissionMode: 'plan' } as const;
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

function makeAgent() {
  const stateDir = mkdtempSync(join(tmpdir(), 'personal-maintenance-'));
  directories.push(stateDir);
  const activity = createUnitActivity();
  const agent = createPersonalAgent({
    stateDir,
    activity,
    provider: createProviderFromProfile(
      { type: 'openai', model: 'model', baseURL: 'http://127.0.0.1:1', apiKeyEnv: 'KEY' },
      { KEY: 'not-a-secret' },
    ),
  });
  return { agent, activity, stateDir };
}

describe('personal session maintenance registry', () => {
  it('tracks initialization and real close, and refuses new work while sealed', async () => {
    const { agent, activity } = makeAgent();
    const session = agent.openSession(extra);
    expect(activity.freezeIfIdle('initializing', () => undefined)).toEqual({ status: 'busy' });
    await session.whenInitialized();
    await settled();
    expect(() => agent.sessionsForMaintenanceCheckpoint()).toThrow(/requires a sealed/i);

    const frozen = activity.freezeIfIdle('first', () => {
      expect(agent.sessionsForMaintenanceCheckpoint()).toEqual([session]);
      session.checkpointForHostMaintenance();
      return undefined;
    });
    expect(frozen.status).toBe('frozen');
    expect(() => agent.openSession(extra)).toThrow(/temporarily unavailable/i);
    await expect(session.shutdown()).rejects.toThrow(/temporarily unavailable/i);
    if (frozen.status !== 'frozen') throw new Error('expected frozen');
    activity.release('first', frozen.token);

    const closing = session.shutdown();
    expect(session.shutdown()).toBe(closing);
    expect(activity.freezeIfIdle('closing', () => undefined)).toEqual({ status: 'busy' });
    await closing;
    const finished = activity.freezeIfIdle('finished', () => {
      expect(agent.sessionsForMaintenanceCheckpoint()).toEqual([]);
      return undefined;
    });
    expect(finished.status).toBe('frozen');
  });

  it('keeps a failed durable close as a sticky refusal', async () => {
    const { agent, activity, stateDir } = makeAgent();
    const session = agent.openSession(extra);
    await session.whenInitialized();
    await settled();
    const path = join(stateDir, 'goal-sessions');
    renameSync(path, `${path}-kept`);
    writeFileSync(path, 'not a directory');
    await expect(session.shutdown()).rejects.toThrow();
    expect(() =>
      activity.freezeIfIdle('uncertain', () => {
        agent.sessionsForMaintenanceCheckpoint();
        return undefined;
      }),
    ).toThrow(/unconfirmed/i);
  });

  it('keeps an initialization failure as a sticky refusal', async () => {
    const { agent, activity, stateDir } = makeAgent();
    const path = join(stateDir, 'goal-sessions');
    rmSync(path, { force: true, recursive: true });
    writeFileSync(path, 'not a directory');
    const session = agent.openSession(extra);
    await expect(session.whenInitialized()).rejects.toThrow();
    await settled();
    expect(() =>
      activity.freezeIfIdle('uncertain-init', () => {
        agent.sessionsForMaintenanceCheckpoint();
        return undefined;
      }),
    ).toThrow(/unconfirmed/i);
  });
});
