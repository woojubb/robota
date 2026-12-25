import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { openChildBeacon } from '@robota-sdk/agent-core/testing';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createShellTool } from '../shell-tool';

// `cwd` is required. `Shell`'s cwd is the DEFAULT WORKING DIRECTORY, not a containment
// boundary, and neither case below touches it — the commands only need somewhere to run.
const SHELL_ROOT = process.cwd();

describe('shell tool cancellation', () => {
  it('an external abort kills the running child and settles as failed/Aborted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shell-cancellation-'));
    const beacon = await openChildBeacon();
    onTestFinished(async () => {
      await beacon.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const program = join(dir, 'program.cjs');
    writeFileSync(program, beacon.program);
    // PowerShell runs a quoted path only when it is told to call it.
    const call = process.platform === 'win32' ? '& ' : '';
    const command = `${call}'${process.execPath}' '${program}'`;
    const controller = new AbortController();

    const pending = createShellTool({ cwd: SHELL_ROOT }).execute(
      { command },
      { toolName: 'Shell', parameters: { command }, signal: controller.signal },
    );
    const child = await beacon.next();
    controller.abort();

    expect(JSON.parse(String((await pending).data))).toMatchObject({
      success: false,
      error: 'Aborted',
    });
    await child.gone;
  });

  it('an already-aborted signal short-circuits before spawn', async () => {
    const tool = createShellTool({ cwd: SHELL_ROOT });
    const controller = new AbortController();
    controller.abort();

    const result = await tool.execute(
      { command: 'echo hi' },
      { toolName: 'Shell', parameters: { command: 'echo hi' }, signal: controller.signal },
    );
    const payload = JSON.parse(String(result.data));
    expect(payload.success).toBe(false);
    expect(payload.error).toContain('Aborted before start');
  });
});
