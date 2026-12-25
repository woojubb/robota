import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { expect, it } from 'vitest';

import { removeAfterChildren, temporaryDirectory, trackSpawned } from './spawned-children.js';

import type { Writable } from 'node:stream';

it('waits for a worker to finish writing before removing its temporary directory', async () => {
  const root = temporaryDirectory('spawned-children-');
  const child = trackSpawned(
    spawn(
      process.execPath,
      [
        '-e',
        "const s=require('node:fs').createReadStream(null,{fd:4});s.on('end',()=>require('node:fs').writeFileSync(process.argv[1],'finished'));s.resume();process.stdout.write('ready')",
        join(root, 'late-write'),
      ],
      { stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'pipe'] },
    ),
  );
  await once(child, 'spawn');
  const closed = once(child, 'close');
  await once(child.stdout!, 'data');
  const cleanup = removeAfterChildren();
  (child.stdio[4] as Writable).end();
  await cleanup;
  const [code] = await closed;
  expect(code).toBe(0);
  expect(existsSync(root)).toBe(false);
});

// The descendants in the next two tests are detached so that they outlive the worker on every
// platform. On Windows a child that is not detached belongs to its parent's job object and is killed
// when that parent exits, so it would never hold the worker's streams open after the worker exited,
// which is the situation these tests exist to create.
it('keeps the temporary directory until the exited worker closes its streams', async () => {
  const root = temporaryDirectory('spawned-children-close-');
  const child = trackSpawned(
    spawn(
      process.execPath,
      [
        '-e',
        "require('node:child_process').spawn(process.execPath, ['-e', \"const s=require('node:fs').createReadStream(null,{fd:4});s.resume();process.stdout.write('ready')\"], {stdio: ['ignore', 1, 2, 'ignore', 4], detached: true}).unref()",
      ],
      { stdio: ['ignore', 'pipe', 'pipe', 'ignore', 'pipe'] },
    ),
  );
  let rootAtClose = false;
  child.once('close', () => {
    rootAtClose = existsSync(root);
  });
  const closed = once(child, 'close');
  const exited = once(child, 'exit');
  await once(child.stdout!, 'data');
  await exited;
  const cleanup = removeAfterChildren();
  (child.stdio[4] as Writable).end();
  await cleanup;
  await closed;
  expect(rootAtClose).toBe(true);
  expect(existsSync(root)).toBe(false);
});

it('keeps the temporary directory until the exited worker disconnects its IPC channel', async () => {
  const root = temporaryDirectory('spawned-children-ipc-');
  const child = trackSpawned(
    spawn(
      process.execPath,
      [
        '-e',
        "require('node:child_process').spawn(process.execPath, ['-e', \"const s=require('node:fs').createReadStream(null,{fd:4});s.resume();process.stdout.write('ready')\"], {stdio: ['ignore', 1, 2, 3, 4], detached: true}).unref()",
      ],
      { stdio: ['ignore', 'pipe', 'pipe', 'ipc', 'pipe'] },
    ),
  );
  let rootAtDisconnect = false;
  child.once('disconnect', () => {
    rootAtDisconnect = existsSync(root);
  });
  const exited = once(child, 'exit');
  await once(child.stdout!, 'data');
  await exited;
  const cleanup = removeAfterChildren();
  (child.stdio[4] as Writable).end();
  await cleanup;
  expect(rootAtDisconnect).toBe(true);
  expect(existsSync(root)).toBe(false);
});
