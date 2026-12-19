// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Button, Dialog, TextField } from '..';
import { dialogGaps } from '../../dev/render';

describe('a dialog', () => {
  beforeEach(dialogGaps);
  afterEach(cleanup);

  it('begins where its content says, so that Enter never deletes by accident', () => {
    render(
      <Dialog title="Delete?" onClose={() => undefined}>
        <Button>Delete</Button>
        <Button data-first="">Keep</Button>
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByText('Keep'));
  });

  it('begins in the field one came for', () => {
    render(
      <Dialog title="New" onClose={() => undefined}>
        <Button>Kind</Button>
        <TextField label="Title" data-first="" />
      </Dialog>,
    );
    expect(document.activeElement).toBe(screen.getByLabelText('Title'));
  });
});
