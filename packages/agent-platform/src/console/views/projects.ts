/** A signed-in account's projects: the list, and the frame around each project's pages. */
import type { IProjectView } from '../../contracts/index.js';
import { el, field, link } from '../dom.js';
import { count } from '../format.js';
import { client, goOn, onSubmit } from '../state.js';
import { connections, projectKinds } from './connections.js';
import { keys } from './keys.js';
import { overview } from './overview.js';
import { playground } from './playground.js';
import { runPage } from './run.js';
import { settings } from './settings.js';
import { resourceUsage } from './usage.js';
import { webhook } from './webhook.js';

export async function projectList(): Promise<HTMLElement> {
  const projects = await client.listProjects();
  const none = projects.length === 0;
  const name = el('input', {
    maxLength: 80,
    required: true,
    value: none ? 'My first project' : '',
    placeholder: 'Name',
    ...(none ? { data: { focus: '' } } : {}),
  });
  const button = el(
    'button',
    { type: 'submit', ...(none ? {} : { class: 'secondary' }) },
    'Create project',
  );
  const create = el('form', { class: 'row end' }, field('New project', name), button);
  const message = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  onSubmit(create, button, message, async () => {
    const project = await client.createProject(name.value);
    goOn(create, `#/projects/${project.id}`, `${project.name} is created`);
  });
  return el(
    'div',
    {},
    el('h1', {}, none ? 'Create a project' : 'Projects'),
    none
      ? el(
          'p',
          { class: 'lead' },
          'A project holds its own keys, limits and usage. Make one for each thing you build.',
        )
      : el(
          'ul',
          { class: 'list' },
          ...projects.map((project) =>
            el(
              'li',
              {},
              el(
                'a',
                { href: `#/projects/${project.id}` },
                el('strong', {}, project.name),
                el(
                  'span',
                  { class: 'muted' },
                  `${count(project.limits.maxConcurrentRuns, 'run')} at a time, ${count(project.limits.dailyUnitLimit, 'unit')} a day`,
                ),
                suspended(project),
              ),
            ),
          ),
        ),
    create,
    message,
  );
}

const suspended = (project: IProjectView): HTMLElement | null =>
  project.status === 'active' ? null : el('span', { class: 'badge failed' }, 'Suspended');

const TABS = [
  ['overview', 'Overview'],
  ['usage', 'Usage'],
  ['playground', 'Playground'],
  ['tools', 'Agent tools'],
  ['connections', 'Connections'],
  ['webhook', 'Webhook'],
  ['keys', 'API keys'],
  ['settings', 'Settings'],
] as const;

/** `detail` names a run: the one shown under `runs`, or the one the playground continues from. */
export async function projectPage(
  id: string,
  page: string | undefined,
  detail: string | undefined,
): Promise<HTMLElement> {
  const project = await client.getProject(id);
  const tabs = TABS.filter(([key]) =>
    key === 'tools' || key === 'connections' ? projectKinds(key).length > 0 : true,
  );
  const current =
    page === 'runs' ? 'overview' : (tabs.find(([key]) => key === page)?.[0] ?? 'overview');
  const bodies: Record<(typeof TABS)[number][0], () => HTMLElement | Promise<HTMLElement>> = {
    overview: () => (page === 'runs' && detail ? runPage(project, detail) : overview(project)),
    usage: () => resourceUsage(id),
    playground: () => playground(project, detail),
    tools: () => connections(project, 'tools'),
    connections: () => connections(project, 'connections'),
    webhook: () => webhook(project),
    keys: () => keys(project),
    settings: () => settings(project),
  };
  const body = await bodies[current]();
  body.classList.add('flow');
  return el(
    'div',
    {},
    el(
      'header',
      { class: 'page-head' },
      el('p', { class: 'crumbs' }, link('#/projects', 'Projects')),
      el('div', { class: 'title' }, el('h1', {}, project.name), suspended(project)),
      el(
        'nav',
        { class: 'tabs', attrs: { 'aria-label': 'Project' } },
        ...tabs.map(([key, label]) =>
          el(
            'a',
            {
              href: `#/projects/${id}/${key}`,
              ...(key === current ? { attrs: { 'aria-current': 'page' } } : {}),
            },
            label,
          ),
        ),
      ),
    ),
    body,
  );
}
