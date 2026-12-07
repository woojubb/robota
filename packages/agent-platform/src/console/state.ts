/** What every view shares: the client, who is signed in, and the deployment's description. */
import { PlatformApiError, PlatformClient } from '../client/client.js';
import type { ICapabilityView, IConnectionKindView, ISessionView } from '../contracts/index.js';
import { byId } from './dom.js';

/** The browser carries the session cookie; the client sends no token of its own. */
export const client = new PlatformClient({ baseUrl: location.origin });

/** Where machines call the API: the deployment's API host when it has one, otherwise this origin. */
export const apiUrl =
  document.querySelector<HTMLMetaElement>('meta[name="platform-api-url"]')?.content ||
  location.origin;

export const state: {
  session: ISessionView;
  capabilities: ICapabilityView[];
  connectionKinds: IConnectionKindView[];
  /** A message to show once the next page is drawn, so navigating does not wipe it. */
  flash?: { text: string; error: boolean };
  /** A secret just issued, shown once on the next page and then forgotten. */
  issuedSecret?: string | undefined;
} = {
  session: { signedIn: false, principal: 'anonymous', signIn: false, signUp: false },
  capabilities: [],
  connectionKinds: [],
};

export const isAdmin = (): boolean =>
  state.session.principal === 'operator' || state.session.account?.role === 'admin';

export function say(message: string, error = false): void {
  const status = byId('status');
  status.textContent = message;
  status.className = error ? 'status error' : 'status';
}

/** Go to a page, or redraw it when already there, and show a message on the page that results. */
export function navigate(hash: string, text?: string, error = false): void {
  state.flash = text === undefined ? undefined : { text, error };
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}

export function errorText(error: unknown): string {
  return error instanceof PlatformApiError ? error.message : 'Something went wrong';
}

/** Runs an action, showing its failure; an ended session sends the person back to sign in. */
export async function guard(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (
      error instanceof PlatformApiError &&
      error.code === 'unauthenticated' &&
      state.session.signedIn
    ) {
      state.session = { ...state.session, signedIn: false, principal: 'anonymous' };
      navigate('#/sign-in', 'Your session ended. Sign in again.', true);
      return;
    }
    say(errorText(error), true);
  }
}
