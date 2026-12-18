import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createPersonalServingProvider, createProviderForProbe } from '../settings/provider.js';

it('keeps probe authorization separate from persisted managed chat and requires a launcher profile', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'personal-model-operations-'));
  const seen: Array<string | undefined> = [];
  const server = createServer((req, res) => {
    seen.push(req.headers['idempotency-key'] as string | undefined);
    req.resume();
    res.writeHead(503, { 'content-type': 'application/json', 'retry-after-ms': '1' });
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('Expected a TCP address');
  const profile = {
    type: 'openai',
    model: 'fixture',
    apiKeyEnv: 'FIXTURE_KEY',
    baseURL: 'http://127.0.0.1:' + addr.port + '/v1',
  };
  const launch = {
    PERSONAL_AGENT_PROVIDER: 'openai',
    PERSONAL_AGENT_MODEL: 'fixture',
    PERSONAL_AGENT_API_KEY_ENV: 'FIXTURE_KEY',
    PERSONAL_AGENT_BASE_URL: profile.baseURL,
    ROBOTA_MODEL_OPERATIONS: 'relay-v1',
    FIXTURE_KEY: randomUUID(),
  };
  const message = {
    role: 'user' as const,
    id: randomUUID(),
    timestamp: new Date(),
    state: 'complete' as const,
    content: 'synthetic',
  };
  let serving: Awaited<ReturnType<typeof createPersonalServingProvider>> | undefined;
  try {
    await expect(
      createPersonalServingProvider(profile, { ROBOTA_MODEL_OPERATIONS: 'relay-v1' }, dir, launch),
    ).rejects.toThrow('launcher');
    const probe = await createProviderForProbe(profile, launch);
    await expect(probe.chat([message], { model: 'fixture' })).rejects.toThrow();
    expect(seen).toEqual([undefined]);
    expect(readdirSync(dir)).toEqual([]);
    serving = await createPersonalServingProvider(profile, launch, dir);
    await expect(serving.provider.chat([message], { model: 'fixture' })).rejects.toThrow();
    if (process.platform === 'win32') {
      expect(seen).toEqual([undefined]);
      expect(readdirSync(dir)).toEqual([]);
      return;
    }
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatch(/^[a-f0-9-]{36}$/);
    expect(readdirSync(dir)).toContain('model-operations');
    await expect(serving.provider.chat([message], { model: 'fixture' })).rejects.toThrow();
    expect(seen).toHaveLength(2);
  } finally {
    serving?.close?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  }
});
