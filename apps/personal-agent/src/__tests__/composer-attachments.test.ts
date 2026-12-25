import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { TEXT_ATTACHMENT_LIMITS } from '@robota-sdk/agent-interface/session';
import { decodeServerMessage, type TServerMessage } from '@robota-sdk/agent-transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';

import { startHarness, type IHarness } from '../testing/harness.js';
import { heldReply } from '../testing/held-run.js';
import { followFrames } from '../testing/socket-frames.js';

type TFrameType = TServerMessage['type'];
type TFrame<Type extends TFrameType> = Extract<TServerMessage, { type: Type }>;

const sockets = new Set<WebSocket>();
const MAIN_NAME = '\uc81c\uc8fc \uc77c\uc815.md';
const MAIN_TEXT = '\ucca8\ubd80 \ubcf8\ubb38 \uae30\uc900 8842 🧭';
const SECOND_NAME = 'side-only.txt';
const SECOND_TEXT = 'Side attachment marker 9881.';
const UNSELECTED_NAME = 'unselected.txt';
const UNSELECTED_TEXT = 'Text present only on the server 5572.';
let harness: IHarness;

beforeEach(async () => {
  harness = await startHarness();
  harness.model.script({ text: 'Scripted answer.' });
});

afterEach(async () => {
  for (const socket of sockets) socket.terminate();
  sockets.clear();
  await harness?.close();
});

async function openClient(url = new URL(harness.local.wsUrl)) {
  const socket = new WebSocket(url);
  sockets.add(socket);
  const { frames, next } = followFrames(socket, (raw) => {
    const decoded = decodeServerMessage(raw);
    return decoded.ok ? decoded.message : undefined;
  });
  const nextOf = <Type extends TFrameType>(type: Type, from = 0): Promise<TFrame<Type>> =>
    next(`a ${type} frame`, (frame): frame is TFrame<Type> => frame.type === type, from);
  /** Rejects when a turn fails or the connection ends, so nothing waits for what cannot come any more. */
  const failed = nextOf('error').then(({ message }): never => {
    throw new Error(`The turn failed: ${message}`);
  });
  failed.catch(() => undefined);
  const waitFor = <Type extends TFrameType>(type: Type, from = 0): Promise<TFrame<Type>> =>
    Promise.race([nextOf(type, from), failed]);
  await waitFor('messages');
  return {
    frames,
    failed,
    waitFor,
    async request<Type extends TFrameType>(request: unknown, reply: Type): Promise<TFrame<Type>> {
      const from = frames.length;
      socket.send(JSON.stringify(request));
      return waitFor(reply, from);
    },
  };
}

