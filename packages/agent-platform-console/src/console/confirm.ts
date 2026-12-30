/** A button whose action cannot be taken back, so it takes two separate clicks. */
import { el } from './dom.js';
import { say } from './state.js';

/** A click that follows the last one sooner belongs to it: a double click, a burst, a key held down. */
const SEPARATE_CLICK_MS = 600;

/**
 * Asks once more in place of a dialog, which would stop the page for everyone driving it. The first
 * click says the `consequence` in the status line and moves nothing under the pointer: the button is
 * always as wide as the longer of its labels. It rests while its action is done.
 */
export function confirmButton(options: {
  label: string;
  confirmLabel: string;
  consequence: string;
  action: () => Promise<void>;
  class?: string;
}): HTMLButtonElement {
  const { label, confirmLabel } = options;
  const button = el('button', { type: 'button', class: options.class ?? 'danger small' });
  let armed = false;
  let clickedAt = -Infinity;
  const arm = (to: boolean) => {
    armed = to;
    button.textContent = armed ? confirmLabel : label;
    button.dataset.other = armed ? label : confirmLabel;
  };
  arm(false);
  button.onclick = () => {
    const now = performance.now();
    const separate = now - clickedAt > SEPARATE_CLICK_MS;
    clickedAt = now;
    if (!armed) {
      arm(true);
      say(`${options.consequence} Click once more to do it.`);
    } else if (separate) {
      arm(false);
      button.disabled = true;
      void options.action().finally(() => (button.disabled = false));
    }
  };
  button.onblur = () => arm(false);
  return button;
}
