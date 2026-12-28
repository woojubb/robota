import { expect, it, vi } from 'vitest';

import * as utilities from '../noninteractive.js';

vi.mock('ink', () => {
  throw new Error('Serving a session must not load the renderer');
});
vi.mock('react', () => {
  throw new Error('Serving a session must not load the UI runtime');
});

it('exposes only the terminal checks a noninteractive host needs', () => {
  expect(Object.keys(utilities).sort()).toEqual(['isUserReadRequest', 'sanitizeThemeProse']);
  expect(utilities.sanitizeThemeProse('  \u001b[31mred\u001b[0m\nline\t2  ')).toBe('red line 2');
  expect(utilities.isUserReadRequest(Object.freeze({ purpose: 'continue-fork' }))).toBe(false);
});
