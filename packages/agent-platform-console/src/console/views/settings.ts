/** A project's settings: what it is, the limits (which an operator may change), and deleting it. */
import type { IProjectView } from '@robota-sdk/agent-platform/client';
import { copyButton, el, facts, field, instant } from '../dom.js';
import { count, effectiveLimits } from '../format.js';
import { client, goOn, guard, isAdmin, onSubmit } from '../state.js';

export function settings(project: IProjectView): HTMLElement {
  return el(
    'div',
    { class: 'project-settings' },
    el(
      'section',
      { class: 'pd-panel settings-group' },
      el('h2', {}, 'Project'),
      facts([
        ['Name', project.name],
        [
          'ID',
          el('span', { class: 'joined-text' }, el('code', {}, project.id), copyButton(project.id)),
        ],
        ['Created', instant(project.createdAt)],
        ['Status', project.status === 'active' ? 'Active' : 'Suspended'],
        ['Runs at a time', String(effectiveLimits(project).maxConcurrentRuns)],
        [
          'Daily limit',
          `${count(effectiveLimits(project).dailyUnitLimit, 'unit')} for each capability`,
        ],
      ]),
    ),
    isAdmin() ? operatorControls(project) : null,
    removal(project),
  );
}

/** A deletion that is typed out, so it is never one stray click. */
export function typedDeletion(options: {
  title: string;
  erased: string[];
  kept: string;
  ask: string;
  word: string;
  button: string;
  extra?: HTMLElement;
  /** Given the form, which is gone when the person went elsewhere meanwhile. */
  remove: (form: Node) => Promise<void>;
}): HTMLElement {
  const typed = el('input', { required: true, autocomplete: 'off', spellcheck: false });
  const button = el('button', { type: 'submit', class: 'danger' }, options.button);
  const message = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const form = el(
    'form',
    { class: 'stack narrow' },
    options.extra,
    field(options.ask, typed),
    message,
    el('div', {}, button),
  );
  onSubmit(form, button, message, async () => {
    if (typed.value.trim() !== options.word) {
      message.textContent = `Type ${options.word} exactly as it is written here.`;
      return;
    }
    await options.remove(form);
  });
  return el(
    'section',
    { class: 'deletion' },
    el('h2', {}, options.title),
    el('p', {}, 'This erases at once, and cannot be undone:'),
    el('ul', {}, ...options.erased.map((entry) => el('li', {}, entry))),
    el('p', { class: 'muted' }, options.kept),
    form,
  );
}

const removal = (project: IProjectView): HTMLElement =>
  typedDeletion({
    title: 'Delete this project',
    erased: [
      'its API keys, so programs that use them are refused from that moment',
      'its connections and their credentials, and its webhook',
      'its runs, with what was asked and answered, and its usage',
    ],
    kept: 'What stays is the service’s log of run ids, times and units, which holds no text. A run that is still working has to end first.',
    ask: `Type the project’s name, ${project.name}`,
    word: project.name,
    button: 'Delete project',
    remove: async (form) => {
      await client.deleteProject(project.id);
      goOn(form, '#/projects', `${project.name} is deleted`);
    },
  });

function operatorControls(project: IProjectView): HTMLElement {
  const page = `#/projects/${project.id}/settings`;
  const concurrent = el('input', {
    type: 'number',
    min: '1',
    max: '64',
    value: String(project.limits.maxConcurrentRuns),
    required: true,
  });
  const daily = el('input', {
    type: 'number',
    min: '1',
    value: String(project.limits.dailyUnitLimit),
    required: true,
  });
  const form = el(
    'form',
    { class: 'row end' },
    field('Runs at a time', concurrent),
    field('Daily limit', daily),
    el('button', { type: 'submit', class: 'secondary' }, 'Save limits'),
  );
  form.onsubmit = (event) => {
    event.preventDefault();
    void guard(async () => {
      await client.updateLimits(project.id, {
        maxConcurrentRuns: Number(concurrent.value),
        dailyUnitLimit: Number(daily.value),
      });
      goOn(form, page, 'Limits saved');
    });
  };
  const active = project.status === 'active';
  const toggle = el(
    'button',
    { type: 'button', class: 'secondary' },
    active ? 'Suspend project' : 'Resume project',
  );
  toggle.onclick = () =>
    void guard(async () => {
      if (active) await client.suspendProject(project.id);
      else await client.resumeProject(project.id);
      goOn(form, page, active ? 'Project suspended' : 'Project resumed');
    });
  return el(
    'section',
    { class: 'pd-panel settings-group' },
    el('h2', {}, 'Operator controls'),
    project.ownerId ? facts([['Owner ID', el('code', {}, project.ownerId)]]) : null,
    el(
      'p',
      { class: 'muted' },
      'Only operators see this. A suspended project is refused new runs; its data stays.',
    ),
    project.effectiveLimits
      ? el('p', { class: 'muted' }, 'These defaults take effect when the host allocation ends.')
      : null,
    form,
    toggle,
  );
}
