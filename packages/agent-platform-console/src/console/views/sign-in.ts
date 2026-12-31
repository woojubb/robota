/**
 * Signing up, in and back in. Where the deployment sends mail, an address comes first and its owner
 * chooses the password from a mailed link; elsewhere both are given at once. No page says whether an
 * address has an account.
 */
import type { ISessionView } from '@robota-sdk/agent-platform/client';
import { el, external, field, link, passwordField, type Child } from '../dom.js';
import { isDeadLink } from '../format.js';
import { icon } from '../icons.js';
import { client, errorText, goOn, links, onSubmit, state } from '../state.js';

/** Told who signed in, and the form they did it in. */
type TDone = (session: ISessionView, from: Node) => void;

const RESEND_SECONDS = 60;

const page = (title: string, ...content: Child[]): HTMLElement =>
  el('article', { class: 'auth' }, icon('account'), el('h1', {}, title), ...content);

const alertLine = (): HTMLElement => el('p', { class: 'form-error', attrs: { role: 'alert' } });

const emailInput = (): HTMLInputElement =>
  el('input', {
    type: 'email',
    name: 'email',
    autocomplete: 'username',
    required: true,
    maxLength: 254,
    value: state.email,
    data: { focus: '' },
  });

function acceptance(): HTMLElement | null {
  const { terms, privacy } = links;
  if (!terms && !privacy) return null;
  return el(
    'p',
    { class: 'muted small' },
    'By creating an account you accept ',
    terms ? external(terms, 'the terms') : null,
    terms && privacy ? ' and ' : null,
    privacy ? external(privacy, 'the privacy policy') : null,
    '.',
  );
}

export function signUp(done: TDone): HTMLElement {
  const mailed = state.session.recovery;
  const email = emailInput();
  const password = passwordField('Password', 'new-password', 'At least 8 characters.');
  const message = alertLine();
  const submit = el('button', { type: 'submit' }, mailed ? 'Send the link' : 'Create account');
  const form = el(
    'form',
    { class: 'stack' },
    field(
      'Email',
      email,
      mailed ? 'We send a link to this address. You choose a password there.' : undefined,
    ),
    mailed ? null : password.node,
    message,
    submit,
  );
  onSubmit(form, submit, message, async () => {
    state.email = email.value.trim();
    if (mailed) {
      await client.signUp(state.email);
      sentAt = Date.now();
      goOn(form, '#/check-email', 'A message is on its way');
    } else done(await client.signUp(state.email, password.input.value), form);
  });
  return page(
    'Create your account',
    form,
    links.offer.title ? el('p', {}, link('#/plan', links.offer.title, 'text-link')) : null,
    acceptance(),
    el(
      'p',
      { class: 'muted' },
      'Already have an account? ',
      link('#/sign-in', 'Sign in', 'text-link'),
    ),
  );
}

let sentAt = 0;

export function checkEmail(): HTMLElement {
  const message = alertLine();
  const again = el('button', { type: 'button', class: 'secondary' });
  const draw = () => {
    const left = Math.ceil((sentAt + RESEND_SECONDS * 1_000 - Date.now()) / 1_000);
    again.disabled = left > 0;
    again.textContent = left > 0 ? `Send again in ${left} s` : 'Send again';
    if (left > 0) setTimeout(() => (again.isConnected ? draw() : undefined), 1_000);
  };
  again.onclick = () => {
    again.disabled = true;
    message.replaceChildren();
    client.signUp(state.email).then(
      () => {
        sentAt = Date.now();
        draw();
      },
      (error: unknown) => {
        message.replaceChildren(errorText(error));
        draw();
      },
    );
  };
  queueMicrotask(draw);
  return page(
    'Check your email',
    el('p', {}, 'We sent a message to ', el('strong', {}, state.email), '.'),
    el(
      'p',
      {},
      'Open the link in it and choose a password. The link works once and lasts 24 hours. If the address already has an account, the message says how to sign in.',
    ),
    el(
      'p',
      { class: 'muted' },
      'Nothing after a few minutes? Look in the spam folder first. Only a few messages a day go to one address.',
    ),
    message,
    el('div', { class: 'row' }, again, link('#/sign-up', 'Use another address', 'text-link')),
  );
}

