import { describe, expect, it, vi } from 'vitest';

import { createUnitActivity } from '../unit-activity.js';

const checkpoint = (): undefined => undefined;

describe('unit activity', () => {
  it('keeps admissions open when work that already yielded is still pending', async () => {
    const activity = createUnitActivity();
    const wait = Promise.withResolvers<void>();
    const running = (async () => {
      const leave = activity.enter();
      if (leave === undefined) throw new Error('Expected the first task to be admitted');
      try {
        await wait.promise;
      } finally {
        leave();
      }
    })();

    expect(activity.freezeIfIdle('switch', checkpoint)).toEqual({ status: 'busy' });
    const leave = activity.enter();
    if (leave === undefined) throw new Error('Expected admission after a busy reply');
    wait.resolve();
    await running;
    expect(activity.freezeIfIdle('switch', checkpoint)).toEqual({ status: 'busy' });
    leave();
    expect(activity.freezeIfIdle('switch', checkpoint).status).toBe('frozen');
  });

  it('lets a permit be released twice without affecting another admitted task', () => {
    const activity = createUnitActivity();
    const leaveFirst = activity.enter();
    const leaveSecond = activity.enter();
    if (leaveFirst === undefined || leaveSecond === undefined) {
      throw new Error('Expected both tasks to be admitted');
    }

    leaveFirst();
    leaveFirst();
    expect(activity.freezeIfIdle('switch', checkpoint)).toEqual({ status: 'busy' });
    leaveSecond();
    expect(activity.freezeIfIdle('switch', checkpoint).status).toBe('frozen');
  });

  it('blocks reentrant admissions during the checkpoint and replays the seal without saving twice', () => {
    const activity = createUnitActivity();
    let checkpoints = 0;
    expect(activity.isCheckpointing()).toBe(false);
    const frozen = activity.freezeIfIdle('switch', () => {
      checkpoints += 1;
      expect(activity.isCheckpointing()).toBe(true);
      expect(activity.enter()).toBeUndefined();
      expect(activity.freezeIfIdle('switch', checkpoint)).toEqual({ status: 'conflict' });
      expect(activity.cancel('switch')).toEqual({ status: 'conflict' });
    });

    expect(frozen).toMatchObject({ status: 'frozen', token: expect.any(String) });
    expect(activity.isCheckpointing()).toBe(false);
    expect(activity.enter()).toBeUndefined();
    expect(activity.freezeIfIdle('other', checkpoint)).toEqual({ status: 'conflict' });
    expect(
      activity.freezeIfIdle('switch', () => {
        checkpoints += 1;
      }),
    ).toEqual(frozen);
    expect(checkpoints).toBe(1);
  });

  it('reopens after a thrown checkpoint and allows the same operation to retry', () => {
    const activity = createUnitActivity();
    const failure = new Error('Checkpoint failed');
    expect(() =>
      activity.freezeIfIdle('switch', () => {
        throw failure;
      }),
    ).toThrow(failure);
    const leave = activity.enter();
    if (leave === undefined) throw new Error('Expected admission after a failed checkpoint');
    leave();
    expect(activity.freezeIfIdle('switch', checkpoint).status).toBe('frozen');
  });

  it('only releases the exact seal and keeps an earlier release replay from opening a newer seal', () => {
    const activity = createUnitActivity();
    const frozen = activity.freezeIfIdle('first', checkpoint);
    if (frozen.status !== 'frozen') throw new Error('Expected a seal');

    expect(activity.release('wrong', frozen.token)).toEqual({ status: 'conflict' });
    expect(activity.release('first', 'wrong')).toEqual({ status: 'conflict' });
    expect(activity.cancel('first')).toEqual({ status: 'conflict' });
    expect(activity.enter()).toBeUndefined();
    expect(activity.release('first', frozen.token)).toEqual({ status: 'released' });
    expect(activity.freezeIfIdle('first', checkpoint)).toEqual({ status: 'released' });

    const next = activity.freezeIfIdle('second', checkpoint);
    if (next.status !== 'frozen') throw new Error('Expected a fresh seal');
    expect(next.token).not.toBe(frozen.token);
    expect(activity.release('first', frozen.token)).toEqual({ status: 'released' });
    expect(activity.enter()).toBeUndefined();
    expect(activity.freezeIfIdle('second', checkpoint)).toEqual(next);
    expect(activity.release('second', next.token)).toEqual({ status: 'released' });
    expect(activity.enter()).toBeTypeOf('function');
  });

  it('records early cancellation while open and refuses a delayed freeze for that operation', () => {
    const activity = createUnitActivity();
    const leave = activity.enter();
    if (leave === undefined) throw new Error('Expected a task to be admitted');
    expect(activity.cancel('delayed')).toEqual({ status: 'released' });
    expect(activity.cancel('delayed')).toEqual({ status: 'released' });
    expect(activity.freezeIfIdle('delayed', checkpoint)).toEqual({ status: 'released' });
    expect(activity.release('delayed', 'unissued')).toEqual({ status: 'conflict' });
    expect(activity.freezeIfIdle('other', checkpoint)).toEqual({ status: 'busy' });
    leave();
    expect(activity.freezeIfIdle('other', checkpoint).status).toBe('frozen');
  });

  it('requires a synchronous checkpoint before issuing a new seal', () => {
    const activity = createUnitActivity();
    expect(() => Reflect.apply(activity.freezeIfIdle, activity, ['switch'])).toThrow(
      /requires a synchronous checkpoint/i,
    );
    expect(() =>
      Reflect.apply(activity.freezeIfIdle, activity, ['switch', () => false]),
    ).toThrow(/must finish synchronously/i);
    expect(activity.freezeIfIdle('switch', checkpoint).status).toBe('frozen');
  });

  it.each(['resolved promise', 'rejected thenable'] as const)(
    'keeps the unit sealed until a late %s settles without issuing a readiness receipt',
    async (completion) => {
      const activity = createUnitActivity();
      const pending = Promise.withResolvers<undefined>();
      let reads = 0;
      const acknowledgment =
        completion === 'resolved promise'
          ? pending.promise
          : {
              get then() {
                reads += 1;
                return reads === 1 ? pending.promise.then.bind(pending.promise) : undefined;
              },
            };
      expect(() =>
        Reflect.apply(activity.freezeIfIdle, activity, [
          'switch',
          () => {
            expect(activity.isCheckpointing()).toBe(true);
            return acknowledgment;
          },
        ]),
      ).toThrow(/must finish synchronously/i);

      expect(activity.isCheckpointing()).toBe(false);
      expect(activity.enter()).toBeUndefined();
      expect(activity.freezeIfIdle('switch', checkpoint)).toEqual({ status: 'busy' });
      expect(activity.freezeIfIdle('other', checkpoint)).toEqual({ status: 'busy' });
      expect(activity.release('switch', 'unissued')).toEqual({ status: 'conflict' });
      expect(activity.cancel('switch')).toEqual({ status: 'conflict' });

      if (completion === 'resolved promise') pending.resolve(undefined);
      else pending.reject(new Error('Late checkpoint failure'));
      await vi.waitFor(() => {
        const leave = activity.enter();
        expect(leave).toBeTypeOf('function');
        leave?.();
      });

      if (completion === 'rejected thenable') expect(reads).toBe(1);
      expect(activity.cancel('switch')).toEqual({ status: 'released' });
      expect(activity.freezeIfIdle('switch', checkpoint)).toEqual({ status: 'released' });
      expect(activity.release('switch', 'unissued')).toEqual({ status: 'conflict' });
      expect(activity.freezeIfIdle('other', checkpoint).status).toBe('frozen');
    },
  );
});
