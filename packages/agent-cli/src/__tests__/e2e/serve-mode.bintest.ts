import { announcedWebSocketPort } from '../../modes/websocket-listening-line.js';
import { createBuiltInBinaryEnvironment, createBuiltInBinaryRuntime } from '../helpers/product-runtime.js';
import { endSourceRuns, spawnSourceRun, type ISourceRun } from '../helpers/source-run.js';
import { removeTestHome, startTestHomeBroker } from '../helpers/test-home.js';
/**
 * Black-box e2e for the real `the product --serve` headless runtime host.
 *
 * This is the agent-runnable proof of the production user scenario that the GUI drives (apps/agent-app spawns
 * `the product --serve` as a loopback sidecar): a real CLI process serves the shared `startRuntimeHost` over an
 * authenticated loopback WS, a client connects with the launch nonce, runs one turn end-to-end, and the
 * process shuts down cleanly on SIGTERM. It is deliberately NOT the GUI e2e (which substitutes a scripted
 * sidecar) and NOT the in-process `runtime-host.test.ts` — here the ACTUAL built binary is spawned and driven
 * over the wire, exactly as apps/agent-app does in production.
 *
 * Coverage (each a scenario the owner would otherwise verify by hand):
 * - the token gate rejects an unauthenticated connection BEFORE any session data is emitted;
 * - an authenticated client submits a turn and observes the recorded reply end-to-end;
 * - SIGTERM shuts the runtime host down cleanly (graceful exit, no hang).
 *
 * Determinism comes from `--session-log` (the replay provider): no model key is used. The client speaks the
 * raw WS protocol with the Node global `WebSocket` — the same wire a browser client uses — so this test takes
 * no dependency on any presentation package.
 *
 * Build-gated (`*.bintest.ts`, `test:bin` project): requires `pnpm --filter @robota-sdk/agent-cli build`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/** The built CLI entry (same bin the binary-agent-driver spawns). */
const PRODUCT_BIN = fileURLToPath(new URL('../../../bin/agent.cjs', import.meta.url));
/** Reuse the cross-fidelity replay log — its recorded reply is `CROSS_FIDELITY_OK`. */
const FIXTURE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'cross-fidelity.jsonl');
const RECORDED_REPLY = 'CROSS_FIDELITY_OK';

/** The only server frames this black-box client inspects (subset of the agent-transport contract). */
interface IServerFrame {
  type: string;
  result?: { response: string };
}
/** The only client frame this test sends. */
interface ISubmitFrame {
  type: 'submit';
  prompt: string;
}

interface IDriveOutcome {
  frames: IServerFrame[];
  closed: boolean;
}

/** Write a bootable provider profile; `--session-log` swaps in the replay provider so the key is never used. */
function writeProviderSettings(homeDir: string): void {
  const dir = join(homeDir, '.robota');
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'settings.json'),
    JSON.stringify({
      currentProvider: 'anthropic',
      providers: {
        anthropic: { type: 'anthropic', model: 'claude-test-model', apiKey: 'serve-dummy-key' },
      },
    }),
    'utf8',
  );
}

/** Open a WS to the serve host and collect frames until `predicate` is met or the socket closes. */
function driveClient(
  url: string,
  onOpen: (send: (frame: ISubmitFrame) => void) => void,
  predicate: (frames: IServerFrame[]) => boolean,
): Promise<IDriveOutcome> {
  return new Promise((resolve) => {
    const frames: IServerFrame[] = [];
    const ws = new WebSocket(url);
    let settled = false;
    const finish = (closed: boolean): void => {
      if (settled) return;
      settled = true;
      try {
        ws.close();
      } catch {
        /* already closing */
      }
      resolve({ frames, closed });
    };
    ws.onopen = (): void => onOpen((frame) => ws.send(JSON.stringify(frame)));
    ws.onmessage = (ev: MessageEvent): void => {
      try {
        frames.push(JSON.parse(String(ev.data)) as IServerFrame);
      } catch {
        /* ignore non-JSON noise */
      }
      if (predicate(frames)) finish(false);
    };
    ws.onclose = (): void => finish(true);
  });
}

/** The port the serve host announces once its WS server is bound; rejects when it ends first. */
function announcedPort(run: ISourceRun): Promise<number> {
  return run.whileRunning(
    new Promise((resolve) => {
      const look = (): void => {
        // The last piece is a line still being written.
        for (const line of run.stderr().split('\n').slice(0, -1)) {
          const port = announcedWebSocketPort(line);
          if (port === undefined) continue;
          run.child.stderr.off('data', look);
          resolve(port);
          return;
        }
      };
      run.child.stderr.on('data', look);
      look();
    }),
  );
}

describe('built-in --serve black-box runtime host', () => {
  let binCwd: string;
  let homeDir: string;
  let run: ISourceRun;
  let port: number;
  const token = 'serve-e2e-nonce-0123456789abcdef';
  const url = (t = token): string => `ws://127.0.0.1:${port}?token=${encodeURIComponent(t)}`;

  beforeAll(async () => {
    binCwd = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-serve-bin-')));
    homeDir = realpathSync(mkdtempSync(join(tmpdir(), 'test-product-serve-home-')));
    writeProviderSettings(homeDir);
    await startTestHomeBroker(homeDir, createBuiltInBinaryRuntime(homeDir));
    run = spawnSourceRun(
      process.execPath,
      [PRODUCT_BIN, '--serve', '--session-log', FIXTURE, '--no-session-persistence'],
      {
        cwd: binCwd,
        // Any free port: the host announces the one it bound.
        env: createBuiltInBinaryEnvironment(homeDir, { PRODUCT_WS_TOKEN: token, PRODUCT_WS_PORT: '0' }),
      },
    );

    port = await announcedPort(run);
  });

  afterAll(async () => {
    await endSourceRuns();
    rmSync(binCwd, { recursive: true, force: true });
    await removeTestHome(homeDir, createBuiltInBinaryRuntime(homeDir));
  });

  it('rejects an unauthenticated connection before emitting any session data', async () => {
    const { frames, closed } = await driveClient(
      url('wrong-token'),
      () => {
        /* send nothing — a rejected socket must never reach a usable state */
      },
      (f) => f.some((m) => m.type === 'messages'),
    );
    // The token gate closes the socket BEFORE the `messages` snapshot the server sends to authed clients.
    expect(closed).toBe(true);
    expect(frames.some((m) => m.type === 'messages')).toBe(false);
  });

  it('an authenticated client runs a turn and observes the recorded reply end-to-end', async () => {
    const { frames } = await driveClient(
      url(),
      (send) => send({ type: 'submit', prompt: 'hello' }),
      (f) => f.some((m) => m.type === 'complete'),
    );
    // Authed connect immediately yields the session `messages` snapshot...
    expect(frames.some((m) => m.type === 'messages')).toBe(true);
    // ...and the submitted turn completes with the replay-provider's recorded reply.
    const complete = frames.find((m) => m.type === 'complete');
    expect(complete?.result?.response).toBe(RECORDED_REPLY);
  });

  // Windows delivers no SIGTERM: the process ends there without running a handler.
  it.skipIf(process.platform === 'win32')(
    'SIGTERM shuts the runtime host down cleanly (graceful exit, no hang)',
    async () => {
      run.child.kill('SIGTERM');
      const { status } = await run.ended;
      // The host's own shutdown ran and the process returned: the signal itself would leave no status.
      expect(run.child.signalCode).toBeNull();
      expect(status).toBe(0);
    },
  );
});
