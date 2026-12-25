import { createInventoryRuntime as createTestProductRuntime } from './product-runtime.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { runPreparsedCliCommand } from '../../startup/preparsed-command-routing.js';
import { approveTestWorkspace } from '../../__tests__/helpers/approve-test-workspace.js';
import { startTestRuntimeBroker } from '../../__tests__/helpers/test-workspace-root-broker.js';
import { launchSupervisedSession } from '../supervised-session-launch.js';
import { runSessionViewCommand } from '../session-view-command.js';

import type { ITestBrokerProcess } from '@robota-sdk/agent-local-host/testing';

vi.mock('../session-view-command.js', () => ({ runSessionViewCommand: vi.fn() }));
vi.mock('../supervised-session-launch.js', () => ({ launchSupervisedSession: vi.fn() }));

describe('supervised session view start callback refuses before spawning', () => {
  it('rejects with the specific telemetry refusal message instead of ever spawning the child', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'rs-telemetry-view-refusal-'));
    const cwd = join(scratch, 'project');
    const home = join(scratch, 'home');
    for (const directory of [cwd, home]) mkdirSync(directory);
    execFileSync('git', ['init', '--quiet', cwd]);
    const previousHome = process.env['HOME'];
    const previousExitCode = process.exitCode;
    process.env['HOME'] = home;
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    // Enabled with an OTLP trace export, but missing the required explicit protocol setting:
    // the parent-side validator refuses this before the callback ever reaches `launchSupervisedSession`.
    const invalidTelemetry = Object.freeze({
      PRODUCT_TELEMETRY_ENABLED: '1',
      PRODUCT_TELEMETRY_TRACES: 'otlp',
      PRODUCT_TELEMETRY_OTLP_ENDPOINT: 'https://collector.example',
    });
    vi.mocked(runSessionViewCommand).mockImplementation(async (_argv, options) => {
      await expect(options?.start?.(cwd)).rejects.toThrow('http/protobuf');
      return 0;
    });
    let broker: ITestBrokerProcess | undefined;
    try {
      broker = await startTestRuntimeBroker(createTestProductRuntime());
      expect(await approveTestWorkspace(cwd, createTestProductRuntime())).toBe(0);
      const options = { productRuntime: createTestProductRuntime(), providerDefinitions: [] };
      expect(await runPreparsedCliCommand(
        options, ['node', 'test-product', 'session', 'view'], cwd, invalidTelemetry,
      )).toBe(true);
      expect(launchSupervisedSession).not.toHaveBeenCalled();
    } finally {
      await broker?.close();
      if (previousHome === undefined) delete process.env['HOME'];
      else process.env['HOME'] = previousHome;
      process.exitCode = previousExitCode;
      stdout.mockRestore();
      vi.clearAllMocks();
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});
