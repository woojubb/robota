/** One scope closes what a run built: every disposer once, the last registered first, none skipped by a failure. */
import { describe, expect, it } from 'vitest';

import { createRunScope } from '../run-scope.js';

describe('the run scope', () => {
  it('runs the disposers in reverse registration order', async () => {
    const order: string[] = [];
    const scope = createRunScope();
    scope.add('first', () => void order.push('first'));
    scope.add('second', async () => void order.push('second'));
    scope.add('third', () => void order.push('third'));
    await scope.close();
    expect(order).toEqual(['third', 'second', 'first']);
  });

  it('runs each disposer once however often, or at once, it is closed', async () => {
    let runs = 0;
    const scope = createRunScope();
    scope.add('only', async () => void (runs += 1));
    await Promise.all([scope.close(), scope.close()]);
    await scope.close();
    expect(runs).toBe(1);
  });

  it('reports a failing disposer and still runs the ones registered before it', async () => {
    const order: string[] = [];
    const reports: string[] = [];
    const scope = createRunScope((message) => void reports.push(message));
    scope.add('early', () => void order.push('early'));
    scope.add('broken', () => {
      throw new Error('no handle');
    });
    scope.add('late', () => void order.push('late'));
    await expect(scope.close()).resolves.toBeUndefined();
    expect(order).toEqual(['late', 'early']);
    expect(reports).toEqual(['broken did not close cleanly: no handle']);
  });
});
