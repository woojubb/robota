import { afterEach, describe, expect, it, vi } from 'vitest';

import { OUTSIDE } from '../../__tests__/helpers/failing-interface.js';
import { openedTerminalWriter, streamsFor, writeForProgram } from '../for-program.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('what a program reads', () => {
  it('is written as it is, to the stream of its kind', () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(false);

    expect(writeForProgram('json-result', OUTSIDE)).toBe(true);
    expect(writeForProgram('launcher-log', OUTSIDE)).toBe(false);

    expect(stdout.mock.calls).toEqual([[OUTSIDE]]);
    expect(stderr.mock.calls).toEqual([[OUTSIDE]]);
  });

  it('lets the writer hear when it was handed on, or why it was not', async () => {
    const failure = new Error('The reader is gone.');
    vi.spyOn(process.stderr, 'write').mockImplementation(((_text: string, written: unknown) => {
      (written as (error: Error) => void)(failure);
      return true;
    }) as typeof process.stderr.write);

    const heard = await new Promise((resolve) => {
      writeForProgram('telemetry-record', '{}\n', resolve);
    });
    expect(heard).toBe(failure);
  });

  it('has a kind that the table names', () => {
    // @ts-expect-error -- a kind without a stream and a reason does not compile
    expect(() => writeForProgram('no-such-kind', '')).toThrow();
    // @ts-expect-error -- nor does a use without them
    expect(() => streamsFor('no-such-use')).toThrow();
    // @ts-expect-error -- nor does a terminal opened apart, for a use that needs the streams here
    const opened = (): unknown => openedTerminalWriter('protocol', 1);
    expect(opened).toBeTypeOf('function');
  });

  it('gets only the streams its use needs', () => {
    expect(streamsFor('typed-line')).toEqual({ stderr: process.stderr });
    expect(Object.values(streamsFor('flush'))).toEqual([process.stdout, process.stderr]);
    // @ts-expect-error -- a line typed at the terminal stands on stderr
    expect(streamsFor('typed-line').stdout).toBeUndefined();
  });
});
