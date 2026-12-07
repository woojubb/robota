import { describe, expect, it } from 'vitest';

import { createSecretBox } from '../kernel/secret-box.js';

const key = (char: string) => btoa(char.repeat(32));

describe('secret box', () => {
  it('opens what it sealed, only for the same binding', async () => {
    const box = createSecretBox(`a:${key('a')}`);
    const sealed = await box.seal({ authorization: 'Bearer t' }, 'connection:p/svc');
    expect(sealed).not.toContain('Bearer');
    expect(await box.open(sealed, 'connection:p/svc')).toEqual({ authorization: 'Bearer t' });
    await expect(box.open(sealed, 'connection:p/other')).rejects.toThrow();
  });

  it('rotates: the last key seals, every key opens, a dropped key no longer opens', async () => {
    const old = await createSecretBox(`a:${key('a')}`).seal({ x: '1' }, 'b');
    const rotated = createSecretBox(`a:${key('a')}, b:${key('b')}`);
    expect(await rotated.open(old, 'b')).toEqual({ x: '1' });
    expect(await rotated.seal({ x: '2' }, 'b')).toMatch(/^b\./);
    await expect(createSecretBox(`b:${key('b')}`).open(old, 'b')).rejects.toThrow();
  });

  it('refuses a malformed keyring', () => {
    expect(() => createSecretBox('')).toThrow();
    expect(() => createSecretBox(key('a'))).toThrow();
    expect(() => createSecretBox(`a:${btoa('short')}`)).toThrow();
    expect(() => createSecretBox(`a:${key('a')},a:${key('b')}`)).toThrow();
    expect(() => createSecretBox('a:***')).toThrow();
  });
});
