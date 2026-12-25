import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createStableRootedFileReader,
  StableFileAuthorityError,
} from '../dist/file-authority/index.js';
import { createProcessMarkers, createProcessOperationLock } from '../dist/node-lock/index.js';

// This program again, as a script or as the executable it was compiled into.
const self = existsSync(process.argv[1] ?? '') ? [process.argv[1]] : [];

/** Holds the marker and the operation lock, starts a process that outlives this one, and ends without releasing. */
function holdMarkerAndEnd(directory) {
  const held = createProcessMarkers(directory).acquire('qualification');
  if (held.status !== 'acquired') process.exit(2);
  if (createProcessOperationLock(directory).tryAcquire('qualification') === undefined)
    process.exit(2);
  const sleeper = spawn(process.execPath, [...self, '--marker', 'sleep'], {
    stdio: 'ignore',
    detached: true,
  });
  sleeper.unref();
  process.stdout.write(String(sleeper.pid), () => process.exit(0));
}

/** A marker is refused while held, removed by its last holder, and free once its holder ended. */
function qualifyMarkers(directory) {
  const markers = createProcessMarkers(directory);
  const held = markers.acquire('qualification');
  if (held.status !== 'acquired') throw new Error('A free marker was not acquired.');
  const refused = createProcessMarkers(directory).acquire('qualification');
  if (refused.status !== 'held' || refused.holder.liveness !== 'alive' || !refused.holder.self) {
    throw new Error('A held marker was not refused as held by this process.');
  }
  held.handle.release();
  if (markers.inspect('qualification').status !== 'absent') {
    throw new Error('The last holder did not remove its marker.');
  }
  const holder = spawnSync(process.execPath, [...self, '--marker', directory], {
    encoding: 'utf8',
  });
  const sleeper = Number(holder.stdout);
  try {
    if (holder.status !== 0 || !Number.isSafeInteger(sleeper)) {
      throw new Error('The marker holder process failed.');
    }
    const left = markers.inspect('qualification');
    if (left.status !== 'held' || left.holder.liveness !== 'gone') {
      throw new Error('A marker outlived its holder: a process it started inherited the lock.');
    }
    const taken = markers.acquire('qualification');
    if (taken.status !== 'acquired') throw new Error('A gone holder was not replaced.');
    taken.handle.release();
    const operation = createProcessOperationLock(directory).tryAcquire('qualification');
    if (operation === undefined) {
      throw new Error('An operation lock outlived its holder: a process it started inherited it.');
    }
    operation.release();
  } finally {
    try {
      process.kill(sleeper, 'SIGKILL');
    } catch {
      // It never started, or has already ended.
    }
  }
}

function expectCode(operation, code) {
  try {
    operation();
  } catch (error) {
    if (error instanceof StableFileAuthorityError && error.code === code) return;
    throw error;
  }
  throw new Error(`Expected ${code}.`);
}

function qualify() {
  const fixture = mkdtempSync(join(tmpdir(), 'agent-os-file-authority-qualification-'));
  const root = join(fixture, 'root');
  const originalRoot = join(fixture, 'root-original');
  const outside = join(fixture, 'outside');
  let reader;

  try {
    mkdirSync(join(root, 'nested'), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(root, 'nested', 'payload.bin'), 'approved');
    writeFileSync(join(outside, 'marker.bin'), 'outside-secret');
    reader = createStableRootedFileReader(root);

    renameSync(root, originalRoot);
    mkdirSync(join(root, 'nested'), { recursive: true });
    writeFileSync(join(root, 'nested', 'payload.bin'), 'retargeted');
    const bytes = reader.readBytes(['nested', 'payload.bin'], 8);
    if (Buffer.from(bytes ?? []).toString() !== 'approved') {
      throw new Error('The retained root was redirected to its replacement pathname.');
    }

    symlinkSync(
      join(outside, 'marker.bin'),
      join(originalRoot, 'linked.bin'),
      process.platform === 'win32' ? 'file' : 'file',
    );
    expectCode(() => reader.readBytes(['linked.bin'], 64), 'UNSAFE_ENTRY');
    expectCode(() => reader.readBytes(['nested', 'payload.bin'], 7), 'OVER_BUDGET');

    reader.close();
    reader.close();
    expectCode(() => reader.readBytes(['nested', 'payload.bin'], 8), 'AUTHORITY_CLOSED');
    reader = undefined;

    qualifyMarkers(join(fixture, 'markers'));

    process.stdout.write(
      [
        'qualification=passed',
        `runtime=${typeof Bun === 'undefined' ? `node-${process.version}` : `bun-${Bun.version}`}`,
        `platform=${process.platform}`,
        `arch=${process.arch}`,
        'rootReplacement=preserved',
        'finalLink=refused',
        'boundedRead=refused',
        'marker=held-then-free',
        'operationLock=free-after-holder',
      ].join('; ') + '\n',
    );
  } finally {
    reader?.close();
    rmSync(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
  }
}

const mode = process.argv.indexOf('--marker');
if (mode === -1) qualify();
else if (process.argv[mode + 1] === 'sleep') setInterval(() => {}, 1_000);
else holdMarkerAndEnd(process.argv[mode + 1]);
