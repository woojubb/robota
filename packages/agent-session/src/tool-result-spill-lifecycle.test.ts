/**
 * What a host of the spill store sees around its lifetime: no listener pile-up when it makes many
 * stores, and nothing left behind when its process is ended by a hangup rather than by `shutdown()`.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { runSourceChild, sourceModule } from './__tests__/killed-child-helpers.js';
import { NodeToolResultSpillStore } from './tool-result-spill-store.js';

const parents: string[] = [];

function parent(): string {
  const path = mkdtempSync(join(tmpdir(), 'agent-spill-lifecycle-'));
  parents.push(path);
  return path;
}

afterEach(() => {
  for (const path of parents.splice(0)) rmSync(path, { recursive: true, force: true });
});

describe('many stores in one process', () => {
  it('share one exit listener, so a host making many gets no listener-leak warning', async () => {
    const root = parent();
    const before = process.listenerCount('exit');
    const warnings: string[] = [];
    const onWarning = (warning: Error): void => {
      warnings.push(warning.name);
    };
    process.on('warning', onWarning);
    try {
      const stores = Array.from(
        { length: 11 },
        () => new NodeToolResultSpillStore({ sealing: 'plain', parentDirectory: root }),
      );

      expect(process.listenerCount('exit') - before).toBeLessThanOrEqual(1);
      await Promise.all(stores.map((store) => store.shutdown()));
      expect(process.listenerCount('exit')).toBe(before);
    } finally {
      process.off('warning', onWarning);
    }
    expect(warnings).not.toContain('MaxListenersExceededWarning');
    expect(readdirSync(root)).toEqual([]);
  });

  it('records the owning process inside each spill directory', async () => {
    const root = parent();
    const store = new NodeToolResultSpillStore({ sealing: 'plain', parentDirectory: root });

    const [name] = readdirSync(root);
    const record = JSON.parse(readFileSync(join(root, name!, '.owner.json'), 'utf8')) as {
      pid: number;
    };
    expect(record.pid).toBe(process.pid);
    await store.shutdown();
    expect(readdirSync(root)).toEqual([]);
  });
});

describe('a shutdown that finds a file it did not write', () => {
  it('fails and keeps the owner’s marker, so a later start can still sweep the directory', async () => {
    const root = parent();
    const store = new NodeToolResultSpillStore({ sealing: 'plain', parentDirectory: root });
    const [name] = readdirSync(root);
    writeFileSync(join(root, name!, 'foreign.txt'), 'not the store');

    await expect(store.shutdown()).rejects.toMatchObject({ code: 'cleanup-failed' });

    expect(readdirSync(join(root, name!)).sort()).toEqual(['.owner.json', 'foreign.txt']);
  });
});

describe.skipIf(process.platform === 'win32')('a process ended by a hangup', () => {
  it('leaves no spilled result behind and still dies by the hangup', async () => {
    const root = parent();
    const script = [
      `import { NodeToolResultSpillStore } from ${sourceModule('tool-result-spill-store.ts')};`,
      "const store = new NodeToolResultSpillStore({ parentDirectory: process.argv[1], sealing: 'plain' });",
      "await store.write('conversation content');",
      "process.kill(process.pid, 'SIGHUP');",
      'setInterval(() => {}, 1000);',
    ].join('\n');

    const child = await runSourceChild(script, [root]).ended;

    expect(child.signal, child.stderr).toBe('SIGHUP');
    expect(readdirSync(root)).toEqual([]);
  });
});
