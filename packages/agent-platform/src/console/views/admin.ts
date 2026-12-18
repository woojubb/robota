/** What an admin sees of the whole deployment: every account and every project. */
import type { IAccountView } from '../../contracts/index.js';
import { confirmButton, el, instant, link, table } from '../dom.js';
import { count } from '../format.js';
import { client, guard, navigate, state } from '../state.js';

const STATUS = { active: 'Active', unconfirmed: 'Not confirmed', disabled: 'Disabled' } as const;

export async function adminPage(): Promise<HTMLElement> {
  const [accounts, projects] = await Promise.all([client.listAccounts(), client.listProjects()]);
  const owner = new Map(accounts.map((account) => [account.id, account.email]));
  const owned = (account: IAccountView): number =>
    projects.filter((project) => project.ownerId === account.id).length;
  const actions = (account: IAccountView): HTMLElement => {
    if (account.id === state.session.account?.id)
      return el('span', { class: 'muted' }, 'This is you');
    const role = account.role === 'admin' ? 'member' : 'admin';
    const change = confirmButton(
      role === 'admin' ? 'Make admin' : 'Make member',
      role === 'admin' ? 'Give every power' : 'Take the powers back',
      () =>
        void guard(async () => {
          await client.setAccountRole(account.id, role);
          navigate(
            '#/admin',
            `${account.email} is now ${role === 'admin' ? 'an admin' : 'a member'}`,
          );
        }),
      'secondary small',
    );
    const remove = confirmButton(
      'Remove',
      `Erase it and ${count(owned(account), 'project')}`,
      () =>
        void guard(async () => {
          await client.removeAccount(account.id);
          navigate('#/admin', `${account.email} is removed`);
        }),
    );
    return el('div', { class: 'row tight' }, change, remove);
  };
  return el(
    'div',
    {},
    el('h1', {}, 'Admin'),
    el('h2', {}, count(accounts.length, 'account')),
    table(
      ['Email', 'Role', 'Status', 'Projects', 'Joined', ''],
      accounts.map((account) => [
        account.email,
        account.role === 'admin' ? 'Admin' : 'Member',
        STATUS[account.status],
        String(owned(account)),
        instant(account.createdAt),
        actions(account),
      ]),
      'Accounts',
    ),
    el('h2', {}, count(projects.length, 'project')),
    projects.length === 0
      ? el('p', { class: 'muted' }, 'No projects yet.')
      : table(
          ['Name', 'Owner', 'Status', 'Runs at a time', 'Daily limit'],
          projects.map((project) => [
            link(`#/projects/${project.id}`, project.name, 'text-link'),
            project.ownerId ? (owner.get(project.ownerId) ?? project.ownerId) : 'An operator',
            project.status === 'active' ? 'Active' : 'Suspended',
            String(project.limits.maxConcurrentRuns),
            project.limits.dailyUnitLimit.toLocaleString('en-US'),
          ]),
          'Projects',
        ),
  );
}
