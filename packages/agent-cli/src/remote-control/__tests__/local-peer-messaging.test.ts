/**
 * The join, over REAL sockets.
 *
 * A stub would show that this module calls the functions it calls. What has to be established is
 * that a message written by one session's send path arrives at another's ingress with the right
 * attribution, which is the property the whole peer stack was waiting on.
 *
 * Ordering, duplicates and ack issuance are NOT re-asserted here — they belong to the ledger, and a
 * second set of cases over them would create a second opinion about rules with one owner.
 */

import { mkdtempSync, mkdirSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { listenForPeerMessages, sendPeerMessage } from '../local-peer-channel.js';
import { peerDriverId, startLocalPeerMessaging } from '../local-peer-messaging.js';

import type { IAddressablePeer, IPeerIngressPort } from '../local-peer-messaging.js';
import type { IPeerMessageIngress } from '@robota-sdk/agent-interface/session-mobility';

let guardedDirectory: string;

/** A 0700 directory, because that mode is the whole same-user-same-host argument. */
beforeEach(() => {
  guardedDirectory = realpathSync(mkdtempSync(path.join(tmpdir(), 'peer-msg-')));
  rmSync(guardedDirectory, { recursive: true, force: true });
  mkdirSync(guardedDirectory, { mode: 0o700, recursive: true });
});

afterEach(() => rmSync(guardedDirectory, { recursive: true, force: true }));

function recordingIngress(): { port: IPeerIngressPort; seen: IPeerMessageIngress[] } {
  const seen: IPeerMessageIngress[] = [];
  return {
    seen,
    port: {
      receive: async (ingress) => {
        seen.push(ingress);
        return {
          ack: { id: ingress.message.id, sequence: ingress.message.sequence, state: 'pending' },
        };
      },
    },
  };
}

/**
 * Session A at the carrier alone, so a case can hand-build what A writes. The carrier confirms A as
 * the sender; everything else in the origin is A's to write and B's to ignore.
 */
async function carrierFor(
  sessionId: string,
): Promise<Awaited<ReturnType<typeof listenForPeerMessages>>> {
  return listenForPeerMessages({
    guardedDirectory,
    sessionId,
    onMessage: (message) => ({ id: message.id, sequence: message.sequence, state: 'refused' }),
  });
}

const alive =
  (...ids: string[]): (() => readonly IAddressablePeer[]) =>
  (): readonly IAddressablePeer[] =>
    ids.map((sessionId) => ({ sessionId, liveness: 'alive' }));

// A local peer is admitted by the POSIX owner and mode of its directory; Windows has neither.
describe.skipIf(process.platform === 'win32')('/peers send reaches the other session', () => {
  it('carries a message from one session to the other and returns the ack', async () => {
    const receiver = recordingIngress();
    const b = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'B',
      ingress: receiver.port,
      list: alive('A', 'B'),
    });
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: recordingIngress().port,
      list: alive('A', 'B'),
    });

    const ack = await a.send('B', 'hello from A');

    expect(ack.state).toBe('pending');
    expect(receiver.seen).toHaveLength(1);
    expect(receiver.seen[0]?.message.text).toBe('hello from A');
    await a.close();
    await b.close();
  });

  it('exchanges in BOTH directions, which is the issue definition of done', async () => {
    const atInbox = recordingIngress();
    const btInbox = recordingIngress();
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: atInbox.port,
      list: alive('A', 'B'),
    });
    const b = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'B',
      ingress: btInbox.port,
      list: alive('A', 'B'),
    });

    await a.send('B', 'A to B');
    await b.send('A', 'B to A');

    expect(btInbox.seen[0]?.message.text).toBe('A to B');
    expect(atInbox.seen[0]?.message.text).toBe('B to A');
    await a.close();
    await b.close();
  });

  it('carries the workspace relation THIS session verified into the peer-turn origin', async () => {
    const receiver = recordingIngress();
    const asked: string[] = [];
    const b = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'B',
      ingress: receiver.port,
      list: alive('A', 'B'),
      relate: async (sessionId) => {
        asked.push(sessionId);
        return 'same-repo';
      },
    });
    // The sender states a relation of its own. It is not the sender's to state.
    const a = await carrierFor('A');
    await a.send('B', {
      id: 'claimed-1',
      sequence: 1,
      origin: { sessionId: 'A', workspaceRelation: 'same-worktree' },
      text: 'hello',
      sentAt: 0,
    });
    await a.close();

    expect(receiver.seen[0]?.message.origin.workspaceRelation).toBe('same-repo');
    // Only the sender is judged, and the admission — what authority is decided on — carries none.
    expect(asked).toEqual(['A']);
    expect(receiver.seen[0]?.admission.origin).not.toHaveProperty('workspaceRelation');
    await b.close();
  });

  it('attributes the turn to a driver id DERIVED from the sender session id', async () => {
    const receiver = recordingIngress();
    const b = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'B',
      ingress: receiver.port,
      list: alive('A', 'B'),
    });
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: recordingIngress().port,
      list: alive('A', 'B'),
    });

    await a.send('B', 'attributed');

    // Not 'owner', and not anything the sender chose: a peer must not pick
    // the name a transcript's reader trusts.
    expect(receiver.seen[0]?.message.origin.driverId).toBe(peerDriverId('A'));
    expect(receiver.seen[0]?.admission.origin?.driverId).toBe(peerDriverId('A'));
    await a.close();
    await b.close();
  });

  it('ignores a driver id the PEER supplied, rather than attributing the turn to it', async () => {
    const receiver = recordingIngress();
    const b = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'B',
      ingress: receiver.port,
      list: alive('A', 'B'),
    });
    // Sent through the CARRIER directly, with a hand-built origin — because the send path never
    // populates `driverId`, so driving this through it would be a test that cannot fail on the
    // condition its name states.
    const a = await carrierFor('A');
    await a.send('B', {
      id: 'forged-1',
      sequence: 1,
      origin: { sessionId: 'A', driverId: 'owner' },
      text: 'pretending to be the operator',
      sentAt: 0,
    });
    await a.close();

    expect(receiver.seen[0]?.message.origin.driverId).not.toBe('owner');
    expect(receiver.seen[0]?.message.origin.driverId).toBe(peerDriverId('A'));
    await b.close();
  });

  it('refuses a message naming a session that did not send it, so no reply can follow it', async () => {
    const atB = recordingIngress();
    const atC = recordingIngress();
    const b = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'B',
      ingress: atB.port,
      list: alive('B', 'C'),
    });
    const c = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'C',
      ingress: atC.port,
      list: alive('B', 'C'),
    });

    const ack = await sendPeerMessage({
      guardedDirectory,
      targetSessionId: 'B',
      message: { id: 'C-1', sequence: 1, origin: { sessionId: 'C' }, text: 'hello', sentAt: 0 },
    });

    expect(ack.state).toBe('refused');
    expect(atB.seen).toHaveLength(0);
    // Nothing was admitted from C, so there is nothing B could answer there.
    const reply = await b.send('C', 'an answer', { inReplyTo: 'C-1' });
    expect(reply.state).toBe('refused');
    expect(atC.seen).toHaveLength(0);
    await b.close();
    await c.close();
  });

  it('refuses a target that is not announced, before opening a socket', async () => {
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: recordingIngress().port,
      list: alive('A'),
    });

    const ack = await a.send('ghost', 'anyone there');

    expect(ack.state).toBe('refused');
    expect(ack.reason).toContain('ghost');
    await a.close();
  });

  it('refuses a target discovery reports as dead', async () => {
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: recordingIngress().port,
      list: () => [{ sessionId: 'gone', liveness: 'dead' as const }],
    });

    const ack = await a.send('gone', 'hello');

    expect(ack.state).toBe('refused');
    expect(ack.reason).toContain('no longer running');
    await a.close();
  });

  it('refuses this session addressing itself', async () => {
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: recordingIngress().port,
      list: alive('A'),
    });

    const ack = await a.send('A', 'talking to myself');

    expect(ack.state).toBe('refused');
    expect(ack.reason).toContain('itself');
    await a.close();
  });

  it('reports failed, not refused, when the carrier cannot reach an announced target', async () => {
    // Announced but never listening: the receiver got no chance to have an opinion, so calling it
    // `refused` would name a decision nobody made.
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: recordingIngress().port,
      list: alive('A', 'absent'),
    });

    const ack = await a.send('absent', 'hello');

    expect(ack.state).toBe('failed');
    await a.close();
  });

  it('tells the operator when the settled promise REJECTS, rather than dropping it', async () => {
    // `PeerMessageIngress` attaches its own onRejected today, so this cannot happen through it. That
    // is the reason to cover it: this module does not own that promise, and an unhandled rejection
    // here would take out the one channel whose job is to say something went wrong.
    const reported: string[] = [];
    const b = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'B',
      report: (message) => reported.push(message),
      list: alive('A', 'B'),
      ingress: {
        receive: async (ingress) => ({
          ack: { id: ingress.message.id, sequence: ingress.message.sequence, state: 'pending' },
          settled: Promise.reject(new Error('the session tore down mid-turn')),
        }),
      },
    });
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: recordingIngress().port,
      list: alive('A', 'B'),
    });

    await a.send('B', 'will never settle cleanly');
    await new Promise((resolve) => setImmediate(resolve));

    expect(reported.join('\n')).toContain('tore down mid-turn');
    await a.close();
    await b.close();
  });

  it('survives a reporter that throws, because reporting must not become the failure', async () => {
    const b = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'B',
      report: () => {
        throw new Error('the terminal is gone');
      },
      list: alive('A', 'B'),
      ingress: {
        receive: async (ingress) => ({
          ack: { id: ingress.message.id, sequence: ingress.message.sequence, state: 'pending' },
          settled: Promise.reject(new Error('and the turn failed too')),
        }),
      },
    });
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: recordingIngress().port,
      list: alive('A', 'B'),
    });

    const ack = await a.send('B', 'both sides broken');
    await new Promise((resolve) => setImmediate(resolve));

    expect(ack.state).toBe('pending');
    await a.close();
    await b.close();
  });

  it('tells the operator when an accepted message settles as refused', async () => {
    const reported: string[] = [];
    const b = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'B',
      report: (message) => reported.push(message),
      list: alive('A', 'B'),
      ingress: {
        receive: async (ingress) => ({
          ack: { id: ingress.message.id, sequence: ingress.message.sequence, state: 'pending' },
          settled: Promise.resolve({
            id: ingress.message.id,
            sequence: ingress.message.sequence,
            state: 'refused' as const,
            reason: 'coalesced',
          }),
        }),
      },
    });
    const a = await startLocalPeerMessaging({
      guardedDirectory,
      sessionId: 'A',
      ingress: recordingIngress().port,
      list: alive('A', 'B'),
    });

    await a.send('B', 'will be coalesced');
    await new Promise((resolve) => setImmediate(resolve));

    expect(reported.join('\n')).toContain('coalesced');
    await a.close();
    await b.close();
  });
});
