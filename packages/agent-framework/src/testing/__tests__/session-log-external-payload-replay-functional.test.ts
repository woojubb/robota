import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createScriptedProvider } from '@robota-sdk/agent-core/testing';
import { createReplayProviderFromSource } from '@robota-sdk/agent-provider-replay';
import { NodeSessionLogSource } from '@robota-sdk/agent-session/node';
import { afterEach, describe, expect, it } from 'vitest';

import { InteractiveSession } from '../../index.js';
import { scriptedSession, type ScriptedSessionHarness } from '../index.js';
import { createTestFrameworkHost } from '../framework-host.js';

const testHost = createTestFrameworkHost();

const LARGE_RESPONSE = `EXTERNAL_PAYLOAD_LARGE:${'x'.repeat(40 * 1024)}`;
const SENTINEL_RESPONSE = 'EXTERNAL_PAYLOAD_SENTINEL';
const TEST_TIMEOUT_MS = 20_000;

let source: ScriptedSessionHarness | undefined;
let replaySession: InteractiveSession | undefined;
let replayWorkspace: string | undefined;

afterEach(async () => {
  await replaySession?.shutdown({ reason: 'other', message: 'functional test cleanup' });
  replaySession = undefined;
  if (replayWorkspace) rmSync(replayWorkspace, { recursive: true, force: true });
  replayWorkspace = undefined;
  await source?.dispose();
  source = undefined;
});

describe('session-log external-payload replay (framework functional)', () => {
  it(
    'replays a large response byte-exactly without shifting the following response',
    async () => {
      source = scriptedSession({
        turns: [{ text: LARGE_RESPONSE }, { text: SENTINEL_RESPONSE }],
      });
      await source.submit('first recorded turn');
      await source.submit('second recorded turn');

      const reference = findExternalPayloadReference(source.logEntries());
      expect(reference).toBeDefined();
      expect(existsSync(join(source.logsDir(), reference!.relativePath))).toBe(true);

      const replayProvider = createReplayProviderFromSource(
        new NodeSessionLogSource(source.transcriptPath(), { sealing: 'plain' }),
      );
      replayWorkspace = realpathSync(mkdtempSync(join(tmpdir(), 'agent-replay-functional-')));
      replaySession = new InteractiveSession({
        model: 'test-model',
        host: testHost,
        cwd: replayWorkspace,
        provider: replayProvider,
        bare: true,
        permissionMode: 'bypassPermissions',
      });

      await submitAndWait(replaySession, 'first replay turn');
      await submitAndWait(replaySession, 'second replay turn');
      const replayed = replaySession
        .getMessages()
        .filter((message) => message.role === 'assistant')
        .map((message) => message.content);

      expect(replayed).toEqual([LARGE_RESPONSE, SENTINEL_RESPONSE]);
      expect(Buffer.byteLength(String(replayed[0]))).toBe(40_983);
      expect(createHash('sha256').update(String(replayed[0])).digest('hex')).toBe(
        'acae1f2d169f1e67b2c9aee5709252ca79e2c42330fce7bd5c73ef2c0ef905e5',
      );
    },
    TEST_TIMEOUT_MS,
  );
});

async function submitAndWait(session: InteractiveSession, prompt: string): Promise<void> {
  const handle = await session.submit(prompt);
  await handle.completed;
}

describe('versioned session-log replay (framework functional)', () => {
  it(
    'preserves a real recorded turn and rejects a malformed diagnostic before replay',
    async () => {
      const root = realpathSync(mkdtempSync(join(tmpdir(), 'agent-log-codec-functional-')));
      const lines: string[] = [];
      const recorded = new InteractiveSession({
        model: 'test-model',
        host: testHost,
        cwd: root,
        provider: createScriptedProvider([{ text: 'CODEC_ROUNDTRIP_OK' }]).provider,
        contextMaxTokens: 200_000,
        bare: true,
        permissionMode: 'bypassPermissions',
        sessionLogSink: { append: (_id, text) => lines.push(text) },
      });
      let replayed: InteractiveSession | undefined;
      try {
        await submitAndWait(recorded, 'Record one deterministic response.');
        const raw = lines.join('');
        const provider = createReplayProviderFromSource({ readText: () => raw });
        replayed = new InteractiveSession({
          model: 'test-model',
          host: testHost,
          cwd: root,
          provider,
          bare: true,
          permissionMode: 'bypassPermissions',
          sessionLogSink: { append: () => undefined },
        });
        await submitAndWait(replayed, 'Replay the deterministic response.');
        expect(
          replayed
            .getMessages()
            .filter((message) => message.role === 'assistant')
            .map((message) => message.content),
        ).toEqual(['CODEC_ROUNDTRIP_OK']);

        const malformed = JSON.stringify({
          schemaVersion: 1,
          timestamp: '2026-09-23T00:00:00.000Z',
          sessionId: recorded.sessionId,
          event: 'text_delta',
          delta: 123,
        });
        expect(() =>
          createReplayProviderFromSource({ readText: () => `${raw}${malformed}\n` }),
        ).toThrow(/INVALID_EVENT/);
      } finally {
        await replayed?.shutdown({ reason: 'other', message: 'codec functional cleanup' });
        await recorded.shutdown({ reason: 'other', message: 'codec functional cleanup' });
        rmSync(root, { recursive: true, force: true });
      }
    },
    TEST_TIMEOUT_MS,
  );
});

interface IExternalReferenceView {
  readonly kind: 'external-payload';
  readonly relativePath: string;
}

function findExternalPayloadReference(value: unknown): IExternalReferenceView | undefined {
  if (Array.isArray(value)) {
    for (const item of value) {
      const match = findExternalPayloadReference(item);
      if (match) return match;
    }
    return undefined;
  }
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind === 'external-payload' && typeof record.relativePath === 'string') {
    return { kind: 'external-payload', relativePath: record.relativePath };
  }
  for (const child of Object.values(record)) {
    const match = findExternalPayloadReference(child);
    if (match) return match;
  }
  return undefined;
}
