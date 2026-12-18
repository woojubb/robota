/**
 * A project's webhook: where its run events are posted, the secret that signs them (shown once, when it
 * is issued), and how the last deliveries went.
 */
import { PlatformApiError } from '../../client/client.js';
import type { IProjectView, IWebhookView } from '../../contracts/index.js';
import { check, confirmButton, el, facts, field, instant, link } from '../dom.js';
import { client, navigate, guard, say, state } from '../state.js';
import { secretLine } from './keys.js';

const EVENTS = {
  'run.finished': 'a run ended, well or not',
  'run.waiting': 'a run asks for your answer',
  'run.admitted': 'a run was accepted',
  'run.started': 'a run, or its next part, began to work',
  'run.answered': 'an answer arrived and the run is queued again',
};

export async function webhook(project: IProjectView): Promise<HTMLElement> {
  let current: IWebhookView | undefined;
  try {
    current = await client.getWebhook(project.id);
  } catch (error) {
    if (!(error instanceof PlatformApiError)) throw error;
    if (error.code !== 'not_found')
      return el(
        'div',
        {},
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
  const boxes = Object.entries(EVENTS).map(([type, meaning]) => ({
    type,
    meaning,
    input: el('input', { type: 'checkbox', checked: chosen.has(type) }),
  }));
  const save = el('button', { type: 'submit' }, current ? 'Save webhook' : 'Add webhook');
  const form = el(
    'form',
    { class: 'stack medium' },
    field('Address', url, 'An https address on your server.'),
    el(
      'fieldset',
      {},
      el('legend', {}, 'Tell me when'),
      ...boxes.map(({ input, type, meaning }) => check(input, `${meaning} (${type})`)),
    ),
    el('div', {}, save),
  );
  const submit = (rotateSecret: boolean) =>
    guard(async () => {
      const events = boxes.filter(({ input }) => input.checked).map(({ type }) => type);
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
  return el(
    'div',
    {},
    issued
      ? el(
          'section',
          { class: 'notice' },
          el('h2', {}, 'Signing secret'),
          el(
            'p',
            {},
            'Your server checks each request with it. Copy it now. It is not shown again.',
          ),
          secretLine(issued),
          el('p', {}, link('#/docs/webhooks', 'How to check a signature', 'text-link')),
        )
      : null,
    el(
      'p',
      { class: 'intro' },
      'The platform posts run events to your server, signed, at least once and in order, so you do not have to ask.',
    ),
    form,
    current ? deliveries(current) : null,
    current
      ? el(
          'div',
          { class: 'row' },
          confirmButton(
            'Issue a new secret',
            'Replace the old one now',
            () => void submit(true),
            'secondary',
          ),
          confirmButton(
            'Delete webhook',
            'Delete for good',
            () =>
              void guard(async () => {
                await client.deleteWebhook(project.id);
                navigate(page, 'Webhook deleted');
              }),
            'danger',
          ),
        )
      : null,
  );
}

const deliveries = (webhook: IWebhookView): HTMLElement =>
  el(
    'section',
    {},
    el('h2', {}, 'Deliveries'),
    facts([
      ['Last delivered', webhook.lastDeliveredAt ? instant(webhook.lastDeliveredAt) : 'Not yet'],
      ...(webhook.failures === 0
        ? [['Status', 'No failures'] as [string, string]]
        : [
            ['Status', `${webhook.failures} failed in a row: ${webhook.lastError ?? 'error'}`] as [
              string,
              string,
            ],
            ['Next try', webhook.nextAttemptAt ? instant(webhook.nextAttemptAt) : 'Soon'] as [
              string,
              Node | string,
            ],
          ]),
    ]),
  );
