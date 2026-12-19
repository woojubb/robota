import { describe, expect, it } from 'vitest';

import { HSTS, insecureResponse, withHsts } from '@robota-sdk/service-kit';

import { harness } from './helpers';

const request = (url: string, method = 'GET') => new Request(url, { method });

describe('https only', () => {
  it('sends a read over http to https with a permanent redirect', () => {
    for (const method of ['GET', 'HEAD']) {
      const answer = insecureResponse(request('http://desk.example.com/a/abc?embed=1', method));
      expect(answer?.status).toBe(301);
      expect(answer?.headers.get('location')).toBe('https://desk.example.com/a/abc?embed=1');
    }
    expect(
      insecureResponse(request('http://desk.example.com:8080/x'))?.headers.get('location'),
    ).toBe('https://desk.example.com/x');
  });

  it('refuses everything else over http', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const answer = insecureResponse(request('http://desk.example.com/api/session', method));
      expect(answer?.status, method).toBe(403);
      expect(answer?.headers.get('location')).toBeNull();
    }
  });

  it('leaves https and a local run alone', () => {
    expect(insecureResponse(request('https://desk.example.com/'))).toBeUndefined();
    expect(insecureResponse(request('http://localhost:8797/'))).toBeUndefined();
    expect(insecureResponse(request('http://127.0.0.1:8797/'))).toBeUndefined();
  });

  it('tells a browser to stay on https for a year, on every https answer', async () => {
    const answer = withHsts(
      new Response('page', { status: 404 }),
      new URL('https://desk.example.com/'),
    );
    expect(answer.headers.get('strict-transport-security')).toBe(HSTS);
    expect(HSTS).toBe('max-age=31536000');
    expect(answer.status).toBe(404);
    expect(await answer.text()).toBe('page');
    expect(
      withHsts(new Response('x'), new URL('http://localhost:8797/')).headers.get(
        'strict-transport-security',
      ),
    ).toBeNull();
  });

  it('takes no write that names an http origin', async () => {
    const h = harness();
    const post = (url: string, headers: Record<string, string>) =>
      h.api(
        new Request(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify({ email: 'a@x.com', locale: 'en' }),
        }),
      );
    expect(
      (await post('http://desk.example.com/api/session/code', { 'sec-fetch-site': 'same-origin' }))
        .status,
    ).toBe(403);
    expect(
      (
        await post('http://desk.example.com/api/session/code', {
          origin: 'http://desk.example.com',
        })
      ).status,
    ).toBe(403);
    expect(
      (await post('https://desk.test/api/session/code', { origin: 'https://desk.test' })).status,
    ).toBe(202);
  });
});
