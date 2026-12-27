import type { ContextMenuParams, MessageBoxOptions, WebFrameMain } from 'electron';

export interface ISkillDraft {
  readonly name: string;
  readonly description: string;
  readonly steps: string;
}

export interface ISkillAccess {
  readonly mode: 'plain' | 'preparing' | 'secure';
  readonly remote: boolean;
  readonly trusted: boolean;
  readonly restricted: boolean;
  readonly pending: boolean;
  readonly computer: boolean;
  readonly attached: boolean;
}

type TFrame = Pick<WebFrameMain, 'url' | 'detached'>;

export function eligibleSkillSelection({
  file,
  mainFrame,
  context,
  state,
}: {
  file: string;
  mainFrame: TFrame;
  context: Pick<ContextMenuParams, 'pageURL' | 'isEditable' | 'mediaType' | 'selectionText'> & {
    frame: TFrame | null;
  };
  state: ISkillAccess;
}): string | undefined {
  if (
    state.mode !== 'plain' ||
    state.remote ||
    !state.trusted ||
    state.restricted ||
    state.pending ||
    state.computer ||
    !state.attached
  )
    return;
  if (
    context.frame !== mainFrame ||
    mainFrame.detached ||
    mainFrame.url !== file ||
    context.pageURL !== file ||
    context.isEditable ||
    context.mediaType !== 'none'
  )
    return;
  return context.selectionText.trim() ? context.selectionText : undefined;
}

/** Only the edited fields cross the boundary. Policy, paths and approval belong to the host. */
export function readSkillDraft(value: unknown): ISkillDraft | undefined {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('name' in value) ||
    typeof value.name !== 'string' ||
    !('description' in value) ||
    typeof value.description !== 'string' ||
    !('steps' in value) ||
    typeof value.steps !== 'string'
  )
    return;
  return { name: value.name, description: value.description, steps: value.steps };
}

export function personalSkillReview(
  ask: (options: MessageBoxOptions) => Promise<number>,
  isCurrent: () => boolean,
): (preview: ISkillDraft) => Promise<boolean> {
  return async ({ name, description, steps }) => {
    if (!isCurrent()) return false;
    const decision = await ask({
      type: 'question',
      message: 'Save this personal skill for all workspaces?',
      detail: `${name}\n\n${description}\n\n${steps}`,
      buttons: ['Cancel', 'Save skill'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return decision === 1 && isCurrent();
  };
}
