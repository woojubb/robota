/** Real daemon and WebSocket client over simulated E2B command transport; no cloud claim. */
import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { WebSocket } from 'ws';
import { expect, it } from 'vitest';
import { hostedWorkerCliFixture } from './helpers/hosted-worker-cli.js';
import { scriptedHostedBroker } from './helpers/hosted-scripted-broker.js';
import { followFrames } from './helpers/socket-frames.js';

// A hosted runtime proves its files from the POSIX owner and mode; Windows has neither.
it.skipIf(process.platform === 'win32').each(['normal', 'stdout', 'stderr'] as const)(
  'closes the authenticated stock worker daemon with %s delivery during provider deletion',
  async (output) => {
    const fixture = await hostedWorkerCliFixture(
      {},
      output === 'normal' ? {} : { outputDuringDelete: output },
    );
    const abort = new AbortController();
    let running: ReturnType<typeof fixture.run> | undefined;
    let socket: WebSocket | undefined;
    try {
      const token = 'synthetic-owner-client-token-123456789';
      const config = JSON.parse(readFileSync(fixture.execution, 'utf8')) as Record<string, unknown>;
      writeFileSync(
        fixture.execution,
        JSON.stringify({ ...config, serve: { port: 0, workerPort: 0, token } }),
      );
      const calls = scriptedHostedBroker(fixture.f, () => ({ content: 'HOSTED_DAEMON_RESPONSE' }));
      const daemon = fixture.start(['--serve', '--no-session-persistence'], abort.signal);
      running = daemon.result;
      const [, url] = await daemon.line(
        /^Hosted runtime daemon: (ws:\/\/127\.0\.0\.1:[1-9]\d*\/)$/u,
      );
      // The runtime names its address once the worker serves, so the first connection reaches it.
      socket = new WebSocket(`${url}?token=${token}`);
      const frames = followFrames(socket);
      await once(socket, 'open');
      const rejected = new WebSocket(`${url}?token=wrong`);
      const rejection = await new Promise<string>((resolve) =>
        rejected.once('error', (error) => resolve(error.message)),
      );
      rejected.terminate();
      expect(rejection).toContain('401');
      socket.send(JSON.stringify({ type: 'submit', prompt: 'Hello from the runtime client' }));
      await frames.first((frame) => JSON.stringify(frame).includes('HOSTED_DAEMON_RESPONSE'));
      expect(frames.received[0]?.type).toBe('messages');
      expect(calls.length).toBeGreaterThan(0);
      const closed = new Promise<void>((resolve) => socket!.once('close', () => resolve()));
      abort.abort();
      await closed;
      const result = await running;
      const receipts = readFileSync(fixture.receipts, 'utf8')
        .trim()
        .split('\n')
        .map(
          (line) =>
            JSON.parse(line) as { kind?: string; command?: string; envs?: Record<string, string> },
        );
      expect(
        receipts.filter((receipt) => receipt.kind === 'delete'),
        result.stderr,
      ).toHaveLength(1);
      expect(result.status, result.stderr).toBe(1);
      expect(result.stderr).toContain('process signal stopped the hosted runtime');
      expect(result.stdout + result.stderr).not.toContain('late-provider-output-after-withdrawal');
      expect(result.stdout + result.stderr).not.toContain(token);
      expect(result.stdout + result.stderr).not.toContain('runtime-management-canary');
      // The worker's own address is one inside the task VM, so the runtime keeps it to itself.
      expect(result.stdout + result.stderr).not.toContain('WebSocket listening on');
      const workerLaunch = receipts.find((receipt) => receipt.command?.includes('worker-cli.mjs'));
      expect(JSON.stringify(workerLaunch)).not.toContain(token);
      expect(JSON.stringify(workerLaunch)).toContain('PRODUCT_WS_TOKEN');
      expect(JSON.stringify(workerLaunch)).toContain("PRODUCT_WS_PORT='0'");
    } finally {
      abort.abort();
      socket?.terminate();
      await running?.catch(() => undefined);
      await fixture.close();
    }
  },
  60_000,
);
