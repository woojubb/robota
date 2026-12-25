import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, readdirSync, rmSync, statSync, utimesSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readBootId } from '@robota-sdk/agent-core/node';
import { expect, it } from 'vitest';
import { createKeyringFileStore, KeyringStoreError } from '@robota-sdk/agent-local-host';
import { fixtureKeyring } from './helpers.js';

const source = new URL('../../../../agent-local-host/src/index.ts', import.meta.url).href;

/**
 * Waits for a writer child to report on its fourth pipe that it is inside its write; one that ends
 * before it does fails here with what it printed.
 */
async function insideItsWrite(child: ReturnType<typeof spawn>): Promise<void> {
  const ready = child.stdio[3];
  if (!ready || !('on' in ready)) throw new Error('Missing readiness pipe.');
  let errors = '';
  child.stderr?.on('data', (chunk: Buffer) => (errors += chunk.toString('utf8')));
  await Promise.race([
    once(ready, 'data'),
    once(child, 'close').then(([code, signal]) => {
      throw new Error(`Writer ended with ${String(code ?? signal)} before writing: ${errors}`);
    }),
  ]);
}

it('does not admit a second update while a slow live writer holds the lock', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'keyring-concurrent-update-')));
  const path = join(root, 'secure', 'keyring.json');
  const { keyring } = await fixtureKeyring();
  createKeyringFileStore({ root, path }).create(keyring);
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    USERPROFILE: root,
    PRODUCT_USER_STATE_DIR: root,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  const slow = `import { createKeyringFileStore } from ${JSON.stringify(source)};
    import { readSync, writeSync, fsyncSync } from 'node:fs';
    const root = process.argv[1]; const path = process.argv[2];
    const store = createKeyringFileStore({ root, path, durability: { syncFile(fd) {
      writeSync(3, 'ready'); readSync(0, Buffer.alloc(1), 0, 1, null); fsyncSync(fd);
    } } });
    const current = store.load(); if (current.status !== 'present') process.exit(2);
    try { store.save({ ...current.keyring, slots: [...current.keyring.slots].reverse() }, current.keyring); }
    catch (error) { process.stderr.write(String(error.code)); process.exitCode = 3; }`;
  const child = spawn(
    process.execPath,
    ['--import', tsx, '--conditions=product-source', '--input-type=module', '-e', slow, root, path],
    { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] },
  );
  const completion = once(child, 'close');
  // Every lock is past this bound, so only the writer being alive keeps the second update out.
  const contender = createKeyringFileStore({ root, path, lockStaleAfterMs: -1 });
  let exitCode: number | null = null;
  try {
    await insideItsWrite(child);
    const current = contender.load();
    if (current.status !== 'present') throw new Error('The keyring is missing.');
    const changed = { ...current.keyring, slots: [...current.keyring.slots].reverse() };
    expect(() => contender.save(changed, current.keyring)).toThrow(
      expect.objectContaining<Partial<KeyringStoreError>>({ code: 'busy' }),
    );
  } finally {
    child.stdin?.end('x');
    try {
      [exitCode] = await completion;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  expect(exitCode).toBe(0);
});

it('recovers a keyring update after a process holding the guard is terminated', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'keyring-process-exit-')));
  const path = join(root, 'secure', 'keyring.json');
  const { keyring } = await fixtureKeyring();
  const store = createKeyringFileStore({ root, path });
  store.create(keyring);
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  const program = `import { createKeyringFileStore } from ${JSON.stringify(source)};
    import { readSync, writeSync } from 'node:fs';
    const root = process.argv[1]; const path = process.argv[2];
    const store = createKeyringFileStore({ root, path, durability: { syncFile() {
      writeSync(3, 'ready'); readSync(0, Buffer.alloc(1), 0, 1, null);
    } } });
    const current = store.load(); if (current.status !== 'present') process.exit(2);
    store.save({ ...current.keyring, slots: [...current.keyring.slots].reverse() }, current.keyring);`;
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: root,
    USERPROFILE: root,
    PRODUCT_USER_STATE_DIR: root,
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  const child = spawn(
    process.execPath,
    [
      '--import',
      tsx,
      '--conditions=product-source',
      '--input-type=module',
      '-e',
      program,
      root,
      path,
    ],
    { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe', 'pipe'] },
  );
  const completion = once(child, 'close');
  try {
    await insideItsWrite(child);
    child.kill('SIGKILL');
    await completion;
    const changed = { ...keyring, slots: [...keyring.slots].reverse() };
    if (readBootId() === undefined) {
      // Where the system names no boot (Windows), nothing proves that the dead writer ran on this
      // machine, so what it left holds the next update off until it is old. No lock is old to `patient`.
      const patient = createKeyringFileStore({
        root,
        path,
        lockStaleAfterMs: Number.POSITIVE_INFINITY,
      });
      expect(() => patient.save(changed, keyring)).toThrow(
        expect.objectContaining<Partial<KeyringStoreError>>({ code: 'busy' }),
      );
      for (const name of readdirSync(join(root, 'secure'))) {
        if (!/\.(?:lock|tmp)$/u.test(name)) continue;
        const left = join(root, 'secure', name);
        const longAgo = new Date(statSync(left).mtimeMs - 10 * 60_000);
        utimesSync(left, longAgo, longAgo);
      }
    }
    store.save(changed, keyring);
    expect(store.load()).toEqual({ status: 'present', keyring: changed });
    expect(readdirSync(join(root, 'secure')).sort()).toEqual(['keyring.guard', 'keyring.json']);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  }
});
