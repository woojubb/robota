/**
 * On Windows no mode bit says who may open a directory, and the root may lie anywhere, a shared
 * folder included: received content is kept only where the access lists let nobody else in. Each
 * case sets those lists itself, whatever this machine gives a temporary directory.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { assertWindowsPrivatePath, currentWindowsSid } from '@robota-sdk/agent-local-host';
import { afterEach, beforeEach, expect, it } from 'vitest';

import { openQuarantineSink, quarantineTarget } from '../quarantine.js';

const SYSTEM = 'S-1-5-18';
const ADMINISTRATORS = 'S-1-5-32-544';
/** Every other local account. */
const USERS = 'S-1-5-32-545';

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'quarantine-access-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Let `accounts`, and nobody else, use the root and what is made in it. */
function openRootTo(...accounts: string[]): void {
  const grants = accounts.map((account) => `*${account}:(OI)(CI)F`);
  execFileSync('icacls.exe', [root, '/inheritance:r', '/grant:r', ...grants]);
}

const target = () => quarantineTarget({ root, senderId: 'device-a', name: 'notes.txt' });

it.runIf(process.platform === 'win32')(
  'keeps a file in directories of its own, closed even under a root open to others',
  async () => {
    openRootTo(currentWindowsSid(), USERS);
    const place = await target();
    if (!('ok' in place)) throw new Error(place.detail);
    const sink = await openQuarantineSink(place);
    await sink.write(Buffer.from('plain notes'));
    const kept = await sink.commit();

    expect(readFileSync(kept, 'utf8')).toBe('plain notes');
    assertWindowsPrivatePath(path.join(root, 'peer-files'), true);
    assertWindowsPrivatePath(place.directory, true);
    assertWindowsPrivatePath(kept, false);
  },
);

it.runIf(process.platform === 'win32')(
  'takes directories that are there already and private by what they inherit',
  async () => {
    openRootTo(currentWindowsSid(), SYSTEM, ADMINISTRATORS);
    mkdirSync(path.join(root, 'peer-files', 'device-a'), { recursive: true });
    await expect(target()).resolves.toMatchObject({ ok: true });
  },
);

it.runIf(process.platform === 'win32')(
  'refuses when another account can open either directory, and names it',
  async () => {
    openRootTo(currentWindowsSid(), SYSTEM, ADMINISTRATORS);
    const base = path.join(root, 'peer-files');
    const ofSender = path.join(base, 'device-a');
    mkdirSync(ofSender, { recursive: true });
    for (const directory of [ofSender, base]) {
      execFileSync('icacls.exe', [directory, '/grant', `*${USERS}:R`]);
      await expect(target()).resolves.toEqual({
        refused: 'unsafe-path',
        detail: expect.stringContaining(`${directory}: `),
      });
    }
  },
);
