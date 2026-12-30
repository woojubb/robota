import { describe, expect, it } from 'vitest';
import { createStandaloneHost, staticAssets } from '../index.js';
import { OPERATOR } from './helpers.js';
import { TEXT_ECHO, textEchoBinding } from './toy.js';

const request = (path: string) => new Request(`https://host.test${path}`);

describe('gateway composition', () => {
  it('serves the protocol alone by default', async () => {
    const host = createStandaloneHost({
      operatorTokens: [OPERATOR],
      capabilities: [textEchoBinding()],
    });
    for (const path of ['/', '/console', '/console/app.js', '/console/style.css']) {
      expect((await host.fetch(request(path))).status).toBe(404);
    }
    const reply = await host.fetch(request('/v1/capabilities'));
    expect(reply.status).toBe(200);
    expect((await reply.json()).capabilities[0].detail).toEqual({ example: { text: 'hello' } });
  });

  it('mounts a custom surface without letting public copy change the contract', async () => {
    const host = createStandaloneHost({
      basePath: '/tenant',
      operatorTokens: [OPERATOR],
      capabilities: [textEchoBinding()],
      assets: staticAssets({ '/': { type: 'text/plain', body: 'Alternate interface' } }),
      capabilityDetails: new Map([
        [TEXT_ECHO, { guide: 'Instructions', example: 'invalid' }],
        ['absent', { guide: 'Other instructions' }],
      ]),
    });
    expect((await host.fetch(request('/'))).status).toBe(404);
    const page = await host.fetch(request('/tenant/'));
    expect(await page.text()).toBe('Alternate interface');
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const reply = await host.fetch(request('/tenant/v1/capabilities'));
    expect((await reply.json()).capabilities).toEqual([
      {
        id: TEXT_ECHO,
        available: true,
        unit: 'character',
        detail: { guide: 'Instructions', example: { text: 'hello' } },
      },
    ]);
  });
});
