// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { Button, Dialog } from '..';
import { dialogGaps } from '../../dev/render';
import { keepFocus } from '../focus';

let end: () => void;
beforeEach(() => {
  dialogGaps();
  end = keepFocus();
});
afterEach(() => {
  end();
  cleanup();
});

const settle = () => act(async () => undefined);
async function press(name: string) {
  const button = screen.getByRole('button', { name });
  button.focus();
  fireEvent.click(button);
  await settle();
}
const Page = ({ children }: { children: ReactNode }) => (
  <main tabIndex={-1}>
    {children}
    <textarea id="say" aria-label="box" />
  </main>
);

function WithDialog({ removes = false }: { removes?: boolean }) {
  const [open, setOpen] = useState(false);
  const [there, setThere] = useState(true);
  return (
    <Page>
      <section data-place="" tabIndex={-1} aria-label="card">
        {there ? <Button onClick={() => setOpen(true)}>open</Button> : null}
      </section>
      {open ? (
        <Dialog title="title" onClose={() => setOpen(false)}>
          <Button
            onClick={() => {
              setOpen(false);
              if (removes) setTimeout(() => setThere(false));
            }}
          >
            close
          </Button>
        </Dialog>
      ) : null}
    </Page>
  );
}

describe('the place of the keyboard', () => {
  it('is given back when a dialog closes', async () => {
    render(<WithDialog />);
    await press('open');
    await press('close');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'open' }));
  });

  it('moves to the card when what had opened the dialog went away with it', async () => {
    render(<WithDialog removes />);
    await press('open');
    await press('close');
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    expect(document.activeElement).toBe(screen.getByLabelText('card'));
  });

  it('moves to the box when no card is left', async () => {
    function Vanishing() {
      const [there, setThere] = useState(true);
      return (
        <Page>
          {there ? (
            <article data-place="" tabIndex={-1}>
              <Button onClick={() => setThere(false)}>remove</Button>
            </article>
          ) : null}
        </Page>
      );
    }
    render(<Vanishing />);
    await press('remove');
    expect(document.activeElement).toBe(screen.getByLabelText('box'));
  });

  it('waits while a pressed button is only busy, and gives it back when it can be pressed again', async () => {
    const page = (busy: boolean) => (
      <Page>
        <Button disabled={busy}>try</Button>
      </Page>
    );
    const { rerender } = render(page(false));
    const button = screen.getByRole('button', { name: 'try' });
    button.focus();
    // A browser takes it from a button that became disabled; jsdom does not.
    button.blur();
    rerender(page(true));
    await settle();
    expect(document.activeElement).toBe(document.body);
    rerender(page(false));
    await settle();
    expect(document.activeElement).toBe(button);
  });

  it('is left alone when the person pressed on the ground', async () => {
    const page = (there: boolean) => <Page>{there ? <Button>gone soon</Button> : null}</Page>;
    const { rerender } = render(page(true));
    const button = screen.getByRole('button', { name: 'gone soon' });
    button.focus();
    fireEvent.pointerDown(document.body);
    button.blur();
    rerender(page(false));
    await settle();
    expect(document.activeElement).toBe(document.body);
  });
});
