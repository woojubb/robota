/**
 * Three of the commands that quote a name from outside on stdout: their text comes without its control
 * sequence, and where the name stands in their JSON it is the exact one.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestProductRuntime } from './helpers/product-runtime.js';
import { runSessionListCommand } from '../session-inventory/session-list-command.js';
import { createInventoryRuntime } from '../session-inventory/__tests__/product-runtime.js';
import { runPreparsedCliCommand } from '../startup/preparsed-command-routing.js';
import { runUsageCommand } from '../usage/usage-command.js';

import type {
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
} from '@robota-sdk/agent-interface/session';

const NOW = '2026-09-05T10:00:00.000Z';
/** Colour in the 8-bit spelling, which JSON does not escape and a folder may have in its name. */
const COLOURED = 'pla\u009b31min';
const SHOWN = 'plain';

let home: string;
let printed: string;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'command-results-')));
  printed = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((text) => ((printed += String(text)), true));
  vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(home, { recursive: true, force: true });
});

function storeOf(record: IInteractiveSessionRecord): IInteractiveSessionStore {
  return withHoldReadClaim({
    list: () => [{ id: record.id, outcome: { status: 'valid', record } }],
    load: () => ({ status: 'valid', record }),
    save: () => undefined,
    delete: () => undefined,
  });
}

/** A saved session with one turn of the model `modelId`. */
function sessionOf(id: string, modelId: string): IInteractiveSessionRecord {
  return {
    id,
    cwd: '/workspace',
    createdAt: NOW,
    updatedAt: NOW,
    messages: [],
    history: [
      {
        id: `usage-observation_${id}`,
        timestamp: new Date(NOW),
        category: 'event',
        type: 'usage-observation',
        data: {
          usageObservationId: `turn-${id}`,
          turnId: `turn-${id}`,
          outcome: 'success',
          providerId: 'openai',
          modelId,
          surface: 'cli',
          usage: {
            kind: 'exact',
            scope: 'turn',
            promptTokens: 8,
            completionTokens: 2,
            totalTokens: 10,
            contextUsedTokens: 10,
            contextMaxTokens: 1000,
            contextUsedPercentage: 1,
            cost: { status: 'billed', amountMicroUsd: 10_000 },
          },
        },
      },
    ],
  };
}

describe('the result of a command', () => {
  it('`usage` names a model without its control sequence, and as it is in JSON', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
    const runtime = createTestProductRuntime('test-product', { HOME: home });
    const saved = storeOf(sessionOf('saved', COLOURED));

    expect(runUsageCommand(['--timezone', 'UTC'], runtime, saved)).toBe(0);
    expect(printed).toContain(SHOWN);
    expect(printed).not.toContain('\u009b');

    printed = '';
    expect(runUsageCommand(['--timezone', 'UTC', '--format', 'json'], runtime, saved)).toBe(0);
    expect(JSON.stringify(JSON.parse(printed))).toContain(COLOURED);
  });

  it('`session list` names a session without its control sequence, and as it is in JSON', async () => {
    const runtime = createInventoryRuntime();
    const saved = (): IInteractiveSessionStore => storeOf(sessionOf(COLOURED, 'gpt-test'));

    expect(await runSessionListCommand([], runtime, saved)).toBe(0);
    expect(printed).toContain(`  "${SHOWN}"  valid  project\n`);
    expect(printed).not.toContain('\u009b');

    printed = '';
    expect(await runSessionListCommand(['--format', 'json'], runtime, saved)).toBe(0);
    expect((JSON.parse(printed) as { saved: unknown }).saved).toEqual([
      { id: COLOURED, availability: 'valid', source: 'project' },
    ]);
  });

  it('`daemon` names its folder without a control sequence', async () => {
    const folder = join(home, COLOURED);
    mkdirSync(folder);
    const previous = process.exitCode;
    try {
      await runPreparsedCliCommand(
        {
          productRuntime: createInventoryRuntime(),
          providerDefinitions: [],
        },
        ['node', 'test-product', 'daemon', 'status'],
        folder,
      );
      expect(process.exitCode).toBe(0);
    } finally {
      process.exitCode = previous;
    }
    expect(printed).toBe(`No daemon is running in ${join(home, SHOWN)}.\n`);
  });
});
