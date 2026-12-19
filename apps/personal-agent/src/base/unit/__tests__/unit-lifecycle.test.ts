import { describe, expect, it } from 'vitest';

import { createUnitLifecycle } from '../lifecycle.js';

/** A lifecycle whose start waits until the test lets it finish, recording what the stop is given. */
function held() {
  let finish!: (value: string) => void;
  let fail!: (error: Error) => void;
  const stopped: (string | undefined)[] = [];
  const lifecycle = createUnitLifecycle({
    start: (name: string) =>
      new Promise<string>((resolve, reject) => {
        finish = (value) => resolve(`${name}:${value}`);
        fail = reject;
      }),
    stop: async (started) => {
      stopped.push(started);
    },
  });
  return {
    lifecycle,
    stopped,
    finish: (value: string) => finish(value),
    fail: (e: Error) => fail(e),
  };
}

describe('the lifecycle of a unit', () => {
  it('hands over what the start made only once the start has finished', async () => {
    const { lifecycle, finish } = held();
    expect(lifecycle.phase).toBe('idle');
    const starting = lifecycle.start('agent');
    expect(lifecycle.phase).toBe('starting');
    expect(lifecycle.started).toBeUndefined();
    finish('made');
    await starting;
    expect(lifecycle.phase).toBe('running');
    expect(lifecycle.started).toBe('agent:made');
  });

  it('starts once', async () => {
    const { lifecycle, finish } = held();
    const first = lifecycle.start('agent');
    await expect(lifecycle.start('again')).rejects.toThrow('already been started');
    finish('made');
    await first;
    await expect(lifecycle.start('again')).rejects.toThrow('already been started');
    expect(lifecycle.started).toBe('agent:made');
  });

  it('is not started after a start that fails, and can be started again', async () => {
    const { lifecycle, fail, finish } = held();
    const first = lifecycle.start('agent');
    fail(new Error('busy'));
    await expect(first).rejects.toThrow('busy');
    expect(lifecycle.phase).toBe('idle');
    const second = lifecycle.start('agent');
    finish('made');
    await second;
    expect(lifecycle.phase).toBe('running');
  });

  it('lets a stop wait for a start in progress, so what the start made is stopped too', async () => {
    const { lifecycle, stopped, finish } = held();
    const starting = lifecycle.start('agent');
    const stopping = lifecycle.stop();
    expect(lifecycle.phase).toBe('stopping');
    await Promise.resolve();
    expect(stopped).toEqual([]);
    finish('made');
    await starting;
    await stopping;
    expect(lifecycle.phase).toBe('stopping');
    expect(stopped).toEqual(['agent:made']);
  });

  it('runs the stop at once, and each time it is asked, when no start is in progress', async () => {
    const { lifecycle, stopped } = held();
    void lifecycle.stop();
    // Nothing was started: the stop began in the turn it was asked, with nothing to stop.
    expect(stopped).toEqual([undefined]);
    await expect(lifecycle.start('late')).rejects.toThrow('already been started');

    const running = held();
    const starting = running.lifecycle.start('agent');
    running.finish('made');
    await starting;
    void running.lifecycle.stop();
    void running.lifecycle.stop();
    expect(running.stopped).toEqual(['agent:made', 'agent:made']);
  });
});
