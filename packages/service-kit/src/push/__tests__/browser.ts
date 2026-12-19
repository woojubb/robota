/**
 * What a browser does with a push message, written for the tests from the standards (RFC 8188, RFC 8291)
 * on Node's own ciphers. It shares no code with the sender and has to open the standard's example before
 * it is trusted to judge what the sender makes.
 */
import { createDecipheriv, createECDH, hkdfSync } from 'node:crypto';

import type { IPushDevice } from '../request.js';

export interface IBrowser {
  private: Buffer;
  public: Buffer;
  auth: Buffer;
}

const hkdf = (salt: Buffer, secret: Buffer, info: Buffer | string, length: number) =>
  Buffer.from(hkdfSync('sha256', secret, salt, Buffer.from(info), length));

/** The words of one message; throws when these keys cannot open it. */
export function openPush(bytes: Uint8Array, browser: IBrowser): string {
  const body = Buffer.from(bytes);
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  const keyLength = body.readUInt8(20);
  const senderKey = body.subarray(21, 21 + keyLength);
  const record = body.subarray(21 + keyLength);
  if (record.length > recordSize) throw new Error('more than one record');
  const agreement = createECDH('prime256v1');
  agreement.setPrivateKey(browser.private);
  const secret = hkdf(
    browser.auth,
    agreement.computeSecret(senderKey),
    Buffer.concat([Buffer.from('WebPush: info\0'), browser.public, senderKey]),
    32,
  );
  const decipher = createDecipheriv(
    'aes-128-gcm',
    hkdf(salt, secret, 'Content-Encoding: aes128gcm\0', 16),
    hkdf(salt, secret, 'Content-Encoding: nonce\0', 12),
  );
  decipher.setAuthTag(record.subarray(-16));
  const padded = Buffer.concat([decipher.update(record.subarray(0, -16)), decipher.final()]);
  // 0x02 closes the last record, and only zeros may follow it.
  const end = padded.lastIndexOf(2);
  if (end < 0 || padded.subarray(end + 1).some((byte) => byte !== 0)) throw new Error('not closed');
  return padded.subarray(0, end).toString('utf8');
}

export function newBrowser(): IBrowser {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  return {
    private: pair.getPrivateKey(),
    public: pair.getPublicKey(),
    auth: Buffer.from(crypto.getRandomValues(new Uint8Array(16))),
  };
}

export const deviceOf = (browser: IBrowser, endpoint: string): IPushDevice => ({
  endpoint,
  keys: { p256dh: browser.public.toString('base64url'), auth: browser.auth.toString('base64url') },
});
