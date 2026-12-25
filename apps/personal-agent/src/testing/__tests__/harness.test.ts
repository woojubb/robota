/** A start of the test agent that fails leaves nothing behind, and nothing that is not its own is removed. */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer, Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createFixtureWebRoot, startHarness } from '../harness.js';

import type { AddressInfo } from 'node:net';

/** The system's temporary folder while a case runs, so that what a start leaves in it can be listed. */
let temporary: string;
/** Holds the port a start is given, which it finds out once the model and the capabilities are open. */
let holder: Server;
let guiPort: number;

beforeEach(async () => {
  temporary = mkdtempSync(join(tmpdir(), 'personal-agent-harness-'));
  for (const name of ['TMPDIR', 'TEMP', 'TMP']) vi.stubEnv(name, temporary);
  holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve));
  guiPort = (holder.address() as AddressInfo).port;
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await new Promise((resolve) => holder.close(resolve));
  rmSync(temporary, { recursive: true, force: true });
});

it('leaves no folder and no listening server when the start fails', async () => {
  const webRoot = createFixtureWebRoot();
  const before = readdirSync(temporary);
  const listen = vi.spyOn(Server.prototype, 'listen');
  await expect(startHarness({ gui: true, webRoot, guiPort })).rejects.toThrow(
    `GUI port ${guiPort} is in use`,
  );
  const servers = listen.mock.contexts as Server[];
  expect(servers.length).toBeGreaterThan(0);
  expect(servers.filter((server) => server.listening)).toHaveLength(0);
  expect(readdirSync(temporary)).toEqual(before);
});

it('leaves the folder it was given when the start fails', async () => {
  const webRoot = createFixtureWebRoot();
  const stateDir = join(temporary, 'state');
  mkdirSync(stateDir);
  await expect(startHarness({ gui: true, webRoot, guiPort, stateDir })).rejects.toThrow(
    `GUI port ${guiPort} is in use`,
  );
  expect(existsSync(stateDir)).toBe(true);
});
