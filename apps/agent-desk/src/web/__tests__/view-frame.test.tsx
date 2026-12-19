// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useVisibleFrame } from '../visitor/frame';

/** The part of the page a phone shows, as the browser reports it. */
class FakeView extends EventTarget {
  height = 700;
  offsetTop = 0;
  scale = 1;
  become(change: Partial<FakeView>, event: 'resize' | 'scroll'): void {
    Object.assign(this, change);
    this.dispatchEvent(new Event(event));
  }
}

const frame = () => {
  const { style } = document.documentElement;
  return [style.getPropertyValue('--view-top'), style.getPropertyValue('--view-height')];
};

describe('the page over what is visible', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('style');
  });

  it('follows a keyboard that shortens the view and moves it down', () => {
    const view = new FakeView();
    vi.stubGlobal('visualViewport', view);
    const { unmount } = renderHook(() => useVisibleFrame());
    expect(frame()).toEqual(['0px', '700px']);

    view.become({ height: 380 }, 'resize');
    view.become({ offsetTop: 250 }, 'scroll');
    expect(frame()).toEqual(['250px', '380px']);

    view.become({ height: 700, offsetTop: 0 }, 'resize');
    expect(frame()).toEqual(['0px', '700px']);

    unmount();
    view.become({ height: 300 }, 'resize');
    expect(frame()).toEqual(['0px', '700px']);
  });

  it('keeps what is being written in sight when the keyboard takes most of the height', () => {
    const view = new FakeView();
    vi.stubGlobal('visualViewport', view);
    renderHook(() => useVisibleFrame());
    const box = document.body.appendChild(document.createElement('textarea'));
    const seen = vi.fn(() => frame()[1]);
    box.scrollIntoView = seen;
    view.become({ height: 400 }, 'resize');
    expect(seen).not.toHaveBeenCalled();
    box.focus();
    view.become({ height: 170 }, 'resize');
    // After the page took its new size.
    expect(seen).toHaveReturnedWith('170px');
    box.remove();
  });

  it('leaves a page the visitor zoomed alone', () => {
    const view = new FakeView();
    vi.stubGlobal('visualViewport', view);
    renderHook(() => useVisibleFrame());
    view.become({ scale: 2, height: 350, offsetTop: 100 }, 'scroll');
    expect(frame()).toEqual(['0px', '700px']);
  });
});
