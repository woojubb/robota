import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';

import { readBootId, readPidNamespace } from '@robota-sdk/agent-core/node';
import { expect, it, vi } from 'vitest';

import { createKeyringFileStore } from '../keyring-store.js';
import { fixtureKeyring } from '../testing.js';

vi.mock('@robota-sdk/agent-core/node', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-core/node')>()),
  readBootId: vi.fn(() => 'the-boot'),
  readPidNamespace: vi.fn(() => 'pid:[1]'),
}));

it('writes the machine it runs on into its lock as the system names it, and asks for it once', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'keyring-machine-')));
  try {
    const path = join(root, 'secure', 'keyring.json');
    const { keyring } = await fixtureKeyring();
    const locks: unknown[] = [];
    const store = createKeyringFileStore({
      root,
      path,
      durability: {
        syncFile: () => locks.push(JSON.parse(readFileSync(`${path}.lock`, 'utf8'))),
      },
    });
    store.create(keyring);
    store.save({ ...keyring, slots: [...keyring.slots].reverse() }, keyring);

    const machine = { host: hostname(), bootId: 'the-boot', pidNamespace: 'pid:[1]' };
    expect(locks).toEqual([expect.objectContaining(machine), expect.objectContaining(machine)]);
    expect(readBootId).toHaveBeenCalledOnce();
    expect(readPidNamespace).toHaveBeenCalledOnce();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
