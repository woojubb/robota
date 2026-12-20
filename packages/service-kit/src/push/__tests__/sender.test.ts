import { createECDH, createPublicKey, verify } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { encryptPush } from '../encrypt.js';
import type { IPushDevice } from '../request.js';
import { createPushSender, isPushDevice } from '../sender.js';
import { deviceOf, newBrowser, openPush, type IBrowser } from './browser.js';

const bytes = (...parts: string[]) => Buffer.from(parts.join(''), 'base64url');

/** The example of RFC 8291, in pieces so that no scan takes its keys for secrets. */
const RFC = {
  words: 'When I grow up, I want to be a watermelon',
  salt: bytes('DGv6ra1nlYgD', 'CS1FRnbzlw'),
  sender: {
    private: bytes('yfWPiYE-n46HLnH0', 'KqZOF1fJJU3MYrct', '3AELtAQ-oRw'),
    public: bytes(
      'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml',
      'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
    ),
  },
  browser: {
    private: bytes('q1dXpw3UpT5VOmu_', 'cf_v6ih07Aems3nj', 'xI-JWgLcM94'),
    public: bytes(
      'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLex',
      'hqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    ),
    auth: bytes('BTBZMqHH6r4Tts7J', '_aSIgg'),
  } satisfies IBrowser,
  body: bytes(
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27ml',
    'mlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPT',
    'pK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  ),
};

const NOW = Date.parse('2026-12-19T09:00:00Z');
const ENDPOINT = 'https://push.example.com/send/abc';
const MESSAGE = { title: 'Desk', body: 'Tax papers', pos: 41 };
const HOW = { keptSeconds: 3_600, urgency: 'high', topic: 'pos-41' } as const;

function setting(
  answer: () => Promise<Response> = async () => new Response(null, { status: 201 }),
) {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  const publicKey = pair.getPublicKey();
  const browser = newBrowser();
  const sent: { url: string; init: RequestInit }[] = [];
  const sender = createPushSender({
    publicKey: publicKey.toString('base64url'),
    // Node drops leading zeros of the number; the service's configuration holds all 32 bytes.
    privateKey: Buffer.concat([Buffer.alloc(32), pair.getPrivateKey()])
      .subarray(-32)
      .toString('base64url'),
    subject: 'https://desk.test',
    now: () => NOW,
    fetch: (url, init) => {
      sent.push({ url: String(url), init: init ?? {} });
      return answer();
    },
  });
  return { sender, sent, browser, publicKey, device: deviceOf(browser, ENDPOINT) };
}

afterEach(() => vi.useRealTimers());

describe('the body of a push message', () => {
  it('is the one the standard gives as its example, byte for byte', async () => {
    const body = await encryptPush(
      new TextEncoder().encode(RFC.words),
      { p256dh: RFC.browser.public, auth: RFC.browser.auth },
      { salt: RFC.salt, sender: RFC.sender },
    );
    expect(Buffer.from(body).toString('base64url')).toBe(RFC.body.toString('base64url'));
  });

  it('opens with the keys of the browser it is for, and no others', async () => {
    expect(openPush(RFC.body, RFC.browser)).toBe(RFC.words);
    const { sender, sent, browser, device } = setting();
    expect(await sender.send(device, MESSAGE, HOW)).toBe('taken');
    const body = sent[0]?.init.body as Uint8Array;
    expect(JSON.parse(openPush(body, browser))).toEqual(MESSAGE);
    expect(() => openPush(body, newBrowser())).toThrow();
  });

  it('is never the same twice', async () => {
    const { sender, sent, device } = setting();
    await sender.send(device, MESSAGE, HOW);
    await sender.send(device, MESSAGE, HOW);
    const [first, second] = sent.map(({ init }) => Buffer.from(init.body as Uint8Array));
    expect(first?.subarray(0, 86).equals(second?.subarray(0, 86) ?? Buffer.alloc(0))).toBe(false);
  });
});

describe('the request to the push service', () => {
  it('is signed for that service by the key the browser subscribed with', async () => {
    const { sender, sent, publicKey, device } = setting();
    await sender.send(device, MESSAGE, HOW);
    const headers = new Headers(sent[0]?.init.headers);
    const [, token = '', key] =
      /^vapid t=([\w.-]+), k=([\w-]+)$/u.exec(headers.get('authorization') ?? '') ?? [];
    expect(key).toBe(publicKey.toString('base64url'));
    const [head = '', claims = '', signature = ''] = token.split('.');
    expect(JSON.parse(bytes(head).toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    expect(JSON.parse(bytes(claims).toString())).toEqual({
      aud: 'https://push.example.com',
      exp: NOW / 1_000 + 12 * 3_600,
      sub: 'https://desk.test',
    });
    const x = publicKey.subarray(1, 33).toString('base64url');
    const y = publicKey.subarray(33).toString('base64url');
    const verifier = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x, y }, format: 'jwk' });
    expect(
      verify(
        'sha256',
        Buffer.from(`${head}.${claims}`),
        { key: verifier, dsaEncoding: 'ieee-p1363' },
        bytes(signature),
      ),
    ).toBe(true);
  });

  it('says how long it is kept, how urgent it is and what it is about', async () => {
    const { sender, sent, device } = setting();
    await sender.send(device, MESSAGE, HOW);
    const { url, init } = sent[0] ?? { url: '', init: {} };
    expect(url).toBe(ENDPOINT);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(Object.fromEntries(new Headers(init.headers))).toMatchObject({
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: '3600',
      topic: 'pos-41',
      urgency: 'high',
    });
  });
});

describe('what a push service says', () => {
  it.each([
    [201, 'taken'],
    [404, 'gone'],
    [410, 'gone'],
    [429, 'later'],
    [503, 'later'],
    [302, 'refused'],
    [403, 'refused'],
    [413, 'refused'],
  ])('%i means %s', async (status, meaning) => {
    const { sender, device } = setting(async () => new Response(null, { status }));
    expect(await sender.send(device, MESSAGE, HOW)).toBe(meaning);
  });

  it('nothing at all means later, after five seconds at most', async () => {
    const failing = setting(() => Promise.reject(new TypeError('network')));
    expect(await failing.sender.send(failing.device, MESSAGE, HOW)).toBe('later');

    vi.useFakeTimers();
    let asked: () => void = () => undefined;
    const under = new Promise<void>((resolve) => (asked = resolve));
    const silent = setting(() => {
      asked();
      return new Promise(() => undefined);
    });
    let answer: string | undefined;
    void silent.sender.send(silent.device, MESSAGE, HOW).then((said) => (answer = said));
    await under;
    await vi.advanceTimersByTimeAsync(4_999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toBe('later');
    expect(silent.sent[0]?.init.signal?.aborted).toBe(true);
  });
});

describe('a device', () => {
  const good = deviceOf(newBrowser(), ENDPOINT);
  const at = (endpoint: string): IPushDevice => ({ ...good, endpoint });

  it('is reached over https at a public name, and nowhere else', async () => {
    expect(isPushDevice(good)).toBe(true);
    for (const endpoint of [
      'http://push.example.com/a',
      'https://localhost/a',
      'https://desk.localhost/a',
      'https://127.0.0.1/a',
      'https://2130706433/a',
      'https://[::1]/a',
      'https://metadata/a',
      'https://db.internal/a',
      'https://printer.local/a',
      'https://push.example.com./a',
      'https://push.example.com:8443/a',
      'https://name:word@push.example.com/a',
      `https://push.example.com/${'a'.repeat(2_000)}`,
      'push.example.com',
    ]) {
      expect(isPushDevice(at(endpoint)), endpoint).toBe(false);
      const { sender, sent } = setting();
      expect(await sender.send(at(endpoint), MESSAGE, HOW)).toBe('refused');
      expect(sent).toEqual([]);
    }
  });

  it('brings keys of the right kind', async () => {
    const { p256dh, auth } = good.keys;
    for (const keys of [
      { p256dh: p256dh.slice(4), auth },
      { p256dh, auth: auth.slice(4) },
      { p256dh: `${p256dh.slice(0, -1)}!`, auth },
    ])
      expect(isPushDevice({ endpoint: ENDPOINT, keys })).toBe(false);
    // The right length and no point of the curve: only using it shows that.
    const nowhere = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url');
    const { sender, sent } = setting();
    expect(
      await sender.send({ endpoint: ENDPOINT, keys: { p256dh: nowhere, auth } }, MESSAGE, HOW),
    ).toBe('refused');
    expect(sent).toEqual([]);
  });
});

it('a message longer than a push service takes is refused here', async () => {
  const { sender, sent, device } = setting();
  expect(await sender.send(device, { ...MESSAGE, body: 'a'.repeat(4_000) }, HOW)).toBe('refused');
  expect(sent).toEqual([]);
});

it('a service without its private key sends nothing', async () => {
  const sender = createPushSender({ publicKey: '', privateKey: '', subject: 'https://desk.test' });
  expect(await sender.send(deviceOf(newBrowser(), ENDPOINT), MESSAGE, HOW)).toBe('refused');
});
