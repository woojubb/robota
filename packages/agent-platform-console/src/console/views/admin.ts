/** What an admin sees of the whole deployment: every account and every project. */
import type { IAccountView } from '@robota-sdk/agent-platform/client';
import { confirmButton } from '../confirm.js';
import { el, instant, link, table } from '../dom.js';
import { count, effectiveLimits } from '../format.js';
import { badge } from '../icons.js';
import { client, goOn, guard, state } from '../state.js';
import { projectStatus } from './projects.js';

const STATUS = {
  active: () => badge('succeeded', 'Active'),
  unconfirmed: () => badge('requires_action', 'Not confirmed'),
  disabled: () => badge('failed', 'Disabled'),
};

export async function adminPage(): Promise<HTMLElement> {
  const [accounts, projects] = await Promise.all([client.listAccounts(), client.listProjects()]);
  const owner = new Map(accounts.map((account) => [account.id, account.email]));
  const owned = (account: IAccountView): number =>
    projects.filter((project) => project.ownerId === account.id).length;
  const actions = (account: IAccountView): HTMLElement => {
    if (account.id === state.session.account?.id)
      return el('span', { class: 'muted' }, 'This is you');
    const role = account.role === 'admin' ? 'member' : 'admin';
    const change = confirmButton({
      label: role === 'admin' ? 'Make admin' : 'Make member',
      confirmLabel: role === 'admin' ? 'Give every power' : 'Take the powers back',
      consequence:
        role === 'admin'
          ? `${account.email} can then see and change everything here.`
          : `${account.email} then sees only their own projects.`,
      action: () =>
        guard(async () => {
          await client.setAccountRole(account.id, role);
          goOn(
            change,
            '#/admin',
            `${account.email} is now ${role === 'admin' ? 'an admin' : 'a member'}`,
          );
        }),
      class: 'secondary small',
    });
    const remove = confirmButton({
      label: 'Remove',
      confirmLabel: 'Erase for good',
      consequence: `${account.email} and ${count(owned(account), 'project')} are erased with all they hold.`,
      action: () =>
        guard(async () => {
          await client.removeAccount(account.id);
          goOn(remove, '#/admin', `${account.email} is removed`);
        }),
    });
    return el('div', { class: 'row tight' }, change, remove);
  };
  return el(
    'div',
    { class: 'admin-page' },
    el('h1', {}, 'Admin'),
    el('h2', {}, count(accounts.length, 'account')),
    table(
      ['Email', 'Role', 'Status', 'Projects', 'Joined', 'Actions'],
      accounts.map((account) => [
        account.email,
        account.role === 'admin' ? 'Admin' : 'Member',
        STATUS[account.status](),
        String(owned(account)),
        instant(account.createdAt),
        actions(account),
      ]),
      'Accounts',
    ),
    el('h2', {}, count(projects.length, 'project')),
    projects.length === 0
      ? el('p', { class: 'empty-state' }, 'No projects yet.')
      : table(
          ['Name', 'Owner', 'Status', 'Runs at a time', 'Daily limit'],
          projects.map((project) => [
            link(`#/projects/${project.id}`, project.name, 'text-link'),
            project.ownerId ? (owner.get(project.ownerId) ?? project.ownerId) : 'An operator',
            projectStatus(project),
            String(effectiveLimits(project).maxConcurrentRuns),
            effectiveLimits(project).dailyUnitLimit.toLocaleString('en-US'),
          ]),
          'Projects',
        ),
  );
}
