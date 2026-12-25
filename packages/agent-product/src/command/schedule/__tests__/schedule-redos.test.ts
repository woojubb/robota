/**
 * `/schedule cron`, `/monitor` and `/loop` read their argument in time proportional to its length.
 *
 * All three are model-invocable (see `schedule-command-module.ts`), so a prompt-injected model
 * chooses the argument. A parser that can split a run of whitespace in two ways tries every split
 * before it refuses the argument, which takes time in the square of the run.
 */

import { describe, expect, it, vi } from 'vitest';

import { executeLoopCommand } from '../loop-command.js';
import { executeMonitorCommand } from '../schedule-command.js';
import { parseScheduleSpec } from '../schedule-spec-parser.js';

import { createTestAgentJobHost } from '@robota-sdk/agent-framework/testing';

/** Long enough that a parser which tries every split of the run does not end within a test's time. */
const PUMP_LENGTH = 1_000_000;

describe('schedule argument parsing is not polynomial-ReDoS-able', () => {
  it('refuses a `cron` spec whose instruction breaks its line behind a long whitespace run', () => {
    const hostile = `cron "* * * * *"${' '.repeat(PUMP_LENGTH)}a\nb`;

    expect(parseScheduleSpec(hostile, 0)).toEqual({
      ok: false,
      error: expect.stringContaining('cron form needs a quoted expression'),
    });
  });

  it('refuses `/monitor` arguments whose instruction breaks its line behind a long whitespace run', async () => {
    const spawnMonitorWake = vi.fn();
    const host = createTestAgentJobHost({ spawnMonitorWake });
    const hostile = `"cmd" "pattern"${' '.repeat(PUMP_LENGTH)}a\nb`;

    const result = await executeMonitorCommand(host, hostile);

    expect(result).toEqual({ success: false, message: expect.stringContaining('Usage: /monitor') });
    expect(spawnMonitorWake).not.toHaveBeenCalled();
  });

  it('parses well-formed specs', () => {
    const parsed = parseScheduleSpec('cron "0 9 * * *"   send the digest  ', 0);

    expect(parsed).toEqual({
      ok: true,
      spec: { cronExpression: '0 9 * * *', instruction: 'send the digest', recurring: true },
    });
  });

  it.each([
    ['closes at the next quote of either kind', `cron "* * *' go`, '* * *', 'go'],
    [
      'takes any whitespace before the instruction',
      'cron "* * *"\n\u2028\tgo on',
      '* * *',
      'go on',
    ],
    ['keeps quotes in the instruction', `cron '* * *' say "hi"`, '* * *', 'say "hi"'],
  ])('%s', (_rule, args, cronExpression, instruction) => {
    expect(parseScheduleSpec(args, 0)).toEqual({
      ok: true,
      spec: { cronExpression, instruction, recurring: true },
    });
  });

  it.each(['cron "* * *"go', 'cron "" go', 'cron "* * *"', 'cron "* * * go', 'cron * * * go'])(
    'refuses a spec without a quoted expression and an instruction apart from it: %s',
    (args) => {
      expect(parseScheduleSpec(args, 0).ok).toBe(false);
    },
  );

  it('parses well-formed `/monitor` arguments', async () => {
    const spawnMonitorWake = vi.fn().mockResolvedValue({ id: 'job-1' });
    const host = createTestAgentJobHost({ spawnMonitorWake });

    const result = await executeMonitorCommand(host, '  "pnpm build" "error"   report it  ');

    expect(result.success).toBe(true);
    expect(spawnMonitorWake).toHaveBeenCalledWith(
      expect.objectContaining({
        command: 'pnpm build',
        matchPattern: 'error',
        agentInstruction: 'report it',
      }),
    );
  });

  it('refuses a leading-interval `/loop` with no duration before a long whitespace run', async () => {
    const spawnScheduledWake = vi.fn();
    const host = createTestAgentJobHost({ spawnScheduledWake });
    const hostile = `0s${'\t'.repeat(PUMP_LENGTH)}a\nb`;

    const result = await executeLoopCommand(host, vi.fn(), hostile);

    expect(result).toEqual({ success: false, message: expect.stringContaining('Usage: /loop') });
    expect(spawnScheduledWake).not.toHaveBeenCalled();
  });

  it.each([
    ['5m check the build', 'check the build'],
    ['5m \t\n  check   the build  ', 'check   the build'],
    ['5M\ncheck', 'check'],
  ])('reads a leading-interval `/loop`: %j', async (args, instruction) => {
    const spawnScheduledWake = vi.fn().mockResolvedValue({ id: 'loop_1' });
    const host = createTestAgentJobHost({ spawnScheduledWake });

    const result = await executeLoopCommand(host, vi.fn(), args);

    expect(result.success).toBe(true);
    expect(spawnScheduledWake).toHaveBeenCalledWith(
      expect.objectContaining({ agentInstruction: instruction }),
    );
  });
});
