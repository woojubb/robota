import { describe, expect, it, vi } from 'vitest';
import { ManagedProtocolError } from '../../interfaces/execution-capabilities';
import type { TManagedTurnOutcome } from '../../interfaces/managed-provider';
import { AuthenticationError, ProviderError } from '../../utils/errors';
import { createAbortError } from '../../utils/abort-classification';
import { ExecutionJournalError } from '../../utils/execution-journal-error';
import {
  readManagedTurnOutcome,
  settleManagedTurn,
  type IManagedTurnFacts,
} from '../execution-managed-settlement';

const completed: TManagedTurnOutcome = { kind: 'completed', reply: { id: 'reply', content: 'ok' } };
const rejected: TManagedTurnOutcome = {
  kind: 'rejected',
  messageId: 'native-1',
  failure: { status: 403, type: 'permission_error' },
};

/** A turn in which nothing went wrong and the provider returned `outcome`. */
const facts = (
  outcome: TManagedTurnOutcome | undefined,
  more: Partial<IManagedTurnFacts> = {},
): IManagedTurnFacts => ({
  provider: 'native',
  ran: { threw: false, outcome },
  frameSubmitted: false,
  journalEmpty: true,
  identityUsed: false,
  ...more,
});

const failedWith = (verdict: ReturnType<typeof settleManagedTurn>) =>
  verdict.kind === 'failed' ? verdict.error : verdict;

describe('readManagedTurnOutcome', () => {
  it('reads each outcome as fresh plain data', () => {
    const reply = { id: 'reply', content: 'ok' };
    const read = readManagedTurnOutcome({ kind: 'completed', reply });
    expect(read).toEqual(completed);
    expect(read).not.toBe(completed);
    expect((read as { reply: object }).reply).not.toBe(reply);
    expect(readManagedTurnOutcome({ kind: 'interrupted' })).toEqual({ kind: 'interrupted' });
    expect(readManagedTurnOutcome({ kind: 'interrupted', partial: undefined })).toEqual({
      kind: 'interrupted',
    });
    expect(readManagedTurnOutcome({ ...rejected })).toEqual(rejected);
    expect(
      readManagedTurnOutcome({ kind: 'rejected', messageId: 'native-1', failure: {} }),
    ).toEqual({ kind: 'rejected', messageId: 'native-1', failure: {} });
  });

  it('reads an object of another realm and a prototype-less one', () => {
    const bare = Object.assign(Object.create(null) as object, completed);
    expect(readManagedTurnOutcome(bare)).toEqual(completed);
  });

  it.each([
    [
      'a class instance',
      new (class Outcome {
        readonly kind = 'interrupted';
      })(),
    ],
    ['an array', []],
    ['null', null],
    ['an unknown kind', { kind: 'done' }],
    ['a completed outcome with a partial', { ...completed, partial: { id: 'a', content: 'b' } }],
    ['a reply with an extra field', { kind: 'completed', reply: { id: 'r', content: 'c', x: 1 } }],
    ['an empty reply identity', { kind: 'completed', reply: { id: '', content: 'c' } }],
    ['a status of 99', { ...rejected, failure: { status: 99 } }],
    ['a fractional status', { ...rejected, failure: { status: 400.5 } }],
    ['a type with spaces', { ...rejected, failure: { type: 'not a type' } }],
  ])('refuses %s', (_name, value) => {
    expect(readManagedTurnOutcome(value)).toBeUndefined();
  });

  it('refuses a non-enumerable field and a symbol field', () => {
    const hidden = Object.defineProperty({ kind: 'interrupted' }, 'partial', {
      value: { id: 'a', content: 'b' },
    });
    expect(readManagedTurnOutcome(hidden)).toBeUndefined();
    expect(readManagedTurnOutcome({ ...completed, [Symbol('x')]: 1 })).toBeUndefined();
  });

  it('refuses an accessor without calling it, at any depth', () => {
    const top = vi.fn(() => 'completed');
    const nested = vi.fn(() => 403);
    expect(
      readManagedTurnOutcome(
        Object.defineProperty({ reply: completed }, 'kind', { get: top, enumerable: true }),
      ),
    ).toBeUndefined();
    const failure = Object.defineProperty({}, 'status', { get: nested, enumerable: true });
    expect(readManagedTurnOutcome({ ...rejected, failure })).toBeUndefined();
    expect(top).not.toHaveBeenCalled();
    expect(nested).not.toHaveBeenCalled();
  });

  it('is not misled by a proxy whose traps throw', () => {
    const hostile = new Proxy(
      {},
      {
        getOwnPropertyDescriptor: () => {
          throw new Error('trap');
        },
        ownKeys: () => {
          throw new Error('trap');
        },
        getPrototypeOf: () => {
          throw new Error('trap');
        },
      },
    );
    expect(readManagedTurnOutcome(hostile)).toBeUndefined();
  });
});

