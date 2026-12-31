/**
 * The web console: a small site with a hash router. It talks to the server only through the typed
 * client, like any other caller, and knows no capability: forms, guides and the landing page's words
 * come from what each one describes.
 */
import type { ISessionView } from '@robota-sdk/agent-platform/client';
import { memberLimitsOf } from './description.js';
import { byId, el, external, link } from './dom.js';
import { icon } from './icons.js';
import {
  client,
  forgetPerson,
  goOn,
  guard,
  isAdmin,
  links,
  navigate,
  say,
  state,
} from './state.js';
import { accountPage } from './views/account.js';
import { adminPage } from './views/admin.js';
import { guide, showSection } from './views/guide.js';
import { budgetPage, catalog } from './views/supply.js';
import { landing } from './views/landing.js';
import { projectList, projectPage } from './views/projects.js';
import { checkEmail, choosePassword, forgot, signIn, signUp } from './views/sign-in.js';

const title = document.title;

function renderFrame(): void {
  const { signedIn, signIn: offered, signUp: open, account } = state.session;
  if (signedIn) document.documentElement.dataset.pdPalette = 'graphite';
  else delete document.documentElement.dataset.pdPalette;
  const items = signedIn
    ? [
        link('#/projects', 'Projects', 'pd-nav-item'),
        link('#/docs', 'API guide', 'pd-nav-item'),
        isAdmin() ? link('#/admin', 'Admin', 'pd-nav-item') : null,
        el(
          'a',
          {
            href: '#/account',
            class: 'account-link pd-nav-item',
            attrs: { 'aria-label': account ? `Account, ${account.email}` : 'Account' },
          },
          icon('account'),
          el('span', {}, account?.email ?? 'Operator'),
          el('span', { class: 'short' }, 'Account'),
        ),
      ]
    : [
        links.offer.title ? link('#/plan', 'Pricing') : null,
        link('#/docs', 'API guide'),
        offered ? link('#/sign-in', 'Sign in') : null,
        open ? link('#/sign-up', 'Get started', 'button small') : null,
      ];
  const nav = byId('nav');
  nav.replaceChildren(...items.filter((item) => item !== null));
  const destination = signedIn && !pathOf(location.hash)[0] ? HOME : location.hash;
  for (const anchor of nav.querySelectorAll('a')) {
    if (destination === anchor.hash || destination.startsWith(anchor.hash + '/'))
      anchor.setAttribute('aria-current', 'page');
  }
  byId('footer').replaceChildren(
    link('#/docs', 'API guide'),
    ...(links.offer.title ? [link('#/plan', 'Pricing')] : []),
    ...(links.terms ? [external(links.terms, 'Terms', '')] : []),
    ...(links.privacy ? [external(links.privacy, 'Privacy', '')] : []),
    ...(links.contact.startsWith('mailto:')
      ? [link(links.contact, 'Contact')]
      : links.contact
        ? [external(links.contact, 'Contact', '')]
        : []),
  );
}

const NEEDS_ACCOUNT = ['projects', 'account', 'admin'];
const HOME = '#/projects';

/** The page that asked to sign in, which a detour such as a forgotten password does not lose. */
let wanted = HOME;

function enter(session: ISessionView, from: Node, hash = HOME): void {
  state.session = session;
  wanted = HOME;
  renderFrame();
  goOn(from, hash, 'Signed in');
}
const goBack = (session: ISessionView, from: Node): void => enter(session, from, wanted);

const signOut = (): void =>
  void guard(async () => {
    state.session = await client.closeSession();
    forgetPerson();
    navigate('#/', 'Signed out');
  });

