import { afterEach, describe, expect, it, vi } from 'vitest';

import { call, onSignedOut } from '../api';

describe('call', () => {
  afterEach(() => {
    onSignedOut(undefined);
    vi.unstubAllGlobals();
  });

  it('tells the page once the server no longer knows the person, whichever request found out', async () => {
    let code = 'not_found';
    vi.stubGlobal('fetch', async () =>
      Response.json({ error: { code, message: '' } }, { status: 401 }),
    );
    const left = vi.fn();
    onSignedOut(left);
    await expect(call('GET', '/agents')).rejects.toThrow('not_found');
    expect(left).not.toHaveBeenCalled();
    code = 'signed_out';
    await expect(call('GET', '/agents')).rejects.toThrow('signed_out');
    expect(left).toHaveBeenCalledTimes(1);
  });
});
