/**
 * `acp` and `mcp serve` over the transports the command line ships with, when a frame cannot be
 * written while they serve and their stdin stays open. A client that closed its end is no failure, as
 * it is none once they are leaving; output lost for another reason is one.
 */
import { PassThrough } from 'node:stream';

import { createTestFrameworkHost } from '@robota-sdk/agent-framework/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { TInteractiveSessionOptions } from '@robota-sdk/agent-framework';

const session = vi.hoisted(() => ({ shutdown: vi.fn() }));
vi.mock('@robota-sdk/agent-framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@robota-sdk/agent-framework')>()),
  buildRuntimeSession: () => ({
    shutdown: session.shutdown,
    listRuntimeTools: () => Promise.resolve([]),
    on: () => undefined,
    off: () => undefined,
  }),
}));

import { createTestProductRuntime } from '../../__tests__/helpers/product-runtime.js';
import { runAcpMode } from '../acp-mode.js';
import { runMcpServeMode } from '../mcp-serve-mode.js';
import { reserveMcpStdout } from '../mcp-stdio-output.js';

import type { IProtocolOutput } from '../mcp-stdio-output.js';

const sessionOptions = { host: createTestFrameworkHost() } as TInteractiveSessionOptions;

let stdin: PassThrough;
let lost: Error;
let said: string[];
let output: IProtocolOutput;

beforeEach(() => {
  stdin = new PassThrough();
  said = [];
  session.shutdown.mockReset().mockResolvedValue(undefined);
  vi.spyOn(process, 'stdin', 'get').mockReturnValue(stdin as never);
  vi.spyOn(process.stdout, 'write').mockImplementation(((
    _chunk: unknown,
    _encoding: unknown,
    written: (error: Error) => void,
  ) => {
    written(lost);
    return false;
  }) as never);
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    said.push(String(chunk));
    return true;
  });
  output = reserveMcpStdout();
});
afterEach(() => {
  output.restore();
  vi.restoreAllMocks();
});

const MODES = {
  acp: {
    protocolVersion: 1,
    run: () =>
      runAcpMode({
        productRuntime: createTestProductRuntime(),
        sessionOptions,
        version: '1',
        cwd: '/workspace',
        startedIn: '/workspace',
        input: stdin,
        output,
        admitWorkspace: () => ({ admitted: true }),
      }),
  },
  'mcp serve': {
    protocolVersion: '2025-03-26',
    run: () => runMcpServeMode(createTestProductRuntime(), sessionOptions, '1', output),
  },
} as const;

/** Serves one request whose answer is lost to `code`; resolves with why the run fails, if it does. */
async function loseTheAnswer(mode: keyof typeof MODES, code: string): Promise<unknown> {
  lost = Object.assign(new Error(`write ${code}`), { code });
  const { protocolVersion, run } = MODES[mode];
  stdin.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion, capabilities: {}, clientInfo: { name: 'client', version: '1' } },
    })}\n`,
  );
  // What the mode does not reject with, its exit still asks the output for.
  const reason = await run().then(
    () => output.failure(),
    (error: unknown) => error,
  );
  expect(stdin.writableEnded).toBe(false);
  expect(session.shutdown).toHaveBeenCalledOnce();
  return reason;
}

describe.each(Object.keys(MODES) as (keyof typeof MODES)[])('%s, while it serves', (mode) => {
  it.each(['EPIPE', 'EAGAIN'])(
    'closes normally and silently when its client closed its end (%s)',
    async (code) => {
      expect(await loseTheAnswer(mode, code)).toBeUndefined();
      expect(said).toEqual([]);
    },
  );

  it('fails with the reason its output was lost for when that is another one', async () => {
    expect(await loseTheAnswer(mode, 'EIO')).toBe(lost);
  });
});
