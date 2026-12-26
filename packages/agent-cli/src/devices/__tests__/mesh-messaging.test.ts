import { MeshLinkEndedError, type IDeviceMeshLink } from '@robota-sdk/agent-transport/webrtc';
import { describe, expect, it, vi } from 'vitest';

import { sendFileToDevice } from '../mesh-files.js';
import { MeshMessaging } from '../mesh-messaging.js';

import type { IOutgoingFile } from '../../peer-files/outgoing-file.js';
import type { IFileFrameChannel } from '@robota-sdk/agent-interface/session-mobility';

const STALLED = 'the link to the device closed: it stopped reading what was sent to it';

/** Like the transport, record why the link ended before closing the channels and notifying senders. */
function device() {
  const closed = new Set<() => void>();
  let closeCause: MeshLinkEndedError | undefined;
  const stall = () => {
    closeCause = new MeshLinkEndedError({
      stage: 'admitted',
      role: 'offerer',
      end: 'stalled',
      cause: new Error('outbound backpressure budget exceeded'),
    });
    for (const handler of closed) handler();
  };
  const onClose = (handler: () => void) => {
    closed.add(handler);
    return () => closed.delete(handler);
  };
  const send = vi.fn<IDeviceMeshLink['send']>();
  const openFileChannel = vi.fn<IDeviceMeshLink['openFileChannel']>();
  const link = {
    admission: { deviceId: 'other' },
    send,
    openFileChannel,
    onClose,
    get closeCause() {
      return closeCause;
    },
  } as unknown as IDeviceMeshLink;
  return { link, send, openFileChannel, stall, onClose };
}

function sendMessage(link: IDeviceMeshLink) {
  const messages = new MeshMessaging({ ingress: () => undefined, report: vi.fn() });
  return messages.send(link, 'hello');
}

describe('a message sent to a linked device', () => {
  it('tells why the link ended while waiting for an answer', async () => {
    const { link, send, stall } = device();
    const answer = sendMessage(link);
    expect(send).toHaveBeenCalledOnce();
    stall();
    await expect(answer).resolves.toMatchObject({ state: 'failed', reason: STALLED });
  });

  it('prefers the reason the link ended when the send finds it closed', async () => {
    const { link, send, stall } = device();
    stall();
    send.mockImplementation(() => {
      throw new Error('mesh link is not admitted');
    });
    await expect(sendMessage(link)).resolves.toMatchObject({ state: 'failed', reason: STALLED });
  });

  it('keeps a send error that did not end the link', async () => {
    const { link, send } = device();
    send.mockImplementation(() => {
      throw new Error('message too long');
    });
    await expect(sendMessage(link)).resolves.toMatchObject({
      state: 'failed',
      reason: 'message too long',
    });
  });
});

const FILE: IOutgoingFile = {
  path: 'example.txt',
  name: 'example.txt',
  size: 0,
  sha256: '0'.repeat(64),
  source: {
    size: 0,
    read: () => {
      throw new Error('the offer was never accepted');
    },
  },
};

describe('a file sent to a linked device', () => {
  it('names the stall that interrupted opening the file channel', async () => {
    const { link, openFileChannel, stall } = device();
    openFileChannel.mockImplementation(async () => {
      stall();
      throw new Error('the file channel closed before it opened');
    });
    await expect(sendFileToDevice(link, FILE)).resolves.toEqual({
      state: 'failed',
      reason: STALLED,
    });
  });

  it('names the stall that interrupted an offer on the open channel', async () => {
    const { link, openFileChannel, stall, onClose } = device();
    openFileChannel.mockResolvedValue({
      send: stall,
      onClose,
      onFrame: () => () => undefined,
      close: vi.fn(),
    });
    await expect(sendFileToDevice(link, FILE)).resolves.toEqual({
      state: 'failed',
      reason: STALLED,
    });
  });

  it('keeps the file refusal when the device answered before the link ended', async () => {
    const { link, openFileChannel, stall, onClose } = device();
    let reply: Parameters<IFileFrameChannel['onFrame']>[0];
    openFileChannel.mockResolvedValue({
      onFrame: (handler) => {
        reply = handler;
        return () => undefined;
      },
      send: () => {
        reply(JSON.stringify({ t: 'file-refuse', reason: 'declined', detail: 'no space' }));
        stall();
      },
      onClose,
      close: vi.fn(),
    });
    await expect(sendFileToDevice(link, FILE)).resolves.toEqual({
      state: 'refused',
      reason: 'the receiving side did not accept it (no space)',
    });
  });
});
