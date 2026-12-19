/** The browser's routes: what a person watching the agent's browser sees, and Stop. */
import type { THandlers } from '../base/contract/route.js';
import type { BROWSER_ROUTES } from './contract.js';
import type { IWatchedBrowser } from './watched.js';

export interface IBrowserRoutesOptions {
  readonly browser: IWatchedBrowser;
  /** Whether the agent has a browser on this machine. */
  readonly available: () => boolean;
  /** End the agent's work in progress outside the chat (goal runs, messenger turns). */
  readonly interruptWork: () => void;
}

export function createBrowserRoutes({
  browser,
  available,
  interruptWork,
}: IBrowserRoutesOptions): THandlers<typeof BROWSER_ROUTES> {
  return {
    watch: { run: async () => ({ available: available(), ...browser.watch() }) },
    screenshot: {
      async run() {
        const snapshot = await browser.snapshot();
        return {
          screenshot:
            snapshot === undefined
              ? null
              : {
                  url: snapshot.url,
                  title: snapshot.title,
                  png: `data:image/png;base64,${Buffer.from(snapshot.png).toString('base64')}`,
                },
        };
      },
    },
    stop: {
      async run() {
        // Whatever is driving the browser stops first, so it cannot open the pages again.
        interruptWork();
        await browser.stop();
        return { stopped: true };
      },
    },
  };
}
