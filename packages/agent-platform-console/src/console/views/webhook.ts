/**
 * A project's webhook: where its run events are posted, the secret that signs them (shown once, when it
 * is issued), and how the last deliveries went.
 */
import {
  PlatformApiError,
  type IProjectView,
  type IWebhookView,
} from '@robota-sdk/agent-platform/client';
import { confirmButton } from '../confirm.js';
import { check, el, facts, field, instant, link } from '../dom.js';
import { client, goOn, guard, onSubmit, state } from '../state.js';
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
  const issued = state.issuedSecret?.projectId === project.id ? state.issuedSecret.secret : '';
  if (issued) state.issuedSecret = undefined;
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
  const message = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const form = el(
    'form',
    { class: 'stack medium pd-panel settings-group' },
    field('Address', url, 'An https address on your server.'),
    el(
      'fieldset',
      {},
      el('legend', {}, 'Tell me when'),
      ...boxes.map(({ input, type, meaning }) => check(input, `${meaning} (${type})`)),
    ),
    message,
    el('div', {}, save),
  );
  const put = async (rotateSecret: boolean) => {
    const events = boxes.filter(({ input }) => input.checked).map(({ type }) => type);
    if (events.length === 0) {
      message.textContent = 'Choose at least one event.';
      return;
    }
    const { secret } = await client.putWebhook(project.id, {
      url: url.value.trim(),
      events,
      ...(rotateSecret ? { rotateSecret } : {}),
    });
    if (secret) state.issuedSecret = { projectId: project.id, secret };
    goOn(
      form,
      page,
      secret ? `Webhook of ${project.name} saved with a new secret` : 'Webhook saved',
    );
  };
  onSubmit(form, save, message, () => put(false));
  return el(
    'div',
    {},
    issued
      ? el(
          'section',
          { class: 'pd-notice' },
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
          confirmButton({
            label: 'Issue a new secret',
            confirmLabel: 'Replace the old one',
            consequence: 'The old secret stops working at once, so your server needs the new one.',
            action: () => guard(() => put(true)),
            class: 'secondary',
          }),
          confirmButton({
            label: 'Delete webhook',
            confirmLabel: 'Delete for good',
            consequence: 'The address gets no more events, and its secret is erased.',
            action: () =>
              guard(async () => {
                await client.deleteWebhook(project.id);
                goOn(form, page, 'Webhook deleted');
              }),
            class: 'danger',
          }),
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
