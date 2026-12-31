/**
 * A project's connections: the list, a form built from what each connection kind describes, and a test
 * through any capability whose whole request is `{ connection }`. It knows no kind and no capability;
 * a test result that lists `tools` is shown as a list, any other as JSON.
 */
import {
  TERMINAL_RUN_STATUSES,
  isMemberField,
  type ICapabilityView,
  type IConnectionField,
  type IConnectionKindView,
  type IConnectionView,
  type IProjectView,
} from '@robota-sdk/agent-platform/client';
import { confirmButton } from '../confirm.js';
import { check, el, field, instant, link } from '../dom.js';
import { count } from '../format.js';
import { inline } from '../code.js';
import { insist } from '../insist.js';
import { client, errorText, goOn, guard, isSessionEnd, onSubmit, say, state } from '../state.js';

const NAME_PATTERN = '[a-z][a-z0-9\\-]{0,31}';
const SIGN_IN_LABELS = {
  needed: 'Sign-in needed',
  signed_in: 'Signed in',
  more_consent: 'More consent needed',
  finishing: 'Finishing sign-in',
} as const;

/** The capabilities that take a connection of `kind` as their whole request, such as a tool listing. */
function testersOf(kind: string): ICapabilityView[] {
  return state.capabilities.filter((capability) => {
    const kinds = capability.detail.connectionKinds;
    const example = capability.detail.example as Record<string, unknown> | undefined;
    return (
      capability.available &&
      Array.isArray(kinds) &&
      kinds.includes(kind) &&
      example !== undefined &&
      Object.keys(example).join() === 'connection'
    );
  });
}

/** The capabilities whose requests can name connections of some kind, for the playground. */
export function connectionKindsOf(capability: ICapabilityView | undefined): string[] {
  const kinds = capability?.detail.connectionKinds;
  return Array.isArray(kinds)
    ? kinds.filter((kind): kind is string => typeof kind === 'string')
    : [];
}

type TTab = 'connections' | 'tools';

export const visibleFields = (
  project: IProjectView,
  kind: IConnectionKindView,
): IConnectionField[] =>
  project.ownerId === undefined ? kind.fields.filter((spec) => !isMemberField(spec)) : kind.fields;

/** A saved choice can outlive a permission or precede the owner's consent. */
export function selectionRestriction(
  project: IProjectView,
  fields: IConnectionField[],
  config: IConnectionView['config'],
  key: string,
): string | undefined {
  if (
    project.ownerId !== undefined &&
    fields.some((field) => field.key === key && field.operatorOnly)
  )
    return 'Unavailable';
  if (fields.some((field) => field.memberConsentFor?.includes(key) && config[field.key] !== true))
    return 'Needs consent';
  return undefined;
}

/** An agent profile is a named connection, chosen once per request, apart from remote servers. */
function isProfile(kind: string): boolean {
  return state.capabilities.some((entry) => entry.detail.agentProfileKind === kind);
}

export function projectKinds(tab: TTab): IConnectionKindView[] {
  return state.connectionKinds.filter((entry) => isProfile(entry.kind) === (tab === 'tools'));
}

const pageOf = (project: IProjectView, tab: TTab): string => `#/projects/${project.id}/${tab}`;

const summary = (value: unknown): string =>
  Array.isArray(value)
    ? value.join(', ')
    : typeof value === 'string'
      ? value
      : JSON.stringify(value);

