/** What every view shares: the client, who is signed in, and the deployment's description. */
import { PlatformApiError, PlatformClient } from '../client/client.js';
import type {
  ICapabilityView,
  IConnectionKindView,
  ILimits,
  ISessionView,
} from '../contracts/index.js';
import { offerItemsOf } from './description.js';
import { byId } from './dom.js';
import { forgetDrafts } from './drafts.js';

/** The browser carries the session cookie; the client sends no token of its own. */
export const client = new PlatformClient({ baseUrl: location.origin });

/** What the deployment wrote into the page: text, and links the host checked. */
const told = (name: string): string =>
  document.querySelector<HTMLMetaElement>(`meta[name="platform-${name}"]`)?.content ?? '';

/** Where machines call the API: the deployment's API host when it has one, otherwise this origin. */
export const apiUrl = told('api-url') || location.origin;

export const links = {
  terms: told('terms-url'),
  privacy: told('privacy-url'),
  contact: told('contact-url'),
  showcase: {
    title: told('showcase-title'),
    text: told('showcase-text'),
    url: told('showcase-url'),
  },
  offer: {
    title: told('offer-title'),
    text: told('offer-text'),
    items: offerItemsOf(told('offer-items')),
  },
};

export const state: {
  session: ISessionView;
  capabilities: ICapabilityView[];
  connectionKinds: IConnectionKindView[];
  /** What a member's project gets, where the deployment says so. */
  memberLimits?: ILimits | undefined;
  /** A message to show once the next page is drawn, so navigating does not wipe it. */
  flash?: { text: string; error: boolean } | undefined;
  /** A webhook secret just issued, shown once on its project's page and then forgotten. */
  issuedSecret?: { projectId: string; secret: string } | undefined;
  /** The address last typed on an account page, so the next one does not ask again. */
  email: string;
  /** What this tab asked in each run it submitted; a run's view does not carry its request. */
  asked: Map<string, string>;
} = {
  session: {
    signedIn: false,
    principal: 'anonymous',
    signIn: false,
    signUp: false,
    recovery: false,
  },
  capabilities: [],
  connectionKinds: [],
  email: '',
  asked: new Map(),
};

export const isAdmin = (): boolean =>
  state.session.principal === 'operator' || state.session.account?.role === 'admin';

let clearing: ReturnType<typeof setTimeout> | undefined;
/** A short message over the page. A failure stays until the next one or the next page. */
export function say(message: string, error = false): void {
  const status = byId('status');
  clearTimeout(clearing);
  status.textContent = message;
  status.className = error ? 'status error' : 'status';
  if (message && !error) clearing = setTimeout(() => say(''), 6_000);
}

/** Go to a page, or redraw it when already there, and show a message on the page that results. */
export function navigate(hash: string, text?: string, error = false): void {
  state.flash = text === undefined ? undefined : { text, error };
  if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange'));
  else location.hash = hash;
}

/**
 * `navigate` once an answer has come to what was done in `from`. A person who went to another page
 * meanwhile stays there and is only told.
 */
export function goOn(from: Node, hash: string, text: string, error = false): void {
  if (from.isConnected) navigate(hash, text, error);
  else say(text, error);
}

export function errorText(error: unknown): string {
  return error instanceof PlatformApiError ? error.message : 'Something went wrong';
}

/** Whether the server no longer knows who asks, though this page was signed in. */
export const isSessionEnd = (error: unknown): boolean =>
  error instanceof PlatformApiError && error.code === 'unauthenticated' && state.session.signedIn;

/** Asks to sign in at the address `back`, which is therefore where signing in leads. */
export function endSession(back = location.hash): void {
  state.session = { ...state.session, signedIn: false, principal: 'anonymous' };
  navigate(back, 'Your session ended. Sign in again and you are back where you were.', true);
}

/** What was typed here belongs to whoever typed it, so it goes when they leave for good. */
export function forgetPerson(): void {
  forgetDrafts();
  state.asked.clear();
  state.issuedSecret = undefined;
}

/** Runs an action, showing its failure; when the session ended, the page asks to sign in again. */
export async function guard(action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (isSessionEnd(error)) endSession();
    else say(errorText(error), true);
  }
}

/**
 * A form that sends once at a time and shows a refusal beside its fields. An ended session is left to
 * `guard`; everything else the server says about the form belongs next to it.
 */
export function onSubmit(
  form: HTMLFormElement,
  button: HTMLButtonElement,
  message: HTMLElement,
  send: () => Promise<void>,
): void {
  form.onsubmit = (event) => {
    event.preventDefault();
    button.disabled = true;
    message.replaceChildren();
    void guard(async () => {
      try {
        await send();
      } catch (error) {
        if (isSessionEnd(error)) throw error;
        message.replaceChildren(errorText(error));
      } finally {
        button.disabled = false;
      }
    });
  };
}
