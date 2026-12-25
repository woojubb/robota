import { resolvePlatformShell } from '@robota-sdk/agent-core/node';
import { describe, expect, it } from 'vitest';

import { createShellTool, createBashTool } from '../builtins/shell-tool';

import type { IToolInvocationResult } from '../types/tool-result.js';

/**
 * `cwd` is required. For `Shell` it is the DEFAULT WORKING DIRECTORY and deliberately not a
 * containment boundary (see the shell-tool file header), so the host process directory is what these
 * cases already ran in — it is now said out loud instead of being the implicit fallback. Nothing here
 * reads or writes a file: the cases assert names, the OS-aware description, and one `echo` round-trip.
 */
const SHELL_ROOT = process.cwd();

describe('createShellTool / createBashTool', () => {
  it('registers under the Shell and Bash names', () => {
    expect(createShellTool({ cwd: SHELL_ROOT }).getName()).toBe('Shell');
    expect(createBashTool({ cwd: SHELL_ROOT }).getName()).toBe('Bash');
  });

  it('builds an OS-aware description that names the active shell + syntax hint', () => {
    const shell = resolvePlatformShell();
    const description = createShellTool({ cwd: SHELL_ROOT }).getDescription();
    expect(description).toContain(shell.label);
    expect(description).toContain(shell.syntaxHint);
  });

  it('both aliases share the same OS-aware description', () => {
    expect(createBashTool({ cwd: SHELL_ROOT }).getDescription()).toBe(
      createShellTool({ cwd: SHELL_ROOT }).getDescription(),
    );
  });

  it('uses the host-selected executable for both description and execution', async () => {
    // Neither is the shell its platform resolves to when the host selects none.
    const [shellExecutable, name] =
      process.platform === 'win32' ? ['cmd.exe', 'cmd.exe on'] : ['/bin/bash', 'bash on'];
    const tool = createShellTool({ cwd: SHELL_ROOT, shellExecutable });
    expect(tool.getDescription()).toContain(name);
    const raw = await tool.execute({ command: 'echo shell-override-ok' });
    const result = JSON.parse(raw.data as string) as IToolInvocationResult;
    expect(result).toMatchObject({ success: true, exitCode: 0 });
    expect(result.output).toContain('shell-override-ok');
  });

  it('executes a command via the resolved host shell (round-trip)', async () => {
    const raw = await createShellTool({ cwd: SHELL_ROOT }).execute({ command: 'echo shell-ok' });
    const result = JSON.parse(raw.data as string) as IToolInvocationResult;
    expect(result.success).toBe(true);
    expect(result.output.trim()).toContain('shell-ok');
    expect(result.exitCode).toBe(0);
  });
});
