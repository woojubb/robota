// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { renderOnDesk } from '../../dev/render';
import { BrowserHandoff } from '../BrowserHandoff';

afterEach(cleanup);

it('offers only a person-clicked HTTPS navigation and never claims Desk has access', () => {
  const { calls } = renderOnDesk(<BrowserHandoff />);
  const field = screen.getByLabelText('Service sign-in address');
  fireEvent.change(field, { target: { value: 'http://service.example/login' } });
  fireEvent.click(screen.getByRole('button', { name: 'Prepare sign-in link' }));
  expect(screen.queryByRole('link', { name: 'Open service sign-in in a new tab' })).toBeNull();
  expect(screen.getByRole('alert').textContent).toContain('HTTPS address');
  fireEvent.change(field, { target: { value: 'https://service.example/login?client=desk' } });
  fireEvent.click(screen.getByRole('button', { name: 'Prepare sign-in link' }));
  const link = screen.getByRole<HTMLAnchorElement>('link', { name: 'Open service sign-in in a new tab' });
  expect(link.href).toBe('https://service.example/login?client=desk');
  expect(link.target).toBe('_blank');
  expect(link.rel).toContain('noreferrer');
  expect(screen.getByText(/Desk cannot read or act on the service/u)).toBeTruthy();
  expect(calls).toEqual([]);
});
