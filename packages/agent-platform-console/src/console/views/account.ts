/** The signed-in account's settings. */
import { el, facts, instant, passwordField } from '../dom.js';
import { client, forgetPerson, navigate, onSubmit, say, state } from '../state.js';
import { budgetLink } from './supply.js';
import { typedDeletion } from './settings.js';

export async function accountPage(signOut: () => void): Promise<HTMLElement> {
  const account = state.session.account;
  const leave = el('button', { type: 'button', class: 'secondary' }, 'Sign out');
  leave.onclick = signOut;
  if (!account)
    return el(
      'div',
      { class: 'personal-settings' },
      el('h1', {}, 'Account'),
      el('p', { class: 'muted' }, 'Signed in with the operator token.'),
      leave,
    );
  const own = (await client.listProjects()).filter((project) => project.ownerId === account.id);
  return el(
    'div',
    { class: 'personal-settings' },
    el('h1', {}, 'Account'),
    facts([
      ['Email', account.email],
      ['Role', account.role === 'admin' ? 'Admin' : 'Member'],
      ['Member since', instant(account.createdAt)],
    ]),
    el('div', { class: 'row' }, await budgetLink(), leave),
    passwordSection(),
    deletion(
      account.email,
      own.map((project) => project.name),
    ),
  );
}

function passwordSection(): HTMLElement {
  const current = passwordField('Current password', 'current-password');
  const next = passwordField('New password', 'new-password', 'At least 8 characters.');
  const message = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const button = el('button', { type: 'submit', class: 'secondary' }, 'Change password');
  const form = el(
    'form',
    { class: 'stack narrow' },
    current.node,
    next.node,
    message,
    el('div', {}, button),
  );
  onSubmit(form, button, message, async () => {
    state.session = await client.changePassword(current.input.value, next.input.value);
    form.reset();
    say('Password changed. Every other session is signed out.');
  });
  return el('section', { class: 'pd-panel settings-group' }, el('h2', {}, 'Password'), form);
}

function deletion(email: string, projects: string[]): HTMLElement {
  const password = el('input', {
    type: 'password',
    autocomplete: 'current-password',
    required: true,
    maxLength: 256,
  });
  return typedDeletion({
    title: 'Delete this account',
    erased: [
      `your account and its address, ${email}`,
      projects.length === 0
        ? 'nothing else: you have no projects'
        : `your ${projects.length === 1 ? 'project' : `${projects.length} projects`}: ${projects.join(', ')}`,
      ...(projects.length === 0
        ? []
        : [
            'everything in them: keys, connections, webhooks, runs with what was asked and answered, and usage',
          ]),
    ],
    kept: 'What stays is the service’s log of run ids, times and units, which holds no text. A run that is still working has to end first.',
    extra: el('label', { class: 'pd-field' }, el('span', {}, 'Your password'), password),
    ask: `Type your email, ${email}`,
    word: email,
    button: 'Delete account',
    remove: async () => {
      state.session = await client.deleteAccount(password.value);
      state.email = '';
      forgetPerson();
      navigate('#/', 'Your account is deleted');
    },
  });
}
