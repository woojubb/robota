// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { renderOnDesk } from '../../dev/render';
import { words } from '../../messages/thread';
import { Announcer } from '../Announcer';
import type { IUnsent } from '../outbox';
import { item } from './person';

const read = () => screen.getAllByRole('status').map(({ textContent }) => textContent);
const unsent = (given: Partial<IUnsent>): IUnsent => ({
  id: 'u1',
  text: 'remind me',
  at: '2026-12-19T00:00:00Z',
  state: 'sending',
  ...given,
});

describe('what is read out', () => {
  afterEach(cleanup);

  it('says the same words again when they are said again', () => {
    const page = renderOnDesk(<Announcer />, { items: [item(1)] });
    page.update({ items: [item(1), item(2, { text: 'Done.' })] });
    const before = screen.getByText('Done.');
    page.update({ items: [item(1), item(2, { text: 'Done.' }), item(3, { text: 'Done.' })] });
    // Another element: the same one with the same text is no news to a screen reader.
    expect(screen.getByText('Done.')).not.toBe(before);
    expect(read().filter((text) => text === 'Done.')).toHaveLength(1);
  });

  it('says once that words were not sent, and which', () => {
    const { held } = words.en;
    const page = renderOnDesk(<Announcer />, { items: [], unsent: [unsent({})] });
    expect(read().join('')).toBe('');
    page.update({ unsent: [unsent({ state: 'held', why: 'full' })] });
    const before = screen.getByText(`${held.full}: remind me`);
    page.update({ unsent: [unsent({ state: 'held', why: 'full' })], messagesLeft: 3 });
    expect(screen.getByText(`${held.full}: remind me`)).toBe(before);
  });
});
