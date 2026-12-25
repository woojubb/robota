/**
 * Starts a worker fixture over this package's source, which the parent half of a test runs too. Its
 * dependencies resolve as they do in the parent, so the two halves agree on them as well.
 */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { ISubagentWorkerEntry } from '../worker-entry.js';

const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

/** The entry of `fixtures/<fixture>`, which imports `../../index.ts`. */
export function sourceWorkerEntry(fixture: string): Required<ISubagentWorkerEntry> {
  return {
    execPath: process.execPath,
    execArgv: ['--conditions=source', '--import', TSX],
    args: [fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url))],
  };
}
