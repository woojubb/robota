/** The signed-in account's settings, and the operator pages an admin sees. */
import { el, field, formatDate, link } from '../dom.js';
import { client, errorText, guard, navigate, say, state } from '../state.js';

export function accountPage(): HTMLElement {
  const account = state.session.account;
  const current = el('input', {
    type: 'password',
    autocomplete: 'current-password',
    required: true,
    maxLength: 256,
  });
  const next = el('input', {
    type: 'password',
    autocomplete: 'new-password',
    required: true,
    minLength: 8,
    maxLength: 256,
  });
  const message = el('p', { class: 'form-error', role: 'alert' });
  const form = el(
    'form',
    { class: 'stack narrow' },
    field('Current password', current),
    field('New password', next),
    message,
    el('button', { type: 'submit' }, 'Change password'),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    message.textContent = '';
    void guard(async () => {
      try {
        state.session = await client.changePassword(current.value, next.value);
        current.value = '';
        next.value = '';
        say('Password changed. Other sessions are signed out.');
      } catch (error) {
        message.textContent = errorText(error);
      }
    });
  };
  return el(
    'div',
    {},
    el('div', { class: 'page-head' }, el('h1', {}, 'Account')),
    account
      ? el(
          'dl',
          { class: 'facts card' },
          el('dt', {}, 'Email'),
          el('dd', {}, account.email),
          el('dt', {}, 'Role'),
          el('dd', {}, account.role),
          el('dt', {}, 'Member since'),
          el('dd', {}, formatDate(account.createdAt)),
        )
      : el('p', { class: 'muted' }, 'Signed in with the operator token.'),
    account ? el('h2', {}, 'Password') : null,
    account ? form : null,
  );
}

export async function adminPage(): Promise<HTMLElement> {
  const [accounts, projects] = await Promise.all([client.listAccounts(), client.listProjects()]);
  const owner = new Map(accounts.map((account) => [account.id, account.email]));
  return el(
    'div',
    {},
    el('div', { class: 'page-head' }, el('h1', {}, 'Admin')),
    el('h2', {}, `Accounts (${accounts.length})`),
    el(
      'table',
      {},
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, 'Email'),
          el('th', {}, 'Role'),
          el('th', {}, 'Joined'),
          el('th', {}),
        ),
      ),
      el(
        'tbody',
        {},
        ...accounts.map((account) => {
          const self = account.id === state.session.account?.id;
          const change = el(
            'button',
            { type: 'button', class: 'secondary small', disabled: self },
            account.role === 'admin' ? 'Make member' : 'Make admin',
          );
          change.onclick = () =>
            void guard(async () => {
              const role = account.role === 'admin' ? 'member' : 'admin';
              await client.setAccountRole(account.id, role);
              navigate(
                location.hash,
                `${account.email} is now ${role === 'admin' ? 'an admin' : 'a member'}`,
              );
            });
          return el(
            'tr',
            {},
            el('td', {}, account.email),
            el('td', {}, account.role),
            el('td', {}, formatDate(account.createdAt)),
            el('td', {}, change),
          );
        }),
      ),
    ),
    el('h2', {}, `All projects (${projects.length})`),
    el(
      'table',
      {},
      el(
        'thead',
        {},
        el(
          'tr',
          {},
          el('th', {}, 'Name'),
          el('th', {}, 'Owner'),
          el('th', {}, 'Status'),
          el('th', {}, 'Daily limit'),
        ),
      ),
      el(
        'tbody',
        {},
        ...projects.map((project) =>
          el(
            'tr',
            {},
            el('td', {}, link(`#/projects/${project.id}`, project.name, 'text-link')),
            el(
              'td',
              {},
              project.ownerId ? (owner.get(project.ownerId) ?? project.ownerId) : 'none',
            ),
            el('td', {}, project.status),
            el('td', {}, project.limits.dailyUnitLimit.toLocaleString()),
          ),
        ),
      ),
    ),
  );
}