export function signIn(done: TDone): HTMLElement {
  const { recovery, signUp: open } = state.session;
  const email = emailInput();
  const password = passwordField('Password', 'current-password');
  if (state.email) {
    delete email.dataset.focus;
    password.input.dataset.focus = '';
  }
  const message = alertLine();
  const hint = el(
    'p',
    { class: 'muted small', hidden: true },
    'Not finished signing up, or forgot your password? ',
    link('#/forgot', 'Get a link by email', 'text-link'),
  );
  const forgotten = el(
    'p',
    { hidden: !recovery },
    link('#/forgot', 'Forgot your password?', 'text-link'),
  );
  const submit = el('button', { type: 'submit' }, 'Sign in');
  const form = el(
    'form',
    { class: 'stack' },
    field('Email', email),
    password.node,
    message,
    hint,
    submit,
  );
  onSubmit(form, submit, message, async () => {
    state.email = email.value.trim();
    try {
      done(await client.openSession(state.email, password.input.value), form);
    } catch (error) {
      // The fuller line takes the place of the short one.
      hint.hidden = !recovery;
      forgotten.hidden = true;
      throw error;
    }
  });
  return page(
    'Sign in',
    form,
    forgotten,
    open
      ? el(
          'p',
          { class: 'muted' },
          'No account yet? ',
          link('#/sign-up', 'Create one', 'text-link'),
        )
      : null,
  );
}

export function forgot(): HTMLElement {
  const email = emailInput();
  const message = alertLine();
  const submit = el('button', { type: 'submit' }, 'Send the link');
  const form = el('form', { class: 'stack' }, field('Email', email), message, submit);
  const node = page(
    'Get a link to sign in again',
    el(
      'p',
      { class: 'muted' },
      'The link lets you choose a new password. It also finishes a sign-up you started.',
    ),
    form,
    el('p', {}, link('#/sign-in', 'Back to sign in', 'text-link')),
  );
  onSubmit(form, submit, message, async () => {
    state.email = email.value.trim();
    await client.recoverAccount(state.email);
    node.replaceChildren(
      el('h1', { tabIndex: -1 }, 'Check your email'),
      el(
        'p',
        {},
        'If ',
        el('strong', {}, state.email),
        ' has an account, a link is on its way. It works once and lasts one hour.',
      ),
      el(
        'p',
        { class: 'muted' },
        'Nothing after a few minutes? Look in the spam folder, and check the address for a typing mistake.',
      ),
      el('div', { class: 'row' }, link('#/sign-in', 'Back to sign in', 'text-link')),
    );
    node.querySelector('h1')?.focus();
  });
  return node;
}

const LINK_PAGES = {
  confirm: {
    title: 'Choose a password',
    text: 'Your address is confirmed with this step. Then you are signed in.',
    button: 'Create account and sign in',
    dead: 'It was used already or is older than 24 hours.',
    use: (token: string, password: string) => client.confirmAccount(token, password),
  },
  reset: {
    title: 'Choose a new password',
    text: 'It replaces the old one, ends every other session and signs you in.',
    button: 'Save and sign in',
    dead: 'It was used already, is older than one hour, or the password changed since.',
    use: (token: string, password: string) => client.resetPassword(token, password),
  },
} as const;

/** The router keeps a link with this entry of the tab; one that was used is of no more use. */
const forgetLink = (): void => history.replaceState(null, '');

/**
 * The page a mailed link opens. Opening it does nothing: only the password sent from here uses the
 * link, so a mail scanner that follows it cannot.
 */
export function choosePassword(
  purpose: keyof typeof LINK_PAGES,
  token: string | undefined,
  done: TDone,
): HTMLElement {
  const words = LINK_PAGES[purpose];
  const dead = (): Child[] => [
    el('h1', { tabIndex: -1 }, 'This link no longer works'),
    el(
      'p',
      {},
      token ? words.dead : 'Open it again from the message we sent you, or ask for a new one.',
    ),
    el(
      'div',
      { class: 'row' },
      // Where sign-up is closed, a recovery link finishes an account all the same.
      link(
        purpose === 'confirm' && state.session.signUp ? '#/sign-up' : '#/forgot',
        'Send a new link',
        'button',
      ),
      link('#/sign-in', 'Sign in', 'text-link'),
    ),
  ];
  if (!token) return el('article', { class: 'auth' }, ...dead());
  const password = passwordField('Password', 'new-password', 'At least 8 characters.');
  password.input.dataset.focus = '';
  const message = alertLine();
  const submit = el('button', { type: 'submit' }, words.button);
  const form = el('form', { class: 'stack' }, password.node, message, submit);
  const node = page(words.title, el('p', { class: 'muted' }, words.text), form);
  onSubmit(form, submit, message, async () => {
    try {
      const session = await words.use(token, password.input.value);
      forgetLink();
      done(session, form);
    } catch (error) {
      if (!isDeadLink(error)) throw error;
      forgetLink();
      node.replaceChildren(...dead().filter((part) => part instanceof Node));
      node.querySelector('h1')?.focus();
    }
  });
  return node;
}
