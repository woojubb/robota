/** A project's settings, including the limits only an operator may change. */
import { REMOTE_BROWSER_NETWORKS, type IProjectView } from '@robota-sdk/agent-platform/client';
import { copyButton, el, facts, field, instant } from '../dom.js';
import { count, effectiveLimits } from '../format.js';
import { client, goOn, guard, isAdmin, onSubmit, state } from '../state.js';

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
    isAdmin() || (state.session.account && state.session.account.id === project.ownerId)
      ? remoteBrowser(project)
      : null,
    isAdmin() ? operatorControls(project) : null,
    removal(project),
  );
}

function remoteBrowser(project: IProjectView): HTMLElement {
  const saved = project.remoteBrowserNetwork ?? 'application';
  const labels = { application: 'App default', origin: 'Starting host only', web: 'Full web' };
  const access = el(
    'select',
    { required: true },
    ...REMOTE_BROWSER_NETWORKS.map((value) =>
      el(
        'option',
        { value, selected: saved === value },
        saved === value ? `${labels[value]} (saved)` : labels[value],
      ),
    ),
  );
  const save = el('button', { type: 'submit', class: 'secondary' }, 'Save access');
  const message = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const form = el(
    'form',
    { class: 'stack pd-panel settings-group' },
    el('h2', {}, 'Remote browser'),
    el(
      'p',
      {},
      'This setting applies to new interactive tabs in supported apps. Public web tools and AI screen permissions stay the same.',
    ),
    el(
      'p',
      { class: 'muted' },
      'App default lets the app choose. Full web allows styles, images, scripts, sign-in redirects and tracking from other sites. Restricting tabs to the starting host can break layouts and sign-ins.',
    ),
    el('div', { class: 'row end' }, field('Website access', access), save),
    message,
  );
  onSubmit(form, save, message, async () => {
    const choice = REMOTE_BROWSER_NETWORKS.find((value) => value === access.value);
    if (!choice) return;
    access.disabled = true;
    try {
      await client.setRemoteBrowserNetwork(project.id, choice);
      goOn(form, `#/projects/${project.id}/settings`, `Access saved for ${project.name}`);
    } finally {
      access.disabled = false;
    }
  });
  return form;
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
