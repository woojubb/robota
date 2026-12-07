/**
 * The web console: a small site with a hash router. It talks to the server only through the typed
 * client, like any other caller, and knows no capability: forms come from what each one describes.
 */
import type { ISessionView } from '../contracts/index.js';
import { byId, el, link } from './dom.js';
import { client, guard, isAdmin, navigate, say, state } from './state.js';
import { accountPage, adminPage } from './views/account.js';
import { projectList, projectPage } from './views/projects.js';
import { auth, docs, landing } from './views/public.js';

const title = document.title;

function renderNav(): void {
  const signedIn = state.session.signedIn;
  const items = signedIn
    ? [
        link('#/projects', 'Projects'),
        link('#/docs', 'API guide'),
        isAdmin() ? link('#/admin', 'Admin') : null,
        link('#/account', state.session.account?.email ?? 'Operator', 'account-link'),
        el(
          'button',
          { type: 'button', class: 'secondary small', onclick: () => void signOut() },
          'Sign out',
        ),
      ]
    : [
        link('#/docs', 'API guide'),
        state.session.signIn ? link('#/sign-in', 'Sign in') : null,
        state.session.signUp ? link('#/sign-up', 'Get started', 'button small') : null,
      ];
  byId('nav').replaceChildren(...items.filter((item) => item !== null));
  for (const anchor of byId('nav').querySelectorAll('a')) {
    anchor.classList.toggle(
      'current',
      location.hash.startsWith(anchor.getAttribute('href') ?? '#none'),
    );
  }
}

function signedIn(session: ISessionView): Promise<void> {
  state.session = session;
  navigate('#/projects', session.account ? `Signed in as ${session.account.email}` : 'Signed in');
  return Promise.resolve();
}

async function signOut(): Promise<void> {
  await guard(async () => {
    state.session = await client.closeSession();
    navigate('#/', 'Signed out');
  });
}

/** Pages that need an account send a visitor to sign in, and back to the landing page when sign-in is not offered. */
async function view(path: string[]): Promise<HTMLElement> {
  const [page = '', id, tab] = path;
  if (page === 'docs') return docs();
  if (!state.session.signedIn) {
    if (page === 'sign-up' && state.session.signUp) return auth(true, signedIn);
    if (
      (page === 'sign-in' || page === 'projects' || page === 'account' || page === 'admin') &&
      state.session.signIn
    )
      return auth(false, signedIn);
    return landing(title);
  }
  if (page === 'account') return accountPage();
  if (page === 'admin' && isAdmin()) return adminPage();
  if (page === 'projects' && id) {
    const known = [
      'overview',
      'playground',
      'connections',
      'webhook',
      'keys',
      'quickstart',
    ] as const;
    return projectPage(id, known.find((name) => name === tab) ?? 'overview');
  }
  return projectList();
}

let rendering = 0;
async function route(): Promise<void> {
  const ticket = ++rendering;
  renderNav();
  const path = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  await guard(async () => {
    const node = await view(path);
    // A slower page that finished after the person moved on must not replace the newer one.
    if (ticket === rendering) byId('view').replaceChildren(node);
  });
}

window.addEventListener('hashchange', () => {
  const flash = state.flash;
  state.flash = undefined;
  say(flash?.text ?? '', flash?.error ?? false);
  void route();
});

// A connection sign-in comes back to `/?sign-in=<result>&connection=<name>`: show what it means once
// and keep the address clean. Only known results are shown, so a link cannot write the message.
const SIGN_IN_RESULTS: Record<string, [string, boolean]> = {
  'signed-in': ['Signed in to {name}', false],
  expired: ['The sign-in expired or was started in another browser. Start it again.', true],
  declined: ['Signing in to {name} was declined at the service.', true],
  changed: ['{name} changed while signing in. Sign in again.', true],
  failed: ['Signing in to {name} failed. Try again.', true],
};
const query = new URLSearchParams(location.search);
const result = SIGN_IN_RESULTS[query.get('sign-in') ?? ''];
if (result) {
  const name = /^[a-z][a-z0-9-]{0,31}$/.test(query.get('connection') ?? '')
    ? (query.get('connection') ?? '')
    : 'the connection';
  state.flash = { text: result[0].replace('{name}', name), error: result[1] };
  history.replaceState(null, '', `${location.pathname}${location.hash}`);
}

void guard(async () => {
  const [session, capabilities] = await Promise.all([client.session(), client.capabilities()]);
  state.session = session;
  state.capabilities = capabilities.capabilities;
  state.connectionKinds = capabilities.connectionKinds;
  if (!session.signIn && !session.signedIn) say('This server offers no browser sign-in.', true);
  await route();
  if (state.flash) {
    say(state.flash.text, state.flash.error);
    state.flash = undefined;
  }
});