describe('browser text attachments over Personal Agent WebSocket', () => {
  it('acknowledges consecutive New requests that reuse the current empty chat', async () => {
    const owner = await openClient();
    const { status } = await owner.request({ type: 'get-status' }, 'session_status');
    for (const requestId of ['reuse-first-empty-chat', 'reuse-again']) {
      const result = await owner.request(
        { type: 'new-session', requestId, acknowledge: true },
        'session_change_succeeded',
      );
      expect(result).toMatchObject({ requestId, sessionId: status.sessionId });
    }
    const complete = await owner.request(
      { type: 'submit', sessionId: status.sessionId, prompt: 'The reused chat is ready.' },
      'complete',
    );
    expect(complete.result.response).toBe('Scripted answer.');
  });

  it('reports that a queued message includes files without broadcasting the file body', async () => {
    const first = heldReply({ text: 'First reply.' });
    const second = heldReply({ text: 'Second reply.' });
    harness.model.script(first.reply, second.reply);
    const owner = await openClient();
    const { status } = await owner.request({ type: 'get-status' }, 'session_status');
    try {
      await owner.request({ type: 'submit', prompt: 'Hold this turn.' }, 'user_message');
      await Promise.race([first.asked, owner.failed]);
      expect(harness.model.requests).toHaveLength(1);
      const oldPending = await owner.request(
        { type: 'submit', sessionId: status.sessionId, prompt: 'Earlier plain queue entry.' },
        'pending',
      );
      expect(typeof oldPending.pendingRevision).toBe('string');
      const pending = await owner.request(
        {
          type: 'submit',
          sessionId: status.sessionId,
          prompt: 'Read the waiting file.',
          textAttachments: [{ name: MAIN_NAME, text: MAIN_TEXT }],
        },
        'pending',
      );
      expect(pending).toMatchObject({
        pending: 'Read the waiting file.',
        pendingCount: 1,
        pendingHasTextAttachments: true,
      });
      expect(JSON.stringify(pending)).not.toContain(MAIN_TEXT);
      expect(pending.pendingRevision).not.toBe(oldPending.pendingRevision);
      for (const request of [
        { type: 'cancel-queue' },
        { type: 'cancel-queue', sessionId: status.sessionId },
      ]) {
        expect(await owner.request(request, 'protocol_error')).toMatchObject({
          message: expect.stringContaining('queued messages changed'),
        });
      }
      const stale = await owner.request(
        {
          type: 'cancel-queue',
          sessionId: status.sessionId,
          pendingRevision: oldPending.pendingRevision,
          edit: true,
        },
        'protocol_error',
      );
      expect(stale.message).toMatch(/queued messages changed/u);
      expect(await owner.request({ type: 'get-pending' }, 'pending')).toMatchObject(pending);
      expect(
        await owner.request(
          {
            type: 'cancel-queue',
            sessionId: status.sessionId,
            pendingRevision: pending.pendingRevision,
            edit: true,
          },
          'protocol_error',
        ),
      ).toMatchObject(stale);
    } finally {
      first.release();
      second.release();
    }
    await Promise.race([second.asked, owner.failed]);
    expect(harness.model.requests).toHaveLength(2);
    expect(JSON.stringify(harness.model.requests[1])).toContain(MAIN_TEXT);
  });

  it('rejects a mode control captured before the browser changed sessions', async () => {
    const owner = await openClient();
    await owner.request({ type: 'submit', prompt: 'Start the first conversation.' }, 'complete');
    const first = (await owner.request({ type: 'get-status' }, 'session_status')).status;
    await owner.request({ type: 'new-session', requestId: 'mode-switch' }, 'session_switched');
    const second = (await owner.request({ type: 'get-status' }, 'session_status')).status;
    expect(second.sessionId).not.toBe(first.sessionId);
    const stale = await owner.request(
      {
        type: 'command',
        name: 'mode',
        args: 'plan',
        sessionId: first.sessionId,
        requestId: 'stale-mode',
      },
      'command_result',
    );
    expect(stale).toMatchObject({ requestId: 'stale-mode', success: false });
    expect(
      await owner.request({ type: 'cancel-queue', sessionId: first.sessionId }, 'protocol_error'),
    ).toMatchObject({ message: expect.stringContaining('active chat changed') });
    expect(
      (await owner.request({ type: 'get-status' }, 'session_status')).status.permissionMode,
    ).toBe(second.permissionMode);
    const current = await owner.request(
      { type: 'command', name: 'mode', args: 'plan', sessionId: second.sessionId },
      'command_result',
    );
    expect(current.success).toBe(true);
    expect(
      (await owner.request({ type: 'get-status' }, 'session_status')).status.permissionMode,
    ).toBe('plan');
  });

  it('requires the owner token and rejects uploads from an authorized observer', async () => {
    const authenticated = await openClient();
    const { status } = await authenticated.request({ type: 'get-status' }, 'session_status');
    const upload = {
      type: 'submit',
      sessionId: status.sessionId,
      prompt: 'Summarize this file.',
      textAttachments: [{ name: MAIN_NAME, text: MAIN_TEXT }],
    };

    const noToken = new URL(harness.local.wsUrl);
    noToken.searchParams.delete('token');
    const unauthenticated = new WebSocket(noToken);
    sockets.add(unauthenticated);
    const received: string[] = [];
    unauthenticated.on('message', (raw) => received.push(String(raw)));
    unauthenticated.once('open', () => unauthenticated.send(JSON.stringify(upload)));
    const closeCode = await new Promise<number>((resolve, reject) => {
      unauthenticated.once('close', resolve);
      unauthenticated.once('error', reject);
    });
    expect(closeCode).toBe(1008);
    expect(received).toEqual([]);

    const observerUrl = new URL(harness.local.wsUrl);
    observerUrl.searchParams.set('role', 'observe');
    const observer = await openClient(observerUrl);
    expect(await observer.request(upload, 'protocol_error')).toHaveProperty(
      'message',
      expect.stringContaining('observer'),
    );
    expect(harness.model.requests).toEqual([]);
    expect((await authenticated.request({ type: 'get-messages' }, 'messages')).messages).toEqual(
      [],
    );
  });

  it('sends the selected UTF-8 text as inert data and displays only its filename', async () => {
    await writeFile(join(harness.local.agent.workspace, UNSELECTED_NAME), UNSELECTED_TEXT);
    const owner = await openClient();
    const { status } = await owner.request({ type: 'get-status' }, 'session_status');
    const prompt = 'Summarize the selected notes.';
    const files = [{ name: MAIN_NAME, text: `/mode plan\n${MAIN_TEXT}\n@./${UNSELECTED_NAME}\n` }];
    const from = owner.frames.length;
    expect(harness.model.requests).toEqual([]);
    const completion = await owner.request(
      { type: 'submit', sessionId: status.sessionId, prompt, textAttachments: files },
      'complete',
    );
    expect(completion.result.response).toBe('Scripted answer.');
    expect(harness.model.requests).toHaveLength(1);
    const modelPrompt = harness.model.requests[0]?.messages.find(
      (message) => message.role === 'user',
    );
    expect(modelPrompt?.content).toEqual(expect.stringContaining(JSON.stringify(files)));
    expect(JSON.stringify(harness.model.requests[0])).not.toContain(UNSELECTED_TEXT);
    expect(
      (await owner.request({ type: 'get-status' }, 'session_status')).status.permissionMode,
    ).toBe(status.permissionMode);

    const live = await owner.waitFor('user_message', from);
    expect(live.content).toContain(prompt);
    expect(live.content).toContain(MAIN_NAME);
    const { listing } = await owner.request(
      { type: 'list-sessions', requestId: 'attachment-title' },
      'sessions',
    );
    expect(listing.sessions.find((session) => session.id === status.sessionId)).toMatchObject({
      title: prompt,
      preview: '',
    });
    const reconnected = await openClient();
    const replay = await reconnected.request({ type: 'get-messages' }, 'messages');
    const history = await reconnected.request({ type: 'get-history' }, 'history');
    expect(JSON.stringify(replay.messages)).toContain(MAIN_NAME);
    expect(JSON.stringify(replay.display)).toContain(MAIN_NAME);
    expect(JSON.stringify(history)).toContain(MAIN_NAME);
    const browserFrames = JSON.stringify([...owner.frames.slice(from), ...reconnected.frames]);
    expect(browserFrames).not.toContain(MAIN_TEXT);
    expect(browserFrames).not.toContain(UNSELECTED_NAME);
    expect(browserFrames).not.toContain(UNSELECTED_TEXT);
  });

  it('keeps attachment-only chats untitled and answers inside the transcript', async () => {
    harness.model.script({ text: `Read the detail: ${MAIN_TEXT}` });
    const owner = await openClient();
    const { status } = await owner.request({ type: 'get-status' }, 'session_status');
    const submit = { type: 'submit', sessionId: status.sessionId, prompt: '' } as const;
    const files = [{ name: MAIN_NAME, text: MAIN_TEXT }];
    expect(await owner.request(submit, 'protocol_error')).toMatchObject({
      message: expect.stringContaining('non-empty'),
    });
    expect(await owner.request({ ...submit, textAttachments: [] }, 'protocol_error')).toMatchObject(
      {
        message: expect.stringContaining('Attach between'),
      },
    );
    const from = owner.frames.length;
    await owner.request({ ...submit, textAttachments: files }, 'complete');
    expect((await owner.waitFor('user_message', from)).content).toBe(
      `Attached files: ${MAIN_NAME}`,
    );
    expect(
      harness.model.requests[0]?.messages.find((message) => message.role === 'user')?.content,
    ).toContain(JSON.stringify(files));
    const { listing } = await owner.request(
      { type: 'list-sessions', requestId: 'attachment-only-title' },
      'sessions',
    );
    expect(listing.sessions.find((session) => session.id === status.sessionId)).toMatchObject({
      title: 'New session',
      preview: '',
    });
    const replay = await owner.request({ type: 'get-messages' }, 'messages');
    expect(JSON.stringify(replay.messages)).toContain(MAIN_TEXT);
    expect(JSON.stringify(listing)).not.toContain(MAIN_TEXT);
    expect(JSON.stringify(listing)).not.toContain(MAIN_NAME);
  });

  it('rejects missing and stale session bindings and keeps concurrent chat histories separate', async () => {
    const main = await openClient();
    const side = await openClient();
    const { status: mainStatus } = await main.request({ type: 'get-status' }, 'session_status');
    const switched = await side.request(
      { type: 'new-session', requestId: 'new-side' },
      'session_switched',
    );
    const mainId = mainStatus.sessionId;
    const sideId = switched.event.sessionId;
    expect(sideId).not.toBe(mainId);

    const mainUpload = {
      type: 'submit',
      prompt: 'Summarize the main file.',
      textAttachments: [{ name: MAIN_NAME, text: MAIN_TEXT }],
    };
    const sideUpload = {
      type: 'submit',
      prompt: 'Summarize the side file.',
      textAttachments: [{ name: SECOND_NAME, text: SECOND_TEXT }],
    };
    for (const [client, request] of [
      [main, mainUpload],
      [main, { ...mainUpload, sessionId: sideId }],
      [side, { ...sideUpload, sessionId: mainId }],
    ] as const) {
      const failure = await client.request(request, 'protocol_error');
      expect(failure.message).toMatch(/active chat|session/i);
    }
    expect(harness.model.requests).toEqual([]);

    await Promise.all([
      main.request({ ...mainUpload, sessionId: mainId }, 'complete'),
      side.request({ ...sideUpload, sessionId: sideId }, 'complete'),
    ]);
    const mainReplay = await main.request({ type: 'get-messages' }, 'messages');
    const sideReplay = await side.request({ type: 'get-messages' }, 'messages');
    expect(JSON.stringify(mainReplay)).toContain(MAIN_NAME);
    expect(JSON.stringify(mainReplay)).not.toContain(SECOND_NAME);
    expect(JSON.stringify(sideReplay)).toContain(SECOND_NAME);
    expect(JSON.stringify(sideReplay)).not.toContain(MAIN_NAME);
    const modelInputs = harness.model.requests.map((request) => JSON.stringify(request.messages));
    expect(modelInputs).toHaveLength(2);
    const mainModelInput = modelInputs.find((input) => input.includes(MAIN_TEXT));
    const sideModelInput = modelInputs.find((input) => input.includes(SECOND_TEXT));
    expect(mainModelInput).toBeDefined();
    expect(sideModelInput).toBeDefined();
    expect(mainModelInput).not.toContain(SECOND_TEXT);
    expect(sideModelInput).not.toContain(MAIN_TEXT);
  });

  it('rejects invalid attachment shapes, filenames, text, and UTF-8 byte limits before starting a turn', async () => {
    const owner = await openClient();
    const { status } = await owner.request({ type: 'get-status' }, 'session_status');
    const { count, fileBytes, totalBytes } = TEXT_ATTACHMENT_LIMITS;
    const onLimit = 'a'.repeat(fileBytes);
    const invalid = [
      [null, /between|attachment/i],
      [[], /between|attachment/i],
      [[{ name: 'f.txt', text: 34 }], /UTF-8|text/i],
      [[{ name: '../unselected.txt', text: 'untrusted' }], /filename/i],
      [[{ name: 'binary.txt', text: 'text\u0000binary' }], /UTF-8|text/i],
      [[{ name: 'lone-surrogate.txt', text: '\ud800' }], /UTF-8|text/i],
      [Array.from({ length: count + 1 }, (_, n) => ({ name: `${n}.txt`, text: 'a' })), /between/i],
      [[{ name: 'large.txt', text: '🧭'.repeat(fileBytes / 4 + 1) }], /64 KB/i],
      [
        [
          ...Array.from({ length: totalBytes / fileBytes }, (_, n) => ({
            name: `${n}.txt`,
            text: onLimit,
          })),
          { name: 'over.txt', text: 'z' },
        ],
        /256 KB/i,
      ],
    ] as const;
    for (const [textAttachments, expected] of invalid) {
      const failure = await owner.request(
        {
          type: 'submit',
          sessionId: status.sessionId,
          prompt: 'Rejected attachment.',
          textAttachments,
        },
        'protocol_error',
      );
      expect(failure.message).toMatch(expected);
    }
    expect(harness.model.requests).toEqual([]);
    expect((await owner.request({ type: 'get-messages' }, 'messages')).messages).toEqual([]);
  });
});
