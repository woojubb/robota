import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';

import { Action, ProductMark, ProductTheme } from '../index.js';

afterEach(cleanup);

it('carries an explicit color mode and readable labels in the first static response', () => {
  const html = renderToStaticMarkup(
    <ProductTheme mode="dark">
      <Action label="Open" icon={<ProductMark />} href="/workspace" />
    </ProductTheme>,
  );
  expect(html).toContain('data-theme="dark"');
  expect(html).toContain('href="/workspace"');
  expect(html).toContain('Open');
});

it('leaves the accessible name and activation decision to the product', () => {
  const open = vi.fn();
  const view = (blocked: boolean) => (
    <ProductTheme>
      <Action label="Open" icon={<ProductMark />} onClick={open} isDisabled={blocked} />
    </ProductTheme>
  );
  const { rerender } = render(view(true));
  const control = screen.getByRole('button', { name: 'Open' });
  fireEvent.click(control);
  expect(open).not.toHaveBeenCalled();
  rerender(view(false));
  fireEvent.click(control);
  expect(open).toHaveBeenCalledTimes(1);
});
