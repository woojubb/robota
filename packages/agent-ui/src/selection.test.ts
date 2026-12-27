import { describe, expect, it } from 'vitest';

import { createActionSelection } from './selection.js';

const options = [{ value: 'read' }, { value: 'write' }, { value: 'review' }];

describe('answer selection', () => {
  it('takes only offered defaults once, capped in option order', () => {
    const selection = createActionSelection({
      options: [...options, options[0]],
      default: { values: ['unknown', 'review', 'write', 'read', 'read'] },
      maxSelect: 2,
    });
    expect(selection.values).toEqual(['read', 'write']);
    expect(selection.has('review')).toBe(false);
    expect(selection.has('unknown')).toBe(false);
    expect(selection.canSubmit).toBe(true);
  });

  it('keeps each answer independent and ignores unknown or excess toggles', () => {
    const empty = createActionSelection({ options, minSelect: 2, maxSelect: 2 });
    const one = empty.toggle('review');
    const two = one.toggle('read');
    expect(empty.values).toEqual([]);
    expect(one.values).toEqual(['review']);
    expect(one.toggle('unknown')).toBe(one);
    expect(one.canSubmit).toBe(false);
    expect(two.values).toEqual(['read', 'review']);
    expect(two.canSubmit).toBe(true);
    expect(two.toggle('write')).toBe(two);
    expect(two.toggle('read').canSubmit).toBe(false);
  });

  it('permits an empty selection only when the minimum allows it', () => {
    expect(createActionSelection({ options, minSelect: 0 }).canSubmit).toBe(true);
    const required = createActionSelection({ options });
    expect(required.canSubmit).toBe(false);
    expect(required.toggle('read').toggle('write').values).toEqual(['read']);
  });
});
