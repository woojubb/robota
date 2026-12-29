import { describe, expect, it } from 'vitest';

import { Directory } from '../application/directory.js';
import { Ledger } from '../application/ledger.js';
import type { IResourceEvent } from '../contracts/index.js';
import { STORAGES } from './storages.js';
import { startHarness } from './helpers.js';
import { TEXT_ECHO } from './toy.js';

const today = { from: '2026-12-30', to: '2026-12-30' };
const yesterday = { from: '2026-12-29', to: '2026-12-29' };
const event: IResourceEvent = {
  id: 'f3384dfc-0751-411c-9d9d-80be862dfba9',
  at: '2026-12-29T23:59:58.000Z',
  service: 'render',
  action: 'publish',
  unit: 'image',
  outcome: 'accepted',
};
const clock = () => new Date('2026-12-30T00:00:02.000Z');

describe.each(STORAGES)('project resource measurements in %s', (_name, make) => {
  it('measures a late logical event once and never shares it across projects', async () => {
    const storage = make();
    const directory = new Directory(storage, clock);
    const one = await directory.createProject('one');
    const two = await directory.createProject('two');
    const ledger = new Ledger(storage, {
      clock,
      resources: { accepts: (_project, value) => value.service === 'render' },
    });
    expect(await ledger.recordResource(one.id, event)).toEqual({ recorded: true });
    expect(await ledger.recordResource(one.id, { ...event })).toEqual({ recorded: false });
    expect(await ledger.recordResource(one.id, { ...event, id: event.id.toUpperCase() })).toEqual({
      recorded: false,
    });
    await expect(
      ledger.recordResource(one.id, { ...event, outcome: 'failed' }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    expect((await ledger.resourceUsage(one.id, today)).rows).toEqual([]);
    expect((await ledger.resourceUsage(two.id, yesterday)).rows).toEqual([]);
    expect(await ledger.resourceUsage(one.id, yesterday)).toMatchObject({
      rows: [
        { source: 'application', outcome: 'accepted', unit: 'image', quantity: 1, observations: 1 },
      ],
      costMicroUsd: null,
      costIncomplete: true,
    });
    expect((await ledger.resourceUsage(one.id, { ...yesterday, service: 'other' })).rows).toEqual(
      [],
    );
    expect(await ledger.recordResource(two.id, event)).toEqual({ recorded: true });
    await directory.removeProject(one.id);
    await expect(ledger.resourceUsage(one.id, yesterday)).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('preserves an absent quantity and only adds known parts over pages sharing one timestamp', async () => {
    const storage = make();
    const directory = new Directory(storage, clock);
    const { id } = await directory.createProject('one');
    const ledger = new Ledger(storage, {
      clock,
      resources: {
        meters: {
          'sample@1': (usage) => [
            {
              service: 'compute',
              action: 'call',
              unit: 'call',
              quantity: usage.detail.calls ?? null,
              costMicroUsd: usage.detail.cost ?? null,
            },
          ],
        },
      },
    });
    const append = (start: number, end: number) =>
      storage.transaction(async (tx) => {
        for (let index = start; index < end; index++)
          await tx.appendEvent({
            projectId: id,
            runId: 'run-' + index,
            capability: 'sample@1',
            status: 'succeeded',
            at: event.at,
            type: 'run.finished',
            usage: {
              units: index,
              detail: index === 0 ? {} : { calls: 1, cost: 7 },
              status: 'reported',
            },
          });
      });
    await append(0, 1);
    expect((await ledger.resourceUsage(id, yesterday)).rows[0]).toMatchObject({
      quantity: null,
      costMicroUsd: null,
    });
    await append(1, 260);
    const report = await ledger.resourceUsage(id, yesterday);
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      quantity: 259,
      quantityIncomplete: true,
      costIncomplete: true,
      observations: 260,
    });
    expect(report).toMatchObject({ costMicroUsd: 1813, costIncomplete: true });
  });

  it('uses only the final event, including partial failure and the UTC finish day after cleanup', async () => {
    const storage = make();
    let now = new Date(event.at);
    const directory = new Directory(storage, () => now);
    const project = await directory.createProject('one');
    const ledger = new Ledger(storage, {
      clock: () => now,
      resources: {
        meters: {
          'encode@1': (usage) => [
            {
              service: 'video',
              action: 'encode',
              unit: 'frame',
              quantity: usage.units,
              costMicroUsd: usage.detail.cost ?? null,
            },
            { service: 'video', action: 'duration', unit: 'second', quantity: 2 },
          ],
        },
      },
    });
    const ref = { projectId: project.id, runId: 'run-encode-1' };
    const input = { ...ref, capability: 'encode@1', request: {}, requestDigest: 'abc' };
    await ledger.admit(input);
    await ledger.claim(ref, 'w', 60_000);
    now = clock();
    const partial = {
      status: 'failed',
      error: { code: 'failed', message: 'Failed' },
      usage: { status: 'reported', units: 3, detail: { cost: 0 } },
    } as const;
    await ledger.settle(ref, 'w', partial);
    await ledger.settle(ref, 'w', partial);
    await ledger.discard(project.id, ref.runId);
    await ledger.admit({ ...input, runId: 'cancel-before-dispatch' });
    await ledger.cancel(project.id, 'cancel-before-dispatch');
    expect((await ledger.resourceUsage(project.id, yesterday)).rows).toEqual([]);
    const report = await ledger.resourceUsage(project.id, today);
    expect(report.rows).toHaveLength(2);
    expect(report).toMatchObject({ costMicroUsd: 0, costIncomplete: false });
    expect(
      (await ledger.resourceUsage(project.id, { ...today, action: 'encode' })).rows,
    ).toMatchObject([
      {
        source: 'platform',
        outcome: 'failed',
        quantity: 3,
        unit: 'frame',
        observations: 1,
        costMicroUsd: 0,
      },
    ]);
  });
});

it('answers identical account and key reports and keeps the existing daily endpoint', async () => {
  const h = await startHarness({ clock });
  try {
    const p = await h.client.createProject('my project');
    const runner = h.client.withToken((await h.client.issueKey(p.id, 'test')).secret);
    await runner.runToCompletion('run-opaque-01', {
      capability: TEXT_ECHO,
      request: { text: 'hello' },
    });
    const view = await runner.resourceUsage(today);
    expect(view).toEqual(await h.client.projectResourceUsage(p.id, today));
    expect(view.rows).toMatchObject([{ service: 'capability', action: TEXT_ECHO, quantity: 5 }]);
    expect(JSON.stringify(view)).not.toContain('hello');
    expect((await runner.usage()).capabilities[TEXT_ECHO]).toEqual({ runs: 1, units: 5 });
    await expect(runner.projectResourceUsage(p.id, today)).rejects.toMatchObject({ status: 403 });
    await expect(runner.recordResource(event)).rejects.toMatchObject({ status: 403 });
    for (const bad of [
      { ...today, from: '2026-02-29' },
      { from: today.from, to: yesterday.to },
      { ...today, from: '2025-01-01' },
      { ...today, action: '*' },
    ])
      await expect(runner.resourceUsage(bad)).rejects.toMatchObject({ status: 400 });
  } finally {
    await h.close();
  }
});
