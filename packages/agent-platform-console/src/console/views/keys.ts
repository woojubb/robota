/** A project's API keys. A new one is shown once, inside a command that uses it. */
import type { IIssuedKey, IProjectView } from '@robota-sdk/agent-platform/client';
import { codeBlock } from '../code.js';
import { firstCommand, guideOf } from '../description.js';
import { confirmButton } from '../confirm.js';
import { copyButton, el, field, instant, table } from '../dom.js';
import { client, goOn, guard, isSessionEnd, onSubmit, say, state } from '../state.js';

/** A secret shown once, with a way to copy it. */
export const secretLine = (secret: string): HTMLElement =>
  el('div', { class: 'secret' }, el('code', {}, secret), copyButton(secret));

/** The capability a newcomer starts with: one that explains itself, else the first. */
export const starter = () =>
  state.capabilities.find((capability) => guideOf(capability)) ?? state.capabilities[0];

/** Issues a key for a page that shows its secret; when that page is gone, nobody will ever see it. */
async function issueKey(
  project: IProjectView,
  label: string,
  from: Node,
): Promise<IIssuedKey | undefined> {
  const issued = await client.issueKey(project.id, label);
  if (from.isConnected) return issued;
  say(
    `The key ${label} was issued after you left its page, so its secret was not shown. Revoke it and issue another.`,
    true,
  );
  return undefined;
}

export async function keys(project: IProjectView): Promise<HTMLElement> {
  const list = await client.listKeys(project.id);
  const label = el('input', { maxLength: 80, required: true, placeholder: 'backend' });
  const issued = el('section', { class: 'pd-notice', hidden: true });
  const issue = el('button', { type: 'submit' }, 'Issue key');
  const form = el(
    'form',
    { class: 'row end pd-panel settings-group' },
    field('Name of the new key', label),
    issue,
  );
  const message = el('p', { class: 'form-error', attrs: { role: 'alert' } });
  const listed = el('div', {});
  const draw = () =>
    listed.replaceChildren(
      list.length === 0
        ? el('p', { class: 'empty-state' }, 'No keys yet.')
        : table(
            ['Name', 'Starts with', 'Issued', 'Status', 'Actions'],
            list.map((key) => [
              key.label,
              el('code', {}, key.prefix),
              instant(key.createdAt),
              key.revokedAt ? 'Revoked' : 'Active',
              key.revokedAt
                ? null
                : confirmButton({
                    label: 'Revoke',
                    confirmLabel: 'Revoke for good',
                    consequence: `The key ${key.label} stops working at once, for good.`,
                    action: () =>
                      guard(async () => {
                        const revoked = await client.revokeKey(project.id, key.id);
                        list.splice(list.indexOf(key), 1, revoked);
                        // A secret shown once belongs to the moment it was issued.
                        issued.hidden = true;
                        issued.replaceChildren();
                        draw();
                        say('Key revoked');
                      }),
                  }),
            ]),
            'API keys',
          ),
    );
  onSubmit(form, issue, message, async () => {
    const answer = await issueKey(project, label.value, form);
    if (!answer) return;
    const { secret, ...key } = answer;
    label.value = '';
    list.unshift(key);
    draw();
    const capability = starter();
    issued.replaceChildren(
      el('h2', { tabIndex: -1 }, 'Your new key'),
      el('p', {}, 'Copy it now. It is not shown again.'),
      secretLine(secret),
      ...(capability
        ? [
            el('p', {}, 'Or try it at once. This command already contains it.'),
            codeBlock({ language: 'bash', source: firstCommand(capability) }, secret),
          ]
        : []),
    );
    issued.hidden = false;
    issued.querySelector('h2')?.focus();
  });
  draw();
  return el(
    'div',
    { class: 'key-manager' },
    el(
      'p',
      { class: 'intro' },
      'A key lets your server submit and read runs of this project. Keep it out of browsers and repositories: whoever holds it can spend the project’s allowance.',
    ),
    form,
    message,
    issued,
    listed,
  );
}

/** Issues a first key from another page, and goes where keys live when that fails. */
export const issueFirstKey = async (
  project: IProjectView,
  from: Node,
): Promise<string | undefined> => {
  try {
    return (await issueKey(project, 'first key', from))?.secret;
  } catch (error) {
    if (isSessionEnd(error)) throw error;
    goOn(
      from,
      `#/projects/${project.id}/keys`,
      'The key could not be issued. Try it under API keys.',
      true,
    );
    return undefined;
  }
};
