import { expect, it } from 'vitest';

import { EXECUTORS, executorPool } from './executor-pool.js';

it('retries dispatch within the assigned executor pair without changing the executor protocol', async () => {
  const attempted: string[] = [];
  const dispatcher = executorPool('token', async (name, request) => {
    attempted.push(name);
    expect(await request.json()).toEqual({ projectId: 'project', runId: 'run' });
    return new Response(null, { status: attempted.length % 2 ? 503 : 202 });
  });
  const ref = { projectId: 'project', runId: 'run' };
  await dispatcher.dispatch(ref);
  expect(attempted.sort()).toEqual(['executor-0', 'executor-1']);
  await dispatcher.dispatch({ ...ref, reserved: true });
  expect(attempted.slice(2).sort()).toEqual(['executor-2', 'executor-3']);
  expect(attempted.sort()).toEqual(EXECUTORS);
});

it('never borrows shared executors when all reserved instances are busy', async () => {
  const attempted: string[] = [];
  const dispatcher = executorPool('token', async (name) => {
    attempted.push(name);
    return new Response(null, { status: 429 });
  });
  await expect(
    dispatcher.dispatch({ projectId: 'project', runId: 'run', reserved: true }),
  ).rejects.toThrow();
  expect(attempted.sort()).toEqual(['executor-2', 'executor-3']);
});
