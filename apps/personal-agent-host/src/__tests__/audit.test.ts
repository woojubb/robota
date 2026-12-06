import { mkdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { AuditLog, type IAuditEntry } from '../audit.js';
import { cleanTempDirs, tempDir } from './harness.js';

afterEach(cleanTempDirs);

const unix = process.platform !== 'win32';

const entry = (command: string): Omit<IAuditEntry, 'ts'> => ({
  actor: 'test',
  command,
  account: null,
  result: 'ok',
  reason: null,
});

async function commands(path: string): Promise<string[]> {
  const text = await readFile(path, 'utf8').catch(() => '');
  return text
    .split('\n')
    .filter(Boolean)
    .map((line) => (JSON.parse(line) as IAuditEntry).command);
}

/** A directory where the log should be: every write to it fails. */
async function blockLog(path: string): Promise<void> {
  await rm(path, { force: true });
  await mkdir(path);
}

async function unblockLog(path: string): Promise<void> {
  await rm(path, { recursive: true });
}

async function logPath(): Promise<string> {
  return join(await tempDir(), 'audit.log');
}

describe('audit log', () => {
  it('writes held entries before the next one, in the order they were made', async () => {
    const path = await logPath();
    const log = await AuditLog.open(path);
    await log.append(entry('first'));
    await blockLog(path);
    await expect(log.append(entry('second'))).rejects.toThrow();
    await expect(log.append(entry('third'))).rejects.toThrow();
    await unblockLog(path);

    await log.append(entry('fourth'));
    expect(await commands(path)).toEqual(['second', 'third', 'fourth']);
    await expect(stat(`${path}.held`)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('keeps the held entries owner-only, as the log is', async () => {
    const path = await logPath();
    const log = await AuditLog.open(path);
    await blockLog(path);
    await expect(log.append(entry('held'))).rejects.toThrow();
    if (unix) expect((await stat(`${path}.held`)).mode & 0o777).toBe(0o600);
  });

  it('writes the held entries when the host opens the log again', async () => {
    const path = await logPath();
    const log = await AuditLog.open(path);
    await blockLog(path);
    await expect(log.append(entry('before-restart'))).rejects.toThrow();
    await expect(AuditLog.open(path)).resolves.toBeInstanceOf(AuditLog);
    expect(await commands(`${path}.held`)).toEqual(['before-restart']);

    await unblockLog(path);
    const restarted = await AuditLog.open(path);
    expect(await commands(path)).toEqual(['before-restart']);
    await restarted.append(entry('after-restart'));
    expect(await commands(path)).toEqual(['before-restart', 'after-restart']);
    await expect(stat(`${path}.held`)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('stops holding at its limit and ends with one marker line', async () => {
    const path = await logPath();
    const log = await AuditLog.open(path, { heldLimitBytes: 400 });
    await blockLog(path);
    for (let i = 0; i < 8; i += 1) {
      await expect(log.append(entry(`entry-${i}`))).rejects.toThrow();
    }
    // Three lines fit in 400 bytes; the fourth does not, and the marker closes the sidecar.
    const held = ['entry-0', 'entry-1', 'entry-2', 'audit-overflow'];
    expect(await commands(`${path}.held`)).toEqual(held);

    await unblockLog(path);
    await log.append(entry('after'));
    expect(await commands(path)).toEqual([...held, 'after']);
  });
});