const pathOf = (hash: string): string[] => hash.replace(/^#\/?/, '').split('/').filter(Boolean);

/**
 * The token of a mailed link. It leaves the address at once, so it stays in no list of visited pages or
 * screenshot, and stays with this entry of this tab, where a reload finds it, until it is used.
 */
function takeToken(purpose: string, token: string | undefined): string | undefined {
  if (!token) return (history.state as { token?: string } | null)?.token;
  history.replaceState({ token }, '', `${location.pathname}#/${purpose}`);
  return token;
}

/** Pages that need an account send a visitor to sign in, and to the landing page when that is not offered. */
async function view(path: string[]): Promise<HTMLElement> {
  const [page = '', id, tab, detail] = path;
  const { session } = state;
  if (page === 'docs') return guide();
  if (page === 'plan') return landing(title, await catalog());
  if (page === 'confirm' || page === 'reset')
    return choosePassword(page, takeToken(page, id), page === 'reset' ? goBack : enter);
  if (!session.signedIn) {
    if (session.signUp) {
      if (page === 'check-email') return state.email ? checkEmail() : signUp(enter);
      if (page === 'sign-up') return signUp(enter);
    }
    if (page === 'forgot' && session.recovery) return forgot();
    if (session.signIn && NEEDS_ACCOUNT.includes(page)) wanted = location.hash;
    if (session.signIn && (page === 'sign-in' || NEEDS_ACCOUNT.includes(page)))
      return signIn(goBack);
    return landing(title);
  }
  if (page === 'account') return id === 'budget' ? budgetPage() : accountPage(signOut);
  if (page === 'admin' && isAdmin()) return adminPage();
  if (page === 'projects' && id) return projectPage(id, tab, detail);
  return projectList();
}

let rendering = 0;
let first = true;
async function route(): Promise<void> {
  const path = pathOf(location.hash);
  const host = byId('view');
  // Within the guide only the place changes, so the reader's page is not drawn again.
  if (path[0] === 'docs' && host.querySelector('[data-page="guide"]')) {
    showSection(path[1]);
    return;
  }
  const ticket = ++rendering;
  renderFrame();
  host.setAttribute('aria-busy', 'true');
  let node: HTMLElement | undefined;
  await guard(async () => {
    node = await view(path);
  });
  // A slower page that finished after the person moved on must not replace the newer one.
  if (ticket !== rendering) return;
  host.removeAttribute('aria-busy');
  if (!node) {
    host.replaceChildren(unreachable());
    return;
  }
  node.classList.add('flow');
  host.replaceChildren(node);
  // A link to what an account gets leads to its place on the landing page.
  const plan = path[0] === 'plan' ? node.querySelector('#plan') : null;
  const heading = plan?.querySelector('h2') ?? node.querySelector('h1');
  const tab = node.querySelector('.tabs [aria-current]');
  const name = [tab?.textContent, heading?.textContent].filter(Boolean).join(' · ');
  document.title = node.classList.contains('landing') || !name ? title : `${name} · ${title}`;
  if (path[0] === 'docs') showSection(path[1]);
  else if (plan) plan.scrollIntoView();
  else scrollTo(0, 0);
  tab?.scrollIntoView({ block: 'nearest', inline: 'center' });
  const start = node.querySelector<HTMLElement>('[data-focus]');
  if (start) start.focus({ preventScroll: true });
  else if (!first && heading && path[0] !== 'docs') {
    // Within a project the new task starts after the persistent rail.
    const target = node.querySelector<HTMLElement>('.project-content h2') ?? heading;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
  first = false;
}

const unreachable = (): HTMLElement => {
  const again = el('button', { type: 'button', class: 'secondary' }, 'Try again');
  again.onclick = () => (booted ? void route() : void boot());
  return el(
    'div',
    {},
    el('h1', {}, 'This page could not be shown'),
    el('p', {}, 'It may not exist, or the server did not answer.'),
    el('div', { class: 'row' }, again, link('#/', 'Go to the start', 'text-link')),
  );
};

// The hash belongs to the router, so the skip link moves the focus itself.
byId('skip').onclick = (event) => {
  event.preventDefault();
  byId('view').focus();
};

// The link to the plan leads there again after scrolling away, though the address stays the same.
window.addEventListener('click', ({ target }) => {
  if (location.hash === '#/plan' && target instanceof Element && target.closest('a[href="#/plan"]'))
    document.getElementById('plan')?.scrollIntoView();
});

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

let booted = false;
async function boot(): Promise<void> {
  await guard(async () => {
    const [session, described] = await Promise.all([client.session(), client.capabilities()]);
    state.session = session;
    state.capabilities = described.capabilities;
    state.connectionKinds = described.connectionKinds;
    state.memberLimits = memberLimitsOf(session, described);
    booted = true;
  });
  if (!booted) {
    byId('view').replaceChildren(unreachable());
    return;
  }
  await route();
  if (state.flash) {
    say(state.flash.text, state.flash.error);
    state.flash = undefined;
  }
}
void boot();
