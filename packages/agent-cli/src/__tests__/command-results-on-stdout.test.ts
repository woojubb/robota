/**
 * Commands that quote a value from outside on stdout: the text of `usage`, `session list` and `daemon`
 * comes without its control sequence, and the JSON of those and of `session events list` is byte for
 * byte what the command made, that value and the end of its line included.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { canonicalDirectory } from '@robota-sdk/agent-local-host';
import { withHoldReadClaim } from '@robota-sdk/agent-interface/session/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestProductRuntime } from './helpers/product-runtime.js';
import { makeCanonicalTempDir } from './helpers/temporary-directory.js';
import { runSessionListCommand } from '../session-inventory/session-list-command.js';
import { createInventoryRuntime } from '../session-inventory/__tests__/product-runtime.js';
import {
  connectSupervisedDaemon,
  listSupervisedExternalEvents,
  listSupervisedSessions,
} from '../session-inventory/supervised-session-control.js';
import { runPreparsedCliCommand } from '../startup/preparsed-command-routing.js';
import { runUsageCommand } from '../usage/usage-command.js';

import type {
  IInteractiveSessionRecord,
  IInteractiveSessionStore,
} from '@robota-sdk/agent-interface/session';

// What names a live runtime is an id or an address, so the source of one gives the hostile value here.
vi.mock('../session-inventory/supervised-session-control.js', async (original) => {
  const actual =
    await original<typeof import('../session-inventory/supervised-session-control.js')>();
  return {
    ...actual,
    connectSupervisedDaemon: vi.fn(actual.connectSupervisedDaemon),
    listSupervisedExternalEvents: vi.fn(actual.listSupervisedExternalEvents),
    listSupervisedSessions: vi.fn(actual.listSupervisedSessions),
  };
});

const NOW = '2026-09-05T10:00:00.000Z';
/** Colour in the 8-bit spelling, which JSON does not escape and a folder may have in its name. */
const COLOURED = 'pla\u009b31min';
const SHOWN = 'plain';

let home: string;
let printed: string;

beforeEach(() => {
  home = makeCanonicalTempDir('command-results-');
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

/** Runs a command that the strict parser never sees, and answers with its exit code. */
async function preparsed(words: readonly string[], cwd: string): Promise<unknown> {
  const previous = process.exitCode;
  try {
    await runPreparsedCliCommand(
      { productRuntime: createInventoryRuntime(), providerDefinitions: [] },
      ['node', 'test-product', ...words],
      cwd,
    );
    return process.exitCode;
  } finally {
    process.exitCode = previous;
  }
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
    expect(printed).toContain(`"label": "${COLOURED}"`);
    expect(printed).toBe(`${JSON.stringify(JSON.parse(printed), null, 2)}\n`);
  });

  it('`session list` names a session without its control sequence, and as it is in JSON', async () => {
    const runtime = createInventoryRuntime();
    const saved = (): IInteractiveSessionStore => storeOf(sessionOf(COLOURED, 'gpt-test'));

    expect(await runSessionListCommand([], runtime, saved)).toBe(0);
    expect(printed).toContain(`  "${SHOWN}"  valid  project\n`);
    expect(printed).not.toContain('\u009b');

    printed = '';
    expect(await runSessionListCommand(['--format', 'json'], runtime, saved)).toBe(0);
    expect(printed).toBe(
      `{"live":{"status":"available","processes":[]},"saved":[{"id":"${COLOURED}",` +
        '"availability":"valid","source":"project"}],"supervised":{"status":"available","sessions":[]}}\n',
    );
  });

  it('`daemon` names its folder without a control sequence', async () => {
    const folder = join(home, COLOURED);
    mkdirSync(folder);
    expect(await preparsed(['daemon', 'status'], folder)).toBe(0);
    expect(printed).toBe(`No daemon is running in ${join(home, SHOWN)}.\n`);
  });

  it('`daemon` gives a program the address of its runtime as it is', async () => {
    vi.mocked(listSupervisedSessions).mockResolvedValueOnce([
      {
        id: 'the-daemon',
        liveness: 'alive',
        control: 'available',
        activity: 'idle',
        daemon: true,
        cwd: canonicalDirectory(home),
        generation: 'the-start',
      },
    ]);
    vi.mocked(connectSupervisedDaemon).mockResolvedValueOnce(`ws://127.0.0.1:9/?token=${COLOURED}`);
    expect(await preparsed(['daemon', 'status', '--json'], home)).toBe(0);
    expect(printed).toBe(
      `{"running":true,"id":"the-daemon","url":"ws://127.0.0.1:9/?token=${COLOURED}"}\n`,
    );
  });

  it('`session events list` gives a program the names of its grants as they are', async () => {
    const counters = { accepted: 1, refused: {} } as never;
    vi.mocked(listSupervisedExternalEvents).mockResolvedValueOnce([
      { grantId: COLOURED, principal: 'subject', state: 'open', counters },
    ]);
    expect(await preparsed(['session', 'events', 'list', 'the-session', '--json'], home)).toBe(0);
    expect(printed).toBe(
      `{"id":"the-session","grants":[{"grantId":"${COLOURED}","principal":"subject",` +
        '"state":"open","counters":{"accepted":1,"refused":{}}}]}\n',
    );
  });
});
