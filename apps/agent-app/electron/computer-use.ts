import type { MessageBoxOptions } from 'electron';

interface IComputerUseDialogs {
  ask(question: MessageBoxOptions): Promise<number>;
  choose(): Promise<string | undefined>;
  guide(): Promise<void>;
  prepare(file: string): {
    readonly path: string;
    arguments(mode: 'observe' | 'control'): readonly string[];
  };
}

const safeDefault = { defaultId: 0, cancelId: 0, noLink: true };

/** Only the native File menu enters this flow. Nothing has run when it returns a selection. */
export async function requestComputerUse(host: IComputerUseDialogs, trusted: boolean) {
  if (!trusted) {
    await host.ask({
      type: 'info',
      message: 'Open a trusted local folder to use Computer Use.',
      detail: 'Computer Use is unavailable in Restricted, secure and remote sessions.',
    });
    return;
  }
  const setup = await host.ask({
    ...safeDefault,
    type: 'question',
    message: 'Connect your copy of agent-desktop?',
    detail:
      'Install it separately, then choose the native executable outside your workspace. ' +
      'Only use a copy you trust. Your system may ask for Accessibility and Screen Recording access.',
    buttons: ['Cancel', 'Choose Executable…', 'Installation Guide'],
  });
  if (setup === 2) await host.guide();
  if (setup !== 1) return;
  const file = await host.choose();
  if (!file) return;
  let launch;
  try {
    launch = host.prepare(file);
  } catch {
    const help = await host.ask({
      ...safeDefault,
      type: 'warning',
      message: 'Could not find an executable copy of agent-desktop.',
      detail: 'Choose the installed binary for this computer, with its platform helpers beside it.',
      buttons: ['Cancel', 'Installation Guide'],
    });
    if (help === 1) await host.guide();
    return;
  }

  const choice = await host.ask({
    ...safeDefault,
    type: 'warning',
    message: 'What can the agent do on this computer?',
    detail:
      `${launch.path}\n\n` +
      'Even observation can send window contents, screenshots and clipboard data to your model. ' +
      'Close sensitive windows and clear the clipboard first.\n\n' +
      'A temporary chat replaces this view. Your current session stays open, but unsent drafts may be lost. ' +
      'File → Disconnect Computer Use ends the temporary chat without saving it.',
    buttons: ['Cancel', 'Observe Only', 'Allow Actions…'],
  });
  if (choice === 1) return { args: launch.arguments('observe'), label: 'Observe only' };
  if (choice !== 2) return;
  const confirmed = await host.ask({
    ...safeDefault,
    type: 'warning',
    message: 'Allow the agent to act in other apps?',
    detail:
      'In addition to observing, the agent can click controls, enter text and submit forms. ' +
      'Actions can send messages or change data. This uses the standard headless commands.',
    buttons: ['Cancel', 'Allow Actions'],
  });
  return confirmed === 1
    ? { args: launch.arguments('control'), label: 'Actions allowed' }
    : undefined;
}
