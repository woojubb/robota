import {
  appendFileSync,
  closeSync,
  constants,
  mkdirSync,
  mkdtempSync,
  renameSync,
  openSync,
  rmSync,
  statfsSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { isSupportedLocalFileSystem } from '../posix-backend.js';
import { createStableRootedFileWriterForTest } from '../stable-rooted-file-writer.js';
import {
  createStableRootedFileReaderForTest,
  type IFileAuthorityTestHooks,
} from '../stable-rooted-file-reader.js';
import {
  assertSameStableRoot,
  assertSameStablePosixRootDescriptor,
  assertSameStableRootedWriter,
  createStableRootedFileReader,
  StableFileAuthorityError,
  type TStableFileAuthorityErrorCode,
} from '../index.js';

/** For tests of the comparison itself, wherever the temporary directory is mounted. */
const SUPPORTED: IFileAuthorityTestHooks = { isRootFileSystemSupported: () => true };
const temporaryDirectories: string[] = [];
const readers: Array<{ close(): void }> = [];

afterEach(() => {
  for (const reader of readers.splice(0)) reader.close();
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function track<T extends { close(): void }>(reader: T): T {
  readers.push(reader);
  return reader;
}

function fixture(): { root: string; outside: string; cleanupRoot: string } {
  const cleanupRoot = mkdtempSync(join(tmpdir(), 'agent-file-authority-'));
  temporaryDirectories.push(cleanupRoot);
  const root = join(cleanupRoot, 'root');
  const outside = join(cleanupRoot, 'outside');
  mkdirSync(join(root, 'nested'), { recursive: true });
  mkdirSync(outside, { recursive: true });
  return { root, outside, cleanupRoot };
}

function expectCode(operation: () => unknown, code: TStableFileAuthorityErrorCode): void {
  try {
    operation();
  } catch (error) {
    expect(error).toBeInstanceOf(StableFileAuthorityError);
    expect((error as StableFileAuthorityError).code).toBe(code);
    return;
  }
  throw new Error(`Expected StableFileAuthorityError ${code}.`);
}

/** The magic numbers of the Linux file systems this package accepts. */
const ACCEPTED_LINUX_FILE_SYSTEMS = [
  ['ext2/3/4', 0xef53],
  ['XFS', 0x58465342],
  ['Btrfs', 0x9123683e],
  ['F2FS', 0xf2f52010],
  ['tmpfs', 0x01021994],
] as const;

/** An `fstatfs` result as Linux fills it: the file system's magic number first. */
function linuxStatfs(type: number): Buffer {
  const buffer = Buffer.alloc(4096);
  buffer.writeUInt32LE(type, 0);
  return buffer;
}

/** An `fstatfs` result as macOS fills it: the mount flags and the file system's name. */
function darwinStatfs(name: string, local: boolean): Buffer {
  const buffer = Buffer.alloc(4096);
  buffer.writeUInt32LE(local ? 0x1000 : 0, 64);
  buffer.write(name, 72, 'utf8');
  return buffer;
}

describe('the verdict on a root file system', () => {
  it.each([
    ...ACCEPTED_LINUX_FILE_SYSTEMS.map(
      ([name, type]) => ['linux', name, linuxStatfs(type), true] as const,
    ),
    ['linux', 'overlayfs', linuxStatfs(0x794c7630), false],
    ['linux', 'ZFS', linuxStatfs(0x2fc12fc1), false],
    ['linux', 'NFS', linuxStatfs(0x6969), false],
    ['linux', 'FUSE', linuxStatfs(0x65735546), false],
    ['linux', 'proc', linuxStatfs(0x9fa0), false],
    ['darwin', 'local APFS', darwinStatfs('apfs', true), true],
    ['darwin', 'APFS that is not local', darwinStatfs('apfs', false), false],
    ['darwin', 'local HFS', darwinStatfs('hfs', true), false],
    ['darwin', 'devfs', darwinStatfs('devfs', true), false],
    ['darwin', 'SMB', darwinStatfs('smbfs', false), false],
    ['freebsd', 'a result Linux would accept', linuxStatfs(0xef53), false],
  ] as const)('on %s, %s', (platform, _fileSystem, statfs, supported) => {
    expect(isSupportedLocalFileSystem(platform, statfs)).toBe(supported);
  });
});

describe('stable rooted file reader', () => {
  it('keeps root handles and paths private across read and write authorities', () => {
    const { root } = fixture();
    const reader = track(createStableRootedFileReaderForTest(root, SUPPORTED));
    const writer = track(createStableRootedFileWriterForTest(root, SUPPORTED));
    for (const capability of [reader, writer]) {
      expect(capability).not.toHaveProperty('backend');
      expect(capability).not.toHaveProperty('requireBackend');
      expect(capability).not.toHaveProperty('rootDirectory');
      expect(capability).not.toHaveProperty('hooks');
      expect(JSON.stringify(capability)).toBe('{}');
    }
    reader.close();
    expectCode(() => reader.listDirectory([]), 'AUTHORITY_CLOSED');
    writer.close();
    expectCode(() => writer.writeUtf8(['file'], 'value'), 'AUTHORITY_CLOSED');
  });

  it.skipIf(process.platform === 'win32')(
    'compares the exact descriptor a project mutation will use',
    () => {
      const { root, outside } = fixture();
      const approved = track(createStableRootedFileReaderForTest(root, SUPPORTED));
      const same = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY);
      const different = openSync(outside, constants.O_RDONLY | constants.O_DIRECTORY);
      try {
        expect(() => assertSameStablePosixRootDescriptor(approved, same)).not.toThrow();
        expectCode(() => assertSameStablePosixRootDescriptor(approved, different), 'ROOT_CHANGED');
      } finally {
        closeSync(same);
        closeSync(different);
      }
    },
  );

  it('compares a held workflow writer with the approved root before a write', () => {
    const { root, outside } = fixture();
    const approved = track(createStableRootedFileReaderForTest(root, SUPPORTED));
    const same = track(createStableRootedFileWriterForTest(root, SUPPORTED));
    const different = track(createStableRootedFileWriterForTest(outside, SUPPORTED));
    expect(() => assertSameStableRootedWriter(approved, same)).not.toThrow();
    expectCode(() => assertSameStableRootedWriter(approved, different), 'ROOT_CHANGED');
  });

  it('lists and classifies entries through the retained root after its name is replaced', () => {
    const { root, cleanupRoot } = fixture();
    writeFileSync(join(root, 'nested', 'approved.txt'), 'A');
    const reader = track(createStableRootedFileReader(root));
    const moved = join(cleanupRoot, 'original');
    renameSync(root, moved);
    mkdirSync(join(root, 'nested'), { recursive: true });
    writeFileSync(join(root, 'nested', 'outside.txt'), 'B');

    expect(reader.listDirectory(['nested'])).toEqual([{ name: 'approved.txt', kind: 'file' }]);
    expect(reader.inspectKind(['nested', 'approved.txt'])).toBe('file');
    expect(reader.inspectKind(['nested', 'outside.txt'])).toBeUndefined();
    expect(reader.listDirectory(['missing'])).toEqual([]);
  });

  it.skipIf(process.platform !== 'win32')(
    'classifies a Windows file through the same case-insensitive native lookup as reading',
    () => {
      const { root } = fixture();
      writeFileSync(join(root, 'Config.json'), 'A');
      const reader = track(createStableRootedFileReader(root));
      expect(Buffer.from(reader.readBytes(['config.json'], 8) ?? []).toString()).toBe('A');
      expect(reader.inspectKind(['config.json'])).toBe('file');
    },
  );

  it('compares the objects held by two open readers without accepting another root', () => {
    const { root, outside } = fixture();
    const approved = track(createStableRootedFileReaderForTest(root, SUPPORTED));
    const same = track(createStableRootedFileReaderForTest(root, SUPPORTED));
    const different = track(createStableRootedFileReaderForTest(outside, SUPPORTED));

    expect(() => assertSameStableRoot(approved, same)).not.toThrow();
    expectCode(() => assertSameStableRoot(approved, different), 'ROOT_CHANGED');
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a held B root even after the A pathname returns',
    () => {
      const { root, outside, cleanupRoot } = fixture();
      writeFileSync(join(outside, 'payload.bin'), 'B');
      const approved = track(createStableRootedFileReaderForTest(root, SUPPORTED));
      const moved = join(cleanupRoot, 'approved-moved');
      renameSync(root, moved);
      renameSync(outside, root);
      const substituted = track(createStableRootedFileReaderForTest(root, SUPPORTED));
      renameSync(root, outside);
      renameSync(moved, root);

      expectCode(() => assertSameStableRoot(approved, substituted), 'ROOT_CHANGED');
      expect(Buffer.from(substituted.readBytes(['payload.bin'], 1) ?? []).toString()).toBe('B');
    },
  );

  it('refuses closed and unminted readers', () => {
    const { root } = fixture();
    const approved = track(createStableRootedFileReader(root));
    const other = createStableRootedFileReader(root);
    other.close();

    expectCode(() => assertSameStableRoot(approved, other), 'AUTHORITY_CLOSED');
    expectCode(() => assertSameStableRoot(approved, {} as never), 'INVALID_PATH');
  });

  it.skipIf(process.platform === 'win32')(
    'refuses a pseudo-filesystem even when both readers hold it',
    () => {
      const pseudoRoot = process.platform === 'linux' ? '/proc' : '/dev';
      const first = track(createStableRootedFileReader(pseudoRoot));
      const second = track(createStableRootedFileReader(pseudoRoot));

      expectCode(() => assertSameStableRoot(first, second), 'UNSUPPORTED_BACKEND');
    },
  );

  it.runIf(process.platform === 'linux')(
    'agrees with statfs on the fixture file system (Linux: Node states the magic number too)',
    () => {
      const { root } = fixture();
      const first = track(createStableRootedFileReader(root));
      const second = track(createStableRootedFileReader(root));
      const { type } = statfsSync(root);

      if (ACCEPTED_LINUX_FILE_SYSTEMS.some(([, accepted]) => accepted === type)) {
        expect(() => assertSameStableRoot(first, second)).not.toThrow();
      } else {
        expectCode(() => assertSameStableRoot(first, second), 'UNSUPPORTED_BACKEND');
      }
    },
  );

  it.skipIf(process.platform !== 'win32')(
    'accepts a case alias for the same held Windows root',
    () => {
      const { root } = fixture();
      const alias = root.replace('agent-file-authority-', 'AGENT-FILE-AUTHORITY-');
      expect(alias).not.toBe(root);
      const approved = track(createStableRootedFileReader(root));
      const operation = track(createStableRootedFileReader(alias));

      expect(() => assertSameStableRoot(approved, operation)).not.toThrow();
    },
  );

  it('reads one nested regular file and represents only missing as undefined', () => {
    const { root } = fixture();
    writeFileSync(join(root, 'nested', 'payload.bin'), 'approved');
    const reader = track(createStableRootedFileReader(root));

    expect(Buffer.from(reader.readBytes(['nested', 'payload.bin'], 8) ?? []).toString()).toBe(
      'approved',
    );
    expect(reader.readBytes(['nested', 'missing.bin'], 8)).toBeUndefined();
  });

  it('validates every segment and byte budget before host I/O', () => {
    const { root } = fixture();
    const reader = track(createStableRootedFileReader(root));

    for (const segments of [[], [''], ['.'], ['..'], ['a/b'], ['a\\b'], ['a\0b']]) {
      expectCode(() => reader.readBytes(segments, 1), 'INVALID_PATH');
    }
    for (const budget of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expectCode(() => reader.readBytes(['missing'], budget), 'INVALID_PATH');
    }
  });

  it('stays attached to the opened root when its original pathname is replaced', () => {
    const { root, cleanupRoot } = fixture();
    writeFileSync(join(root, 'nested', 'payload.bin'), 'approved');
    const reader = track(createStableRootedFileReader(root));

    const moved = join(cleanupRoot, 'root-original');
    renameSync(root, moved);
    mkdirSync(join(root, 'nested'), { recursive: true });
    writeFileSync(join(root, 'nested', 'payload.bin'), 'retargeted');

    expect(Buffer.from(reader.readBytes(['nested', 'payload.bin'], 32) ?? []).toString()).toBe(
      'approved',
    );
  });

  it('stays attached to an opened parent when that parent pathname is replaced mid-walk', () => {
    const { root, outside } = fixture();
    const original = join(root, 'nested');
    const moved = join(root, 'nested-original');
    writeFileSync(join(original, 'payload.bin'), 'approved');
    writeFileSync(join(outside, 'payload.bin'), 'retargeted');
    const hooks: IFileAuthorityTestHooks = {
      afterDirectoryOpened: (index) => {
        if (index !== 0) return;
        renameSync(original, moved);
        symlinkSync(outside, original, process.platform === 'win32' ? 'junction' : 'dir');
      },
    };
    const reader = track(createStableRootedFileReaderForTest(root, hooks));

    expect(Buffer.from(reader.readBytes(['nested', 'payload.bin'], 32) ?? []).toString()).toBe(
      'approved',
    );
  });

  it('refuses a parent link or junction', () => {
    const { root, outside } = fixture();
    writeFileSync(join(outside, 'payload.bin'), 'outside-secret');
    symlinkSync(
      outside,
      join(root, 'linked-parent'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const reader = track(createStableRootedFileReader(root));

    expectCode(() => reader.readBytes(['linked-parent', 'payload.bin'], 64), 'UNSAFE_ENTRY');
  });

  it.runIf(process.platform !== 'win32')(
    'refuses a final file link (creating one needs a privilege on Windows)',
    () => {
      const { root, outside } = fixture();
      writeFileSync(join(outside, 'payload.bin'), 'outside-secret');
      symlinkSync(join(outside, 'payload.bin'), join(root, 'linked-file.bin'), 'file');
      const reader = track(createStableRootedFileReader(root));

      expectCode(() => reader.readBytes(['linked-file.bin'], 64), 'UNSAFE_ENTRY');
    },
  );

  it('refuses non-regular final entries and enforces exact and zero-byte budgets', () => {
    const { root } = fixture();
    writeFileSync(join(root, 'empty.bin'), '');
    writeFileSync(join(root, 'one.bin'), 'x');
    const reader = track(createStableRootedFileReader(root));

    expect(reader.readBytes(['empty.bin'], 0)?.byteLength).toBe(0);
    expect(Buffer.from(reader.readBytes(['one.bin'], 1) ?? []).toString()).toBe('x');
    expectCode(() => reader.readBytes(['one.bin'], 0), 'OVER_BUDGET');
    expectCode(() => reader.readBytes(['nested'], 32), 'UNSAFE_ENTRY');
  });

  it('detects deterministic growth during a read', () => {
    const { root } = fixture();
    const payload = join(root, 'payload.bin');
    writeFileSync(payload, 'a');
    let changed = false;
    let writeBlocked = false;
    const reader = track(
      createStableRootedFileReaderForTest(root, {
        afterReadChunk: () => {
          if (changed) return;
          changed = true;
          try {
            appendFileSync(payload, 'b');
          } catch (error) {
            if (process.platform !== 'win32') throw error;
            writeBlocked = true;
          }
        },
      }),
    );

    if (process.platform === 'win32') {
      expect(Buffer.from(reader.readBytes(['payload.bin'], 8) ?? []).toString()).toBe('a');
      expect(writeBlocked).toBe(true);
    } else {
      expectCode(() => reader.readBytes(['payload.bin'], 8), 'FILE_CHANGED');
    }
  });

  it('cannot return mixed bytes from a same-size rewrite during a multi-chunk read', () => {
    const { root } = fixture();
    const payload = join(root, 'payload.bin');
    const bytes = Buffer.alloc(1_048_584, 'a');
    writeFileSync(payload, bytes);
    // The size stays the same, so the times tell the rewrite. A time long past differs from the one
    // it leaves, however coarse the file system's clock is.
    const past = new Date('2001-01-01T00:00:00Z');
    utimesSync(payload, past, past);
    let rewriteAttempted = false;
    let writeBlocked = false;
    const reader = track(
      createStableRootedFileReaderForTest(root, {
        afterReadChunk: () => {
          if (rewriteAttempted) return;
          rewriteAttempted = true;
          try {
            writeFileSync(payload, Buffer.alloc(bytes.length, 'b'));
          } catch (error) {
            if (process.platform !== 'win32') throw error;
            writeBlocked = true;
          }
        },
      }),
    );

    if (process.platform === 'win32') {
      expect(reader.readBytes(['payload.bin'], bytes.length)).toEqual(bytes);
      expect(rewriteAttempted).toBe(true);
      expect(writeBlocked).toBe(true);
    } else {
      expectCode(() => reader.readBytes(['payload.bin'], bytes.length), 'FILE_CHANGED');
      expect(rewriteAttempted).toBe(true);
    }
  });

  it('closes idempotently and rejects every later operation', () => {
    const { root } = fixture();
    const reader = createStableRootedFileReader(root);
    reader.close();
    reader.close();
    reader[Symbol.dispose]();

    expectCode(() => reader.readBytes(['nested', 'missing.bin'], 1), 'AUTHORITY_CLOSED');
  });

  it('keeps diagnostics free of absolute roots and file bytes', () => {
    const { root } = fixture();
    const secret = 'outside-secret-value';
    writeFileSync(join(root, 'payload.bin'), secret);
    const reader = track(createStableRootedFileReader(root));

    try {
      reader.readBytes(['payload.bin'], 0);
    } catch (error) {
      const rendered = JSON.stringify(error);
      expect(rendered).not.toContain(root);
      expect(rendered).not.toContain(secret);
      expect(String(error)).not.toContain(root);
      expect(String(error)).not.toContain(secret);
      return;
    }
    throw new Error('Expected an over-budget error.');
  });
});
