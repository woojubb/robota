// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { ErrorBoundary } from '../error-boundary.js';
import { requireRootElement } from '../root-element.js';

describe('root-element admission', () => {
  it('refuses to start without #root rather than mounting somewhere invisible', () => {
    expect(() => requireRootElement({ getElementById: () => null })).toThrow('No #root element');
  });

  it('returns the #root element when present', () => {
    const root = document.createElement('div');
    expect(requireRootElement({ getElementById: (id) => (id === 'root' ? root : null) })).toBe(
      root,
    );
  });
});

describe('error boundary', () => {
  it('derives an error state from a thrown render error, so the failure is shown not blanked', () => {
    const error = new Error('render failed');
    expect(ErrorBoundary.getDerivedStateFromError(error)).toEqual({ error });
  });
});
