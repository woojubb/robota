// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { isComposing, useTyped } from '../typing.js';
import { placeOf, zonesByRegion } from '../zones.js';

describe('the list of time zones', () => {
  it('has every zone the browser knows and those that are asked for, by region', () => {
    const regions = new Map(zonesByRegion('Asia/Seoul', 'Nowhere/Near_Here'));
    expect(regions.get('Asia')?.filter((zone) => zone === 'Asia/Seoul')).toHaveLength(1);
    expect(regions.get('Nowhere')).toEqual(['Nowhere/Near_Here']);
    // It belongs to no region.
    expect(regions.get('')).toContain('UTC');
    expect([...regions.values()].flat().length).toBeGreaterThan(300);
  });

  it('names the place and not the region', () => {
    expect(['Asia/Seoul', 'America/Argentina/Buenos_Aires', 'UTC'].map(placeOf)).toEqual([
      'Seoul',
      'Argentina, Buenos Aires',
      'UTC',
    ]);
  });
});

describe('what is typed', () => {
  afterEach(cleanup);

  it('confirms only with the words that are asked for, however they are written', () => {
    function Page() {
      const { confirmed, field } = useTyped('Caf\u00e9 Mina');
      return <input aria-label="typed" data-confirmed={confirmed} {...field} />;
    }
    render(<Page />);
    const input = screen.getByLabelText<HTMLInputElement>('typed');
    const confirmed = (value: string) => {
      fireEvent.change(input, { target: { value } });
      return input.dataset['confirmed'] === 'true';
    };
    expect(['', 'Caf', 'Cafe Mina'].map(confirmed)).toEqual([false, false, false]);
    expect(['Caf\u00e9 Mina', ' cafe\u0301 MINA '].map(confirmed)).toEqual([true, true]);
    expect([input.autocomplete, input.getAttribute('spellcheck')]).toEqual(['off', 'false']);
  });

  it('knows an Enter that belongs to the input method and not to the page', () => {
    const seen = vi.fn();
    render(<input aria-label="box" onKeyDown={(event) => seen(isComposing(event))} />);
    for (const key of [{ isComposing: true }, { keyCode: 229 }, { keyCode: 13 }])
      fireEvent.keyDown(screen.getByLabelText('box'), { key: 'Enter', ...key });
    expect(seen.mock.calls.flat()).toEqual([true, true, false]);
  });
});
