import { loopbackRedirectUri, redirectOutcome, stateMatches } from '../../client/oauth/callback.js';
import { MCPOAuthError } from '../../client/oauth/errors.js';

import type {
  IMCPOAuthCallbackListener,
  IMCPOAuthCallbackResult,
} from '../../client/oauth/callback.js';

/** The port it says the system picked; nothing is ever bound. */
const PICKED_PORT = 45_123;

/**
 * A callback listener with no socket: it keeps what it was asked and in which order, and the test
 * hands it the browser's redirect. What a redirect is worth is still decided by the product's rules.
 */
export interface IFakeCallbackListener extends IMCPOAuthCallbackListener {
  /** `freePort`, `listen` (with the port when one was asked for), `wait` and, once done, `closed`. */
  readonly events: string[];
  /** The browser arrives at the redirect address. */
  follow(redirect: URL): void;
}

export function createFakeCallbackListener(): IFakeCallbackListener {
  const events: string[] = [];
  let receive = (_redirect: URL): void => {
    throw new Error('Nothing listens for this redirect');
  };
  return {
    events,
    follow: (redirect) => receive(redirect),
    freePort: async () => {
      events.push('freePort');
      return PICKED_PORT;
    },
    listen: async (options) => {
      events.push(options.port === undefined ? 'listen' : `listen ${options.port}`);
      const redirectUri = loopbackRedirectUri(options.port ?? PICKED_PORT);
      let settle!: (outcome: IMCPOAuthCallbackResult | MCPOAuthError) => void;
      const arrived = new Promise<IMCPOAuthCallbackResult | MCPOAuthError>((resolve) => {
        settle = resolve;
      });
      receive = (redirect) => {
        if (
          `${redirect.origin}${redirect.pathname}` !== redirectUri ||
          !stateMatches(redirect.searchParams.get('state'), options.expectedState)
        )
          throw new Error('The redirect belongs to another sign-in');
        settle(redirectOutcome(redirect.searchParams));
      };
      return {
        redirectUri,
        wait: async () => {
          events.push('wait');
          const outcome = await arrived;
          if (outcome instanceof MCPOAuthError) throw outcome;
          return outcome;
        },
        close: async () => {
          // A turn later, so that whoever does not wait for it is seen to come first.
          await new Promise<void>((resolve) => setImmediate(resolve));
          events.push('closed');
        },
      };
    },
  };
}
