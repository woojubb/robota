import { describe, expect, it } from 'vitest';

import { clock } from '../times';

describe('the clock of the line of time', () => {
  it('has no zero before the hour, and keeps the hour after midnight', () => {
    const at = (time: string) => clock(`2026-12-19T${time}:00+09:00`, 'Asia/Seoul');
    expect([at('09:41'), at('19:00'), at('00:01')]).toEqual(['9:41', '19:00', '0:01']);
  });
});
