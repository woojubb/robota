/** For the tests of the screens: one of them on a desk, the calls it made, and changing what the desk holds. */
import { act, render } from '@testing-library/react';
import type { ReactNode } from 'react';

import type { TLocale } from '../../shared/contract';
import type { IDesk, IDeskActions } from '../app/desk';
import { OnDesk, sampleDesk } from './sample-desk';

export function renderOnDesk(
  screen: ReactNode,
  change: Partial<IDesk & IDeskActions> = {},
  answers: Parameters<typeof sampleDesk>[2] = {},
  locale: TLocale = 'en',
) {
  const { desk, calls } = sampleDesk(locale, change, answers);
  let now = desk;
  const page = render(<OnDesk desk={now}>{screen}</OnDesk>);
  return {
    desk,
    calls,
    made: (route: string) => calls.filter((call) => call.route === route),
    update(next: Partial<IDesk>) {
      now = { ...now, ...next };
      act(() => page.rerender(<OnDesk desk={now}>{screen}</OnDesk>));
    },
    unmount: page.unmount,
  };
}

/** What jsdom lacks of a dialog. */
export function dialogGaps(): void {
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function close() {
    this.open = false;
  };
}
