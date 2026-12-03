import { expect, it } from 'vitest';

import { createConsentBroker } from '../connectors/consent.js';
import { createUnitActivity } from '../unit-activity.js';

it('does not consume an OAuth callback while the activity gate is sealed', async () => {
  const activity = createUnitActivity();
  const broker = createConsentBroker({ activity });
  const server = await broker.listenerFor('https://assistant.example').listen({
    expectedState: 'callback-state',
  });
  try {
    const frozen = activity.freezeIfIdle('switch', () => undefined);
    if (frozen.status !== 'frozen') throw new Error('expected frozen');
    const callback = new URLSearchParams({ state: 'callback-state', code: 'callback-code' });
    expect((await broker.land(callback)).status).toBe(503);
    expect(activity.release('switch', frozen.token)).toEqual({ status: 'released' });
    expect((await broker.land(callback)).status).toBe(200);
    expect(await server.wait()).toEqual({ code: 'callback-code' });
    expect((await broker.land(callback)).status).toBe(400);
  } finally {
    await server.close();
  }
});