export async function connections(project: IProjectView, tab: TTab): Promise<HTMLElement> {
  const profiles = tab === 'tools';
  const kinds = projectKinds(tab);
  const all = await client.listConnections(project.id);
  const list = all.filter((entry) => isProfile(entry.kind) === profiles);
  const editor = el('div', {});
  const results = el('div', {});
  const open = (existing?: IConnectionView) => {
    const close = () => {
      editor.replaceChildren();
      add.hidden = false;
    };
    editor.replaceChildren(form(project, tab, kinds, existing, close, all));
    add.hidden = true;
    editor.scrollIntoView({ block: 'nearest' });
    editor.querySelector('input')?.focus({ preventScroll: true });
  };
  const add = el('button', { type: 'button' }, profiles ? 'Add agent profile' : 'Add connection');
  add.onclick = () => open();
  const kindOf = (kind: string) => kinds.find((entry) => entry.kind === kind);
  const kindTitle = (kind: string) => kindOf(kind)?.title ?? kind;
  const card = (connection: IConnectionView): HTMLElement => {
    const actions = el('div', { class: 'row tight' });
    const kind = kindOf(connection.kind);
    const secretless = kind?.secrets.enabled === false;
    const fields = kind ? visibleFields(project, kind) : [];
    const describe = (key: string, value: unknown): string => {
      if (typeof value !== 'boolean') return summary(value);
      if (!value) return 'Off';
      return selectionRestriction(project, fields, connection.config, key) ?? 'On';
    };
    for (const tester of testersOf(connection.kind)) {
      const test = el(
        'button',
        { type: 'button', class: 'secondary small' },
        testersOf(connection.kind).length > 1 ? `Test (${tester.id})` : 'Test',
      );
      test.onclick = () =>
        void guard(() => runTest(project, tester, connection.name, test, results));
      actions.append(test);
    }
    if (connection.signIn) {
      const signIn = el(
        'button',
        { type: 'button', class: connection.signIn === 'needed' ? 'small' : 'secondary small' },
        connection.signIn === 'needed' ? 'Sign in' : 'Sign in again',
      );
      signIn.onclick = () =>
        void guard(async () => {
          signIn.disabled = true;
          try {
            const { url } = await client.signInConnection(project.id, connection.name);
            // The service's own page: the person signs in there and comes back to this tab.
            if (signIn.isConnected) location.assign(url);
          } finally {
            signIn.disabled = false;
          }
        });
      actions.append(signIn);
    }
    const edit = el('button', { type: 'button', class: 'secondary small' }, 'Edit');
    edit.onclick = () => open(connection);
    const remove = confirmButton({
      label: 'Delete',
      confirmLabel: 'Delete for good',
      consequence: secretless
        ? `New runs can no longer use ${connection.name}.`
        : `Runs can no longer use ${connection.name}, and its credentials are erased.`,
      action: () =>
        guard(async () => {
          await client.deleteConnection(project.id, connection.name);
          goOn(
            actions,
            pageOf(project, tab),
            `${profiles ? 'Profile' : 'Connection'} ${connection.name} deleted`,
          );
        }),
    });
    actions.append(edit, remove);
    return el(
      'div',
      { class: 'connection' },
      el(
        'div',
        { class: 'title' },
        el('h3', { class: 'mono' }, connection.name),
        el('span', { class: 'muted' }, kindTitle(connection.kind)),
        connection.signIn
          ? el(
              'span',
              {
                class:
                  connection.signIn === 'signed_in' ? 'badge succeeded' : 'badge requires_action',
              },
              SIGN_IN_LABELS[connection.signIn],
            )
          : null,
      ),
      el(
        'dl',
        { class: 'facts' },
        ...Object.entries(connection.config).flatMap(([key, value]) => {
          const spec = fields.find((entry) => entry.key === key);
          if (!spec && (profiles || kind?.fields.some((entry) => entry.key === key))) return [];
          return [el('dt', {}, spec?.label ?? key), el('dd', {}, describe(key, value))];
        }),
        !secretless && el('dt', {}, kind?.secrets.label ?? 'Secrets'),
        !secretless &&
          el(
            'dd',
            {},
            connection.secretNames.length > 0
              ? `${connection.secretNames.join(', ')} (not shown)`
              : 'None',
          ),
        ...(connection.attention
          ? [
              el('dt', {}, 'Attention'),
              el(
                'dd',
                {},
                connection.attention.reason === 'consent'
                  ? `The server asks for more consent${connection.attention.detail ? ` (${connection.attention.detail})` : ''}. Sign in again to give it.`
                  : `${connection.attention.reason}${connection.attention.detail ? `: ${connection.attention.detail}` : ''}`,
              ),
            ]
          : []),
        el('dt', {}, 'Updated'),
        el('dd', {}, instant(connection.updatedAt)),
      ),
      actions,
    );
  };
  return el(
    'div',
    { class: 'integration-list' },
    profiles
      ? el(
          'p',
          { class: 'intro' },
          'Choose the tools each agent can use. Save a profile for each agent and select it in the ',
          link(`#/projects/${project.id}/playground`, 'playground', 'text-link'),
          ' or send its name as ',
          el('code', {}, 'agentProfile'),
          ' in your request. Changes apply to new runs.',
        )
      : el(
          'p',
          { class: 'intro' },
          'Define something outside the platform once, and runs refer to it by name. Its credentials are stored sealed and are never shown again.',
        ),
    ...kinds.map((kind) =>
      el(
        'p',
        { class: 'intro muted' },
        el('strong', {}, `${kind.title}. `),
        ...inline(kind.description),
      ),
    ),
    el('div', { class: 'row' }, add),
    editor,
    results,
    list.length === 0
      ? el(
          'p',
          { class: 'empty-state' },
          profiles ? 'No agent profiles yet.' : 'No connections yet.',
        )
      : el('div', { class: 'connections' }, ...list.map(card)),
  );
}

