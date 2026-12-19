/** The person changes their mind: an answer is stopped, or words are taken back. */
import { PlatformApiError } from '@robota-sdk/agent-platform/client';
import { describe, expect, it } from 'vitest';

import { entry, recall, talk } from './talk';

const MINUTE = 60_000;

describe('stopping', () => {
  const stop = (t: ReturnType<typeof talk>) => t.s.request(`POST /turns/${t.turn()?.id}/stop`);

  it('ends the run and the turn, and what came meanwhile is answered', async () => {
    const t = talk();
    t.s.platform.state.script = ({ input }) =>
      input === 'One' ? [{ pause: true }] : [{ output: 'To two.' }];
    await t.say('One');
    await t.say('Two');
    await stop(t);
    await t.s.calm();
    await t.later(MINUTE);
    expect(await t.lines()).toEqual(['person: One', 'person: Two', 'assistant: To two.']);
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.s.world.settled).toHaveLength(2);
  });

  /** Holds the first such call back until the test lets it go on. */
  function slow(t: ReturnType<typeof talk>, method: string) {
    const { fetch } = t.s;
    let go = (): void => undefined;
    const open = new Promise<void>((resolve) => (go = resolve));
    let held = (): void => undefined;
    const reached = new Promise<void>((resolve) => (held = resolve));
    t.s.fetch = async (input, init) => {
      if (init?.method !== method) return fetch(input, init);
      t.s.fetch = fetch;
      held();
      await open;
      return fetch(input, init);
    };
    return { reached, go: () => go() };
  }

  it('while the run is on its way still takes it off the platform', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }];
    const { reached, go } = slow(t, 'PUT');
    await t.post('Hello');
    await reached;
    await stop(t);
    await expect.poll(() => t.rows('drops')).toEqual([]);
    go();
    await t.s.calm();
    await t.later(MINUTE);
    expect(t.s.platform.state.putCalls).toBe(1);
    expect(new Set(t.seen.bodies).size).toBe(1);
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.rows('drops')).toEqual([]);
    expect(await t.lines()).toEqual(['person: Hello']);
  });

  it('leaves a different run under the same id alone when stopped before submission returns', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }];
    const { platform } = t.s.host;
    const putRun = platform.putRun.bind(platform);
    let pending: { id: string; body: Parameters<typeof putRun>[1] } | undefined;
    platform.putRun = (id, body) => {
      pending ??= { id, body };
      return putRun(id, body);
    };
    const { reached, go } = slow(t, 'PUT');
    await t.post('Hello');
    await reached;
    if (!pending) throw new Error('The pending run was not captured');
    const { id, body } = pending;
    await putRun(id, {
      ...body,
      request: { ...(body.request as Record<string, unknown>), input: 'Another request' },
    });
    await stop(t);
    go();
    await t.s.calm();
    await t.later(MINUTE);
    expect(t.s.platform.runs.has(id)).toBe(true);
    expect(t.s.world.settled).toContainEqual({ run: id, units: 0, searches: 0 });
    expect(t.rows('drops')).toEqual([]);
    expect(t.rows('turns')).toMatchObject([{ state: 'stopped' }]);
    expect(await t.lines()).toEqual(['person: Hello']);
  });

  it('cleans an owned run even when the first submission receipt reports a conflict', async () => {
    const t = talk();
    const { platform } = t.s.host;
    const putRun = platform.putRun.bind(platform);
    let go = (): void => undefined;
    const released = new Promise<void>((resolve) => (go = resolve));
    let reached = (): void => undefined;
    const arrived = new Promise<void>((resolve) => (reached = resolve));
    platform.putRun = async (id, body) => {
      await putRun(id, body);
      reached();
      await released;
      throw new PlatformApiError('run_conflict', 409, '');
    };
    await t.post('Hello');
    await arrived;
    await stop(t);
    go();
    await t.s.calm();
    await t.later(MINUTE);
    expect(t.s.platform.state.putCalls).toBe(1);
    expect(t.rows('turns')).toMatchObject([{ state: 'stopped' }]);
    expect(t.s.platform.runs.size).toBe(0);
    expect(t.s.world.settled).toContainEqual({
      run: t.rows('turns')[0]?.['run'],
      units: 100,
      searches: 0,
    });
  });

  it('while the answer is on its way leaves the words without it', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ pause: true }, { output: 'Too late.' }];
    const { reached, go } = slow(t, 'GET');
    await t.post('Hello');
    await reached;
    t.s.platform.resume(t.run().id);
    await stop(t);
    go();
    await t.s.calm();
    expect(await t.lines()).toEqual(['person: Hello']);
  });

  it('stays stopped when the question about the run is refused or lost only then', async () => {
    for (const method of ['GET', 'POST'])
      for (const code of ['not_found', 'internal']) {
        const t = talk();
        t.s.platform.state.script = () =>
          method === 'GET' ? [{ pause: true }] : [{ calls: [recall] }, { output: 'Too late.' }];
        const { fetch } = t.s;
        let refuse = (): void => undefined;
        const held = new Promise<void>((resolve) => {
          t.s.fetch = async (input, init) => {
            if (init?.method !== method) return fetch(input, init);
            t.s.fetch = fetch;
            resolve();
            await new Promise<void>((go) => (refuse = go));
            return Response.json({ error: { code, message: '' } }, { status: 404 });
          };
        });
        await t.post('Hello');
        await held;
        await stop(t);
        refuse();
        await t.s.calm();
        await t.later(MINUTE);
        const where = `${method} ${code}`;
        expect(
          t.rows('turns').map(({ state }) => state),
          where,
        ).toEqual(['stopped']);
        expect(await t.lines(), where).toEqual(['person: Hello']);
        expect(t.turn(), where).toBeUndefined();
      }
  });

  it('shows what was saved before', async () => {
    const t = talk({ locale: 'en' });
    t.s.platform.state.script = () => [{ calls: [entry('tax')] }, { pause: true }];
    await t.say('Tax tomorrow');
    await stop(t);
    await t.s.calm();
    expect((await t.items()).at(-1)).toMatchObject({
      text: 'Stopped. What was saved before that is below.',
      cards: [{ kind: 'entry' }],
    });
  });

  it('does nothing once the answer is there, and knows no turn of others', async () => {
    const t = talk();
    await t.say('Hello');
    const turn = (await t.items()).at(-1)?.turn;
    expect((await t.s.request(`POST /turns/${turn}/stop`)).status).toBe(200);
    expect(await t.lines()).toEqual(['person: Hello', 'assistant: Hello.']);
    expect((await t.s.request('POST /turns/other/stop')).status).toBe(404);
  });
});

describe('taking words back', () => {
  it('removes what was said and answered, but not while it is answered', async () => {
    const t = talk();
    await t.say('A secret');
    const turn = (await t.items()).at(-1)?.turn;
    expect((await t.s.request(`DELETE /turns/${turn}/words`)).status).toBe(200);
    expect((await t.items()).map(({ who, text }) => [who, text])).toEqual([
      ['gone', ''],
      ['gone', ''],
    ]);
    t.s.platform.state.script = () => [{ pause: true }];
    await t.say('Another');
    expect((await t.s.request(`DELETE /turns/${t.turn()?.id}/words`)).status).toBe(409);
  });

  it('ends a failure that was shown', async () => {
    const t = talk();
    t.s.platform.state.script = () => [{ fail: 'failed' }];
    await t.say('Hello');
    await t.s.request(`DELETE /turns/${t.turn()?.id}/words`);
    expect(t.turn()).toBeUndefined();
  });
});
