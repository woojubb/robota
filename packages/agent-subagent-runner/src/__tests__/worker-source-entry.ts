/**
 * Starts a worker fixture over this package's source, which the parent half of a test runs too. Its
 * dependencies resolve as they do in the parent, so the two halves agree on them as well.
 */
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import type { ISubagentWorkerEntry } from '../worker-entry.js';

const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

/**
 * For `handshakeBudgetMs`, as long as a timer takes: how soon a real worker says that it is ready is
 * the machine's to decide. One that never does ends its test at the bound of the suite.
 */
export const NO_READY_LIMIT_MS = 2 ** 31 - 1;

/** The entry of `fixtures/<fixture>`, which imports `../../index.ts`. */
export function sourceWorkerEntry(fixture: string): Required<ISubagentWorkerEntry> {
  return {
    execPath: process.execPath,
    execArgv: ['--conditions=source', '--import', TSX],
    args: [fileURLToPath(new URL(`./fixtures/${fixture}`, import.meta.url))],
  };
}