function input(
  spec: IConnectionField,
  value: unknown,
): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  switch (spec.type) {
    case 'list': {
      const area = el('textarea', {
        name: spec.key,
        rows: 3,
        spellcheck: false,
        placeholder: 'One per line',
      });
      area.value = Array.isArray(value) ? value.join('\n') : '';
      return area;
    }
    case 'choice': {
      const select = el(
        'select',
        { name: spec.key },
        ...(spec.choices ?? []).map((choice) => el('option', { value: choice }, choice)),
      );
      if (typeof value === 'string') select.value = value;
      return select;
    }
    case 'boolean': {
      const box = el('input', { type: 'checkbox', name: spec.key, checked: value === true });
      return box;
    }
    default:
      return el('input', {
        name: spec.key,
        type: spec.type === 'url' ? 'url' : 'text',
        required: spec.required === true,
        value: typeof value === 'string' ? value : '',
        ...(spec.type === 'url' ? { placeholder: 'https://' } : {}),
      });
  }
}

function form(
  project: IProjectView,
  tab: TTab,
  kinds: IConnectionKindView[],
  existing: IConnectionView | undefined,
  close: () => void,
  all: IConnectionView[],
): HTMLElement {
  const profiles = tab === 'tools';
  const label = profiles ? 'profile' : 'connection';
  const name = el('input', {
    required: true,
    pattern: NAME_PATTERN,
    maxLength: 32,
    placeholder: profiles ? 'morning-agent' : 'catalog',
    value: existing?.name ?? '',
    readOnly: existing !== undefined,
    title: 'A lowercase letter, then lowercase letters, digits or -',
  });
  const kindSelect = el(
    'select',
    {},
    ...kinds.map((kind) => el('option', { value: kind.kind }, kind.title)),
  );
  if (existing) kindSelect.value = existing.kind;
  const fields = el('div', { class: 'stack' });
  const secretRows = el('div', { class: 'stack secret-rows' });
  const secretHelp = el('p', { class: 'muted' });
  const clear = el('input', { type: 'checkbox' });
  const clearRow = el('label', { class: 'check' }, clear, ' Remove the stored ones');
  const addSecret = el('button', { type: 'button', class: 'secondary small' }, 'Add');
  const secretRow = (key = '') => {
    const keyInput = el('input', {
      placeholder: 'name',
      value: key,
      class: 'secret-name',
      attrs: { 'aria-label': 'Secret name' },
    });
    const valueInput = el('input', {
      type: 'password',
      placeholder: 'value',
      autocomplete: 'off',
      class: 'secret-value',
      attrs: { 'aria-label': 'Secret value' },
    });
    const drop = el('button', { type: 'button', class: 'secondary small' }, 'Remove');
    const row = el('div', { class: 'row secret-row' }, keyInput, valueInput, drop);
    drop.onclick = () => row.remove();
    secretRows.append(row);
  };
  const secretTitle = el('span', {});
  const credentials = el(
    'div',
    { class: 'pd-field secrets' },
    secretTitle,
    secretHelp,
    clearRow,
    secretRows,
    addSecret,
  );
  const kind = () => kinds.find((entry) => entry.kind === kindSelect.value) ?? kinds[0]!;
  const render = () => {
    const current = kind();
    const config = existing && existing.kind === current.kind ? existing.config : {};
    const controls = visibleFields(project, current).map((spec, index) => {
      const control = input(spec, config[spec.key]);
      const restricted = spec.operatorOnly && project.ownerId !== undefined;
      if (restricted) control.disabled = true;
      const help = restricted ? 'Available only to operator projects.' : spec.help;
      const toggle = spec.type === 'boolean' && control instanceof HTMLInputElement;
      if (restricted && toggle) control.checked = false;
      const hint =
        toggle && help
          ? el('small', { id: `connection-hint-${index}`, class: 'muted' }, help)
          : null;
      if (hint) control.setAttribute('aria-describedby', hint.id);
      return {
        folded: !profiles && spec.required !== true && spec.type !== 'choice',
        filled: config[spec.key] !== undefined,
        label: spec.label.toLowerCase(),
        node: toggle
          ? el('div', {}, check(control, spec.label), hint)
          : field(
              `${spec.label}${spec.required || spec.type === 'choice' ? '' : ' (optional)'}`,
              control,
              help,
            ),
      };
    });
    const more = controls.filter((control) => control.folded);
    fields.replaceChildren(
      ...controls.filter((control) => !control.folded).map((control) => control.node),
      ...(more.length > 0
        ? [
            el(
              'details',
              { open: more.some((control) => control.filled) },
              el('summary', {}, `More: ${more.map((control) => control.label).join(', ')}`),
              el('div', { class: 'stack' }, ...more.map((control) => control.node)),
            ),
          ]
        : []),
    );
    secretRows.replaceChildren();
    clear.checked = false;
    credentials.hidden = current.secrets.enabled === false;
    if (credentials.hidden) return;
    secretTitle.textContent = current.secrets.label;
    addSecret.textContent = `Add ${current.secrets.label.toLowerCase().replace(/s$/, '')}`;
    const kept = existing && existing.kind === current.kind ? existing.secretNames : [];
    secretHelp.textContent =
      kept.length > 0
        ? `${current.secrets.help} Stored: ${kept.join(', ')}. They are kept unless you add headers here, which replace all of them.`
        : current.secrets.help;
    clearRow.hidden = kept.length === 0;
    if (kept.length === 0) secretRow(current.secrets.example);
  };
  addSecret.onclick = () => secretRow();
  kindSelect.onchange = render;
  render();
  const save = el('button', { type: 'submit' }, `${existing ? 'Save' : 'Create'} ${label}`);
  const cancel = el('button', { type: 'button', class: 'secondary' }, 'Cancel');
  cancel.onclick = close;
  const error = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const node = el(
    'form',
    { class: 'stack pd-panel connection-editor' },
    el('h3', {}, existing ? `Edit ${existing.name}` : `New ${label}`),
    el(
      'div',
      { class: 'row' },
      field(profiles ? 'Profile name' : 'Name', name),
      kinds.length > 1 && !existing ? field('Kind', kindSelect) : null,
    ),
    fields,
    credentials,
    error,
    el('div', { class: 'row' }, save, cancel),
  );
  onSubmit(node, save, error, async () => {
    const current = kind();
    const config: Record<string, unknown> = {};
    for (const spec of current.fields) {
      const control = fields.querySelector<
        HTMLInputElement & HTMLTextAreaElement & HTMLSelectElement
      >(`[name="${spec.key}"]`);
      if (!control || control.disabled) continue;
      if (spec.type === 'boolean') config[spec.key] = control.checked;
      else if (spec.type === 'list') {
        const items = control.value
          .split(/[\n,]+/)
          .map((item) => item.trim())
          .filter(Boolean);
        if (items.length > 0) config[spec.key] = items;
      } else if (control.value.trim() !== '') config[spec.key] = control.value.trim();
    }
    const secrets: Record<string, string> = {};
    for (const row of secretRows.querySelectorAll('.secret-row')) {
      const key = row.querySelector<HTMLInputElement>('.secret-name')!.value.trim();
      const value = row.querySelector<HTMLInputElement>('.secret-value')!.value;
      if (key !== '' && value !== '') secrets[key] = value;
    }
    // Connections and profiles share a namespace, even though they have separate tabs.
    const target = name.value;
    if (!existing && all.some((entry) => entry.name === target)) {
      error.textContent =
        'A connection or agent profile already uses this name. Choose another name.';
      return;
    }
    const saved = await client.putConnection(project.id, target, {
      kind: current.kind,
      config,
      // Rows replace the stored secrets; none keeps them, unless the owner asked to remove them.
      ...(Object.keys(secrets).length > 0 || clear.checked ? { secrets } : {}),
    });
    goOn(node, pageOf(project, tab), `${profiles ? 'Profile' : 'Connection'} ${saved.name} saved`);
  });
  return node;
}

