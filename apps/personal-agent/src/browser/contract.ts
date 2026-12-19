/** The browser's routes: what the person watching the agent's browser sees, and Stop. */
import { answers, get, post } from '../base/contract/route.js';

export interface IBrowserActivityView {
  readonly at: string;
  readonly action: 'open' | 'click' | 'type' | 'submit' | 'stop' | 'failed';
  readonly summary: string;
  readonly url?: string;
}

export interface IBrowserWatchView {
  readonly available: boolean;
  readonly page?: { readonly url: string; readonly title: string };
  readonly activity: readonly IBrowserActivityView[];
  readonly held: readonly {
    readonly id: string;
    readonly method: string;
    readonly url: string;
    readonly fields: readonly string[];
  }[];
}

export interface IBrowserScreenshotView {
  readonly url: string;
  readonly title: string;
  /** A `data:image/png;base64,…` URL. */
  readonly png: string;
}

export const BROWSER_ROUTES = {
  watch: get('browser', answers<IBrowserWatchView>()),
  screenshot: get(
    'browser/screenshot',
    answers<{ readonly screenshot: IBrowserScreenshotView | null }>(),
  ),
  stop: post('browser/stop', answers<{ readonly stopped: true }>()),
};
