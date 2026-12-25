import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { OUTSIDE, OUTSIDE_SHOWN } from '../../__tests__/helpers/failing-interface.js';
import { askOnTerminal, writeErrorText, writeProcessWarning, writeText } from '../for-person.js';

afterEach(() => {
  vi.restoreAllMocks();
});

/** Everything written to `name`, and to the other stream when it is not `name`. */
function written(name: 'stdout' | 'stderr'): () => string {
  const write = vi.spyOn(process[name], 'write').mockReturnValue(true);
  return () => write.mock.calls.map(([text]) => String(text)).join('');
}

describe('what a person reads', () => {
  it('loses its control sequences on both streams', () => {
    const stdout = written('stdout');
    const stderr = written('stderr');

    writeText(`Workspace: ${OUTSIDE}\n`);
    writeErrorText(`Refused: ${OUTSIDE}`);

    expect(stdout()).toBe(`Workspace: ${OUTSIDE_SHOWN}\n`);
    expect(stderr()).toBe(`Refused: ${OUTSIDE_SHOWN}`);
  });

  it('loses them in a warning of the process', () => {
    const warning = vi.spyOn(process, 'emitWarning').mockImplementation(() => {});
    writeProcessWarning(`Not refreshed: ${OUTSIDE}`);
    expect(warning).toHaveBeenCalledExactlyOnceWith(`Not refreshed: ${OUTSIDE_SHOWN}`);
  });

  it.each([
    [undefined, 'stdout', 'stderr'],
    [{ plain: true }, 'stdout', 'stderr'],
    [{ on: 'stderr' }, 'stderr', 'stdout'],
  ] as const)('loses them in a question asked with %j, on %s only', async (options, on, other) => {
    const input = new PassThrough();
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
    const asked = written(on);
    const silent = written(other);

    const answer = askOnTerminal(`Delete ${OUTSIDE}? [y/N] `, options);
    input.write(' yes \n');

    expect(await answer).toBe(' yes ');
    expect(asked()).toContain(`Delete ${OUTSIDE_SHOWN}? [y/N] `);
    expect(silent()).toBe('');
    expect(input.listenerCount('data')).toBe(0);
  });
});
