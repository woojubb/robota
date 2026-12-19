/** The tool with which the assistant drafts a letter. */
import { LIMITS } from '../../shared/contract';
import type { ITool } from '../person/feature';
import type { IActions } from '../person/ports';
import { checkLetter } from './letter';

const WRONG = {
  to: 'to: not one mail address. Ask the person for it; do not guess.',
  subject: `subject: one line of 1 to ${LIMITS.letterSubjectChars} characters.`,
  body: `body: 1 to ${LIMITS.letterChars} characters of plain text.`,
};

export function writeMail(actions: IActions): ITool {
  return {
    name: 'write_mail',
    description:
      'Draft a mail from the person to somebody. They see it on a card and send it themselves, now or days later; you cannot send it. Who it is from and where an answer goes is added to it.',
    parameters: {
      type: 'object',
      properties: {
        to: { type: 'string', description: 'One address, as the person gave it.' },
        subject: { type: 'string' },
        body: { type: 'string', description: 'Plain text, in the words of the person.' },
      },
      required: ['to', 'subject', 'body'],
    },
    doing: 'planning',
    run(args, call) {
      const letter = checkLetter(args);
      if (typeof letter === 'string') return { output: WRONG[letter], isError: true };
      if (actions.waiting() >= LIMITS.waitingActions)
        return {
          output:
            'Too many things wait for the person already: they have to decide on those first.',
          isError: true,
        };
      const id = actions.proposeLetter(letter, call);
      const unfamiliar = actions.view(id)?.letter?.unfamiliar
        ? ' They never wrote this address themselves: say where you have it from.'
        : '';
      return {
        output: `The card is shown. Nothing is sent until the person approves; do not say it was sent.${unfamiliar}`,
        actions: [id],
      };
    },
  };
}
