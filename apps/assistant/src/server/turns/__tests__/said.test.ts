/** Which of the words that a run wrote between its tools are its answer. */
import type { TAgentRun } from '@robota-sdk/agent-platform-robota/contract';
import { describe, expect, it } from 'vitest';

import { answerOf } from '../said';
import korean from './__fixtures__/answers.json';

const says = (text: string) => ({ type: 'message', text });
const uses = [
  { type: 'tool_call', id: 'a', name: 'add_entry', arguments: {} },
  { type: 'tool_result', id: 'a', name: 'add_entry', output: '' },
];
const answer = (...steps: object[]) =>
  answerOf({ id: 'run', status: 'succeeded', steps } as TAgentRun);
/** Written, a tool used, and written again. */
const around = (before: string, after: string) => answer(says(before), ...uses, says(after));

describe('what a run wrote before it used a tool', () => {
  const dinner = 'For dinner without peanuts try a stew or grilled salmon.';

  it.each([...korean.apart, [dinner, 'I noted your allergy.'], ['It is Lima.', 'Noted.']])(
    'stays when it says something of its own: %s',
    (before, after) => {
      expect(around(before!, after!)).toBe(`${before}\n\n${after}`);
    },
  );

  it.each([
    ...korean.saidAgain,
    ['The dentist is on your agenda for Sunday at 3.', 'On your agenda: the dentist, Sunday at 3.'],
  ])('is left out when it is said again: %s', (before, after) => {
    expect(around(before!, after!)).toBe(after);
  });

  it.each([
    ...korean.announced,
    ['Let me look up the opening times on the official page.', 'It is open until 5:30 p.m.'],
    ['One moment. I will save it.', 'Done.'],
    ["I'm checking your agenda.", 'The dentist is on Sunday at 3 p.m.'],
  ])('is left out when it only says what comes next: %s', (before, after) => {
    expect(around(before!, after!)).toBe(after);
  });

  it('is judged part by part, each against everything that is shown after it', () => {
    const look = says('I will look for a recipe.');
    const noted = says('I noted your allergy.');
    expect(answer(says(dinner), ...uses, look, ...uses, says(dinner), ...uses, noted)).toBe(
      `${dinner}\n\nI noted your allergy.`,
    );
  });
});

describe('what a run wrote last', () => {
  it('is always said, also when a tool was the last thing it did', () => {
    expect(answer(says('I will save it.'), ...uses)).toBe('I will save it.');
    expect(answer(says('One.'), says(' Two. '), says(' '))).toBe('One.\n\nTwo.');
    expect(answer(...uses)).toBe('');
  });
});
