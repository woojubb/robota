/**
 * The host's side of the maintenance protocol for tests: real Ed25519 keys, requests signed exactly as
 * the contract says (fixed positions, a domain prefix), and a client that talks to a unit's channel over
 * a real loopback socket. It is written from the contract rather than from the channel's own constants,
 * so the two cannot drift together unnoticed.
 */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { connect } from 'node:net';

import type { KeyObject } from 'node:crypto';
import type { Socket } from 'node:net';

const DOMAIN = 'robota.personal-agent.maintenance.v1\n';

export const GENERATION = '3f1c8a52-7b6e-4d29-9a41-0c5d2e7b9f10';

export interface IRequestFields {
  readonly action: 'quiesce' | 'resume' | 'stop';
  readonly accountId?: string;
  readonly generation?: string;
  readonly operationId?: string;
  readonly nonce?: string;
  readonly expiresAt?: number;
  readonly leaseMs?: number;
}

export interface IHostKey {
  readonly publicKey: KeyObject;
  /** What a unit is given: the base64 of the DER SubjectPublicKeyInfo. */
  readonly publicKeyBase64: string;
  /** The signed request as the JSON a client sends; `tamper` changes the sent object after signing. */
  request(
    fields: IRequestFields,
    options?: { domain?: string; tamper?: Record<string, unknown> },
  ): string;
}

export function hostKey(now: () => number, generation = GENERATION): IHostKey {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKey,
    publicKeyBase64: publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    request(fields, options = {}) {
      const complete = {
        version: 1,
        action: fields.action,
        accountId: fields.accountId ?? 'account-one',
        generation: fields.generation ?? generation,
        operationId: fields.operationId ?? randomUUID(),
        nonce: fields.nonce ?? randomUUID(),
        expiresAt: fields.expiresAt ?? now() + 60_000,
        leaseMs: fields.leaseMs ?? (fields.action === 'quiesce' ? 60_000 : 0),
      };
      const signed = JSON.stringify([
        complete.version,
        complete.action,
        complete.accountId,
        complete.generation,
        complete.operationId,
        complete.nonce,
        complete.expiresAt,
        complete.leaseMs,
      ]);
      const signature = sign(
        null,
        Buffer.from((options.domain ?? DOMAIN) + signed),
        privateKey,
      ).toString('base64url');
      return JSON.stringify({ ...complete, signature, ...options.tamper });
    },
  };
}

export interface IExchange {
  /** Everything the unit sent before the connection ended. */
  readonly text: string;
  /** The `status` of the answer, or `undefined` when there was none. */
  readonly status: string | undefined;
}

function statusOf(text: string): string | undefined {
  try {
    const value = JSON.parse(text) as { status?: unknown };
    return typeof value.status === 'string' ? value.status : undefined;
  } catch {
    return undefined;
  }
}

/** One request the way the host's helper sends it: written, then the sending side closed. */
export function ask(port: number, body: string | Buffer): Promise<IExchange> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port, allowHalfOpen: true });
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      text += chunk;
    });
    // A refusal that drops the connection ends it with a reset, which is an answer of none.
    socket.on('error', () => socket.destroy());
    socket.on('close', () => resolve({ text, status: statusOf(text) }));
    socket.on('connect', () => socket.end(body));
  });
}

/** A connection that has been opened and said nothing: the caller decides when to speak or hang up. */
export function open(port: number): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port, allowHalfOpen: true });
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      socket.on('error', () => socket.destroy());
      resolve(socket);
    });
  });
}

/** Resolves once the unit has ended or dropped the connection; the client keeps its own side open until told. */
export function ended(socket: Socket): Promise<void> {
  return new Promise((resolve) => {
    socket.once('end', () => resolve());
    socket.once('close', () => resolve());
  });
}

/**
 * Resolves with the status the unit answered on a connection it goes on holding; rejects when the
 * connection ends without a whole answer.
 */
export function answered(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      text += chunk;
      const status = statusOf(text);
      if (status !== undefined) resolve(status);
    });
    socket.once('close', () => reject(new Error(`The unit hung up after "${text}"`)));
  });
}
