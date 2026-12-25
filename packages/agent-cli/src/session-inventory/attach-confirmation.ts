/**
 * The yes that admits an attached terminal, asked on the attaching terminal itself.
 *
 * The session being attached to has no terminal and cannot ask anyone, so this question is the one
 * human decision in the path. It names the session and the role, so the answer is about exactly that
 * connection.
 */

import { printable } from '../remote-control/operator-approval.js';
import { confirmAtTerminal } from './terminal-confirmation.js';

const NAME_MAX_CHARS = 80;

export interface IAttachConfirmation {
  readonly id: string;
  readonly name?: string;
  readonly mode: 'drive' | 'observe';
}

const ROLE: Readonly<Record<IAttachConfirmation['mode'], string>> = {
  drive: 'drive (send prompts, answer its questions)',
  observe: 'observe (read only)',
};

export function describeAttachConfirmation(question: IAttachConfirmation): string {
  const name = question.name === undefined ? '' : ` "${printable(question.name, NAME_MAX_CHARS)}"`;
  return [
    `Attach to supervised session${name} (${question.id}) to ${ROLE[question.mode]}.`,
    'Detaching leaves the session running.',
  ].join('\r\n');
}

/** Asks for that yes; anything else, no answer among it, attaches nothing. */
export async function confirmAttachOnTerminal(question: IAttachConfirmation): Promise<boolean> {
  const yes = await confirmAtTerminal(
    describeAttachConfirmation(question),
    'Attach? Type yes to attach, anything else cancels: ',
  );
  return yes === true;
}
