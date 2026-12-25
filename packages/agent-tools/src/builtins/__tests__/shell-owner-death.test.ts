import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { openChildBeacon } from '@robota-sdk/agent-core/testing';
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest';

import type { IChildBeacon } from '@robota-sdk/agent-core/testing';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
// The owner runs the source, here and in the packages it uses, so no earlier build decides the result.
const SHELL_TOOL = new URL('../shell-tool.ts', import.meta.url).href;
// The watchdog that outlives the owner is a POSIX shell's; Windows starts the command without one.
const isPosix = process.platform === 'linux' || process.platform === 'darwin';

let dir: string;
let beacon: IChildBeacon;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shell-owner-death-'));
  beacon = await openChildBeacon();
});

afterEach(async () => {
  await beacon.close();
  rmSync(dir, { recursive: true, force: true });
});

describe.runIf(isPosix)('foreground shell owner death', () => {
  it.each(['SIGKILL', 'SIGINT', 'SIGTERM'] as const)(
    'reaps its owned process group after %s reaches the CLI owner',
    async (signal) => {
      const program = join(dir, 'program.cjs');
      const marker = join(dir, 'marker');
      writeFileSync(program, beacon.program);
      const run = `'${process.execPath}' '${program}'`;
      // Two processes of the command's group: one it leaves in the background, and its own.
      const command = `printf 'once\\n' >> '${marker}'; ${run} & exec ${run}`;
      const source = `import { createShellTool } from ${JSON.stringify(SHELL_TOOL)};
        await createShellTool({ cwd: ${JSON.stringify(dir)} }).execute({ command: ${JSON.stringify(command)} });`;
      const owner = spawn(
        process.execPath,
        ['--import', 'tsx', '--conditions=source', '--input-type=module', '-e', source],
        { cwd: ROOT, detached: true, stdio: ['ignore', 'ignore', 'pipe'] },
      );
      onTestFinished(() => void owner.kill('SIGKILL'));
      let stderr = '';
      owner.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')));
      const ended = once(owner, 'exit');
      const members = await Promise.race([
        Promise.all([beacon.next(), beacon.next()]),
        ended.then(() => {
          throw new Error(`The owner ended before its command ran: ${stderr}`);
        }),
      ]);
      await Promise.all(members.map((member) => member.answers()));

      process.kill(-owner.pid!, signal);

      expect(await ended).toEqual([null, signal]);
      await Promise.all(members.map(({ gone }) => gone));
      expect(readFileSync(marker, 'utf8')).toBe('once\n');
    },
  );
});
