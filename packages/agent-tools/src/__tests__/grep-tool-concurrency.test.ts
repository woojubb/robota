/**
 * Grep-tool bounded-concurrency evidence.
 *
 * Counts a file as in flight from the moment a reader asks for its size until its stream has ended.
 * All readers ask for their first file before any of the answers can arrive, so the highest count is
 * the number of readers, however fast or slow the reads are.
 */
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { NO_DEADLINE } from './grep-timers.js';

const GREP_READ_CONCURRENCY_LIMIT = 8;

const readTracker = vi.hoisted(() => ({
  walked: new Set<string>(),
  inFlight: 0,
  maxInFlight: 0,
}));

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    createReadStream: (...args: Parameters<typeof actual.createReadStream>) => {
      const stream = actual.createReadStream(...args);
      stream.once('end', () => {
        readTracker.inFlight--;
      });
      return stream;
    },
  };
});

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    stat: (path: string) => {
      // The walk asks for every path once, before the first read; the second time it is a reader.
      if (readTracker.walked.has(path)) {
        readTracker.inFlight++;
        readTracker.maxInFlight = Math.max(readTracker.maxInFlight, readTracker.inFlight);
      }
      readTracker.walked.add(path);
      return actual.stat(path);
    },
  };
});

// Import after the mocks so grep-tool binds to the instrumented calls.
const { createGrepTool } = await import('../builtins/grep-tool.js');

interface IGrepResult {
  success: boolean;
  output: string;
  error?: string;
}

// The context-free `grepTool` singleton is gone and the root is a required argument, so the
// tool is built against the fixture this suite creates. The root is the scan's boundary, so it has to be
// the fixture: bound anywhere wider, the in-flight counts below would be measuring somebody else's files.
async function runGrep(root: string, args: Record<string, unknown>): Promise<IGrepResult> {
  const tool = createGrepTool({ cwd: root, timers: NO_DEADLINE });
  const wrapper = await tool.execute(args as Parameters<typeof tool.execute>[0]);
  const data = (wrapper as { data: unknown }).data;
  return (typeof data === 'string' ? JSON.parse(data) : data) as IGrepResult;
}

describe('grepTool bounded concurrency', () => {
  const FILE_COUNT = 120;
  let fixtureDir: string;

  beforeAll(() => {
    fixtureDir = realpathSync(mkdtempSync(join(tmpdir(), 'grep-tool-concurrency-')));
    for (let i = 0; i < FILE_COUNT; i++) {
      writeFileSync(
        join(fixtureDir, `file-${String(i).padStart(3, '0')}.txt`),
        `header ${i}\nneedle ${i}\nfooter ${i}\n`,
      );
    }
  });

  afterAll(() => {
    rmSync(fixtureDir, { recursive: true, force: true });
  });

  it('reads as many files at once as its limit allows, and never more', async () => {
    const result = await runGrep(fixtureDir, {
      pattern: 'needle',
      path: fixtureDir,
      outputMode: 'count',
    });
    expect(result.success).toBe(true);
    expect(result.output.split('\n')).toHaveLength(FILE_COUNT);

    expect(readTracker.maxInFlight).toBe(GREP_READ_CONCURRENCY_LIMIT);
    expect(readTracker.inFlight).toBe(0);
  });
});
