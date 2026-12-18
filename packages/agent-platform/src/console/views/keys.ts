/** A project's API keys. A new one is shown once, inside a command that uses it. */
import type { IProjectView } from '../../contracts/index.js';
import { codeBlock } from '../code.js';
import { firstCommand, guideOf } from '../description.js';
import { confirmButton, copyButton, el, field, instant, table } from '../dom.js';
import { client, guard, navigate, say, state } from '../state.js';

/** A secret shown once, with a way to copy it. */
export const secretLine = (secret: string): HTMLElement =>
  el('div', { class: 'secret' }, el('code', {}, secret), copyButton(secret));

/** The capability a newcomer starts with: one that explains itself, else the first. */
export const starter = () =>
  state.capabilities.find((capability) => guideOf(capability)) ?? state.capabilities[0];

export async function keys(project: IProjectView): Promise<HTMLElement> {
  const list = await client.listKeys(project.id);
  const label = el('input', { maxLength: 80, required: true, placeholder: 'backend' });
  const issued = el('section', { class: 'notice', hidden: true });
  const form = el(
    'form',
    { class: 'row end' },
    field('Name of the new key', label),
    el('button', { type: 'submit' }, 'Issue key'),
  );
  const listed = el('div', {});
  const draw = () =>
    listed.replaceChildren(
      list.length === 0
        ? el('p', { class: 'muted' }, 'No keys yet.')
        : table(
            ['Name', 'Starts with', 'Issued', 'Status', ''],
            list.map((key) => [
              key.label,
              el('code', {}, key.prefix),
              instant(key.createdAt),
              key.revokedAt ? 'Revoked' : 'Active',
              key.revokedAt
                ? null
                : confirmButton(
                    'Revoke',
                    'Revoke for good',
                    () =>
                      void guard(async () => {
                        const revoked = await client.revokeKey(project.id, key.id);
                        list.splice(list.indexOf(key), 1, revoked);
                        // A secret shown once belongs to the moment it was issued.
                        issued.hidden = true;
                        issued.replaceChildren();
                        draw();
                        say('Key revoked');
                      }),
                  ),
            ]),
            'API keys',
          ),
    );
  form.onsubmit = (event) => {
    event.preventDefault();
    void guard(async () => {
      const { secret, ...key } = await client.issueKey(project.id, label.value);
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
  };
  draw();
  return el(
    'div',
    {},
    el(
      'p',
      { class: 'intro' },
      'A key lets your server submit and read runs of this project. Keep it out of browsers and repositories: whoever holds it can spend the project’s allowance.',
    ),
    form,
    issued,
    listed,
  );
}

/** Issues a first key from another page, and goes where keys live when that fails. */
export const issueFirstKey = async (project: IProjectView): Promise<string | undefined> => {
  try {
    return (await client.issueKey(project.id, 'first key')).secret;
  } catch {
    navigate(`#/projects/${project.id}/keys`, 'The key could not be issued. Try it here.', true);
    return undefined;
  }
};
