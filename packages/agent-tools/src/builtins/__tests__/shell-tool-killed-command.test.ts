import { describe, expect, it } from 'vitest';

import { createShellTool } from '../shell-tool';

// Windows ends a killed process with an exit code of its own, so only POSIX has "no exit code".
describe.skipIf(process.platform === 'win32')('a shell command killed from outside', () => {
  it('is a failure without an exit code, never one that ended with 0', async () => {
    const tool = createShellTool({ cwd: process.cwd() });
    // Kills the whole group, the tool's own wrapper included, as running out of memory does.
    const parameters = { command: 'echo started; kill -KILL 0' };
    const result = await tool.execute(parameters, { toolName: 'Shell', parameters });

    const payload = JSON.parse(String(result.data));
    expect(payload).toMatchObject({
      success: false,
      output: expect.stringContaining('started'),
      error: expect.stringContaining('SIGKILL'),
    });
    expect(payload.exitCode).toBeUndefined();
    expect(result.success).toBe(false);
  }, 10_000);
});
