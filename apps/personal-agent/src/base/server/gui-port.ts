import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { ensureStateDir } from '../host/node/state-dir.js';
import { createStateFiles } from '../host/node/state-files.js';

const FILE = 'gui-port';

/** The URL omits the default HTTP port even when the listener bound it. */
export function boundGuiPort(requested: number, url: string): number {
  return requested || Number(new URL(url).port || '80');
}

/** The remembered local GUI port, or undefined before the first local start. */
export function loadGuiPort(stateDir: string): number | undefined {
  const path = join(stateDir, FILE);
  let value: string;
  try {
    value = readFileSync(path, 'utf8').trim();
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')
      return undefined;
    throw error;
  }
  const port = Number(value);
  if (!/^\d{1,5}$/u.test(value) || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('The saved GUI port is invalid');
  return port;
}

/** Keep a port without overwriting a concurrent first start; an explicit choice can replace it. */
export function saveGuiPort(stateDir: string, port: number, replace: boolean): number {
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('The GUI port is invalid');
  ensureStateDir(stateDir);
  const files = createStateFiles(stateDir, { tighten: false });
  if (replace) {
    files.write(FILE, `${port}\n`);
    return port;
  }
  if (files.create(FILE, `${port}\n`)) return port;
  const current = loadGuiPort(stateDir);
  if (current !== undefined) return current;
  throw new Error('The saved GUI port cannot be read');
}
