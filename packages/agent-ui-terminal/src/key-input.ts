/**
 * The only way this package listens for keys and pastes.
 *
 * Ink's own hooks attach a listener in a pass after the commit that shows its component, and detach it
 * in a pass after the commit that removes it. These are the same hooks with the gap closed inside the session app's
 * provider: keys wait from the commit that changes whether the listener is attached until Ink has
 * changed it. Outside it they are Ink's hooks unchanged.
 */
import { useInput, usePaste } from 'ink';

import { useInputWaitsForListeners } from './input-readiness-context.js';

export const useKeyInput: typeof useInput = (handler, options = {}) => {
  useInput(handler, options);
  useInputWaitsForListeners(options.isActive !== false);
};

export const usePasteInput: typeof usePaste = (handler, options = {}) => {
  usePaste(handler, options);
  useInputWaitsForListeners(options.isActive !== false);
};
