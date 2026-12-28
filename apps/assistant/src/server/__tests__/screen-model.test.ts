import { expect, it, vi } from 'vitest';

import { capture } from '../../shared/__tests__/browser-capture';
import { askScreen } from '../screen-model';
import { stage } from './stage';

it('uses only the approved frame and question, then retires the temporary model work across restart', async () => {
  const s = stage();
  const instruction = 'Choose the blue button.';
  s.platform.state.script = () => [{ output: '{"text":"Choose the blue button.","x":0,"y":0}' }];
  const put = vi.spyOn(s.host.platform, 'putRun');
  const outcome = await askScreen(s.person.core, s.host, capture, instruction, async () => true);
  expect(outcome).toEqual({ status: 'advised', text: instruction, point: { x: 0, y: 0 } });
  expect(put).toHaveBeenCalledTimes(1);
  const [, body] = put.mock.calls[0];
  expect(body).toMatchObject({
    endUserId: s.host.endUser(),
    request: { input: instruction, visualInput: capture, maxModelCalls: 1 },
  });
  expect(body.request).not.toHaveProperty('history');
  expect(body.request).not.toHaveProperty('tools');
  const persisted = s.sql
    .all("SELECT name FROM sqlite_master WHERE type='table'")
    .map(({ name }) => s.sql.all('SELECT * FROM ' + String(name)));
  for (const value of [instruction, capture.jpeg])
    expect(JSON.stringify([persisted, s.world.logs])).not.toContain(value);
  s.restart();
  await s.until(s.world.now + 10000);
  expect(s.world.settled).toHaveLength(1);
  expect(s.sql.all('SELECT * FROM drops')).toEqual([]);
});

it('never shares after revocation, interruption or exhausted shared budget', async () => {
  const s = stage(),
    put = vi.spyOn(s.host.platform, 'putRun');
  s.world.dayUsed = true;
  expect(await askScreen(s.person.core, s.host, capture, 'Read', async () => true)).toEqual({
    status: 'limit',
  });
  s.world.dayUsed = false;
  const current = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  expect(await askScreen(s.person.core, s.host, capture, 'Read', current)).toEqual({
    status: 'stale',
  });
  expect(put).not.toHaveBeenCalled();
});

it.each([
  '{"text":"Visible","x":1,"y":0}',
  '{"text":"Visible","x":0,"y":0,"script":"run"}',
  'No click needed.',
])('never turns an unverified result into a click (%s)', async (output) => {
  const s = stage();
  s.platform.state.script = () => [{ output }];
  const advice = await askScreen(s.person.core, s.host, capture, 'Read', async () => true);
  expect(advice.status).toBe('advised');
  expect(advice).not.toHaveProperty('point');
});
