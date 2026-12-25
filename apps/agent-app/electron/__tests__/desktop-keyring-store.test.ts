import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

import { parseKeyring, serializeKeyring } from '@robota-sdk/agent-keyring';
import { createKeyringFileStore } from '@robota-sdk/agent-local-host';
import { createKeyringFileStore as createDesktopKeyringFileStore } from '../desktop-keyring-store.js';
import keyringDocument from './fixtures/keyring-v1.json';

// The store compares keyring documents and never unlocks one, so a committed document stands for a
// keyring and the same document with another slot id for a changed one.
const DOCUMENT = JSON.stringify(keyringDocument);
const keyring = parseKeyring(DOCUMENT);
const changed = parseKeyring(DOCUMENT.replace(keyring.slots[0].id, 'A'.repeat(22)));

let root: string | undefined;
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); });

it('shares the CLI store and rejects a stale update after the desktop changes the keyring', () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'desktop-owner-store-')));
  const options = { root, path: join(root, 'secure', 'keyring.json') };
  const cli = createKeyringFileStore(options);
  const gui = createDesktopKeyringFileStore(options);
  cli.create(keyring);
  const read = gui.load();
  expect(read.status).toBe('present');
  if (read.status !== 'present') throw new Error('Expected a keyring.');
  expect(serializeKeyring(read.keyring)).toBe(serializeKeyring(keyring));
  gui.save(changed, keyring);
  expect(() => cli.save(keyring, keyring)).toThrowError(expect.objectContaining({ code: 'changed' }));
  const final = cli.load();
  expect(final.status).toBe('present');
  if (final.status === 'present') expect(serializeKeyring(final.keyring)).toBe(serializeKeyring(changed));
});