/** Runs a tester capability on one connection and shows what it found: a tool list, or the result. */
async function runTest(
  project: IProjectView,
  tester: ICapabilityView,
  name: string,
  button: HTMLButtonElement,
  results: HTMLElement,
): Promise<void> {
  const box = el(
    'div',
    { class: 'pd-panel connection-editor' },
    el('p', { class: 'muted' }, `Testing ${name}…`),
  );
  results.replaceChildren(box);
  button.disabled = true;
  const id = `run-${crypto.randomUUID()}`;
  try {
    const options = {
      lost: () =>
        box.replaceChildren(
          el('p', { class: 'muted' }, `The connection was lost. Still testing ${name}…`),
        ),
      going: () => box.isConnected,
    };
    const body = { capability: tester.id, request: { connection: name } };
    let run = await insist(() => client.putProjectRun(project.id, id, body), options);
    while (run && !TERMINAL_RUN_STATUSES.includes(run.status))
      run = await insist(() => client.getProjectRun(project.id, id, 20), options);
    if (!run) return;
    if (run.status !== 'succeeded') {
      box.replaceChildren(
        el('h3', {}, `${name} does not work yet`),
        el('p', { class: 'error' }, run.error?.message ?? 'The test did not succeed.'),
      );
      return;
    }
    const tools = (run.result as { tools?: { name?: unknown; description?: unknown }[] } | null)
      ?.tools;
    box.replaceChildren(
      el('h3', {}, `${name} works`),
      Array.isArray(tools)
        ? el(
            'div',
            {},
            el('p', { class: 'muted' }, `It offers ${count(tools.length, 'tool')}:`),
            el(
              'ul',
              { class: 'tool-list' },
              ...tools.map((tool) =>
                el(
                  'li',
                  {},
                  el('code', {}, String(tool.name)),
                  typeof tool.description === 'string' ? `: ${tool.description}` : '',
                ),
              ),
            ),
          )
        : el('pre', {}, JSON.stringify(run.result, null, 2)),
    );
    say('');
  } catch (error) {
    if (isSessionEnd(error)) throw error;
    box.replaceChildren(el('p', { class: 'error' }, errorText(error)));
  } finally {
    button.disabled = false;
  }
}
