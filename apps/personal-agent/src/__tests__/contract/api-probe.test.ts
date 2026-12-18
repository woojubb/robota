import { describe, expect, it } from 'vitest';

import { describeReply, mergeShapes, scrub, shapeOf } from '../../testing/api-probe.js';

describe('the shape of an answer', () => {
  it('keeps key paths and value types and drops the values', () => {
    expect(shapeOf({ b: 'x', a: [1, 2], c: { d: null, e: true } })).toEqual({
      a: [expect.anything()],
      b: 'string',
      c: { d: 'null', e: 'boolean' },
    });
    expect(Object.keys(shapeOf({ b: 1, a: 2 }) as object)).toEqual(['a', 'b']);
  });

  it('merges the items of a list and marks what only some of them have', () => {
    expect(shapeOf([{ id: 'a', note: 'x' }, { id: 'b' }])).toEqual([
      { id: 'string', 'note?': 'string' },
    ]);
    expect(shapeOf([{ id: 'a' }, { id: 'b', note: 'x' }])).toEqual([
      { id: 'string', 'note?': 'string' },
    ]);
    expect(shapeOf([])).toEqual([]);
    expect(shapeOf([[], [1]])).toEqual([['number']]);
  });

  it('keeps the shape of a value that is null in some items instead of losing it', () => {
    expect(shapeOf([{ q: null }, { q: { id: 'a' } }])).toEqual([
      { q: { '|null': { id: 'string' } } },
    ]);
    expect(shapeOf([{ q: { id: 'a' } }, { q: null }])).toEqual([
      { q: { '|null': { id: 'string' } } },
    ]);
    expect(shapeOf([{ q: null }, { q: 'x' }])).toEqual([{ q: 'null|string' }]);
    expect(mergeShapes(mergeShapes('null', { a: 'string' }), { a: 'string', b: 'number' })).toEqual(
      {
        '|null': { a: 'string', 'b?': 'number' },
      },
    );
  });

  it('lists differing scalar types and gives up only when kinds differ', () => {
    expect(shapeOf([1, 'x'])).toEqual(['number|string']);
    expect(shapeOf([1, { a: 1 }])).toEqual(['mixed']);
  });

  it('answers with the status, the shape and the message of an error only', () => {
    expect(describeReply({ status: 200, body: { ok: true } })).toEqual({
      status: 200,
      shape: { ok: 'boolean' },
    });
    expect(describeReply({ status: 400, body: { error: 'No such thing' } })).toEqual({
      status: 400,
      shape: { error: 'string' },
      error: 'No such thing',
    });
    expect(describeReply({ status: 403, body: null })).toEqual({ status: 403, shape: 'null' });
  });
});

describe('the volatile parts of a message', () => {
  it('replaces ids, times, addresses and the names it is given, longest first', () => {
    const text =
      'at /private/var/x/state and /var/x/state: 7d1c6a52-0b0e-4a1a-9d0e-0a3a8f1c2b4d, 2026-01-02T03:04:05.678Z, http://127.0.0.1:4821/a, localhost:80, feed-abc';
    expect(
      scrub(text, { scrub: ['/var/x/state', '/private/var/x/state'], mask: ['feed-abc'] }),
    ).toBe('at <state> and <state>: <uuid>, <time>, http://<host>/a, <host>, <id>');
  });
});