describe('settleManagedTurn precedence', () => {
  const cancel = { reason: new Error('person cancelled') };
  const cut = createAbortError('cut');

  it('accepts the outcome the host saw nothing against', () => {
    expect(settleManagedTurn(facts(completed))).toEqual({
      kind: 'completed',
      reply: completed.reply,
    });
    expect(settleManagedTurn(facts({ kind: 'interrupted' }, { cancel }))).toEqual({
      kind: 'interrupted',
    });
  });

  it('puts a failed journal write before every other fact', () => {
    const persistence = new ExecutionJournalError(
      { kind: 'managed-failure' } as never,
      new Error('disk'),
    );
    const verdict = settleManagedTurn(
      facts(completed, {
        persistenceFailure: { error: persistence },
        hostFailure: { error: new Error('host') },
        closeFailure: { error: new Error('close') },
        cancel,
      }),
    );
    expect(failedWith(verdict)).toBe(persistence);
  });

  it('puts a latched host failure before a close failure and before the outcome', () => {
    const host = new Error('host');
    const verdict = settleManagedTurn(
      facts(completed, {
        hostFailure: { error: host },
        closeFailure: { error: new Error('close') },
      }),
    );
    expect(failedWith(verdict)).toBe(host);
  });

  it('puts a close failure before the outcome', () => {
    const close = new Error('close');
    expect(
      failedWith(settleManagedTurn(facts(completed, { closeFailure: { error: close } }))),
    ).toBe(close);
  });

  it.each([
    ['the caller reason itself', cancel.reason],
    ['an abort error', cut],
  ])('does not count %s, under the caller cancel, as a host failure', (_name, error) => {
    expect(
      settleManagedTurn(
        facts({ kind: 'interrupted' }, { cancel, hostFailure: { error }, closeFailure: { error } }),
      ),
    ).toEqual({ kind: 'interrupted' });
  });

  it('counts an abort error as a host failure when the caller did not cancel', () => {
    expect(failedWith(settleManagedTurn(facts(completed, { hostFailure: { error: cut } })))).toBe(
      cut,
    );
  });

  it('counts any other host failure under a cancel', () => {
    const other = new Error('journal refused');
    expect(
      failedWith(
        settleManagedTurn(
          facts({ kind: 'interrupted' }, { cancel, hostFailure: { error: other } }),
        ),
      ),
    ).toBe(other);
  });

  it('turns a thrown value into a typed failure by its data', () => {
    const thrown = Object.assign(new Error('forbidden'), { status: 403 });
    const error = failedWith(
      settleManagedTurn({ ...facts(undefined), ran: { threw: true, error: thrown } }),
    );
    expect(error).toBeInstanceOf(AuthenticationError);
  });

  it('keeps an abort and a taxonomy error the provider threw as they are', () => {
    const protocol = new ManagedProtocolError('native', 'a rule');
    for (const error of [cut, protocol])
      expect(
        failedWith(settleManagedTurn({ ...facts(undefined), ran: { threw: true, error } })),
      ).toBe(error);
  });

  it('refuses a value that is no outcome as a protocol violation', () => {
    expect(failedWith(settleManagedTurn(facts(undefined)))).toBeInstanceOf(ManagedProtocolError);
  });

  describe('interrupted', () => {
    it('only under the caller abort', () => {
      expect(failedWith(settleManagedTurn(facts({ kind: 'interrupted' })))).toBeInstanceOf(
        ManagedProtocolError,
      );
    });

    it('keeps a partial with text and drops a blank one', () => {
      const partial = { id: 'cut', content: 'half' };
      expect(settleManagedTurn(facts({ kind: 'interrupted', partial }, { cancel }))).toEqual({
        kind: 'interrupted',
        partial,
      });
      expect(
        settleManagedTurn(
          facts({ kind: 'interrupted', partial: { id: 'cut', content: ' ' } }, { cancel }),
        ),
      ).toEqual({ kind: 'interrupted' });
    });

    it('refuses a kept partial under an identity already used', () => {
      const verdict = settleManagedTurn(
        facts(
          { kind: 'interrupted', partial: { id: 'cut', content: 'half' } },
          { cancel, identityUsed: true },
        ),
      );
      expect(failedWith(verdict)).toMatchObject({ code: 'EXECUTION_RECOVERY_CONFLICT' });
    });

    it('does not need an active turn: the cancel is what ends it', () => {
      expect(
        settleManagedTurn(
          facts({ kind: 'interrupted' }, { cancel, inactive: { error: new Error('aborted') } }),
        ),
      ).toEqual({ kind: 'interrupted' });
    });

    it('is accepted after frames were submitted', () => {
      expect(
        settleManagedTurn(facts({ kind: 'interrupted' }, { cancel, frameSubmitted: true })),
      ).toEqual({ kind: 'interrupted' });
    });
  });

  describe('rejected', () => {
    it('becomes a typed failure and a host-owned sentence', () => {
      const verdict = settleManagedTurn(facts(rejected));
      expect(verdict).toMatchObject({
        kind: 'rejected',
        messageId: 'native-1',
        sentence: 'The model service rejected the request (HTTP 403).',
      });
      expect(verdict.kind === 'rejected' && verdict.error).toBeInstanceOf(AuthenticationError);
    });

    it('without a status the failure is a provider error that states none', () => {
      const verdict = settleManagedTurn(
        facts({ kind: 'rejected', messageId: 'native-1', failure: {} }),
      );
      expect(verdict.kind === 'rejected' && verdict.error).toBeInstanceOf(ProviderError);
      expect(verdict).toMatchObject({ sentence: 'The model service rejected the request.' });
    });

    it('only before any frame was submitted', () => {
      const error = failedWith(settleManagedTurn(facts(rejected, { frameSubmitted: true })));
      expect(error).toBeInstanceOf(ManagedProtocolError);
    });

    it.each([
      ['a journal that holds records', { journalEmpty: false }],
      ['an identity already used', { identityUsed: true }],
    ])('refused for %s', (_name, more) => {
      expect(failedWith(settleManagedTurn(facts(rejected, more)))).toMatchObject({
        code: 'EXECUTION_RECOVERY_REQUIRED',
      });
    });

    it('only while the turn is active', () => {
      const inactive = { error: new Error('no longer yours') };
      expect(failedWith(settleManagedTurn(facts(rejected, { inactive })))).toBe(inactive.error);
    });
  });

  describe('completed', () => {
    it('refuses a blank reply, an identity already used and an inactive turn', () => {
      expect(
        failedWith(
          settleManagedTurn(facts({ kind: 'completed', reply: { id: 'reply', content: ' \n' } })),
        ),
      ).toBeInstanceOf(ManagedProtocolError);
      expect(failedWith(settleManagedTurn(facts(completed, { identityUsed: true })))).toMatchObject(
        {
          code: 'EXECUTION_RECOVERY_CONFLICT',
        },
      );
      const inactive = { error: new Error('no longer yours') };
      expect(failedWith(settleManagedTurn(facts(completed, { inactive })))).toBe(inactive.error);
    });
  });
});
