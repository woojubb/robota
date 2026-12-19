import { PlatformError } from '@robota-sdk/service-kit';
import { describe, expect, it } from 'vitest';

import { createPlatformRuns } from '../platform-runs';

function setting(answer: () => Response | Promise<Response>) {
  const calls: string[] = [];
  const runs = createPlatformRuns({
    baseUrl: 'https://platform.test',
    key: 'key',
    fetch: ((input: URL, init: RequestInit) => {
      const { authorization } = init.headers as Record<string, string>;
      calls.push(`${init.method} ${input.href} ${authorization}`);
      return Promise.resolve(answer());
    }) as typeof fetch,
  });
  return { runs, calls };
}

describe('taking runs off the platform', () => {
  it('deletes one run, or all runs of one person, and says what is left', async () => {
    const left = { deleted: 3, stopping: 1, more: true };
    const { runs, calls } = setting(() => Response.json(left));
    expect(await runs.deleteRun('run/1')).toEqual(left);
    expect(await runs.deleteRunsOf('end-user')).toEqual(left);
    expect(calls).toEqual([
      'DELETE https://platform.test/v1/runs/run%2F1 Bearer key',
      'DELETE https://platform.test/v1/end-users/end-user/runs Bearer key',
    ]);
  });

  it('takes a run that is not there for one that has stopped', async () => {
    const { runs, calls } = setting(() =>
      Response.json({ error: { code: 'not_found', message: 'no such run' } }, { status: 404 }),
    );
    await runs.cancelRun('run-1');
    expect(calls).toEqual(['POST https://platform.test/v1/runs/run-1/cancel Bearer key']);
  });

  it('never takes an unclear answer for a deletion', async () => {
    const said = [
      () => Response.json({}),
      () => new Response('<html>'),
      () => Response.json({ error: { code: 'not_found', message: 'no route' } }, { status: 404 }),
      () => {
        throw new TypeError('network down');
      },
    ];
    for (const answer of said)
      await expect(setting(answer).runs.deleteRunsOf('end-user')).rejects.toBeInstanceOf(
        PlatformError,
      );
  });
});
