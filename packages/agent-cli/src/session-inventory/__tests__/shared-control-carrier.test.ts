import { renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

import { openRegisteredControlStream } from '@robota-sdk/agent-local-host';
import { createSupervisedTestRoot } from '@robota-sdk/agent-local-host/testing';
import { expect, it } from 'vitest';

import { generationOf } from './control-client.js';
import { startSupervisedControl } from '../supervised-session-control.js';

it('exposes a registration-validated carrier to both CLI and desktop hosts', async () => {
  const { root, remove } = createSupervisedTestRoot();
  const id = '7bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
  const server = await startSupervisedControl({ root, id, onStop: () => {} });
  try {
    const generation = generationOf(root, id);
    await expect(openRegisteredControlStream(root, id, 'A'.repeat(22))).rejects.toThrow(/changed/i);
    const aborter = new AbortController();
    aborter.abort();
    await expect(openRegisteredControlStream(root, id, generation, aborter.signal)).rejects.toThrow();
    const stream = await openRegisteredControlStream(root, id, generation);
    try {
      await new Promise<void>((resolve, reject) => {
        stream.once('connect', resolve);
        stream.once('error', reject);
      });
    } finally { stream.destroy(); }
  } finally {
    await server.close();
    remove();
  }
}, 10_000);


it('refuses a linked registration in the shared carrier', async () => {
  const { root, remove } = createSupervisedTestRoot();
  const id = '7bf9bc27-d773-4e88-b88f-f7a43e9eb1f4';
  const server = await startSupervisedControl({ root, id, onStop: () => {} });
  const file = join(root, id, 'state.json');
  const original = join(root, id, 'state.original');
  try {
    const generation = generationOf(root, id);
    renameSync(file, original);
    symlinkSync(original, file);
    try { await expect(openRegisteredControlStream(root, id, generation)).rejects.toThrow(/refused|reparse point/i); }
    finally { unlinkSync(file); renameSync(original, file); }
  } finally {
    await server.close();
    remove();
  }
}, 10_000);
