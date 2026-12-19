import { createPublicKey, verify } from 'node:crypto';

import { beforeAll, describe, expect, it } from 'vitest';

import { buildPushRequest, createPushKeys, type IPushKeys } from '../request.js';
import { deviceOf, newBrowser, openPush } from './browser.js';

const NOW = Date.parse('2026-12-19T09:00:00Z');
const ENDPOINT = 'https://push.example.com/send/abc';
const SUBJECT = 'https://desk.test';
const HOW = { keptSeconds: 86_400, urgency: 'normal' } as const;

let keys: IPushKeys;
beforeAll(async () => {
  keys = await createPushKeys();
});

/** What the push service reads of the sender, once its signature by `publicKey` holds. */
function claimsOf(authorization: string | undefined, publicKey: string): Record<string, unknown> {
  const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/u.exec(authorization ?? '');
  const [head = '', claims = '', signature = '', key] = match?.slice(1) ?? [];
  expect(key).toBe(publicKey);
  const point = Buffer.from(publicKey, 'base64url');
  const [x, y] = [point.subarray(1, 33), point.subarray(33)].map((half) =>
    half.toString('base64url'),
  );
  const verifier = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' });
  const by = { key: verifier, dsaEncoding: 'ieee-p1363' } as const;
  const signed = Buffer.from(signature, 'base64url');
  expect(verify('sha256', Buffer.from(`${head}.${claims}`), by, signed)).toBe(true);
  return JSON.parse(Buffer.from(claims, 'base64url').toString()) as Record<string, unknown>;
}

describe('a key pair browsers subscribe with', () => {
  it('is a point and a number of the curve, drawn anew each time', async () => {
    const [publicKey, privateKey] = [keys.publicKey, keys.privateKey].map((key) =>
      Buffer.from(key, 'base64url'),
    );
    expect([publicKey?.length, publicKey?.[0], privateKey?.length]).toEqual([65, 4, 32]);
    expect((await createPushKeys()).publicKey).not.toBe(keys.publicKey);
  });
});

describe('a push message as a request', () => {
  it('carries whatever the sender says, for as long and as urgently as it wants', async () => {
    const browser = newBrowser();
    const message = { title: 'Feed', text: 'Two questions', tag: 'digest', url: './#feed' };
    const request = await buildPushRequest({
      device: deviceOf(browser, ENDPOINT),
      message,
      keys,
      subject: SUBJECT,
      ...HOW,
      now: NOW,
    });
    expect(JSON.parse(openPush(request.body, browser))).toEqual(message);
    const { authorization, ...headers } = request.headers;
    expect(headers).toEqual({
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '86400',
      urgency: 'normal',
    });
    expect(claimsOf(authorization, keys.publicKey)).toEqual({
      aud: 'https://push.example.com',
      exp: NOW / 1_000 + 12 * 3_600,
      sub: SUBJECT,
    });
  });

  it('is made for any address, which is for its sender to judge', async () => {
    const endpoint = `https://push.internal:8443/${'a'.repeat(2_000)}`;
    const device = deviceOf(newBrowser(), endpoint);
    const request = await buildPushRequest({ device, message: {}, keys, subject: SUBJECT, ...HOW });
    expect(request.url).toBe(endpoint);
    expect(claimsOf(request.headers['authorization'], keys.publicKey)['aud']).toBe(
      'https://push.internal:8443',
    );
  });

  it('is not made from what is no key, no address or too long, and the error repeats none of it', async () => {
    const device = deviceOf(newBrowser(), ENDPOINT);
    const good = { device, message: {}, keys, subject: SUBJECT, ...HOW };
    const nowhere = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url');
    for (const part of [
      { device: { ...device, endpoint: 'abc' } },
      { device: { ...device, keys: { ...device.keys, auth: 'abc' } } },
      { device: { ...device, keys: { ...device.keys, p256dh: nowhere } } },
      { keys: { ...keys, privateKey: 'abc' } },
      { message: { text: 'abc'.repeat(1_500) } },
    ]) {
      const error: unknown = await buildPushRequest({ ...good, ...part }).catch(
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain('abc');
      expect(JSON.stringify(error)).not.toContain('abc');
    }
  });
});
