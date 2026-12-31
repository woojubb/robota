/** A signed-in account's projects: the list, and the frame around each project's pages. */
import type { IProjectView } from '@robota-sdk/agent-platform/client';
import { el, field } from '../dom.js';
import { count, effectiveLimits } from '../format.js';
import { icon } from '../icons.js';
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
  const button = el('button', { type: 'submit' }, icon('plus'), 'Create project');
  const create = el('form', { class: 'project-create' }, field('New project', name), button);
  const message = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  onSubmit(create, button, message, async () => {
    const project = await client.createProject(name.value);
    goOn(create, `#/projects/${project.id}`, `${project.name} is created`);
  });
  return el(
    'section',
    { class: none ? 'project-list empty' : 'project-list' },
    ...(none
      ? [
          icon('folder'),
          el('h1', {}, 'Create a project'),
          el(
            'p',
            { class: 'lead' },
            'A project holds its own keys, limits and usage. Make one for each thing you build.',
          ),
        ]
      : directory(projects)),
    create,
    message,
  );
}

function directory(projects: readonly IProjectView[]): HTMLElement[] {
  const rows = projects.map((project) =>
    el(
      'li',
      {},
      el(
        'a',
        { href: `#/projects/${project.id}` },
        icon('folder'),
        el('strong', {}, project.name),
        el(
          'span',
          { class: 'project-capacity muted' },
          `${count(effectiveLimits(project).maxConcurrentRuns, 'run')} at a time · ${count(effectiveLimits(project).dailyUnitLimit, 'unit')} per capability per day`,
        ),
        projectStatus(project),
        icon('chevron'),
      ),
    ),
  );
  const list = el('ul', { class: 'project-rows pd-panel' }, ...rows);
  const search = el('input', {
    type: 'search',
    placeholder: 'Find a project',
    attrs: { 'aria-label': 'Find a project' },
  });
  const matches = el('p', { class: 'project-matches muted', attrs: { role: 'status' } });
  search.oninput = () => {
    const term = search.value.trim().toLowerCase();
    let found = 0;
    rows.forEach((row, index) => {
      row.hidden = !projects[index]!.name.toLowerCase().includes(term);
      if (!row.hidden) found += 1;
    });
    list.hidden = found === 0;
    matches.textContent = !term
      ? ''
      : found
        ? count(found, 'matching project')
        : 'No matching projects. Try a different name.';
  };
  return [
    el('header', { class: 'row between' }, el('h1', {}, 'Projects'), projects.length > 1 && search),
    matches,
    list,
  ];
}

const projectStatus = (project: IProjectView): HTMLElement =>
  project.status === 'active'
    ? el('span', { class: 'badge succeeded' }, 'Active')
    : el('span', { class: 'badge failed' }, 'Suspended');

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
  const [current, label] = tabs.find(([key]) => key === page) ?? TABS[0];
  const bodies: Record<(typeof TABS)[number][0], () => HTMLElement | Promise<HTMLElement>> = {
    overview: () => (page === 'runs' && detail ? runPage(project, detail) : overview(project)),
    usage: () => resourceUsage(id, project.ownerId),
    playground: () => playground(project, detail),
    tools: () => connections(project, 'tools'),
    connections: () => connections(project, 'connections'),
    webhook: () => webhook(project),
    keys: () => keys(project),
    settings: () => settings(project),
  };
  const body = await bodies[current]();
  if (['tools', 'connections', 'keys', 'webhook'].includes(current))
    body.prepend(el('h2', {}, label));
  body.classList.add('flow', 'project-content');
  const toggle = el(
    'button',
    {
      type: 'button',
      class: 'project-toggle secondary',
      attrs: {
        'aria-label': `Project menu, ${label}`,
        'aria-expanded': 'false',
        'aria-controls': 'project-nav',
      },
    },
    icon(current),
    label,
    icon('chevron'),
  );
  const expanded = () => toggle.getAttribute('aria-expanded') === 'true';
  toggle.onclick = () => toggle.setAttribute('aria-expanded', String(!expanded()));
  const rail = el(
    'header',
    { class: 'project-rail' },
    el('a', { class: 'projects-back', href: '#/projects' }, icon('chevron'), 'Projects'),
    el('h1', { title: project.name }, project.name),
    projectStatus(project),
    toggle,
    el(
      'nav',
      { id: 'project-nav', class: 'tabs', attrs: { 'aria-label': 'Project' } },
      ...tabs.map(([key, name]) =>
        el(
          'a',
          {
            href: `#/projects/${id}/${key}`,
            class: 'pd-nav-item',
            ...(key === current ? { attrs: { 'aria-current': 'page' } } : {}),
          },
          icon(key),
          name,
        ),
      ),
    ),
  );
  rail.onkeydown = (event) => {
    if (event.key === 'Escape' && expanded()) {
      toggle.setAttribute('aria-expanded', 'false');
      toggle.focus();
    }
  };
  return el('div', { class: 'project-workspace' }, rail, body);
}
