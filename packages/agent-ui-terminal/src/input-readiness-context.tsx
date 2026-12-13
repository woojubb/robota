/**
 * How the tree and the renderer agree on when typed keys can be delivered.
 *
 * Ink hands each key to the listeners attached at the moment it reads it, and it attaches and
 * detaches a component's listeners in passive effects, which run after the commit that shows or
 * removes the component and, when no key caused the commit, on a later turn of the event loop. A
 * key read in between would go to the listeners of the frame before. The renderer's stdin proxy
 * keeps keys while anyone waits, and hands them over, in order, once nobody does. Two things wait:
 * the renderer itself, from the moment it owns stdin until the app says its start has settled, and
 * every key listener, from the commit that changes whether it is attached until Ink has changed it.
 * Outside a provider (a test that renders a component alone, or the supervised-session view, which
 * renders its own tree) nothing waits.
 *
 * A listener's wait is taken inside the commit, in a layout effect, so no key is read between the
 * commit and the wait. It is released in the passive pass, the one in which Ink attaches and detaches
 * listeners, and never earlier: a release in a layout cleanup would let the first key through to the
 * listeners of the frame before.
 *
 * The release relies on React running this passive cleanup after every layout cleanup. A Suspense
 * boundary that hides content it already showed runs the layout cleanup but keeps the passive effect,
 * so a key listener under one would hold keys until Ctrl+C. No key listener may sit under such a
 * boundary.
 */

import React, { createContext, useContext, useEffect, useLayoutEffect, useRef } from 'react';

/** The part of the renderer's stdin proxy the tree may use. */
export interface IInputDeferral {
  /** Keep what is typed until the returned release is called. */
  deferInput(): () => void;
}

const InputDeferralContext = createContext<IInputDeferral | undefined>(undefined);
const InputReadinessContext = createContext<(() => void) | undefined>(undefined);

/** Publish the renderer's stdin proxy, and its "the start has settled" action, to the tree. */
export function InputReadinessProvider({
  input,
  onReady,
  children,
}: {
  input: IInputDeferral;
  /** Ends the wait the renderer took when it began to own stdin. */
  onReady: () => void;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <InputDeferralContext.Provider value={input}>
      <InputReadinessContext.Provider value={onReady}>{children}</InputReadinessContext.Provider>
    </InputDeferralContext.Provider>
  );
}

/** The action to call when the app's start has settled; a no-op outside a provider. */
export function useSignalInputReady(): () => void {
  return useContext(InputReadinessContext) ?? noop;
}

/**
 * Keys wait from a commit that gives this component a key listener, or takes it away, until Ink has
 * attached or detached it, so a key typed at the frame of that commit is not taken by the listeners of
 * the frame before.
 */
export function useInputWaitsForListeners(listening: boolean): void {
  const input = useContext(InputDeferralContext);
  const release = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    if (!listening || input === undefined) return undefined;
    release.current ??= input.deferInput();
    return () => {
      release.current ??= input.deferInput();
    };
  }, [listening, input]);
  useEffect(() => {
    const end = (): void => {
      release.current?.();
      release.current = undefined;
    };
    end();
    return end;
  }, [listening, input]);
}

function noop(): void {
  // Nothing waits outside a provider.
}
