import { once } from 'node:events';
import { PassThrough } from 'node:stream';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { OUTSIDE, OUTSIDE_SHOWN } from '../../__tests__/helpers/failing-interface.js';
import { HeldTerminal, WITHOUT_AN_ANSWER } from '../../__tests__/helpers/held-terminal.js';
import {
  QuestionNotAnsweredError,
  askOnTerminal,
  writeErrorText,
  writeProcessWarning,
  writeText,
} from '../for-person.js';

const unanswered = 'Nothing was deleted.';

afterEach(() => {
  vi.unstubAllEnvs();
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
    [{ unanswered }, 'stdout', 'stderr'],
    [{ unanswered, plain: true }, 'stdout', 'stderr'],
    [{ unanswered, on: 'stderr' }, 'stderr', 'stdout'],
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

describe('a question nobody answers', () => {
  it.each(
    WITHOUT_AN_ANSWER.flatMap(([how, leave, options]) =>
      (['stdout', 'stderr'] as const).map((on) => [how, on, leave, options] as const),
    ),
  )('says so after %s, on a line below the question on %s', async (_how, on, leave, options) => {
    vi.stubEnv('TERM', 'xterm');
    const terminal = new HeldTerminal(options);
    const answer = askOnTerminal('Delete it? [y/N] ', { unanswered, on });
    await terminal.shows('Delete it? [y/N] ', answer);
    leave(terminal);

    await expect(answer).rejects.toThrow(new QuestionNotAnsweredError('Nothing was deleted.'));
    await expect(answer).rejects.toThrow(
      /^The question was not answered\. Nothing was deleted\.$/u,
    );
    expect(terminal.shown(on)).toBe('Delete it? [y/N] \n');
    expect(terminal.shown(on === 'stdout' ? 'stderr' : 'stdout')).toBe('');
    expect(terminal.followed()).toEqual([]);
  });

  it('is not answered by what was typed before Ctrl-C', async () => {
    vi.stubEnv('TERM', 'xterm');
    const terminal = new HeldTerminal({ tty: true });
    const answer = askOnTerminal('Delete it? [y/N] ', { unanswered });
    terminal.types('yes');
    terminal.types('\u0003');
    await expect(answer).rejects.toBeInstanceOf(QuestionNotAnsweredError);
  });

  it.each<[string, (input: PassThrough) => unknown]>([
    ['had ended', (input) => once(input.resume().end(), 'end')],
    ['was destroyed', (input) => input.destroy()],
  ])('says so at once when the input %s before it', async (_state, before) => {
    const terminal = new HeldTerminal();
    await before(terminal.input);
    await expect(askOnTerminal('Delete it? [y/N] ', { unanswered })).rejects.toBeInstanceOf(
      QuestionNotAnsweredError,
    );
    expect(terminal.shown('stdout')).toBe('Delete it? [y/N] \n');
    expect(terminal.followed()).toEqual([]);
  });

  it.each([
    ['where the line can be edited', { tty: true }],
    ['with the output in a pipe', {}],
  ])('is not answered by a line without Enter when the input ends, %s', async (_where, options) => {
    vi.stubEnv('TERM', 'xterm');
    const terminal = new HeldTerminal(options);
    const answer = askOnTerminal('Delete it? [y/N] ', { unanswered });
    terminal.types('yes');
    terminal.ends();
    await expect(answer).rejects.toBeInstanceOf(QuestionNotAnsweredError);
    expect(terminal.followed()).toEqual([]);
  });

  it.each([
    ['where the line can be edited', { tty: true }, 'Delete it? [y/N] yes\r\n'],
    ['with the output in a pipe', {}, 'Delete it? [y/N] '],
  ])('is answered when Enter comes together with the end, %s', async (_where, options, shown) => {
    vi.stubEnv('TERM', 'xterm');
    const terminal = new HeldTerminal(options);
    const answer = askOnTerminal('Delete it? [y/N] ', { unanswered });
    terminal.ends('yes\r');
    expect(await answer).toBe('yes');
    expect(terminal.shown('stdout')).toBe(shown);
    expect(terminal.followed()).toEqual([]);
    // What first fails on a stream after an answer is again for whoever deals with it in the rest of the run.
    expect(process.stdout.listenerCount('error')).toBe(0);
    expect(process.stderr.listenerCount('error')).toBe(0);
  });

  it.each(['while it stands', 'before it'])(
    'says why when the input cannot be read, which fails %s',
    async (when) => {
      const terminal = new HeldTerminal();
      const failure = new Error('read EIO');
      if (when === 'before it') {
        const failed = once(terminal.input, 'error');
        terminal.input.destroy(failure);
        await failed;
      }
      const answer = askOnTerminal('Delete it? [y/N] ', { unanswered });
      if (when === 'while it stands') terminal.input.destroy(failure);

      const reason: unknown = await answer.catch((error: unknown) => error);
      expect(reason).toBeInstanceOf(QuestionNotAnsweredError);
      expect(reason).toMatchObject({
        message: 'The answer could not be read (read EIO). Nothing was deleted.',
        cause: failure,
      });
      expect(terminal.followed()).toEqual([]);
    },
  );

  it.each(['stdout', 'stderr'] as const)(
    'is not waited for when the reader of the question on %s had gone, and that is no crash',
    async (on) => {
      const terminal = new HeldTerminal();
      terminal.losesReaders([on]);
      const answer = askOnTerminal('Delete it? [y/N] ', { unanswered, on });
      const ended = expect(answer).rejects.toThrow(
        /^The question was not answered\. Nothing was deleted\.$/u,
      );

      expect(await terminal.failsWrites()).toEqual({ [on]: 'EPIPE' });
      // Nobody can answer any more: this line only ends the wait where it still goes on.
      terminal.types('yes\n');
      await ended;
      expect(terminal.followed()).toEqual([]);

      // The stream is closed by now, which the next question finds before it waits.
      const next = askOnTerminal('And this? [y/N] ', { unanswered, on });
      terminal.types('yes\n');
      await expect(next).rejects.toBeInstanceOf(QuestionNotAnsweredError);
    },
  );

  it.each([
    ['stdout', 'stderr'],
    ['stderr', 'stdout'],
  ] as const)(
    'can still be answered on %s when only the reader of %s had gone, which is no crash then or later',
    async (on, other) => {
      const terminal = new HeldTerminal();
      terminal.losesReaders([other]);
      process[other].write('What the command says before it.\n');
      const answer = askOnTerminal('Delete it? [y/N] ', { unanswered, on });
      expect(await terminal.failsWrites()).toEqual({ [other]: 'EPIPE' });
      terminal.types('yes\n');
      expect(await answer).toBe('yes');

      // The stream of a process fails each write anew. The one of this test closes at the first, so the
      // later failures are told here; one that nobody listens for throws.
      const failsAgain = () => process[other].emit('error', new Error('write EPIPE'));
      expect(failsAgain).not.toThrow();
      const next = askOnTerminal('And this? [y/N] ', { unanswered, on });
      terminal.types('yes\n');
      expect(await next).toBe('yes');
      expect(failsAgain).not.toThrow();
      expect(process[on].listenerCount('error')).toBe(0);
    },
  );

  it.each(['stdout', 'stderr'] as const)(
    'is no crash on either stream when their readers went with the same Ctrl-C, asked on %s',
    async (on) => {
      const terminal = new HeldTerminal();
      const answer = askOnTerminal('Delete it? [y/N] ', { unanswered, on });
      terminal.interruptsThePipeline();
      await expect(answer).rejects.toBeInstanceOf(QuestionNotAnsweredError);
      writeText('What the command says after it.\n');
      writeErrorText('What the command says after it.\n');
      expect(await terminal.failsWrites()).toEqual({ stdout: 'EPIPE', stderr: 'EPIPE' });
    },
  );
});
