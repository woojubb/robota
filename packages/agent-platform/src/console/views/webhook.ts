/**
 * A project's webhook: where its run events are posted, the secret that signs them (shown once, when it
 * is issued), and how the last deliveries went.
 */
import { PlatformApiError } from '../../client/client.js';
import type { IProjectView, IWebhookView } from '../../contracts/index.js';
import { copyable, el, field, formatDate } from '../dom.js';
import { client, guard, navigate, say, state } from '../state.js';

const EVENT_TYPES = ['run.waiting', 'run.finished', 'run.answered', 'run.started', 'run.admitted'];

export async function webhook(project: IProjectView): Promise<HTMLElement> {
  let current: IWebhookView | undefined;
  try {
    current = await client.getWebhook(project.id);
  } catch (error) {
    if (!(error instanceof PlatformApiError)) throw error;
    if (error.code !== 'not_found')
      return el(
        'div',
        { class: 'empty card' },
        el('h2', {}, 'No webhooks here'),
        el('p', { class: 'muted' }, error.message),
      );
  }
  const issued = state.issuedSecret;
  state.issuedSecret = undefined;
  const page = `#/projects/${project.id}/webhook`;
  const url = el('input', {
    type: 'url',
    name: 'url',
    required: true,
    placeholder: 'https://example.com/robota-events',
    value: current?.url ?? '',
  });
  const chosen = new Set(current?.events ?? ['run.waiting', 'run.finished']);
  const boxes = EVENT_TYPES.map((type) =>
    el(
      'label',
      { class: 'check' },
      el('input', { type: 'checkbox', name: 'events', value: type, checked: chosen.has(type) }),
      ` ${type}`,
    ),
  );
  const save = el('button', { type: 'submit' }, current ? 'Save webhook' : 'Add webhook');
  const form = el(
    'form',
    { class: 'card stack' },
    el('h2', {}, current ? 'Webhook' : 'Add a webhook'),
    el(
      'p',
      { class: 'muted' },
      'Run events are posted here as JSON, signed in the robota-signature header with the secret below. They arrive at least once and in order; keep the last seq you handled.',
    ),
    field('URL', url),
    el('fieldset', { class: 'connections-pick' }, el('legend', {}, 'Events'), ...boxes),
    el('div', { class: 'row' }, save),
  );
  const submit = (rotateSecret: boolean) =>
    guard(async () => {
      const events = boxes
        .map((box) => box.querySelector('input')!)
        .filter((input) => input.checked)
        .map((input) => input.value);
      if (events.length === 0) {
        say('Choose at least one event', true);
        return;
      }
      const saved = await client.putWebhook(project.id, {
        url: url.value.trim(),
        events,
        ...(rotateSecret ? { rotateSecret } : {}),
      });
      state.issuedSecret = saved.secret;
      navigate(page, saved.secret ? 'Webhook saved with a new secret' : 'Webhook saved');
    });
  form.onsubmit = (event) => {
    event.preventDefault();
    void submit(false);
  };
  const parts: HTMLElement[] = [];
  if (issued)
    parts.push(
      el(
        'div',
        { class: 'card stack' },
        el('h2', {}, 'Signing secret'),
        el('p', { class: 'muted' }, 'Copy it now: it is not shown again.'),
        copyable(issued),
      ),
    );
  parts.push(form);
  if (current) {
    const rotate = el('button', { type: 'button', class: 'secondary' }, 'Issue a new secret');
    rotate.onclick = () => void submit(true);
    const remove = el('button', { type: 'button', class: 'danger' }, 'Delete webhook');
    remove.onclick = () =>
      void guard(async () => {
        await client.deleteWebhook(project.id);
        navigate(page, 'Webhook deleted');
      });
    parts.push(
      el(
        'div',
        { class: 'card stack' },
        el('h2', {}, 'Deliveries'),
        el(
          'dl',
          { class: 'facts' },
          el('dt', {}, 'Last delivered'),
          el('dd', {}, current.lastDeliveredAt ? formatDate(current.lastDeliveredAt) : 'Not yet'),
          el('dt', {}, 'Status'),
          el(
            'dd',
            {},
            current.failures === 0
              ? 'Healthy'
              : `${current.failures} failed in a row (${current.lastError ?? 'error'}); next try ${
                  current.nextAttemptAt ? formatDate(current.nextAttemptAt) : 'soon'
                }`,
          ),
        ),
        el('div', { class: 'row' }, rotate, remove),
      ),
    );
  }
  return el('div', { class: 'stack' }, ...parts);
}
