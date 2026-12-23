import { hostname } from 'node:os';

import { expect, it } from 'vitest';

import { readBootId } from '../index.js';
import { readMachineIdentity } from '../machine-identity.js';

it.runIf(process.platform === 'linux' || process.platform === 'darwin')(
  'states the boot of the running kernel, the same on every reading (Linux and macOS state one)',
  () => {
    const bootId = readBootId();
    expect(bootId).toMatch(/^[0-9A-Fa-f-]{36}$/u);
    expect(readBootId()).toBe(bootId);
    expect(readMachineIdentity().bootId).toBe(bootId);
  },
);

it.runIf(process.platform === 'win32')('states no boot on Windows, which offers none here', () => {
  expect(readBootId()).toBeUndefined();
  expect(readMachineIdentity().machineId).toBeUndefined();
});

it.runIf(process.platform === 'darwin')(
  'names this Mac by a hash of its host UUID, never the UUID itself (macOS)',
  () => {
    expect(readMachineIdentity().machineId).toMatch(/^[0-9a-f]{32}$/u);
  },
);

it('names the machine by its host name, and reads it once', () => {
  const identity = readMachineIdentity();
  expect(identity.hostname).toBe(hostname().trim());
  expect(readMachineIdentity()).toBe(identity);
});
