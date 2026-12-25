import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

const observation = vi.hoisted(() => ({ file: '', memory: new Set<ArrayBufferLike>() }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const open = (async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args);
    if (args[0] === observation.file) {
      const read = handle.read.bind(handle);
      Object.defineProperty(handle, 'read', {
        configurable: true,
        value: async (buffer: Buffer, offset: number, length: number, position: number | null) => {
          observation.memory.add(buffer.buffer);
          return read(buffer, offset, Math.min(length, 1), position);
        },
      });
    }
    return handle;
  }) as typeof actual.open;
  return { ...actual, open };
});

import { createEditTool } from '../edit-tool.js';

it('fills one buffer when the input arrives one byte at a time', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'edit-partial-')));
  const file = join(directory, 'note');
  try {
    writeFileSync(file, 'x'.repeat(4096));
    observation.file = file;
    const result = await createEditTool({ cwd: directory }).execute({
      filePath: file,
      oldString: 'x',
      newString: 'y',
      replaceAll: true,
    });
    expect(JSON.parse(String(result.data))).toMatchObject({ success: true });
    expect(readFileSync(file, 'utf8')).toBe('y'.repeat(4096));
    expect([...observation.memory].map((memory) => memory.byteLength)).toEqual([64 * 1024]);
  } finally {
    observation.file = '';
    rmSync(directory, { recursive: true, force: true });
  }
}, 15_000);
