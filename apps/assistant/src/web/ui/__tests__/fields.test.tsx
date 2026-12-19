// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TextArea, TextField } from '..';

describe('a field', () => {
  afterEach(cleanup);

  it('is named by its label alone, and described by its note', () => {
    render(<TextField label="Title" note="Up to 120 characters" />);
    const field = screen.getByRole('textbox', { name: 'Title' });
    const note = document.getElementById(field.getAttribute('aria-describedby') ?? '');
    expect(note?.textContent).toBe('Up to 120 characters');
    expect(note?.closest('label')).toBeNull();
  });

  it('says what is wrong in the place of the note', () => {
    render(<TextArea label="Words" note="As you like" wrong="Please write something" />);
    const field = screen.getByRole('textbox', { name: 'Words' });
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByRole('alert').id).toBe(field.getAttribute('aria-describedby'));
    expect(screen.queryByText('As you like')).toBeNull();
  });

  it('keeps the id it is given', () => {
    render(<TextField label="Title" id="mine" />);
    expect(screen.getByLabelText('Title').id).toBe('mine');
  });
});
