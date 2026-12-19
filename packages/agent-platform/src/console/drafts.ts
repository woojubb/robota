/**
 * What a person typed into a form, by the names of its controls, so that a look at another page or
 * signing in again does not lose it. It is kept in memory only and ends with the page, never in the
 * browser's storage: a request may hold a secret, such as the headers of an MCP server.
 */
type TControl = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

const drafts = new Map<string, Map<string, string | boolean>>();

const controls = (node: HTMLElement): NodeListOf<TControl> =>
  node.querySelectorAll<TControl>('[name]');

/** Keeps what is typed into `node` from now on; the returned function keeps what stands there now. */
export function keepDraft(key: string, node: HTMLElement): () => void {
  const save = () => {
    const draft = drafts.get(key) ?? new Map<string, string | boolean>();
    drafts.set(key, draft);
    for (const control of controls(node))
      draft.set(
        control.name,
        control.type === 'checkbox' ? (control as HTMLInputElement).checked : control.value,
      );
  };
  node.addEventListener('input', save);
  node.addEventListener('change', save);
  return save;
}

/** Puts back what was kept for the controls that `node` has now. */
export function restoreDraft(key: string, node: HTMLElement): void {
  const draft = drafts.get(key);
  for (const control of controls(node)) {
    const kept = draft?.get(control.name);
    if (kept === undefined) continue;
    if (typeof kept === 'boolean') (control as HTMLInputElement).checked = kept;
    // A choice may be gone since, such as a connection that was deleted.
    else if (!(control instanceof HTMLSelectElement) || offers(control, kept)) control.value = kept;
  }
}

const offers = (select: HTMLSelectElement, value: string): boolean =>
  [...select.options].some((option) => option.value === value);

export const forgetDrafts = (): void => drafts.clear();
